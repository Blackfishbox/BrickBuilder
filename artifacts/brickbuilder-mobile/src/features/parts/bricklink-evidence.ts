import type { LibraryPart, PartMappingEvidence, PartMappingResult } from "./types";
import catalogManifest from "../catalog/manifest.json";
import { getCatalogState } from "../catalog/state";
import aliasSnapshot from "./ldraw-aliases.json";

const aliases = new Map(aliasSnapshot.aliases.map(alias => [alias.from, alias]));

/**
 * Derived from explicit !KEYWORDS only. CC BY 4.0, independently of app code.
 * Original credits retained; extraction/selection by BrickBuilder.
 * The original files and full license are in the pinned import geometry package.
 */
export const MAPPING_SET = {
  id: "ldraw-explicit-bricklink",
  version: "2026-10-31.1",
  license: "CC-BY-4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
} as const;

/**
 * Exact printed-part identities supported by both the original LDraw file and
 * the pinned Rebrickable part-mappings catalog. This is intentionally an
 * explicit allowlist: catalog IDs are never converted to LDraw filenames.
 */
export const PRINTED_GEOMETRY_EVIDENCE = [
  {
    brickLinkId: "3070pb001",
    ldrawId: "3070bph0",
    rebrickableId: "3070bpr0042",
    name: "Tile 1 x 1 with Spider Print",
    author: "Michael Heidemann [mikeheide]",
    sourceLine: "0 !KEYWORDS BrickLink 3070pb001, Rebrickable 3070bpr0042, set 4727",
    sourceSha256: "1a8c9d145c12024f70615d2e3be7e99b2272e32d34f50a5f28c5cbff7f43b538",
    catalogRows: [
      "3070bpr0042,BL,3070pb001,True,True",
      "3070bpr0042,LD,3070bph0,True,True",
    ],
  },
  {
    brickLinkId: "25269pb003",
    ldrawId: "25269p02",
    rebrickableId: "25269pr0004",
    name: "Tile Round 1 x 1 Quarter with Pizza Print",
    author: "Evert-Jan Boer [ejboer]",
    sourceLine: "0 !KEYWORDS Bricklink 25269pb003, Rebrickable 25269pr0004, Set 21319, Set 41311",
    sourceSha256: "e21738039aedf20eaef11e6dd59592bedce535c34a9425fd55ab89ffa478f58f",
    catalogRows: [
      "25269pr0004,BL,25269pb003,True,True",
      "25269pr0004,LD,25269p02,True,True",
    ],
  },
  {
    brickLinkId: "98138pb085",
    ldrawId: "98138p09",
    rebrickableId: "98138pr0089",
    name: "Tile Round 1 x 1 with Mustang Logo",
    author: "Ulrich Röder [UR]",
    sourceLine: "0 !KEYWORDS BrickLink 98138pb085, Car, Ford, Rebrickable 98138pr0089, Set 10265",
    sourceSha256: "7a6b202bdb1da5d3a96209293c5eda063fa628bfc6f2ea3ad7262b5939ea3158",
    catalogRows: [
      "98138pr0089,BL,98138pb085,True,True",
      "98138pr0089,LD,98138p09,True,True",
    ],
  },
  {
    brickLinkId: "29685pb01",
    ldrawId: "29685p01",
    rebrickableId: "29685pr0001",
    name: "Animal Bunny with Black Eyes and Pink Nose Pattern",
    author: "Philippe Hurbain [Philo]",
    sourceLine: "0 !KEYWORDS BrickLink 29685pb01, Rabbit, Rebrickable 29685pr0001, Set 10264",
    sourceSha256: "cb030450e255424bf8c4b1057e6291ad5435660cdb0548b51f150320ef1d77a8",
    catalogRows: [
      "29685pr0001,BL,29685pb01,True,True",
      "29685pr0001,LD,29685p01,True,True",
    ],
  },
  {
    brickLinkId: "85984pb127",
    ldrawId: "85984ps1",
    rebrickableId: "85984pr0006",
    name: "Slope Brick 31 1 x 2 x 0.667 with SW Reddish Console Pattern",
    author: "Bertrand Lequy [Berth]",
    sourceLine: "0 !KEYWORDS BrickLink 85984pb127, Rebrickable 85984pr0006, Set 0241357594",
    sourceSha256: "84ec353eeffddc23e7f61d168144ab1de338f52404e2e11ad734c7d163641aa2",
    catalogRows: [
      "85984pr0006,BL,85984pb127,True,True",
      "85984pr0006,LD,85984ps1,True,True",
    ],
  },
  {
    brickLinkId: "973pb0322",
    ldrawId: "973p9y",
    rebrickableId: "973pb0322",
    name: "Torso Suit with 2 Buttons, Gray Sides, Gray Centerline and Tie Print",
    author: "Evert-Jan Boer [ejboer]",
    sourceLine: "0 !KEYWORDS Bricklink 973pb0322, Set 10158",
    sourceSha256: "8d57bf33e0874d936590e4d7a41b8decc765d367c8c0b25fb36d65bd2e2e57ff",
    // This pinned catalog row confirms the explicit LDraw BrickLink keyword.
    // There is no LD row for this Rebrickable part in the reviewed snapshot.
    catalogRows: [
      "973pb0322,BL,973pb0322,True,True",
    ],
  },
].map(entry => ({
  ...entry,
  sourceUrl: `https://library.ldraw.org/library/official/parts/${entry.ldrawId}.dat`,
  license: "CC-BY-4.0" as const,
  mappingSet: "ldraw-printed-bricklink",
  version: catalogManifest.version,
  catalogUrl: catalogManifest.sources.part_mappings.url,
  catalogSha256: catalogManifest.sources.part_mappings.decodedSha256,
  catalogSnapshotSha256: catalogManifest.sha256,
}));

