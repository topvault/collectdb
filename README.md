<p align="center">
  <img src="assets/collectdb-logo.svg" alt="collectdb logo" width="160" />
</p>

<h1 align="center">collectdb</h1>

<p align="center">
    An open source, schema-first database for popular collectible types.
</p>

<p align="center">
    <a href="LICENSE">
        <img src="https://img.shields.io/badge/license-ODbL-blue.svg" alt="License: ODbL" />
    </a>
</p>

collectdb is a catalog for collectibles such as trading cards and sports cards, where series structure, editions, packaging, and variations matter.

Instead of a flat card list, collectdb models how collectibles are published and collected:

- collectible types contain regions or languages
- regions contain generations
- generations contain series
- series can define editions
- series can catalog discrete items and sealed products
- series can define additional groups such as promos, test sets, or subsets
- items can link to variants and cross-series references
- every edition-specific item identity is represented by a stable, opaque identifier
- external cataloging systems can be connected through labeled integrations

This is the open source database that powers [TopVault](https://vault.top).
Adding to collectdb will make collectibles available for tracking in the TopVault app.

### View using Sheets

collectdb automatically synchronizes data to view-only sheets.
Please make copies of these templates if you would like to manage your own data.

<!-- google-sheets-links:start -->
- [Dragon Ball Cards](https://docs.google.com/spreadsheets/d/1peAlf56kChT4OUbtKQ2MbFpeCyELjaNqmLRWGTdd0Hw/edit)
- [Hot Wheels](https://docs.google.com/spreadsheets/d/10KLSyVGs3cvzCM2eWyXVqChl1p0PzzHWdXjO95HiAqc/edit)
- [MTG Cards](https://docs.google.com/spreadsheets/d/1YC2JOMRXd7N-c8A002c1JljG4hX4JSQ5CoVlxRKNfEo/edit)
- [Pokémon Cards](https://docs.google.com/spreadsheets/d/1ivDMhlcRWSiy9kPMLprjWX7-uSK-0CVOGWhDgc__FJk/edit)
<!-- google-sheets-links:end -->

## Why collectdb

Most collectible datasets handle the easy part well: a name, a number, and a set.

collectdb handles the harder cases:

- multiple print editions of the same collectible
- product catalogs alongside the items they contain
- variants that belong to another base item
- subsets, promos, and special groups within a series
- stable identifiers that do not change when labels or metadata change
- explicit links to outside systems

The schema defines the shape of the data, and one validator checks it. Nothing depends on convention or scattered scripts.

## Repository Layout

The repository is organized around collectible type and a second directory level that represents language or region, depending on the dataset.

```text
data/
  pokemon-card/
    _type.yaml
    _subjects.yaml
    english/
      _region.yaml
      base/
        base-set.yaml
      sv/
        151.yaml
    japanese/
      _region.yaml
      sv/
        151.yaml
  mtg-card/
    _type.yaml
    english/
      _region.yaml
      mtg-1993/
        limited-edition-alpha.yaml
  sports-card/
    _type.yaml
    english/
      _region.yaml
schema/
  Schema.ts
scripts/
  validate-data.ts
```

## Data Model

### Collectible Types

Each collectible type directory can define shared metadata in `_type.yaml`.

This file is used for the collectible type's display name, support level, optional release date and description, and the explicit list of region directories it exposes.

```yaml
name: Pokémon Cards
support: full
releaseDate: '1996-10-20'
description: Catalogs Pokémon trading cards and related collectible card releases across supported regions.
regions:
  - english
  - japanese
```

`support` is required and currently accepts `full`, `in-progress`, or `none`.

### Regions and Generations

Each region or language directory defines its own metadata in `_region.yaml`.

This file names the region and lists the generations it exposes. Each generation then enumerates the series files that belong to it.

A collectible type may name one of its regions as `globalRegion` in `_type.yaml`. That region holds the items that belong to no one region, such as a box with one card per language. An application reads it alongside whatever regions are chosen and does not offer it as a choice.

```yaml
name: English
description: English-language releases.
generations:
  base:
    name: Base
    series:
      - base-set
      - jungle
      - fossil
  sv:
    name: Scarlet & Violet
    series:
      - base-set
      - 151
```

### Series

Each series file contains the catalog for one series. Shared metadata for the release lives in the series file itself rather than in `_region.yaml`.

Within a series you can define:

- `items`: the primary discrete collectibles
- `products`: sealed or packaged products that contain the items
- `additional`: special grouped catalogs such as promos, subsets, or test releases

```yaml
name: Base Set
releaseDate: '1999-01-09'
editions:
  unlimited: Unlimited
  1st-edition:
    name: 1st Edition
    releaseDate: '1999-01-09'
integrations:
  priceCharting: pokemon-base-set
items:
  pikachu-58:
    name: Pikachu
    index: 58
    editions:
      unlimited: 7b61cc57-0ee8-4d6a-b77a-0a0d6da8afc8
      1st-edition: 5d15d96d-5fc2-44dc-8e47-8f4f7f5f52ff
    integrations:
      priceCharting: pikachu
      tcgPlayer: pikachu-base-set
    variant:
      name: Yellow Cheeks
    variants:
      red-cheeks:
        id: 69d4cfae-7e2d-45eb-9cf8-3d458d4aab5f
        name: Red Cheeks

products:
  booster-pack:
    name: Booster Pack
    editions:
      unlimited: c87e6553-395a-47d9-b2bd-36d93e6a76c3

additional:
  promos:
    name: Promos
    items:
      pikachu-promo:
        id: a0c44942-d03e-4a52-b1eb-2c2c34fdfc4a
        name: Pikachu Promo
```

### Editions, Groups, and Products

These are part of the schema itself:

- editions distinguish printings inside a series
- groups organize special item catalogs inside a series
- products describe packaged objects that contain or distribute items

In Pokemon, for example, a booster pack is a collectible product and the cards inside it are the items.

### Variants and References

collectdb catalogs variations in detail.

An item can:

- define a display variant label
- define additional variants with their own opaque identifiers
- point at another base item in another series through `variantOf`
- act as a reference to an item defined elsewhere through `referenceOf`

Together these cover print, finish, packaging, and cross-series relationships, and every item keeps its identity.

A variant is a distinct item to collect.
A reference is a placeholder for the same printed item when it appears in more than one set.

An item or variant can also carry an optional `remark` that flags it as a notable,
searchable category, as opposed to an ordinary color, finish, or treatment variation.
Remark slugs follow a category-prefix convention where the segment before the first
`-` is the category (`error`, `test`, `promo`, or `reprint`), so a search for `error` matches
every error remark while the full slug narrows it (for example `error-tampo`).

Each collectible type declares the remarks it recognizes in its `_type.yaml` under a
`remarks` map, pairing every slug with a friendly `name` and a `description`:

```yaml
remarks:
  error-tampo:
    name: Tampo Error
    description: Missing, wrong, or reversed tampo (printed paint or decal).
  test-prototype:
    name: Prototype
    description: Prototype or pre-production piece not released at retail.
```

**Adding a new remark type.** Add the slug with its `name` and `description` to the
`remarks` map in the relevant `_type.yaml`, keeping the first segment to one of `error`,
`test`, `promo`, or `reprint`, then apply the slug to items or variants. The `remark` field itself
is a plain string in the schema; `npm run validate:data` asserts that every remark used
in a type's items is declared in that type's `remarks` map, so an undeclared remark fails
validation.

### Search Terms

A series, edition, group, item, or variant can list `terms`: words collectors use for it that its name does not carry, such as a set code or another spelling.

```yaml
editions:
  1st-edition:
    name: 1st Edition
    terms: [First Edition]
```

Search matches a term the way it matches the name of what it sits on, so a group's terms find every item in the group.
Search does not read descriptions, so a word that should find an item belongs in `terms` rather than in its description.
Each term is one entry, and repeats or empty strings fail validation.

### Subjects

An item's `subjects` are the creatures, people, characters or things it depicts, such as the Pokémon on a card or the player on a sports card.
A collectible type declares its subjects in `_subjects.yaml` beside its `_type.yaml`, each under a key that never changes when a name does:

```yaml
charizard:
  name: Charizard
  details:
    number: 6
```

`name` is the subject's name in English, the language every region's item names are written in.
`details` is optional and open-ended, like an item's `details`: each collectible type decides its own fields, such as a Pokémon's `number`.
`aliases` is optional: other names a source gives the subject, such as a form or a misspelling (`frieza` has `Golden Frieza`). Tools that fill subjects read an alias as its subject, and validation fails when a name or alias belongs to two subjects.

An item lists the keys of the subjects it depicts. A bare key is a featured subject, and `role: cameo` marks one that appears without being the focus:

```yaml
items:
  ditto-pikachu:
    name: Ditto (Pikachu)
    subjects:
      - ditto
      - { key: pikachu, role: cameo }
```

A variant inherits its item's subjects unless it lists its own.
Subjects are optional, since many items, such as Trainer cards and sealed products, depict no subject.
Validation fails when an item lists a key its type does not declare, or the same subject twice.

The Pokémon subjects are every species, keyed by PokeAPI's species slug (`mr-mime`, `nidoran-f`), with the National Pokédex number in `details.number`.
The Dragon Ball subjects are characters, keyed by a slug of their name, with no details, one subject per character whatever its age or form.
TopVault's toolbox keeps both lists current and fills subjects, from card names for Pokémon and from TCGplayer's catalog for Dragon Ball. It never changes an item that already lists subjects, so subjects written by hand stay as they are.

### Rarities and Finishes

A card's `details.rarity` is its printed rarity: the rarity mark the publisher prints on it,
such as a star for a Pokémon Rare or a gold set symbol for a Magic rare. A card's
`details.finish` names a holofoil or foil finish. A card without one is non-holo (or nonfoil).
A variant may carry its own `details.rarity` or `details.finish` when it differs from its item.
A series edition may carry a `finish` that every printing in it shares, such as Magic's `foil`
edition. A printing's finish is its variant's, else its edition's, else its item's. A variant or
edition without its own finish does not take its item's when its name says it is non-holo or
nonfoil, such as the "Non-holo" deck printing of a holo card. No `non-holo` value is stored, so
a non-foil printing of a foil card says so in its name ("Limited Pack 02, Non-Foil").

Every card in a Pokémon black star promo set has the rarity `Promo`, since the promo mark is
printed in place of a rarity.

Each card type declares the values it recognizes in its `_type.yaml`, under `rarities` and
`finishes`. Rarities are listed from the lowest to the highest, and a rarity sort uses that
order. Each value is keyed by a slug and gives the `name` that items write:

```yaml
rarities:
  double-rare:
    name: Double Rare
    description: Two black stars; RR in Japanese.
finishes:
  holo:
    name: Holo
```

A rarity may list `symbols` that say how its mark is drawn. The first entry that matches a
card is used. An entry can be limited to a `region`, to series released on or after a `since`
date, or to `generations` (a trailing `*` matches a prefix, as in `dbs-*`), and it gives an
`image`, a printed `code`, a `color`, or an image with a code beside it:

```yaml
ultra-rare:
  name: Ultra Rare
  symbols:
    - region: english
      since: '2023-03-31'
      image: ultra-rare # two silver stars, from Scarlet & Violet
    - region: english
      image: white-star
    - region: japanese
      since: '2010-09-18'
      code: UR
```

An `image` is a webp in collectdb-assets at `assets/<type>/_rarities/<image>.webp`. The Pokémon
marks are drawn as SVGs and rendered by `illustrator/rarity-marks/build.sh` in the TopVault repo. A Magic `color`
tints the series symbol, since Magic marks rarity by the symbol's colour. A rarity with no
matching entry has no mark to show.

Finishes are kept coarse: a pattern such as Cosmos or Cracked Ice belongs in the variant name,
and its finish is still `Holo`. A source that folds a finish or mechanic into its rarity
("Rare Holo", "Holo Rare VMAX", "Rare Holo LV.X") is written as `rarity: Rare` with
`finish: Holo`, since the printed mark is the plain rare star. When a type declares
`rarities` or `finishes`, `npm run validate:data` asserts that every value used in its items
and variants is declared.

### Stable Opaque Identifiers

Every item identity is represented by a stable, opaque identifier.

Identifiers carry no meaning on purpose. They stay the same even if:

- labels change
- descriptions improve
- integrations are remapped
- the hierarchy or grouping changes
- a placement mistake is corrected

Downstream applications can rely on them.

### Integrations

Integrations connect collectdb records to other cataloging systems through labeled keys.
These links are best effort and only record a label.

Examples currently modeled in the schema include:

- `priceCharting`: Price Charting
- `tcgPlayer`: TCG Player
- `scryfall`: Scryfall
- `pokeData`: PokeData
- `hwcn`: Hot Wheels Collector Newsletter
- `hdbid`: HobbyDB

Integrations can be attached at the series, item, variant, or group level depending on what is being mapped.

An item's integration can be a single value or a map keyed by edition. For `priceCharting` and `pokeData`, the map may also be keyed by one of the item's variants, which then takes that value unless it sets its own.

## Schema and Validation

The schema defines how collectdb data is formed.

- runtime schema: [schema/Schema.ts](schema/Schema.ts)
- validator: [scripts/validate-data.ts](scripts/validate-data.ts)

To validate the repository data:

```sh
npm install
npm run validate:data
```

To validate a narrower subtree:

```sh
npm run validate:data -- data/pokemon-card/english
```

The validator walks the data tree, parses YAML, and checks:

- `_type.yaml` files against the collectible type schema
- `_region.yaml` files against the region schema
- referenced series files against the series schema
- orphan series files that are not referenced by `_region.yaml`
- that every `remark` used by an item or variant is declared in its collectible type's `remarks` map
- that every `details.rarity` and `details.finish` is declared in its collectible type's `rarities` and `finishes` maps, when the type declares them

## Formatting

The repository includes a root `.editorconfig` so common editors use the same basic whitespace and line-ending rules.

YAML formatting is normalized with Prettier and can be applied or checked with:

```sh
npm run format
npm run format:check
```

The GitHub Actions workflow runs `npm run format:check` on pull requests and pushes to `main`.

## Maintenance Scripts

collectdb also includes maintenance scripts for assigning IDs, adding indexes, and normalizing references.

To assign missing opaque IDs for items, products, additional items, and variants:

```sh
npm run snag -- pokemon-card english
```

To add missing explicit `index` values for records whose item key ends with a numeric suffix:

```sh
npm run index -- pokemon-card english
```

To check that all expected explicit indexes are present and match the item-key suffix without writing changes:

```sh
npm run index -- --check
```

To normalize `referenceOf` and `variantOf` objects from shorthand IDs or partial objects:

```sh
npm run reference-of -- pokemon-card english
```

To create or update the public Google Sheets mirrors:

```sh
npm run sheets-sync -- --create-missing
```

This command creates one spreadsheet per collectible type, keeps one tab per language or region, and writes the tracked spreadsheet IDs to `.sheets.yaml`.

The GitHub Actions workflow runs the same sync after successful pushes to `main`, updates the spreadsheet content, and commits refreshed README links or newly created spreadsheet IDs when needed.

## Design Principles

- schema-first: the schema defines the contract
- hierarchy: generations, series, editions, groups, and products are all modeled
- stable identity: item identifiers survive metadata changes
- variants and references are part of the model
- external cataloging systems can be linked explicitly
- YAML stays easy to read, review, and edit by hand

## Collaboration

You can help collectdb by opening an issue or a pull request.

- suggest a missing item or variant through the [missing item form](https://github.com/topvault/collectdb/issues/new?template=missing-collectible.yml)
- report wrong or inconsistent data through the [incorrect data form](https://github.com/topvault/collectdb/issues/new?template=incorrect-data.yml)
- suggest a new collectible type through the [new collectible type form](https://github.com/topvault/collectdb/issues/new?template=new-collectible-type.yml)
- open a pull request directly when you already know the data changes to make

Useful contributions include:

- new collectible types
- more complete series coverage
- better variant and product catalogs
- stricter schema rules and validation
- notes on edge cases and modeling decisions

Before opening a pull request, run:

```sh
npm run pr:prepare
```

This formats YAML, fills missing opaque IDs, adds missing explicit indexes, normalizes `referenceOf` and `variantOf` links, and runs schema validation.

To run the same checks as a pull request without writing changes, run:

```sh
npm run pr:check
```

Both keep a cache in `.cache/`, so a run only reads the files that changed since the last one. A first run takes a couple of minutes, and later ones a few seconds. The cache is discarded whenever the check scripts, the schema or the installed packages change. To run without it, set `COLLECTDB_CHECK_CACHE=off`.

When contributing data:

1. update the relevant files under [data](data)
2. run `npm run pr:prepare`
3. make sure new records preserve stable opaque identifiers where applicable

## Status

collectdb aims to be a long-lived catalog for collectibles where structure and variation matter as much as names and numbers.

If you build tools for pricing, collection tracking, checklisting, grading, or catalog exploration, you can use collectdb for stable identities and hierarchy.

## Disclaimer

The names of collectible types and their content are the copyright of their respective copyright holders.

TopVault and collectdb are not produced by, endorsed by, supported by, or affiliated with The Pokemon Company, Pokemon, Nintendo, Game Freak, or Wizards of the Coast.
