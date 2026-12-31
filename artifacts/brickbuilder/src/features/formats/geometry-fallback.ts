import type { ImportedModel } from "./types";
import type { Affine } from "./types";
import { normalizeReference } from "@workspace/ldraw-source";
import { PRINTED_GEOMETRY_EVIDENCE } from "../parts/bricklink-evidence";

const printedGeometryByBrickLinkId = new Map(
  PRINTED_GEOMETRY_EVIDENCE.map(evidence => [evidence.brickLinkId, `${evidence.ldrawId}.dat`]),
);

/** Exact, reviewed printed geometry; never derive a filename from a part number. */
export function printedGeometryReference(reference: string): string | undefined {
  let normalized: string;
  try { normalized = normalizeReference(reference); } catch { return undefined; }
  const partPath = normalized.replace(/^(?:parts|p)\//, "");
  if (partPath.includes("/")) return undefined;
  const id = partPath.replace(/\.dat$/i, "").replace(/^bl_/, "");
  return printedGeometryByBrickLinkId.get(id);
}

/**
 * Return only shape-preserving fallbacks supported by BrickLink's explicit
 * base-part + printed-pattern numbering, plus the reviewed 4079b molding mark.
 * Mold variants such as 2436c and 62821b are intentionally not reduced.
 */
export function baseGeometryFallback(reference: string): string | undefined {
  let normalized: string;
  try { normalized = normalizeReference(reference); } catch { return undefined; }
  const partPath = normalized.replace(/^(?:parts|p)\//, "");
  if (partPath.includes("/")) return undefined;
  let id = partPath.replace(/\.dat$/i, "");
  if (id.startsWith("bl_")) id = id.slice(3);

  if (id.toLowerCase() === "4079b") return "4079.dat";
  const printedPart = /^(\d+[a-z]?)pb\d+(?:c\d+)?$/i.exec(id);
  return printedPart ? `${printedPart[1]}.dat` : undefined;
}

export function isKnownGeometryRemapping(reference: string, mapped: string): boolean {
  return printedGeometryReference(reference) === mapped || baseGeometryFallback(reference) === mapped;
}

export function geometryReferenceFor(model: ImportedModel, reference: string): string {
  let normalized: string;
  try { normalized = normalizeReference(reference); } catch { return reference; }
  return model.geometryFallbacks?.[normalized] ?? reference;
}

/** Where Studio's own part differs from the library geometry used for it. */
export function studioFrameFor(model: ImportedModel, reference: string): Affine | undefined {
  if (model.format !== "io" || !model.geometryFrames) return undefined;
  try {
    const key = normalizeReference(reference);
    return Object.hasOwn(model.geometryFrames, key) ? model.geometryFrames[key] : undefined;
  } catch { return undefined; }
}

function sameGeometryFrames(a: ImportedModel, b: ImportedModel): boolean {
  const left = Object.entries(a.geometryFrames ?? {}), right = b.geometryFrames ?? {};
  return left.length === Object.keys(right).length &&
    left.every(([reference, frame]) => right[reference]?.join() === frame.join());
}

/** Whether both models derive the same geometry from equal source files. */
export function sameGeometryFallbacks(a: ImportedModel, b: ImportedModel): boolean {
  const left = Object.entries(a.geometryFallbacks ?? {}).sort(([x], [y]) => x.localeCompare(y));
  const right = Object.entries(b.geometryFallbacks ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(left) === JSON.stringify(right) && sameGeometryFrames(a, b);
}