type Row = [string, string, string, string, string, string, string];
const rows: Row[] = [
  ["3023a", "3023old", "Plate 1 x 2 with Flat Pin", "Flat Pin; nicht 3023b",
    "Rene Rechthaler [Blechtaler]", "0 !KEYWORDS Bricklink 3023old",
    "f49389ea0cffbc83346724fea5a1718a7e8a2c3d8d664736f8aab75233516659"],
  ["3023b", "3023", "Plate 1 x 2", "Standard; nicht Flat Pin (3023a)",
    "James Jessiman", "0 !KEYWORDS BrickLink 3023, Rebrickable 3023",
    "42f96ca69f8a0b83a877f4e128e4143ce753d038b1074835edc5aca9a9954fc9"],
  ["3069b", "3069", "Tile 1 x 2 with Groove", "Mit Rille; nicht 3069a ohne Rille",
    "Santeri Piippo [arezey]", "0 !KEYWORDS BrickLink 3069",
    "31203056de061c115b007f68a564bb2383761844b9373098df0c94cc4b18046a"],
  ["3070b", "3070", "Tile 1 x 1 with Groove", "Mit Rille; keine Übertragung auf andere Suffixe",
    "Chris Dee [cwdee]", "0 !KEYWORDS BrickLink 3070",
    "c7608c7e9f40c61747fb46c7107ef141b0a441e381768d2cdac0129f8ad03752"],
  ["4032a", "4032", "Plate 2 x 2 Round with Axlehole", "Axlehole; nur exakte LDraw-Variante 4032a",
    "James Jessiman", "0 !KEYWORDS BrickLink 4032",
    "ac5774e2a8eeb9811db795707f6c03cc0b834313b9b9ac5ba25dbb576c9851cb"],
  ["60897", "4085d", "Plate 1 x 1 with Clip Vertical (Thick C-Clip)", "Thick C-Clip; BrickLink-Variante d",
    "Owen Burgoyne [C3POwen]", "0 !KEYWORDS BrickLink 4085d",
    "5a55863184489f1ece294b75a5d51ccee2e2c8ebade1f269968ee1e768c41ebb"],
  ["6141", "4073", "Plate 1 x 1 Round", "Nur 6141; keine Ableitung weiterer Aliasnummern",
    "James Jessiman", "0 !KEYWORDS BrickLink 4073",
    "fb2cd4fad207392508bd2ca8b5469b1c351b692e111aa06b55da55d53fd44dd7"],
  ["73587p01", "4592c02", "Hinge Control Stick Base with Black Control Stick", "Baugruppe mit schwarzem Hebel; nicht Basis allein",
    "Magnus Forsberg [MagFors]", "0 !KEYWORDS antenna, BrickLink 4592c02, controls, finger, gear shift, lever",
    "1d6c56787238b8310648a5167a2ff8d68925076ec9159a38d572569c2c417d45"],
];

