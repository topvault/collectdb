import { z } from 'zod';

// RarityScore is a collectdb-specific rating system intended to be agnostic of collectible type rarities.
// This rarity scoring factors in both the known/assumed population as well as market price.
type RarityScore =
    | 0 // No score so the modifier is 0.
    | 1 // Rated a common, price < 10c
    | 2 // Rated uncommon, price < $1
    | 3 // Rated rare, price < $10
    | 4 // Rated rare, price < $100
    | 5 // Rated rare, price < $250
    | 6 // Rated rare, price < $1000
    | 7 // Usually extremely rare variant, price < $10,000, usually < 10,000 total population
    | 8 // Test, employee-only, variant, price < $100,000, usually < 1000 total population
    | 9 // price $100-250k, usually < 100 population
    | 10 // prices > 250k, or priceless, usually less than 10 population
    | 11; // prices > 1M, or priceless, usually one of a kind

// An authenticator match is a common string on authenticator labels that indicates the series.
type AuthenticatorMatchSet = string[] | string[][];
type ItemAuthenticators = Record<string, AuthenticatorMatchSet>;

// Search terms: words collectors use for a printing that its name does not carry, such as
// "shadowless" or a set code. A search matches each term the way it matches the name beside it.
// Search does not read descriptions, so a word that should find the item belongs here.
const TermsSchema = z
    .array(z.string().trim().min(1))
    .min(1)
    .refine(terms => new Set(terms.map(term => term.toLowerCase())).size === terms.length, {
        message: 'terms must not repeat',
    });

// Subjects: the creatures, people, characters or things an item depicts, such as the Pokémon on a
// card or the player on a sports card. A collectible type declares its subjects in `_subjects.yaml`
// beside its `_type.yaml`, keyed by a stable slug that never changes when a name does. An item
// lists the keys of the subjects it depicts. A bare key is a featured subject; `role: cameo` marks
// one that appears without being the focus, such as a Pokémon in another card's background. The
// data validator asserts every key an item uses is declared.
const SubjectKeySchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, 'a subject key is a lowercase slug');

