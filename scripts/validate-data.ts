import { readdir, readFile, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { ZodError, type ZodTypeAny } from 'zod';
import { parseDocument } from 'yaml';

import { CollectibleTypeSchema, RegionSchema, SeriesSchema, SubjectsSchema } from '../schema/Schema.js';
import { CheckCache } from './lib/check-cache.js';
import { getSeriesIdFromFilePath } from './lib/series-path.js';

type ValidationTarget = {
    filePath: string;
    kind: 'collectible-type' | 'subjects' | 'region' | 'series-items';
    schema?: ZodTypeAny;
    isOrphan: boolean;
};

type ValidationFailure = {
    filePath: string;
    message: string;
};

type ValidationWarning = {
    filePath: string;
    message: string;
};

type ValidationResult = {
    failures: ValidationFailure[];
    warnings: ValidationWarning[];
    seriesSemanticData?: SeriesSemanticData;
    declaredRemarks?: DeclaredRemarks;
    declaredSubjects?: DeclaredSubjects;
};

type RemarkUsage = {
    slug: string;
    filePath: string;
    location: string;
};

type DeclaredRemarks = {
    typeDir: string;
    slugs: Set<string>;
    // The declared names of each details field, or null when the type declares none.
    details: Record<DetailField, Set<string> | null>;
};

// The subject keys a collectible type declares in its `_subjects.yaml`.
type DeclaredSubjects = {
    typeDir: string;
    keys: Set<string>;
};

type SubjectUsage = {
    key: string;
    filePath: string;
    location: string;
};

// A details field whose values a collectible type may declare in its `_type.yaml`.
type DetailField = 'rarity' | 'finish';

const DETAIL_FIELDS: Record<DetailField, string> = { rarity: 'rarities', finish: 'finishes' };

type DetailUsage = {
    field: DetailField;
    value: string;
    filePath: string;
    location: string;
};

type IndexedItemId = {
    id: string;
    filePath: string;
    location: string;
    generation: string;
    series: string;
    item: string;
    group?: string;
    edition?: string;
};

type CollectedReference = {
    id: string;
    filePath: string;
    location: string;
    kind: 'referenceOf' | 'variantOf';
    generation?: string;
    series?: string;
    item?: string;
    group?: string;
    edition?: string;
};

type SeriesSemanticData = {
    itemIds: IndexedItemId[];
    references: CollectedReference[];
    remarks: RemarkUsage[];
    details: DetailUsage[];
    subjects: SubjectUsage[];
};

type ValidationCollection = {
    targets: ValidationTarget[];
    failures: ValidationFailure[];
};

const rootArg = process.argv[2] ?? 'data';
const rootPath = path.resolve(process.cwd(), rootArg);
const skippedDirectoryNames = new Set(['test-source']);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function shouldSkipDirectory(directoryPath: string): boolean {
    return directoryPath.split(path.sep).some(segment => skippedDirectoryNames.has(segment));
}

function hasYamlExtension(fileName: string): boolean {
    return fileName.endsWith('.yaml') || fileName.endsWith('.yml');
}

function getBaseName(fileName: string): string {
    return fileName.replace(/\.(yaml|yml)$/u, '');
}

function findYamlFileName(entries: Dirent<string>[], baseName: string): string | undefined {
    return entries.find(entry => entry.isFile() && (entry.name === `${baseName}.yaml` || entry.name === `${baseName}.yml`))?.name;
}

async function fileExists(filePath: string): Promise<boolean> {
    try {
        await stat(filePath);
        return true;
    } catch {
        return false;
    }
}

async function collectReferencedSeries(directoryPath: string, fileName: string): Promise<Set<string> | null> {
    const source = await readFile(path.join(directoryPath, fileName), 'utf8');
    const document = parseDocument(source, {
        prettyErrors: false,
        strict: true,
        uniqueKeys: true,
    });

    if (document.errors.length > 0) {
        return null;
    }

    const parsed = document.toJS();
    if (!parsed || typeof parsed !== 'object') {
        return new Set();
    }

    const referencedSeries = new Set<string>();
    const generations = (parsed as { generations?: unknown }).generations;
    if (!generations || typeof generations !== 'object') {
        return referencedSeries;
    }

    for (const [generationKey, generation] of Object.entries(generations as Record<string, unknown>)) {
        if (!generation || typeof generation !== 'object') {
            continue;
        }

        const series = (generation as { series?: unknown }).series;
        if (!series) {
            continue;
        }

        if (Array.isArray(series)) {
            for (const seriesKey of series) {
                if (typeof seriesKey === 'string' && seriesKey.length > 0) {
                    referencedSeries.add(`${generationKey}:${seriesKey}`);
                }
            }
            continue;
        }

        if (typeof series !== 'object') {
            continue;
        }

        for (const seriesKey of Object.keys(series as Record<string, unknown>)) {
            referencedSeries.add(`${generationKey}:${seriesKey}`);
        }
    }

    return referencedSeries;
}

async function isRegionDirectory(directoryPath: string): Promise<boolean> {
    return (await fileExists(path.join(directoryPath, '_region.yaml'))) || (await fileExists(path.join(directoryPath, '_region.yml')));
}

async function getRegionDirectoryNames(entries: Dirent<string>[], directoryPath: string): Promise<string[]> {
    const regionNames: string[] = [];

    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
            continue;
        }

        const entryPath = path.join(directoryPath, entry.name);
        if (await isRegionDirectory(entryPath)) {
            regionNames.push(entry.name);
        }
    }

    return regionNames.sort((left, right) => left.localeCompare(right));
}

