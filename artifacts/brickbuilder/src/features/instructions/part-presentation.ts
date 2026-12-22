import { candidates } from "@workspace/ldraw-source";
import type { Affine, ImportedModel } from "../formats/types";
import { IDENTITY, multiply, referenceLine } from "../formats/ldraw/parser";
import { geometryReferenceFor } from "../formats/geometry-fallback";
import { PART_PREVIEW_DIRECTION } from "../parts/thumbnails/camera";

/** Reviewed mold families with the same top silhouette and different underside connections. */
export const UNDERSIDE_VARIANT_FAMILIES: readonly (readonly string[])[] = [
  ["3794b", "15573"],
  ["2444", "10247"],
  ["3044a", "3044b", "3044c"],
  ["3245a", "3245b", "3245c"],
  ["6061a", "6061b"],
];

export function instructionPartId(reference: string): string {
  return reference.replaceAll("\\", "/").split("/").pop()!
    .replace(/\.dat$/i, "").replace(/^bl_/i, "").toLowerCase();
}

const turns = new WeakMap<ImportedModel["resources"], Map<string, boolean>>();
const REVERSE: Affine = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0];
// Also cover flattened project meshes, where original stud references are gone.
const REVIEWED_REAR_STUDS = new Set(["22885", "32952", "11211", "87087", "4070", "99207", "99781"]);

/** Turn rear-facing side studs towards the observer; keep vertical studs upright. */
export function instructionPartPresentation(model: ImportedModel, reference: string): Affine {
  let cache = turns.get(model.resources);
  if (!cache) { cache = new Map(); turns.set(model.resources, cache); }
  const geometry = geometryReferenceFor(model, reference);
  const key = `${reference}:${geometry}`;
  let reverse = cache.get(key);
  if (reverse === undefined) {
    let facing = 0, sideStuds = 0, budget = 30_000;
    const visit = (ref: string, matrix: Affine, ancestry: Set<string>) => {
      if (ancestry.size >= 32 || budget <= 0) return;
      const path = candidates(ref).find(path => Object.hasOwn(model.resources, path));
      if (!path || ancestry.has(path)) return;
      const next = new Set(ancestry); next.add(path);
      for (const line of model.resources[path].content.split(/\r?\n/)) {
        if (--budget <= 0) break;
        if (!/^1\s/.test(line.trim())) continue;
        try {
          const child = referenceLine(line), transform = multiply(matrix, child.matrix);
          const name = child.reference.replaceAll("\\", "/").split("/").pop()!;
          // External studs point along local -Y. Do not mistake underside tubes
          // (stud3, stud4, etc.) for outward-facing connection studs.
          if (/^(?:stud(?:2a?|6)?|stug2?-\d+x\d+)\.dat$/i.test(name)) {
            const x = -transform[1], y = -transform[5], z = -transform[9];
            if (Math.hypot(x, z) > Math.abs(y) * 2) {
              const group = /-(\d+)x(\d+)/i.exec(name);
              const weight = group ? Number(group[1]) * Number(group[2]) : 1;
              facing += (x * PART_PREVIEW_DIRECTION[0] + z * PART_PREVIEW_DIRECTION[2]) * weight / Math.hypot(x, z);
              sideStuds++;
            }
          } else visit(child.reference, transform, next);
        } catch { /* Incomplete source data must not prevent a part preview. */ }
      }
    };
    visit(geometry, IDENTITY, new Set());
    reverse = sideStuds ? facing < -0.01 : REVIEWED_REAR_STUDS.has(instructionPartId(reference));
    cache.set(key, reverse);
  }
  return [...(reverse ? REVERSE : IDENTITY)];
}