export const SubjectSchema = z
    .object({
        // The subject's name in English, the language every region's item names are written in.
        name: z.string().min(1),
        // Other names a source gives the subject, such as a form ("Golden Frieza" for Frieza) or a
        // spelling ("Android14"). Tools that fill subjects read them as this subject. They are not
        // shown. A name or alias belongs to one subject only.
        aliases: z.array(z.string().min(1)).min(1).optional(),
        // Facts about the subject that only its collectible type has, the way an item's `details`
        // are, such as a Pokémon's `number`. Each type decides its own fields.
        details: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();

// A _subjects.yaml file: each subject key mapped to its subject.
export const SubjectsSchema = z.record(SubjectKeySchema, SubjectSchema);

const ItemSubjectSchema = z.union([
    SubjectKeySchema,
    z.object({ key: SubjectKeySchema, role: z.enum(['featured', 'cameo']) }).strict(),
]);

const ItemSubjectsSchema = z
    .array(ItemSubjectSchema)
    .min(1)
    .refine(subjects => new Set(subjects.map(subject => (typeof subject === 'string' ? subject : subject.key))).size === subjects.length, {
        message: 'subjects must not repeat',
    });

// A Series Edition is a well-known variation of the collectible for a known "edition".
// Editions tend to occur in sequence, and the default edition placeholder is "unlimited", or "Normal".
const SeriesEditionSchema = z.object({
    name: z.string(),
    releaseDate: z.union([z.string(), z.date()]).optional(),
    description: z.string().optional(),
    terms: TermsSchema.optional(),
    links: z.record(z.string(), z.string()).optional(),
    // The finish of every printing in this edition, such as Foil or Reverse Holo, by a name the
    // collectible type declares in `finishes`. It takes the place of the item's own finish.
    finish: z.string().optional(),
});

// Single or per-edition refers to labeling an entire item or labeling each edition individually.
const SingleOrPerEdition = z.union([z.string(), z.record(z.string(), z.string())]);
const RarityScoreSchema = z.number().min(0).max(11);

// A Generation is a group of series within a collectible type.
// The series "keys" must be listed explicitly.
// These keys map to file names that will be read in the form "<generation-key>:<series-key>.yaml".
export const GenerationSchema = z
    .object({
        name: z.string(),
        description: z.string().optional(),
        links: z.record(z.string(), z.string()).optional(),
        series: z.array(z.string()).optional(),
    })
    .strict();

// A region or language within a collectible type is made up of one or more generations.
// For collectible types that have no explicit generation then "base" may be used.
export const RegionSchema = z.object({
    name: z.string().min(3),
    description: z.string().optional(),
    links: z.record(z.string(), z.string()).optional(),
    generations: z.record(z.string(), GenerationSchema).optional(),
});

export const RemarkSchema = z
    .object({
        name: z.string().min(3),
        editions: z.array(z.string()).optional(),
        description: z.string().optional(),
    })
    .strict();

// A printed rarity or finish a collectible type recognizes. Items and variants write its `name`
// in `details.rarity` or `details.finish`; the slug it is keyed by names its asset files.
export const DetailValueSchema = z
    .object({
        name: z.string().min(1),
        description: z.string().optional(),
    })
    .strict();

// How a printed rarity is drawn for one kind of card. The first entry of a rarity's `symbols` that
// matches a card is used: `region` names the region it applies to, `since` the earliest series
// release date (YYYY-MM-DD), and `generations` the generation keys, where a trailing `*` matches
// any key with that prefix (`dbs-*`). An entry with none of these matches every card.
//
// What it draws is an `image` (a mark at assets/<type>/_rarities/<image>.webp in collectdb-assets),
// a `code` (the letters printed on the card, shown as text, or beside the image), or a `color` (a
// tint for the series symbol, which is how Magic marks rarity).
export const RaritySymbolSchema = z
    .object({
        region: z.string().optional(),
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
        generations: z.array(z.string()).optional(),
        image: z.string().optional(),
        code: z.string().optional(),
        color: z.string().regex(/^#[0-9a-f]{6}$/iu).optional(),
    })
    .strict()
    .refine(symbol => symbol.image !== undefined || symbol.code !== undefined || symbol.color !== undefined, {
        message: 'A rarity symbol needs an image, a code or a color.',
    });

export const RarityValueSchema = DetailValueSchema.extend({
    symbols: z.array(RaritySymbolSchema).optional(),
}).strict();

// A collectible type is the top-level category for collectibles.
// It is made up of one or more regions (or languages) and they must be explicitly listed.
// Each region maps to a directory containing a valid RegionSchema defined in _region.yaml.
export const CollectibleTypeSchema = z
    .object({
        name: z.string().min(3),
        support: z.enum(['full', 'in-progress', 'none']),
        releaseDate: z.union([z.string(), z.date()]).optional(),
        description: z.string().optional(),
        regions: z.array(z.string()).min(1),

        // The one region of `regions`, if any, that is global. A global region holds the items that
        // belong to no one region, such as a set printed with one card per language. It cuts across
        // the others: an application reads it alongside whatever regions are chosen, never offers
        // it as a choice, and counts its items apart from regional totals. The type names it, so
        // there can be at most one.
        globalRegion: z.string().optional(),

        // The remarks this collectible type recognizes: each remark slug mapped to a
        // friendly name and description. The data validator asserts every remark used
        // by an item or variant in this type is declared here. See RemarkSchema below.
        remarks: z.record(z.string(), RemarkSchema).optional(),

        // The printed rarities (the rarity mark the publisher prints on a card) and the finishes
        // this collectible type recognizes. When a type declares them, the data validator asserts
        // every `details.rarity` and `details.finish` of an item or variant names one. A card with
        // no `details.finish` is non-holo (or nonfoil).
        rarities: z.record(z.string(), RarityValueSchema).optional(),
        finishes: z.record(z.string(), DetailValueSchema).optional(),
    })
    .strict();

const VariantDescriptor = z.object({
    name: z.string(),
    description: z.string().optional(),
    terms: TermsSchema.optional(),
    links: z.record(z.string(), z.string()).optional(),
    edition: z.string().optional(), // If the variant is limited to a specific edition.
});

// The names of an item's images, each a webp file in its asset folder ("front" is always checked).
// Names starting with "guide" belong to variant identification guides, listed by the folder's
// guide.yaml (GuideFileSchema), and never show among a card's photos.
const PhotosSchema = z.array(
    z.string().refine(name => !name.startsWith('guide'), { message: 'photo names starting with "guide" are for variant guides' })
);

// A variant's guide.yaml in collectdb-assets, beside its photos: the guide images in that folder
// and where each was cut. See topvault's docs/VARIANT_ID_GUIDE_PLAN.md. Unknown keys pass, so a
// reader built before a key was added still reads the file.
export const GuideNameSchema = z.string().regex(/^guide(-[a-z0-9]+)*$/u);

export const GuideSchema = z
    .object({
        // Where the window was cut: its centre x and y and its width, as fractions of the card's
        // width (x and the width) and height (y).
        crop: z.tuple([z.number(), z.number(), z.number()]),
        // Which photos it was cut from: census, teddy or catalog.
        source: z.string().optional(),
        // A short caption, for guides after the first. The first one's text is the variant's description.
        label: z.string().optional(),
    })
    .passthrough();

export const GuideFileSchema = z
    .object({
        // By image name, in the order they show; `guide` is required and shows first.
        guides: z
            .record(GuideNameSchema, GuideSchema)
            .refine(guides => 'guide' in guides, { message: 'guide.yaml must list a guide named "guide"' }),
        made: z.union([z.string(), z.date()]).optional(),
    })
    .passthrough();

const ScalarIntegrationsSchema = z
    .object({
        // General multi-collection-type databases.
        priceCharting: z.union([z.string(), z.number()]).optional(),
        tcgPlayer: z.string().optional(),
        pokeData: z.string().optional(),
        // Pokemon-card specific databases.
        tcgCollector: z.string().optional(),
        pokumon: z.string().optional(), // A card slug on pokumon.com, e.g. finalist-tropical-wind-026-nintendo-black-star-english-promo.
        // The official Korean card database, pokemoncard.co.kr: a card's ID (BS2014003001) on an item,
        // the product name as the site writes it (XY 확장팩 제3탄 「라이징피스트」) on a series.
        pokemonKorea: z.string().optional(),
        // The official Asian card database, asia.pokemon-card.com: a card's ID on the site of the
        // region's language (14661) on an item or variant, the set code (M2a) on a series.
        pokemonAsia: z.string().optional(),
        // MtG-card specific databases.
        scryfall: z.string().optional(),
        // Hot Wheels specific databases.
        hwcn: z.string().optional(),
        hdbid: z.string().optional(),
    })
    .strict();

const SingleOrPerEditionIntegrationsSchema = z
    .object({
        priceCharting: SingleOrPerEdition.optional(),
        tcgCollector: SingleOrPerEdition.optional(),
        pokumon: SingleOrPerEdition.optional(),
        pokemonKorea: SingleOrPerEdition.optional(),
        pokemonAsia: SingleOrPerEdition.optional(),
        tcgPlayer: SingleOrPerEdition.optional(),
        scryfall: SingleOrPerEdition.optional(),
        pokeData: SingleOrPerEdition.optional(),
        hwcn: SingleOrPerEdition.optional(),
        hdbid: SingleOrPerEdition.optional(),
    })
    .strict();

const VariantSchema = VariantDescriptor.extend({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    index: z.union([z.string(), z.number()]).optional(),
    links: z.record(z.string(), z.string()).optional(),
    remark: z.string().optional(), // A remark 'slug' defined by the collectible type.
    // The subjects this variant depicts, in place of its item's. Most variants inherit them.
    subjects: ItemSubjectsSchema.optional(),
    // Edge case to consider, an edition should not be named "products" or "additional".
    // For "short hand" an edition can be a name of the editionId to name.
    authenticators: z
        .unknown()
        .transform(val => val as ItemAuthenticators)
        .optional(), // ItemAuthenticatorsType
    photos: PhotosSchema.optional(),
    integrations: ScalarIntegrationsSchema.optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    // This overrides the rarity score for the variant.
    // It is a common case that the base item has a static rarity and the variant is much rarer.
    // The rarity of the variant does not have a different static indicator, but we directly set the score.
    rarityScore: RarityScoreSchema.transform(val => val as RarityScore).optional(),
}).strict();

// A Reference Of is a mapping to another item.
// There is a short-hand version only requiring an item key and ID when referencing another item in the same series.
// If the item is in another series then the correct metadata must be repeated in the reference of for that ID.
const ReferenceOfSchema = z
    .object({
        id: z.string(),
        item: z.string(),
        edition: z.string().optional(), // Must be filled if not using a group.
        variant: z.string().optional(),
        group: z.string().optional(),
        // If the item belongs to another series.
        generation: z.string().optional(),
        series: z.string().optional(),
    })
    .strict();

const ReferenceItemSchema = z
    .object({
        // A "referenceOf" item is not entered into the database.
        // It is applied to a series for reference, to facilitate browsing the series.
        referenceOf: ReferenceOfSchema,
        edition: z.string().optional(),
    })
    .strict();

// A link is a URL, or the URL for each of the editions it applies to, by edition key. A link that
// names editions shows only on the items of those editions, so it can sit on an item that has
// several editions and still apply to one.
const ItemLinksSchema = z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())]));

