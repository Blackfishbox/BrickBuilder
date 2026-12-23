import { normalizeReference } from "@workspace/ldraw-source";
import { IDENTITY, multiply, referenceLine } from "../ldraw/parser";
import type { Affine, ImportedInstance, ProjectGeometryFile } from "../types";
import { IO_GEOMETRY_LIMITS } from "./assemblies";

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
  const privateName = (name: string) => `bbio/${name}`;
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