async function collectRegionValidationTargets(
    directoryPath: string,
    regionPath = directoryPath,
    referencedSeries?: Set<string> | null
): Promise<ValidationTarget[]> {
    if (shouldSkipDirectory(directoryPath)) {
        return [];
    }

    const entries = await readdir(directoryPath, { withFileTypes: true });
    const targets: ValidationTarget[] = [];
    const regionCatalogEntry = entries.find(entry => entry.isFile() && (entry.name === '_region.yaml' || entry.name === '_region.yml'));
    const nextReferencedSeries =
        referencedSeries ?? (regionCatalogEntry ? await collectReferencedSeries(directoryPath, regionCatalogEntry.name) : null);

    for (const entry of entries) {
        if (entry.name.startsWith('.')) {
            continue;
        }

        const entryPath = path.join(directoryPath, entry.name);

        if (entry.isDirectory()) {
            if (entry.name.startsWith('_')) {
                continue;
            }

            const nested = await collectRegionValidationTargets(entryPath, regionPath, nextReferencedSeries);
            targets.push(...nested);
            continue;
        }

        if (!entry.isFile()) {
            continue;
        }

        if (!hasYamlExtension(entry.name)) {
            continue;
        }

        if (entry.name === '_region.yaml' || entry.name === '_region.yml') {
            targets.push({ filePath: entryPath, kind: 'region', schema: RegionSchema, isOrphan: false });
            continue;
        }

        if (entry.name.startsWith('_')) {
            continue;
        }

        const seriesId = getSeriesIdFromFilePath(regionPath, entryPath);
        const isReferenced = seriesId ? (nextReferencedSeries ? nextReferencedSeries.has(seriesId) : true) : true;

        targets.push({
            filePath: entryPath,
            kind: 'series-items',
            schema: isReferenced ? SeriesSchema : undefined,
            isOrphan: !isReferenced,
        });
    }

    return targets;
}

async function collectCollectibleTypeValidation(directoryPath: string): Promise<ValidationCollection> {
    const entries = await readdir(directoryPath, { withFileTypes: true });
    const targets: ValidationTarget[] = [];
    const failures: ValidationFailure[] = [];
    const typeFileName = findYamlFileName(entries, '_type');

    if (!typeFileName) {
        failures.push({
            filePath: path.join(directoryPath, '_type.yaml'),
            message: 'Missing collectible type metadata file.',
        });
    } else {
        targets.push({
            filePath: path.join(directoryPath, typeFileName),
            kind: 'collectible-type',
            schema: CollectibleTypeSchema,
            isOrphan: false,
        });
    }

    const subjectsFileName = findYamlFileName(entries, '_subjects');
    if (subjectsFileName) {
        targets.push({
            filePath: path.join(directoryPath, subjectsFileName),
            kind: 'subjects',
            schema: SubjectsSchema,
            isOrphan: false,
        });
    }

    const regionNames = await getRegionDirectoryNames(entries, directoryPath);
    for (const regionName of regionNames) {
        targets.push(...(await collectRegionValidationTargets(path.join(directoryPath, regionName))));
    }

    return { targets, failures };
}

async function collectValidationTargets(directoryPath: string): Promise<ValidationCollection> {
    if (shouldSkipDirectory(directoryPath)) {
        return { targets: [], failures: [] };
    }

    const entries = await readdir(directoryPath, { withFileTypes: true });
    const regionCatalogEntry = findYamlFileName(entries, '_region');
    if (regionCatalogEntry) {
        return {
            targets: await collectRegionValidationTargets(directoryPath),
            failures: [],
        };
    }

    const regionDirectoryNames = await getRegionDirectoryNames(entries, directoryPath);
    const isCollectibleTypeDirectory = findYamlFileName(entries, '_type') !== undefined || regionDirectoryNames.length > 0;

    if (isCollectibleTypeDirectory) {
        return collectCollectibleTypeValidation(directoryPath);
    }

    const targets: ValidationTarget[] = [];
    const failures: ValidationFailure[] = [];

    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
            continue;
        }

        const nested = await collectValidationTargets(path.join(directoryPath, entry.name));
        targets.push(...nested.targets);
        failures.push(...nested.failures);
    }

    return { targets, failures };
}