const DiscreteItemSchema = z
    .object({
        name: z.string(),
        // An edition-key (set in the series) mapped to an item id.
        // Before snag runs, an edition may temporarily use an empty string placeholder.
        editions: z.record(z.string(), z.string()),
        description: z.string().optional(),
        terms: TermsSchema.optional(),
        index: z.union([z.string(), z.number()]).optional(),
        links: ItemLinksSchema.optional(),
        releaseDate: z.union([z.string(), z.date()]).optional(), // Usually applied to products.
        authenticators: z
            .unknown()
            .transform(val => val as ItemAuthenticators)
            .optional(), // ItemAuthenticators type
        photos: PhotosSchema.optional(),
        // Allow integrations to be set per-edition.
        integrations: SingleOrPerEditionIntegrationsSchema.optional(),
        // If not provided then the details:rarity static value is used.
        // If there is no rarity found then a default low value is used.
        rarityScore: RarityScoreSchema.transform(val => val as RarityScore).optional(),
        variant: VariantDescriptor.optional(), // If this item should have a variant-label.
        remark: z.string().optional(), // A remark 'slug' defined by the collectible type.
        subjects: ItemSubjectsSchema.optional(), // The subjects this item depicts, by key.
        variantOf: ReferenceOfSchema.optional(), // If this item is a variant of another item.
        variants: z.record(z.string(), VariantSchema).optional(), // Define additional variants.
        details: z.record(z.string(), z.unknown()).optional(),
        banned: z.boolean().optional(),
    })
    .strict();

