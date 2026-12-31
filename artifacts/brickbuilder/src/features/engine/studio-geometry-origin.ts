import { studioFrameFor } from "../formats/geometry-fallback";
import type { Affine, ImportedModel } from "../formats/types";
import type { Surface } from "./ldraw-geometry";

type Point = readonly [number, number, number];
interface ReviewedFrame { frame: Affine; min: Point; max: Point }

/**
 * Official parts whose origin is known to differ from Studio's. Unlike frames
 * recognized from a model, these also apply where nothing collides. The extents
 * identify the reviewed drawing, so a later library revision that is already
 * drawn around Studio's origin stays untouched.
 */
const REVIEWED_FRAMES: Readonly<Record<string, ReviewedFrame>> = {
  // Studio: center of the three-stud footprint; LDraw: its stud-bearing end.
  "70681": { frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 20], min: [-10, -4, -50], max: [10, 24, 10] },
};

function reviewedFrame(model: ImportedModel, root: string, surfaces: Surface[]): Affine | undefined {
  const id = /(?:^|\/)([^/]+)\.dat$/i.exec(root)?.[1].toLowerCase();
  if (model.format !== "io" || !id || !Object.hasOwn(REVIEWED_FRAMES, id)) return undefined;
  const file = model.resources[root], reviewed = REVIEWED_FRAMES[id];
  // Meshes embedded by Studio already use its frame.
  if (!file || file.license === "Project-source" ||
    /^0\s+Name:\s*(\S+)\.dat\s*$/im.exec(file.content)?.[1].toLowerCase() !== id ||
    !/^0\s+!LDRAW_ORG\s+(?:Unofficial_)?Part(?:\s|$)/im.test(file.content)) return undefined;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of surfaces) for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  const same = (a: number[], b: Point) => a.every((value, axis) => Math.abs(value - b[axis]) <= 0.01);
  return same(min, reviewed.min) && same(max, reviewed.max) ? reviewed.frame : undefined;
}

/** The frame that applies `first` and then `second`. */
function combine(first: Affine, second: Affine): Affine {
  return first.map((_, index) => {
    const row = index - index % 4, column = index % 4;
    return second[row] * first[column] + second[row + 1] * first[4 + column] + second[row + 2] * first[8 + column] +
      (column === 3 ? second[row + 3] : 0);
  }) as Affine;
}

/** Bring library geometry into the part frame Studio uses for this model. */
export function applyStudioFrame(model: ImportedModel, reference: string, root: string, surfaces: Surface[]): void {
  // A frame recognized from the model was measured on already reviewed geometry.
  const reviewed = reviewedFrame(model, root, surfaces), recognized = studioFrameFor(model, reference);
  const frame = reviewed && recognized ? combine(reviewed, recognized) : reviewed ?? recognized;
  if (!frame) return;
  const transform = (values: Float32Array, origin: 0 | 1) => {
    for (let i = 0; i < values.length; i += 3) {
      const x = values[i], y = values[i + 1], z = values[i + 2];
      for (let row = 0; row < 3; row++) values[i + row] =
        frame[row * 4] * x + frame[row * 4 + 1] * y + frame[row * 4 + 2] * z + frame[row * 4 + 3] * origin;
    }
  };
  for (const surface of surfaces) {
    // Computed on first use, which must happen before the positions change.
    const { normals } = surface;
    transform(surface.positions, 1); transform(surface.edges, 1); transform(normals, 0);
    surface.studioFrame = frame;
  }
}

/** Keeps connection metadata in the same local frame as converted geometry. */
export function studioGeometryFrame(surfaces: Surface[]): Affine | undefined {
  return surfaces[0]?.studioFrame;
}
