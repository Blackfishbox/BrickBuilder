import { usableLDrawId } from "./ldraw-identity";
import { gunzipSync } from "fflate";
import { matchesCatalogColorSearchText, matchesPartSearchText, normalizePartSearchText } from "../parts/search-normalize";

export interface CatalogData {
  schema: 1; version: string; attribution: string;
  sources: Record<string, { rows: number; sha256: string; url: string }>;
  parts: string[][]; colors: string[][]; part_mappings: string[][]; color_mappings: string[][];
}
export interface PartRecord { rb: string; name: string; bl: string[] }
export interface ColorRecord {
  rb: string; name: string; hex: string; transparent: boolean; ld: string[];
  bl: { id: string; name: string; aliases?: string[] }[];
}
export interface CatalogIndex {
  parts: Record<string, PartRecord[]>; colors: Record<string, ColorRecord[]>; allColors: ColorRecord[];
  coverage: { parts: number; colors: number; partRows: number; colorRows: number;
    ldrawParts: number; confirmedParts: number; ambiguousParts: number; unknownParts: number;
    ldrawColors: number; confirmedColors: number; ambiguousColors: number; unknownColors: number };
}
const key = (id: string) => id.toLowerCase().replace(/\.dat$/i, "");
export function indexCatalog(data: CatalogData): CatalogIndex {
  if (data.schema !== 1) throw new Error("Unbekanntes Katalogformat.");
  for (const name of ["parts", "colors", "part_mappings", "color_mappings"] as const) {
    if (!Array.isArray(data[name]) || data[name].length !== data.sources[name]?.rows) throw new Error(`Unvollständiger Katalog: ${name}`);
    const width = { parts: 4, colors: 8, part_mappings: 5, color_mappings: 6 }[name];
    if (data[name].some(row => !Array.isArray(row) || row.length !== width || row.some(cell => typeof cell !== "string"))) throw new Error(`Ungültige Zeile: ${name}`);
  }
  const partNames = new Map(data.parts.map(row => [row[0], row[1]]));
  const colorNames = new Map(data.colors.map(row => [row[0], row]));
  const pRows = new Map<string, string[][]>(), cRows = new Map<string, string[][]>();
  for (const [rows, parents, target] of [[data.part_mappings, partNames, pRows], [data.color_mappings, colorNames, cRows]] as const) {
    for (const row of rows) {
      if (!parents.has(row[0]) || row.slice(-2).some(flag => !["True", "False"].includes(flag))) throw new Error("Ungültiger Katalogschlüssel oder Richtungswert.");
      const list = target.get(row[0]) ?? []; list.push(row); target.set(row[0], list);
    }
  }
  const parts: CatalogIndex["parts"] = Object.create(null), colors: CatalogIndex["colors"] = Object.create(null);
  for (const [rb, rows] of pRows) {
    const bl = [...new Set(rows.filter(r => r[1] === "BL" && r[3] === "True").map(r => r[2]))];
    for (const ld of new Set(rows.filter(r => r[1] === "LD" && r[4] === "True").map(r => key(r[2])))) {
      (parts[ld] ??= []).push({ rb, name: partNames.get(rb)!, bl });
    }
  }
  const allColors: ColorRecord[] = [];
  for (const [rb, row] of colorNames) {
    if (!/^[a-f0-9]{6}$/i.test(row[2]) || !["True", "False"].includes(row[3])) throw new Error("Ungültige Katalogfarbe.");
    const rows = cRows.get(rb) ?? [];
    const bl = rows.filter(r => r[1] === "BL" && r[4] === "True").map(r => {
      const names: unknown = JSON.parse(r[3]);
      const aliases = Array.isArray(names)
        ? names.filter((name): name is string => typeof name === "string" && name.length > 0)
        : [String(names)].filter(name => name.length > 0);
      return { id: r[2], name: aliases.join(" / "), aliases };
    });
    const color: ColorRecord = { rb, name: row[1], hex: `#${row[2]}`, transparent: row[3] === "True",
      ld: [...new Set(rows.filter(r => r[1] === "LD" && r[5] === "True").map(r => r[2]))], bl };
    allColors.push(color);
    for (const ld of color.ld) (colors[ld] ??= []).push(color);
  }
  const counts = (items: { bl: (string | { id: string })[] }[][]) => {
    const statuses = items.map(records => new Set(records.flatMap(record => record.bl.map(v => typeof v === "string" ? v : v.id))).size);
    return [statuses.filter(n => n === 1).length, statuses.filter(n => n > 1).length, statuses.filter(n => !n).length];
  };
  const p = counts(Object.values(parts)), c = counts(Object.values(colors));
  return { parts, colors, allColors, coverage: {
    parts: data.parts.length, colors: data.colors.length, partRows: data.part_mappings.length, colorRows: data.color_mappings.length,
    ldrawParts: Object.keys(parts).length, confirmedParts: p[0], ambiguousParts: p[1], unknownParts: p[2],
    ldrawColors: Object.keys(colors).length, confirmedColors: c[0], ambiguousColors: c[1], unknownColors: c[2],
  } };
}
/** Confirmed BrickLink alternate names associated with one LDraw color in this snapshot. */
export function confirmedBrickLinkColorNames(index: CatalogIndex | undefined, ldrawCode: string): string[] {
  return [...new Set((index?.colors[ldrawCode] ?? []).flatMap(color =>
    color.bl.flatMap(mapping => mapping.aliases ?? (mapping.name ? [mapping.name] : []))))];
}
export function decodeCatalog(bytes: Uint8Array): CatalogData {
  // Bound decompression before JSON parsing; browser worker owns these allocations.
  if (bytes.length < 18) throw new Error("Katalogarchiv ist abgeschnitten.");
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 4, true);
  if (length >= 32 * 1024 * 1024) throw new Error("Katalog ist zu groß.");
  const unpacked = gunzipSync(bytes);
  if (unpacked.length !== length) throw new Error("Unvollständiges Katalogarchiv.");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unpacked));
}
export function searchCatalog(data: CatalogData, query: string, kind: "parts" | "colors") {
  return searchCatalogPage(data, query, kind, 0, 60).results;
}