// The item schema is a union of either a reference or discrete item.
// This allows for type enforcement that a reference item can only contain referenceOf.
const ItemSchema = DiscreteItemSchema.or(ReferenceItemSchema);

const AdditionalItemSchema = DiscreteItemSchema.omit({ editions: true, integrations: true })
    .extend({
        id: z.string(),
        // This is the item ID for the base item.
        // If this is defined then the base item's key data will be used as details/defaults.
        variantOf: z.string().or(ReferenceOfSchema).optional(),
        // Since there are no editions, expect only a value-integration for the item, not per-edition.
        integrations: ScalarIntegrationsSchema.optional(),
    })
    .strict();

const ItemKey = z.string();

const ItemMapSchema = z.record(ItemKey, ItemSchema);
const AdditionalItemMapSchema = z.record(ItemKey, ReferenceItemSchema.or(AdditionalItemSchema));

// The total printed on the cards of a series or group, the M in "N/M". A number when the cards print a
// plain one ("123"), or the text as printed when it carries a prefix ("GG70"). Cards numbered above the
// total are secrets, and some cards have no number at all.
export const PrintedTotalSchema = z.union([z.number().int().positive(), z.string().regex(/^[A-Za-z]*[1-9]\d*$/)]);

// Additional categories of items, to organize them into edition-like groups within a series.
// This can be used for test sets, pre-release sets, etc.
// Promos can be included here, but if there is a single promo then it can be included in the items list.
const AdditionalGroupSchema = z
    .object({
        name: z.string(),
        // The description is returned with the group, and shown when an item is in the group.
        description: z.string().optional(),
        // Search terms for every item in the group.
        terms: TermsSchema.optional(),
        links: z.record(z.string(), z.string()).optional(),
        releaseDate: z.union([z.string(), z.date()]).optional(),
        printedTotal: PrintedTotalSchema.optional(),
        integrations: ScalarIntegrationsSchema.optional(),
        rarityScore: RarityScoreSchema.transform(val => val as RarityScore).optional(),
        items: AdditionalItemMapSchema,
    })
    .strict();