function formatZodError(error: ZodError): string[] {
    return error.issues.map(issue => {
        const issuePath = issue.path.length > 0 ? issue.path.join('.') : '<root>';
        return `${issuePath}: ${issue.message}`;
    });
}

function formatYamlError(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }

    return String(error);
}

// Integrations whose item map may also be keyed by one of the item's variants. TopVault reads a
// variant's value from the item's map when the variant has none of its own, so
// `priceCharting: { unlimited: raichu-holo-36, non-holo: raichu-36 }` prices both printings.
const VARIANT_KEYED_INTEGRATIONS = new Set(['priceCharting', 'pokeData']);

function collectInvalidItemIntegrationEditionKeys(parsed: unknown): string[] {
    if (!isRecord(parsed) || !isRecord(parsed.items)) {
        return [];
    }

    const failures: string[] = [];

    for (const [itemKey, itemValue] of Object.entries(parsed.items)) {
        if (!isRecord(itemValue)) {
            continue;
        }

        const editions = itemValue.editions;
        const integrations = itemValue.integrations;
        if (!isRecord(editions) || !isRecord(integrations)) {
            continue;
        }

        const editionKeys = Object.keys(editions);
        const editionKeySet = new Set(editionKeys);
        const variantKeys = isRecord(itemValue.variants) ? Object.keys(itemValue.variants) : [];

        for (const [integrationKey, integrationValue] of Object.entries(integrations)) {
            if (!isRecord(integrationValue)) {
                continue;
            }

            const variantKeyed = VARIANT_KEYED_INTEGRATIONS.has(integrationKey);
            const allowedKeys = variantKeyed ? new Set([...editionKeys, ...variantKeys]) : editionKeySet;
            const invalidKeys = Object.keys(integrationValue).filter(key => !allowedKeys.has(key));
            if (invalidKeys.length === 0) {
                continue;
            }

            const editionsLabel = editionKeys.length > 0 ? editionKeys.join(', ') : '<none>';
            const definedIn = variantKeyed ? 'editions or variants' : 'editions';
            failures.push(
                `items.${itemKey}.integrations.${integrationKey}: contains keys not defined in ${definedIn}: ${invalidKeys.join(', ')} (editions: ${editionsLabel})`
            );
        }
    }

    return failures;
}

// A link that names editions can only name editions its item has.
function collectInvalidItemLinkEditionKeys(parsed: unknown): string[] {
    if (!isRecord(parsed) || !isRecord(parsed.items)) {
        return [];
    }

    const failures: string[] = [];

    for (const [itemKey, itemValue] of Object.entries(parsed.items)) {
        if (!isRecord(itemValue) || !isRecord(itemValue.editions) || !isRecord(itemValue.links)) {
            continue;
        }

        const editionKeys = new Set(Object.keys(itemValue.editions));
        for (const [title, link] of Object.entries(itemValue.links)) {
            if (!isRecord(link)) {
                continue;
            }
            const invalidKeys = Object.keys(link).filter(key => !editionKeys.has(key));
            if (invalidKeys.length > 0) {
                failures.push(
                    `items.${itemKey}.links.${title}: names editions the item does not have: ${invalidKeys.join(', ')} (editions: ${[...editionKeys].join(', ')})`
                );
            }
        }
    }

    return failures;
}

function getOptionalString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function getSeriesKeysFromFilePath(filePath: string): { generation: string; series: string } {
    const seriesKey = getBaseName(path.basename(filePath));

    if (seriesKey.includes(':')) {
        const separatorIndex = seriesKey.indexOf(':');
        return {
            generation: seriesKey.slice(0, separatorIndex),
            series: seriesKey.slice(separatorIndex + 1),
        };
    }

    return {
        generation: path.basename(path.dirname(filePath)),
        series: seriesKey,
    };
}

function getReferenceValue(value: unknown): Omit<CollectedReference, 'filePath' | 'location' | 'kind'> | null {
    if (!isRecord(value)) {
        return null;
    }

    const id = getOptionalString(value, 'id');
    if (!id) {
        return null;
    }

    return {
        id,
        generation: getOptionalString(value, 'generation'),
        series: getOptionalString(value, 'series'),
        item: getOptionalString(value, 'item'),
        group: getOptionalString(value, 'group'),
        edition: getOptionalString(value, 'edition'),
    };
}