export const BRICKLINK_EVIDENCE: PartMappingEvidence[] = rows.map(
  ([ldrawId, brickLinkId, name, variant, author, sourceLine, sourceSha256]) => ({
    ldrawId, brickLinkId, name, variant, author, sourceLine, sourceSha256,
    sourceUrl: `https://library.ldraw.org/library/official/parts/${ldrawId}.dat`,
    license: MAPPING_SET.license, mappingSet: MAPPING_SET.id, version: MAPPING_SET.version,
  }),
);

export const MAPPING_LEGAL_DOCUMENT = {
  name: `${MAPPING_SET.id}-${MAPPING_SET.version}-CC-BY-4.0.txt`,
  sourceUrl: MAPPING_SET.licenseUrl,
  content: [
    `${MAPPING_SET.id} / ${MAPPING_SET.version}: CC BY 4.0`,
    MAPPING_SET.licenseUrl,
    "Derived selection from official LDraw !KEYWORDS. Extraction, whitespace-normalized names and variant notes by BrickBuilder. No endorsement by the original authors, LDraw or BrickLink.",
    `Reviewed identity-only ~Moved to aliases: ${aliasSnapshot.version}; official archive SHA-256 ${aliasSnapshot.archiveSha256}. Alias-derived evidence additionally retains each alias source URL, source hash, original author and license. Target catalog evidence retains its own attribution and license.`,
    ...BRICKLINK_EVIDENCE.map(e => `${e.ldrawId} → ${e.brickLinkId}: ${e.name}\n${e.author}\n${e.sourceUrl}\nSHA-256 ${e.sourceSha256}\n${e.sourceLine}`),
  ].join("\n\n"),
};

export const PRINTED_GEOMETRY_LEGAL_DOCUMENT = {
  name: `ldraw-printed-bricklink-${catalogManifest.version}-Rebrickable-attribution.txt`,
  sourceUrl: catalogManifest.termsUrl,
  content: [
    catalogManifest.attribution,
    `Printed geometry identities use part_mappings.csv from the pinned ${catalogManifest.version} catalog.`,
    `Catalog source: ${catalogManifest.sources.part_mappings.url}`,
    `part_mappings.csv SHA-256: ${catalogManifest.sources.part_mappings.sha256}`,
    `Decoded part_mappings.csv SHA-256: ${catalogManifest.sources.part_mappings.decodedSha256}`,
    `Complete catalog snapshot SHA-256: ${catalogManifest.sha256}`,
    "Each geometry file remains separately licensed under its original LDraw header; catalog data does not license geometry.",
    ...PRINTED_GEOMETRY_EVIDENCE.map(e =>
      `${e.ldrawId} → BrickLink ${e.brickLinkId} / Rebrickable ${e.rebrickableId}: ${e.name}\n` +
      `${e.author}; ${e.license}\n${e.sourceUrl}\nSHA-256 ${e.sourceSha256}\n${e.sourceLine}\n` +
      `Rebrickable part_mappings.csv rows:\n${e.catalogRows.join("\n")}`,
    ),
  ].join("\n\n"),
};