const buildingPrefixes: Record<string, string[]> = {
  "Steine": ["Brick"], "Platten": ["Plate", "Baseplate"], "Fliesen": ["Tile"],
  "Schrägsteine": ["Slope", "Wedge", "Wing", "Arch", "Cone"],
  "Technik": ["Technic", "Bar", "Hinge", "Bracket"],
  "Fahrzeug & Details": ["Car", "Wheel", "Tyre", "Door", "Window", "Panel", "Windscreen", "Glass", "Tail", "Container", "Fence", "Support", "Vehicle", "Plant"],
};

/** Page metadata in the worker; never load geometry while searching. */
export function searchCatalogPage(data: CatalogData, query: string, kind: "parts" | "colors", offset = 0, limit = 40, category = "", buildingOnly = false) {
  const normalizedQuery = normalizePartSearchText(query).trim();
  const matchesText = (text: string) => kind === "parts"
    ? matchesPartSearchText(query, text)
    : matchesCatalogColorSearchText(query, text);
  const rows = data[kind];
  const external = kind === "parts" ? data.part_mappings : data.color_mappings;
  const usable = buildingOnly && kind === "parts"
    ? new Set(external.filter(mapping => usableLDrawId(mapping)).map(mapping => mapping[0])) : undefined;
  const matches = new Set(external.filter(row => {
    if (matchesText(row[2])) return true;
    if (kind !== "colors" || row[1] !== "BL" || row[4] !== "True") return false;
    try {
      const names: unknown = JSON.parse(row[3]);
      return Array.isArray(names) && names.some(name => typeof name === "string" && matchesText(name));
    } catch {
      return false;
    }
  }).map(row => row[0]));
  const found = rows.filter(row => (!usable || usable.has(row[0])) &&
    (!category || buildingPrefixes[category]?.includes(row[1].split(/\s+/)[0])) &&
    (matches.has(row[0]) || matchesText(`${row[0]} ${row[1]}`)));
  const exactMatches = new Set<string>();
  if (normalizedQuery) {
    for (const row of rows) {
      if ([row[0], row[1]].some(value => normalizePartSearchText(value.trim()) === normalizedQuery)) {
        exactMatches.add(row[0]);
      }
    }
    for (const mapping of external) {
      const hasExactIdentifier = normalizePartSearchText(mapping[2].trim()) === normalizedQuery;
      let hasExactMappedName = typeof mapping[3] === "string" &&
        normalizePartSearchText(mapping[3].trim()) === normalizedQuery;
      if (kind === "colors" && typeof mapping[3] === "string") {
        try {
          const names: unknown = JSON.parse(mapping[3]);
          hasExactMappedName = Array.isArray(names) && names.some(name =>
            typeof name === "string" && normalizePartSearchText(name.trim()) === normalizedQuery);
        } catch {
          // Invalid optional mapping names cannot define an exact match.
        }
      }
      if (hasExactIdentifier || hasExactMappedName) exactMatches.add(mapping[0]);
    }
  }
  found.sort((a, b) => Number(exactMatches.has(b[0])) - Number(exactMatches.has(a[0])));
  const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const size = Number.isFinite(limit) ? Math.min(60, Math.max(1, Math.floor(limit))) : 40;
  const results = found.slice(start, start + size).map(row => ({ id: row[0], name: row[1], mappings: [] as string[][] }));
  const byId = new Map(results.map(row => [row.id, row]));
  for (const mapping of external) byId.get(mapping[0])?.mappings.push(mapping);
  return { results, total: found.length };
}