function collectItemSemanticData(
    filePath: string,
    itemPath: string,
    itemKey: string,
    itemValue: unknown,
    generation: string,
    series: string,
    itemIds: IndexedItemId[],
    references: CollectedReference[],
    remarks: RemarkUsage[],
    details: DetailUsage[],
    subjects: SubjectUsage[],
    group?: string
): void {
    if (!isRecord(itemValue)) {
        return;
    }

    collectSubjectUsages(filePath, itemPath, itemValue, subjects);

    if (typeof itemValue.remark === 'string') {
        remarks.push({ slug: itemValue.remark, filePath, location: `${itemPath}.remark` });
    }
    collectDetailUsages(filePath, itemPath, itemValue, details);

    if (isRecord(itemValue.variants)) {
        for (const [variantKey, variantValue] of Object.entries(itemValue.variants)) {
            if (isRecord(variantValue) && typeof variantValue.remark === 'string') {
                remarks.push({ slug: variantValue.remark, filePath, location: `${itemPath}.variants.${variantKey}.remark` });
            }
            if (isRecord(variantValue)) {
                collectDetailUsages(filePath, `${itemPath}.variants.${variantKey}`, variantValue, details);
                collectSubjectUsages(filePath, `${itemPath}.variants.${variantKey}`, variantValue, subjects);
            }
        }
    }

    const editions = itemValue.editions;
    if (isRecord(editions)) {
        for (const [editionKey, editionId] of Object.entries(editions)) {
            if (typeof editionId !== 'string' || editionId.length === 0) {
                continue;
            }

            itemIds.push({
                id: editionId,
                filePath,
                location: `${itemPath}.editions.${editionKey}`,
                generation,
                series,
                item: itemKey,
                ...(group ? { group } : {}),
                edition: editionKey,
            });
        }
    }

    const itemId = getOptionalString(itemValue, 'id');
    if (itemId) {
        itemIds.push({
            id: itemId,
            filePath,
            location: `${itemPath}.id`,
            generation,
            series,
            item: itemKey,
            ...(group ? { group } : {}),
        });
    }

    const referenceOf = getReferenceValue(itemValue.referenceOf);
    if (referenceOf) {
        references.push({
            ...referenceOf,
            filePath,
            location: `${itemPath}.referenceOf`,
            kind: 'referenceOf',
        });
    }

    const variantOf = getReferenceValue(itemValue.variantOf);
    if (variantOf) {
        references.push({
            ...variantOf,
            filePath,
            location: `${itemPath}.variantOf`,
            kind: 'variantOf',
        });
    }
}

function collectDetailUsages(filePath: string, valuePath: string, value: Record<string, unknown>, details: DetailUsage[]): void {
    if (!isRecord(value.details)) {
        return;
    }

    for (const field of Object.keys(DETAIL_FIELDS) as DetailField[]) {
        const fieldValue = value.details[field];
        if (fieldValue !== undefined) {
            details.push({ field, value: String(fieldValue), filePath, location: `${valuePath}.details.${field}` });
        }
    }
}

function collectSubjectUsages(filePath: string, valuePath: string, value: Record<string, unknown>, subjects: SubjectUsage[]): void {
    if (!Array.isArray(value.subjects)) {
        return;
    }

    value.subjects.forEach((subject: unknown, index) => {
        const key = typeof subject === 'string' ? subject : isRecord(subject) ? subject.key : undefined;
        if (typeof key === 'string') {
            subjects.push({ key, filePath, location: `${valuePath}.subjects.${index}` });
        }
    });
}

function collectSeriesSemanticData(filePath: string, parsed: unknown): SeriesSemanticData {
    if (!isRecord(parsed)) {
        return { itemIds: [], references: [], remarks: [], details: [], subjects: [] };
    }

    const { generation, series } = getSeriesKeysFromFilePath(filePath);
    const itemIds: IndexedItemId[] = [];
    const references: CollectedReference[] = [];
    const remarks: RemarkUsage[] = [];
    const details: DetailUsage[] = [];
    const subjects: SubjectUsage[] = [];

    if (isRecord(parsed.editions)) {
        for (const [editionKey, edition] of Object.entries(parsed.editions)) {
            if (isRecord(edition) && edition.finish !== undefined) {
                details.push({ field: 'finish', value: String(edition.finish), filePath, location: `editions.${editionKey}.finish` });
            }
        }
    }

    const sections = [
        ['items', parsed.items],
        ['products', parsed.products],
    ] as const;

    for (const [sectionName, sectionValue] of sections) {
        if (!isRecord(sectionValue)) {
            continue;
        }

        for (const [itemKey, itemValue] of Object.entries(sectionValue)) {
            collectItemSemanticData(
                filePath,
                `${sectionName}.${itemKey}`,
                itemKey,
                itemValue,
                generation,
                series,
                itemIds,
                references,
                remarks,
                details,
                subjects
            );
        }
    }

    if (isRecord(parsed.additional)) {
        for (const [groupKey, groupValue] of Object.entries(parsed.additional)) {
            if (!isRecord(groupValue) || !isRecord(groupValue.items)) {
                continue;
            }

            for (const [itemKey, itemValue] of Object.entries(groupValue.items)) {
                collectItemSemanticData(
                    filePath,
                    `additional.${groupKey}.items.${itemKey}`,
                    itemKey,
                    itemValue,
                    generation,
                    series,
                    itemIds,
                    references,
                    remarks,
                    details,
                    subjects,
                    groupKey
                );
            }
        }
    }

    return { itemIds, references, remarks, details, subjects };
}