export const SeriesSchema = z
    .object({
        name: z.string(),
        editions: z.record(z.string(), z.union([SeriesEditionSchema, z.string()])).optional(),
        integrations: SingleOrPerEditionIntegrationsSchema.or(z.null()).optional(),
        authenticators: z.unknown().optional(), // SeriesAuthenticators type.
        releaseDate: z.union([z.string(), z.date()]),
        printedTotal: PrintedTotalSchema.optional(),
        region: z.string().optional(),
        description: z.string().optional(),
        // Search terms for every item in the series.
        terms: TermsSchema.optional(),
        links: z.record(z.string(), z.string()).optional(),

        // A series may add specific remarks.
        remarks: z.record(z.string(), RemarkSchema).optional(),

        items: ItemMapSchema,
        products: ItemMapSchema.optional(),
        additional: z.record(z.string(), AdditionalGroupSchema).optional(),
    })
    .strict();

// The _region.yaml file.
export type RegionDescriptor = z.infer<typeof RegionSchema>;
// Each <generation>:<series>.yaml file.
export type SeriesDescriptor = z.infer<typeof SeriesSchema>;
// A _type.yaml file for a collectible type.
export type CollectibleType = z.infer<typeof CollectibleTypeSchema>;


export type Generation = z.infer<typeof GenerationSchema>;
export type Variant = z.infer<typeof VariantSchema>;
export type ItemLinks = z.infer<typeof ItemLinksSchema>;
export type DiscreteItem = z.infer<typeof DiscreteItemSchema>;
export type ReferenceItem = z.infer<typeof ReferenceItemSchema>;
export type AdditionalItem = z.infer<typeof AdditionalItemSchema>;
export type AdditionalGroup = z.infer<typeof AdditionalGroupSchema>;
export type ReferenceOf = z.infer<typeof ReferenceOfSchema>;
export type SingleOrPerEdition = z.infer<typeof SingleOrPerEdition>;
export type Subject = z.infer<typeof SubjectSchema>;
// A _subjects.yaml file for a collectible type.
export type Subjects = z.infer<typeof SubjectsSchema>;
export type GuideFile = z.infer<typeof GuideFileSchema>;
export type Guide = z.infer<typeof GuideSchema>;
export type ItemSubject = z.infer<typeof ItemSubjectSchema>;
