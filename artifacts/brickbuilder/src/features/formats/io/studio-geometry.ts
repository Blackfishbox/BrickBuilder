import { normalizeReference } from "@workspace/ldraw-source";
import { ldrawColorForBrickLinkId } from "../colors";
import { IDENTITY, multiply, parseLDraw, referenceLine } from "../ldraw/parser";
import { STUDIO_DEPENDENCY_FOLDER } from "../ldraw/resource-alias";
import type { Affine, ImportedInstance, ProjectGeometryFile } from "../types";
import { IO_GEOMETRY_LIMITS } from "./assemblies";

export interface LDrawArchiveSource {
  name: string;
  bytes: Uint8Array;
}

export interface StudioSubmodelRestoreResult {
  bytes: Uint8Array;
  addedSections: string[];
  issues: { code: string; reference?: string; message: string }[];
}

const MAX_LDRAW_TEXT_BYTES = 16 * 1024 * 1024;

function archiveSections(bytes: Uint8Array) {
  const sections = new Map<string, string[]>();
  const duplicate = new Set<string>();
  let current: string[] | undefined;
  for (const line of new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const file = line.match(/^0\s+FILE\s+(.+)$/i);
    if (file) {
      const name = file[1].trim().replaceAll("\\", "/").toLowerCase();
      if (!name) continue;
      if (sections.has(name)) duplicate.add(name);
      else sections.set(name, current = []);
      current = sections.get(name);
    } else if (/^0\s+NOFILE\s*$/i.test(line)) current = undefined;
    else current?.push(line);
  }
  for (const name of duplicate) sections.delete(name);
  return sections;
}

function type1Reference(line: string) {
  const match = line.match(/^\s*1\s+(-?\d+|0x2[0-9a-f]{6})\s+/i);
  if (!match) return undefined;
  try {
    const parsed = referenceLine(line.replace(/^(\s*1\s+)(-?\d+|0x2[0-9a-f]{6})\s+/i, "$1 16 "));
    return { ...parsed, rawColor: match[1] };
  } catch {
    return undefined;
  }
}

/**
 * Some Studio archives omit editable submodels from model.ldr while retaining
 * them in another LDraw entry (often model2.ldr). Restore only referenced,
 * reference-only submodels; never flatten embedded surfaces into part lists.
 */