function formatIndexedItemId(definition: IndexedItemId): string {
    const parts = [`${definition.generation}:${definition.series}`, `item ${definition.item}`];

    if (definition.group) {
        parts.push(`group ${definition.group}`);
    }

    if (definition.edition) {
        parts.push(`edition ${definition.edition}`);
    }

    parts.push(`${path.relative(process.cwd(), definition.filePath)}:${definition.location}`);

    return parts.join(', ');
}

function collectGlobalSeriesSemanticFailures(seriesEntries: SeriesSemanticData[]): ValidationFailure[] {
    const failures: ValidationFailure[] = [];
    const definitionsById = new Map<string, IndexedItemId[]>();

    for (const entry of seriesEntries) {
        for (const itemId of entry.itemIds) {
            const definitions = definitionsById.get(itemId.id) ?? [];
            definitions.push(itemId);
            definitionsById.set(itemId.id, definitions);
        }
    }

    for (const [itemId, definitions] of definitionsById) {
        if (definitions.length <= 1) {
            continue;
        }

        const locations = definitions.map(formatIndexedItemId).join('; ');
        for (const definition of definitions) {
            failures.push({
                filePath: definition.filePath,
                message: `${definition.location}: item id '${itemId}' is defined multiple times: ${locations}`,
            });
        }
    }

    for (const entry of seriesEntries) {
        for (const reference of entry.references) {
            const definitions = definitionsById.get(reference.id);

            if (!definitions || definitions.length === 0) {
                failures.push({
                    filePath: reference.filePath,
                    message: `${reference.location}: ${reference.kind} references unknown item id '${reference.id}'.`,
                });
                continue;
            }

            if (definitions.length > 1) {
                failures.push({
                    filePath: reference.filePath,
                    message: `${reference.location}: ${reference.kind} references ambiguous item id '${reference.id}': ${definitions
                        .map(formatIndexedItemId)
                        .join('; ')}`,
                });
                continue;
            }

            const [definition] = definitions;
            const mismatches = [
                reference.generation && reference.generation !== definition.generation
                    ? `generation expected '${definition.generation}' but found '${reference.generation}'`
                    : null,
                reference.series && reference.series !== definition.series
                    ? `series expected '${definition.series}' but found '${reference.series}'`
                    : null,
                reference.item && reference.item !== definition.item
                    ? `item expected '${definition.item}' but found '${reference.item}'`
                    : null,
                reference.group && reference.group !== definition.group
                    ? `group expected '${definition.group ?? '<none>'}' but found '${reference.group}'`
                    : null,
                reference.edition && reference.edition !== definition.edition
                    ? `edition expected '${definition.edition ?? '<none>'}' but found '${reference.edition}'`
                    : null,
            ].filter((value): value is string => value !== null);

            if (mismatches.length === 0) {
                continue;
            }

            failures.push({
                filePath: reference.filePath,
                message: `${reference.location}: ${reference.kind} metadata does not match item id '${reference.id}' (${formatIndexedItemId(definition)}): ${mismatches.join(', ')}`,
            });
        }
    }

    return failures;
}

function collectDeclaredRemarks(filePath: string, parsed: unknown): DeclaredRemarks {
    const typeDir = path.dirname(filePath);
    const remarks = isRecord(parsed) && isRecord(parsed.remarks) ? Object.keys(parsed.remarks) : [];
    const declaredNames = (key: string): Set<string> | null => {
        const declared = isRecord(parsed) ? parsed[key] : undefined;
        if (!isRecord(declared)) {
            return null;
        }
        return new Set(Object.values(declared).flatMap(value => (isRecord(value) && typeof value.name === 'string' ? [value.name] : [])));
    };
    return {
        typeDir,
        slugs: new Set(remarks),
        details: { rarity: declaredNames(DETAIL_FIELDS.rarity), finish: declaredNames(DETAIL_FIELDS.finish) },
    };
}

