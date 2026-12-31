import { studioFrameFor } from "../formats/geometry-fallback";
import type { Affine, ImportedModel } from "../formats/types";
import type { Surface } from "./ldraw-geometry";

/** Bring library geometry into the part frame Studio uses for this model. */
export function applyStudioFrame(model: ImportedModel, reference: string, surfaces: Surface[]): void {
  const frame = studioFrameFor(model, reference);
  if (!frame) return;
  const transform = (values: Float32Array, origin: 0 | 1) => {
    for (let i = 0; i < values.length; i += 3) {
      const x = values[i], y = values[i + 1], z = values[i + 2];
      for (let row = 0; row < 3; row++) values[i + row] =
        frame[row * 4] * x + frame[row * 4 + 1] * y + frame[row * 4 + 2] * z + frame[row * 4 + 3] * origin;
    }
  };
  for (const surface of surfaces) {
    transform(surface.positions, 1); transform(surface.edges, 1); transform(surface.normals, 0);
    surface.studioFrame = frame;
  }
}

export function studioGeometryFrame(surfaces: Surface[]): Affine | undefined {
  return surfaces[0]?.studioFrame;
}

/** Keep connection metadata in the same local frame as converted geometry. */
export function studioGeometryOriginOffset(surfaces: Surface[]) {
  return surfaces[0]?.studioOriginOffset;
}

/**
 * Studio locates 70681 at the center of its three-stud footprint. The official
 * LDraw definition instead locates it at the stud-bearing end (local Z = 0).
 * Convert library geometry, not the IO occurrence's authoritative transform.
 */
export function alignStudioGeometryOrigin(model: ImportedModel, root: string, surfaces: Surface[]): void {
  if (model.format !== "io" || !/(?:^|\/)70681\.dat$/i.test(root)) return;
  const file = model.resources[root];
  // Embedded project meshes own their coordinate system. In particular, never
  // apply a second conversion to geometry already supplied by Studio itself.
  if (!file || file.license === "Project-source" ||
    !/^0\s+Name:\s*70681\.dat\s*$/im.test(file.content) ||
    !/^0\s+!LDRAW_ORG\s+(?:Unofficial_)?Part(?:\s|$)/im.test(file.content)) return;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const surface of surfaces) for (let i = 0; i < surface.positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], surface.positions[i + axis]);
      max[axis] = Math.max(max[axis], surface.positions[i + axis]);
    }
  }
  // Guard the reviewed official origin, rather than offsetting future library
  // revisions or a replacement definition with an already-centered footprint.
  if (min.some((value, axis) => Math.abs(value - [-10, -4, -50][axis]) > 0.01) ||
    max.some((value, axis) => Math.abs(value - [10, 24, 10][axis]) > 0.01)) return;
  for (const surface of surfaces) {
    for (let i = 2; i < surface.positions.length; i += 3) surface.positions[i] += 20;
    for (let i = 2; i < surface.edges.length; i += 3) surface.edges[i] += 20;
    surface.studioOriginOffset = [0, 0, 20];
  }
}