export function restoreMissingStudioSubmodels(
  modelBytes: Uint8Array,
  alternateSources: readonly LDrawArchiveSource[],
  options: { mapStudioColors?: boolean } = {},
): StudioSubmodelRestoreResult {
  const sourceText = new TextDecoder("utf-8", { fatal: true }).decode(modelBytes).replace(/^\uFEFF/, "");
  const parsed = parseLDraw(sourceText);
  const sourceSections = new Set(Object.keys(parsed.sections));
  const candidates = new Map<string, { lines: string[]; studioColors: boolean }>();
  const duplicateCandidates = new Set<string>();
  const unusableCandidates = new Set<string>();
  const orderedSources = [...alternateSources]
    .filter(source => /\.ldr$/i.test(source.name))
    .sort((a, b) => {
      const isModel2 = (name: string) => /(?:^|\/)model2\.ldr$/i.test(name);
      return Number(isModel2(a.name)) - Number(isModel2(b.name));
    });

  for (const source of orderedSources) {
    const isModel2 = /(?:^|\/)model2\.ldr$/i.test(source.name);
    for (const [name, lines] of archiveSections(source.bytes)) {
      if (/\.dat$/i.test(name) || sourceSections.has(name)) continue;
      let referenceCount = 0, valid = true;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || /^0(?:\s|$)/.test(trimmed)) continue;
        if (trimmed.startsWith("1 ") && type1Reference(line)) referenceCount++;
        else { valid = false; break; }
      }
      if (!valid || !referenceCount) {
        unusableCandidates.add(name);
        continue;
      }
      const prior = candidates.get(name);
      if (prior && prior.lines.join("\n") !== lines.join("\n")) duplicateCandidates.add(name);
      else if (!prior) candidates.set(name, { lines, studioColors: isModel2 });
    }
  }
  for (const name of duplicateCandidates) candidates.delete(name);

  const missingRoots = [...new Set(parsed.instances
    .map(instance => instance.reference.toLowerCase().replaceAll("\\", "/"))
    .filter(name => !/\.dat$/i.test(name) &&
      (candidates.has(name) || duplicateCandidates.has(name) || unusableCandidates.has(name))))];
  const issues: StudioSubmodelRestoreResult["issues"] = [];
  const additions = new Map<string, string[]>();
  const unmappedColors = new Set<string>();
  const skipped = new Set<string>();

  function restore(name: string, chain: Set<string>, staged: Map<string, string[]>): boolean {
    if (sourceSections.has(name) || additions.has(name) || staged.has(name)) return true;
    const candidate = candidates.get(name);
    if (!candidate || chain.has(name) || chain.size >= 48) return false;
    const nextChain = new Set(chain).add(name);
    const references: { line: string; target: string }[] = [];
    for (const line of candidate.lines) {
      const trimmed = line.trim();
      if (!trimmed || /^0(?:\s|$)/.test(trimmed)) continue;
      const type = trimmed.split(/\s+/, 1)[0];
      if (type !== "1") return false;
      const ref = type1Reference(line);
      if (!ref) return false;
      const target = ref.reference.toLowerCase();
      if (!/\.dat$/i.test(target) && !sourceSections.has(target)) {
        if (!restore(target, nextChain, staged)) return false;
      }
      references.push({ line, target });
    }
    if (!references.length) return false;

    const normalized = candidate.lines.map(line => {
      const ref = type1Reference(line);
      if (!ref) return line;
      if (!candidate.studioColors) {
        return /^-\d+$/.test(ref.rawColor)
          ? line.replace(/^(\s*1\s+)-\d+(?=\s)/, "$1 16")
          : line;
      }
      if (options.mapStudioColors === false) {
        return line.replace(/^(\s*1\s+)\S+(?=\s)/, (_match, prefix: string) => `${prefix}16`);
      }
      if (/^-\d+$/.test(ref.rawColor)) return line.replace(/^(\s*1\s+)-\d+(?=\s)/, "$1 16");
      if (/^0x2/i.test(ref.rawColor)) return line;
      const mapped = ldrawColorForBrickLinkId(Number(ref.rawColor));
      if (mapped) return line.replace(/^(\s*1\s+)\S+(?=\s)/, (_match, prefix: string) => `${prefix}${mapped}`);
      unmappedColors.add(ref.rawColor);
      return line.replace(/^(\s*1\s+)\S+(?=\s)/, (_match, prefix: string) => `${prefix}16`);
    });
    staged.set(name, normalized);
    return true;
  }

  for (const name of missingRoots) {
    const staged = new Map<string, string[]>();
    if (restore(name, new Set(), staged)) {
      for (const [section, lines] of staged) additions.set(section, lines);
    } else {
      skipped.add(name);
    }
  }

  const addedBytes = [...additions].reduce((total, [name, lines]) =>
    total + new TextEncoder().encode(`0 FILE ${name}\n${lines.join("\n")}\n0 NOFILE\n`).length, 0);
  if (additions.size + Object.keys(parsed.sections).length > 1024 || modelBytes.length + addedBytes > MAX_LDRAW_TEXT_BYTES) {
    for (const name of missingRoots) skipped.add(name);
    additions.clear();
    unmappedColors.clear();
  }

  for (const name of skipped) issues.push({
    code: "io-submodel-unresolved",
    reference: name,
    message: `Das referenzierte Untermodell „${name}“ konnte nicht sicher ergänzt werden. Es fehlt in den enthaltenen LDraw-Dateien, ist mehrdeutig, enthält direkte Flächengeometrie oder überschreitet die Importgrenzen.`,
  });
  for (const code of unmappedColors) issues.push({
    code: "io-submodel-color",
    reference: code,
    message: `Die Studio-Farb-ID ${code} aus einem ergänzten Untermodell hat keine eindeutige Farbzuordnung. Sie übernimmt die übergeordnete Farbe; die Originaldatei bleibt unverändert.`,
  });

  if (!additions.size) return { bytes: modelBytes, addedSections: [], issues };
  const appended = [...additions].map(([name, lines]) =>
    `0 FILE ${name}\n${lines.join("\n")}\n0 NOFILE`).join("\n");
  const text = `${sourceText}${sourceText.endsWith("\n") ? "" : "\n"}${appended}\n`;
  return { bytes: new TextEncoder().encode(text), addedSections: [...additions.keys()], issues };
}