// Asserts that every `details.rarity` and `details.finish` names a value declared in the owning
// collectible type's `_type.yaml` `rarities` or `finishes` map. A type that declares no such map
// is not checked for that field.
function collectUndeclaredDetailFailures(declaredRemarks: DeclaredRemarks[], usages: DetailUsage[]): ValidationFailure[] {
    const typeDirsByLength = [...declaredRemarks].sort((left, right) => right.typeDir.length - left.typeDir.length);
    const failures: ValidationFailure[] = [];

    for (const usage of usages) {
        const owner = typeDirsByLength.find(declared => usage.filePath.startsWith(declared.typeDir + path.sep));
        const declared = owner?.details[usage.field];
        if (!owner || !declared || declared.has(usage.value)) {
            continue;
        }

        const typeLabel = path.relative(process.cwd(), owner.typeDir) || owner.typeDir;
        failures.push({
            filePath: usage.filePath,
            message: `${usage.location}: ${usage.field} '${usage.value}' is not declared in ${typeLabel}/_type.yaml ${DETAIL_FIELDS[usage.field]}.`,
        });
    }

    return failures;
}

// Asserts that every remark used by an item or variant is declared in the owning
// collectible type's `_type.yaml` remarks map. A usage is matched to the longest
// declared type directory that contains it. When no declared type is an ancestor
// (for example when validating a partial subtree without its _type.yaml), the usage
// is skipped rather than failed.
function collectUndefinedRemarkFailures(declaredRemarks: DeclaredRemarks[], usages: RemarkUsage[]): ValidationFailure[] {
    const typeDirsByLength = [...declaredRemarks].sort((left, right) => right.typeDir.length - left.typeDir.length);
    const failures: ValidationFailure[] = [];

    for (const usage of usages) {
        const owner = typeDirsByLength.find(declared => usage.filePath.startsWith(declared.typeDir + path.sep));
        if (!owner) {
            continue;
        }

        if (!owner.slugs.has(usage.slug)) {
            const typeLabel = path.relative(process.cwd(), owner.typeDir) || owner.typeDir;
            failures.push({
                filePath: usage.filePath,
                message: `${usage.location}: remark '${usage.slug}' is not declared in ${typeLabel}/_type.yaml remarks.`,
            });
        }
    }

    return failures;
}

// A name or alias names one subject only, ignoring case, or tools could not tell which it means.
function collectSharedSubjectNames(parsed: unknown): string[] {
    if (!isRecord(parsed)) {
        return [];
    }

    const owners = new Map<string, string[]>();
    for (const [key, subject] of Object.entries(parsed)) {
        if (!isRecord(subject)) {
            continue;
        }
        const names = [subject.name, ...(Array.isArray(subject.aliases) ? subject.aliases : [])];
        for (const name of names) {
            if (typeof name === 'string') {
                const normalized = name.toLowerCase();
                owners.set(normalized, [...(owners.get(normalized) ?? []), key]);
            }
        }
    }

    return [...owners]
        .filter(([, keys]) => keys.length > 1)
        .map(([name, keys]) => `'${name}' names more than one subject: ${keys.join(', ')}.`);
}

// Asserts that every subject an item or variant lists is declared in the owning collectible type's
// `_subjects.yaml`. A usage is matched to the longest validated type directory that contains it, and
// skipped when there is none (a partial subtree validated without its `_type.yaml`).
function collectUndeclaredSubjectFailures(
    declaredRemarks: DeclaredRemarks[],
    declaredSubjects: DeclaredSubjects[],
    usages: SubjectUsage[]
): ValidationFailure[] {
    const typeDirsByLength = declaredRemarks.map(declared => declared.typeDir).sort((left, right) => right.length - left.length);
    const subjectsByTypeDir = new Map(declaredSubjects.map(declared => [declared.typeDir, declared.keys]));
    const failures: ValidationFailure[] = [];

    for (const usage of usages) {
        const typeDir = typeDirsByLength.find(dir => usage.filePath.startsWith(dir + path.sep));
        if (!typeDir) {
            continue;
        }

        const keys = subjectsByTypeDir.get(typeDir);
        if (!keys?.has(usage.key)) {
            const typeLabel = path.relative(process.cwd(), typeDir) || typeDir;
            failures.push({
                filePath: usage.filePath,
                message: keys
                    ? `${usage.location}: subject '${usage.key}' is not declared in ${typeLabel}/_subjects.yaml.`
                    : `${usage.location}: subject '${usage.key}' is used, but ${typeLabel} has no _subjects.yaml.`,
            });
        }
    }

    return failures;
}

async function collectCollectibleTypeRegionIssues(filePath: string, parsed: unknown): Promise<string[]> {
    if (!isRecord(parsed) || !Array.isArray(parsed.regions)) {
        return [];
    }

    const entries = await readdir(path.dirname(filePath), { withFileTypes: true });
    const actualRegionNames = await getRegionDirectoryNames(entries, path.dirname(filePath));
    const declaredRegionNames = parsed.regions
        .filter((regionName): regionName is string => typeof regionName === 'string')
        .sort((left, right) => left.localeCompare(right));
    const failures: string[] = [];
    const missingRegionNames = actualRegionNames.filter(regionName => !declaredRegionNames.includes(regionName));
    const unknownRegionNames = declaredRegionNames.filter(regionName => !actualRegionNames.includes(regionName));

    if (missingRegionNames.length > 0) {
        failures.push(`regions: missing entries for directories: ${missingRegionNames.join(', ')}`);
    }

    if (unknownRegionNames.length > 0) {
        failures.push(`regions: contains entries with no matching directory: ${unknownRegionNames.join(', ')}`);
    }

    if (typeof parsed.globalRegion === 'string' && !declaredRegionNames.includes(parsed.globalRegion)) {
        failures.push(`globalRegion: '${parsed.globalRegion}' is not one of the regions`);
    }

    return failures;
}