export function resolvePartMapping(reference: string, local: LibraryPart[] = [], prior: PartMappingEvidence[] = [], trail: string[] = []): PartMappingResult {
  // Never strip suffixes, paths or print codes. Follow only pinned explicit aliases.
  const id = reference.toLowerCase().replace(/\.dat$/, "");
  const seen = new Set<string>();
  const index = getCatalogState().index?.parts;
  const entries = index && Object.hasOwn(index, id) ? index[id] : [];
  const complete: PartMappingEvidence[] = entries.flatMap(record => record.bl.map(brickLinkId => ({
    ldrawId: id, brickLinkId, rebrickableId: record.rb, name: record.name,
    variant: "Explicit LD import → Rebrickable → BL export mapping; exact reference only",
    sourceUrl: catalogManifest.sources.part_mappings.url,
    sourceLine: `part_mappings.csv: ${record.rb},LD,${id},*,True → ${record.rb},BL,${brickLinkId},True,*`,
    sourceSha256: catalogManifest.sources.part_mappings.sha256,
    author: "Rebrickable community", license: "Rebrickable-Attribution",
    mappingSet: "rebrickable-complete-catalog", version: catalogManifest.version,
  })));
  const printed = PRINTED_GEOMETRY_EVIDENCE.find(e =>
    e.brickLinkId === id.replace(/^bl_/, ""));
  const printedCatalogEvidence: PartMappingEvidence[] = printed ? [{
    ldrawId: id, brickLinkId: printed.brickLinkId, rebrickableId: printed.rebrickableId,
    name: printed.name,
    variant: `Exact BrickLink print; official LDraw geometry ${printed.ldrawId}`,
    sourceUrl: printed.catalogUrl,
    sourceLine: `part_mappings.csv: ${printed.catalogRows.join("\npart_mappings.csv: ")}\nLDraw source: ${printed.sourceUrl}\n${printed.sourceLine}`,
    sourceSha256: catalogManifest.sources.part_mappings.sha256,
    author: "Rebrickable community", license: "Rebrickable-Attribution",
    mappingSet: printed.mappingSet, version: printed.version,
  }] : [];
  const alias = aliases.get(id);
  const inherited: PartMappingEvidence[] = alias && !trail.includes(id) && trail.length < 48
    ? resolvePartMapping(`${alias.to}.dat`, local, [], [...trail, id]).candidates.map(evidence => ({
      ...evidence, ldrawId: id,
      variant: `Reviewed identity alias ${id} → ${alias.to}; ${evidence.variant}`,
      // Keep the target's real catalog row/license; append independently licensed
      // alias evidence rather than claiming an absent catalog LD row exists.
      sourceLine: `${evidence.sourceLine}\n${alias.header}\n${alias.referenceLine}\nAlias source: ${alias.sourceUrl}\nSHA-256: ${alias.sha256}\nAuthor: ${alias.author}; license: ${alias.license}`,
    })) : [];
  const candidates = [...BRICKLINK_EVIDENCE, ...complete, ...printedCatalogEvidence, ...inherited, ...prior, ...local.flatMap(p =>
    p.ldrawId.toLowerCase() === id ? p.mappings ?? [] : [])]
    .filter(e => e.ldrawId.toLowerCase() === id)
    .filter(e => {
      // JSON project validation can reorder object keys without changing evidence.
      const signature = JSON.stringify(Object.entries(e).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)));
      if (seen.has(signature)) return false;
      seen.add(signature); return true;
    });
  const ids = new Set(candidates.map(e => e.brickLinkId));
  return { status: ids.size === 0 ? "unknown" : ids.size === 1 ? "confirmed" : "ambiguous", candidates,
    ...(getCatalogState().index ? { catalogVersion: catalogManifest.version,
      rebrickableIds: entries.map(record => record.rb) } : {}) };
}