/**
 * Studio's model2.ldr carries the meshes of all placed parts, including ones no
 * LDraw library offers (BrickLink-only numbers, unofficial prints). Return the
 * meshes for the given missing occurrences as project-owned geometry.
 */
export function readStudioGeometry(
  bytes: Uint8Array, missing: readonly Pick<ImportedInstance, "reference" | "matrix">[],
): Record<string, ProjectGeometryFile> {
  const sections = new Map<string, string[]>();
  let root: string | undefined, current: string[] | undefined;
  for (const line of new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const file = line.match(/^0\s+FILE\s+(.+)$/i);
    if (file) {
      const name = file[1].trim().replaceAll("\\", "/").toLowerCase();
      root ??= name;
      sections.set(name, current = []);
    } else if (/^0\s+NOFILE\s*$/i.test(line)) current = undefined;
    // Studio writes negative codes for "part color" and "edge color".
    else current?.push(line.replace(/^(\s*([1-5])\s+)-\d+(?=\s)/,
      (_, prefix: string, type: string) => `${prefix}${type === "2" || type === "5" ? 24 : 16}`));
  }
  const reference = (line: string) => {
    if (!/^\s*1\s/.test(line)) return undefined;
    try { return referenceLine(line); } catch { return undefined; }
  };

  // Studio may use another part number here (bl_973c01 → 973c001), but it
  // places the part with exactly the same transform as in model.ldr.
  const placed: { name: string; matrix: Affine }[] = [];
  let visited = 0;
  const visit = (name: string, world: Affine, depth: number) => {
    for (const line of sections.get(name) ?? []) {
      const ref = reference(line);
      if (!ref || depth > 48 || ++visited > 200_000) continue;
      const target = ref.reference.toLowerCase(), matrix = multiply(world, ref.matrix);
      if (target.endsWith(".dat")) placed.push({ name: target, matrix });
      else visit(target, matrix, depth + 1);
    }
  };
  if (root) visit(root, IDENTITY, 0);

  const files: Record<string, ProjectGeometryFile> = Object.create(null);
  let totalBytes = 0;
  /** Private names for dependencies, so they never shadow library files. */
  const privateName = (name: string) => `${STUDIO_DEPENDENCY_FOLDER}${name}`;
  function add(section: string, as: string, chain: Set<string>): boolean {
    const path = `parts/${as}`;
    if (files[path]) return true;
    if (chain.has(section) || chain.size > 48) return false;
    const lines: string[] = [], nested = new Set(chain).add(section);
    for (let line of sections.get(section)!) {
      const ref = reference(line);
      const target = ref?.reference.toLowerCase();
      if (ref && target && sections.has(target)) {
        try { normalizeReference(privateName(target)); } catch { return false; }
        if (!add(target, privateName(target), nested)) return false;
        line = [...line.trim().split(/\s+/).slice(0, 14), privateName(target)].join(" ");
      }
      lines.push(line);
    }
    const content = lines.join("\n");
    totalBytes += content.length;
    if (content.includes("\0") || content.length > IO_GEOMETRY_LIMITS.perFileBytes ||
      totalBytes > IO_GEOMETRY_LIMITS.totalBytes) return false;
    files[path] = {
      path, content, license: "Project-source", sourceArchivePath: "model2.ldr",
      sourceUrl: `urn:brickbuilder:io:model2.ldr#${encodeURIComponent(section)}`,
      author: content.match(/^\s*0\s+Author:\s*(.+)$/mi)?.[1].trim() || "Autor in der Projektdatei nicht angegeben",
    };
    return true;
  }

  for (const part of missing) {
    let name: string;
    try { name = normalizeReference(part.reference); } catch { continue; }
    const section = sections.has(name) ? name : placed.find(other => sections.has(other.name) &&
      other.matrix.every((value, index) => Math.abs(value - part.matrix[index]) < 1e-3))?.name;
    if (section) add(section, name, new Set());
  }
  return files;
}