async function validateFile(target: ValidationTarget, source: string): Promise<ValidationResult> {
    const document = parseDocument(source, {
        prettyErrors: false,
        strict: true,
        uniqueKeys: true,
    });

    if (document.errors.length > 0) {
        const messages = document.errors.map(error => ({
            filePath: target.filePath,
            message: formatYamlError(error),
        }));

        if (target.isOrphan) {
            return {
                failures: [],
                warnings: [
                    {
                        filePath: target.filePath,
                        message: 'Orphaned YAML file is not referenced by _region.yaml.',
                    },
                    ...messages,
                ],
            };
        }

        return { failures: messages, warnings: [] };
    }

    if (target.isOrphan || !target.schema) {
        return {
            failures: [],
            warnings: [
                {
                    filePath: target.filePath,
                    message: 'Orphaned YAML file is not referenced by _region.yaml; skipping schema validation.',
                },
            ],
        };
    }

    const parsed = document.toJS();
    const result = target.schema.safeParse(parsed);
    const seriesSemanticData = target.kind === 'series-items' ? collectSeriesSemanticData(target.filePath, parsed) : undefined;
    const declaredRemarks = target.kind === 'collectible-type' ? collectDeclaredRemarks(target.filePath, parsed) : undefined;
    const declaredSubjects =
        target.kind === 'subjects' && isRecord(parsed) ? { typeDir: path.dirname(target.filePath), keys: new Set(Object.keys(parsed)) } : undefined;

    if (result.success) {
        const semanticFailures = [
            ...(target.kind === 'collectible-type' ? await collectCollectibleTypeRegionIssues(target.filePath, parsed) : []),
            ...(target.kind === 'series-items' ? collectInvalidItemIntegrationEditionKeys(parsed) : []),
            ...(target.kind === 'series-items' ? collectInvalidItemLinkEditionKeys(parsed) : []),
            ...(target.kind === 'subjects' ? collectSharedSubjectNames(parsed) : []),
        ].map(message => ({
            filePath: target.filePath,
            message,
        }));

        const extras = {
            ...(seriesSemanticData ? { seriesSemanticData } : {}),
            ...(declaredRemarks ? { declaredRemarks } : {}),
            ...(declaredSubjects ? { declaredSubjects } : {}),
        };

        return { failures: semanticFailures, warnings: [], ...extras };
    }

    return {
        failures: formatZodError(result.error).map(message => ({
            filePath: target.filePath,
            message,
        })),
        warnings: [],
    };
}

// A file's result in the cache, without the file path every part of it shares and with item IDs as
// tuples, since a full checkout has over half a million of them. `target` is how the file was
// validated; a file that becomes an orphan, or stops being one, is validated again.
type CachedValidation = {
    target: string;
    failures: string[];
    warnings: string[];
    semantic?: {
        // [id, section, item, edition, group], with '' where there is none.
        ids: [string, 'items' | 'products' | 'additional', string, string, string][];
        references: Omit<CollectedReference, 'filePath'>[];
        remarks: [string, string][];
        details: [DetailField, string, string][];
        subjects: [string, string][];
    };
};

const cache = new CheckCache<CachedValidation>('validate-data');

function targetLabel(target: ValidationTarget): string {
    return `${target.kind}:${target.isOrphan ? 'orphan' : 'listed'}`;
}

function sectionOf(location: string): 'items' | 'products' | 'additional' {
    return location.startsWith('products.') ? 'products' : location.startsWith('additional.') ? 'additional' : 'items';
}

function toCached(target: ValidationTarget, result: ValidationResult): CachedValidation {
    const semantic = result.seriesSemanticData;
    return {
        target: targetLabel(target),
        failures: result.failures.map(failure => failure.message),
        warnings: result.warnings.map(warning => warning.message),
        ...(semantic
            ? {
                  semantic: {
                      ids: semantic.itemIds.map(
                          ({ id, location, item, edition, group }) =>
                              [id, sectionOf(location), item, edition ?? '', group ?? ''] as [
                                  string,
                                  'items' | 'products' | 'additional',
                                  string,
                                  string,
                                  string,
                              ]
                      ),
                      references: semantic.references.map(({ filePath: _filePath, ...reference }) => reference),
                      remarks: semantic.remarks.map(({ slug, location }) => [slug, location]),
                      details: semantic.details.map(({ field, value, location }) => [field, value, location]),
                      subjects: semantic.subjects.map(({ key, location }) => [key, location]),
                  },
              }
            : {}),
    };
}

function fromCached(target: ValidationTarget, cached: CachedValidation): ValidationResult {
    const { filePath } = target;
    const result: ValidationResult = {
        failures: cached.failures.map(message => ({ filePath, message })),
        warnings: cached.warnings.map(message => ({ filePath, message })),
    };

    if (cached.semantic) {
        const { generation, series } = getSeriesKeysFromFilePath(filePath);
        result.seriesSemanticData = {
            itemIds: cached.semantic.ids.map(([id, section, item, edition, group]) => {
                const itemPath = section === 'additional' ? `additional.${group}.items.${item}` : `${section}.${item}`;
                return {
                    id,
                    filePath,
                    location: edition ? `${itemPath}.editions.${edition}` : `${itemPath}.id`,
                    generation,
                    series,
                    item,
                    ...(group ? { group } : {}),
                    ...(edition ? { edition } : {}),
                };
            }),
            references: cached.semantic.references.map(reference => ({ ...reference, filePath })),
            remarks: cached.semantic.remarks.map(([slug, location]) => ({ slug, filePath, location })),
            details: cached.semantic.details.map(([field, value, location]) => ({ field, value, filePath, location })),
            subjects: cached.semantic.subjects.map(([key, location]) => ({ key, filePath, location })),
        };
    }

    return result;
}

// A collectible type's `_type.yaml` is checked against the region directories beside it, so it is
// always validated afresh, as is its `_subjects.yaml`, whose keys the series files are checked
// against; there are only a few of each.
async function validateFileWithCache(target: ValidationTarget): Promise<ValidationResult> {
    const source = await readFile(target.filePath, 'utf8');
    if (target.kind === 'collectible-type' || target.kind === 'subjects') {
        return validateFile(target, source);
    }

    const cached = cache.get(target.filePath, source);
    if (cached && cached.target === targetLabel(target)) {
        return fromCached(target, cached);
    }

    const result = await validateFile(target, source);
    cache.set(target.filePath, source, toCached(target, result));
    return result;
}

function printGroupedMessages(
    issues: Array<ValidationFailure | ValidationWarning>,
    write: (message?: string) => void
): void {
    const groupedIssues = new Map<string, string[]>();

    for (const issue of issues) {
        const relativePath = path.relative(process.cwd(), issue.filePath);
        const messages = groupedIssues.get(relativePath) ?? [];
        messages.push(issue.message);
        groupedIssues.set(relativePath, messages);
    }

    for (const [filePath, messages] of groupedIssues) {
        write(filePath);

        for (const message of messages) {
            write(`  - ${message}`);
        }
    }
}

async function main(): Promise<void> {
    const collection = await collectValidationTargets(rootPath);
    const targets = collection.targets;
    const failures: ValidationFailure[] = [...collection.failures];
    const warnings: ValidationWarning[] = [];
    const seriesEntries: SeriesSemanticData[] = [];
    const declaredRemarks: DeclaredRemarks[] = [];
    const declaredSubjects: DeclaredSubjects[] = [];

    for (const target of targets) {
        const result = await validateFileWithCache(target);
        failures.push(...result.failures);
        warnings.push(...result.warnings);

        if (result.seriesSemanticData) {
            seriesEntries.push(result.seriesSemanticData);
        }

        if (result.declaredRemarks) {
            declaredRemarks.push(result.declaredRemarks);
        }

        if (result.declaredSubjects) {
            declaredSubjects.push(result.declaredSubjects);
        }
    }

    cache.save();

    failures.push(...collectGlobalSeriesSemanticFailures(seriesEntries));
    failures.push(...collectUndefinedRemarkFailures(declaredRemarks, seriesEntries.flatMap(entry => entry.remarks)));
    failures.push(...collectUndeclaredDetailFailures(declaredRemarks, seriesEntries.flatMap(entry => entry.details)));
    failures.push(...collectUndeclaredSubjectFailures(declaredRemarks, declaredSubjects, seriesEntries.flatMap(entry => entry.subjects)));

    if (warnings.length > 0) {
        printGroupedMessages(warnings, message => console.warn(message));
    }

    if (failures.length === 0) {
        const warningSuffix = warnings.length > 0 ? ` with ${warnings.length} warnings` : '';
        console.log(
            `Validated ${targets.length} YAML files in ${path.relative(process.cwd(), rootPath) || '.'}${warningSuffix} (${cache.describe()}).`
        );
        return;
    }

    printGroupedMessages(failures, message => console.error(message));

    console.error(`Validation failed for ${new Set(failures.map(failure => failure.filePath)).size} files (${failures.length} issues).`);
    process.exitCode = 1;
}

await main();