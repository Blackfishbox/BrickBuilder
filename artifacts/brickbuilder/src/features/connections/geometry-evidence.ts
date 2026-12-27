import { Matrix4, Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import { hierarchyRecords, shadowRecords } from "./dataset";

// Compare complete installed geometry, including all surfaces and transforms.
// Ignore paint, names and comments, but not winding directives or geometry.
function shape(text: string) {
  if (text.length > 512_000) return;
  const lines = text
    .toLowerCase()
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/\s+/g, " "))
    .filter((l) => /^[1-5] |^0 bfc /.test(l))
    .map((l) => l.replace(/^([1-5]) \S+ /, "$1 "));
  if (lines.some((l) => /^[134] /.test(l))) return lines.join("\n");
  return undefined;
}
const variants = new WeakMap<ImportedModel["resources"], Map<string, string | null>>();
export function equivalentInstalledPart(model: ImportedModel, path: string) {
  const file = model.resources[path];
  if (!file || !/^(parts|p)\/[^/]+\.dat$/.test(path)) return;
  const key = shape(file.content);
  if (!key) return;
  let index = variants.get(model.resources);
  if (!index) {
    index = new Map();
    const shadows = shadowRecords(),
      graph = hierarchyRecords();
    for (const [candidate, donor] of Object.entries(model.resources)) {
      if (
        !shadows[candidate] ||
        !graph[candidate] ||
        donor.license === "Project-source" ||
        !/^(parts|p)\/[^/]+\.dat$/.test(candidate) ||
        donor.sha256 !== graph[candidate].sha256
      )
        continue;
      const signature = shape(donor.content);
      if (signature) index.set(signature, index.has(signature) ? null : candidate);
    }
    variants.set(model.resources, index);
  }
  return index.get(key) ?? undefined;
}

export type Feature = { primitive: "stud" | "connhole" | "bar"; frame: Affine; length: number };
const near = (a: number, b: number) => Math.abs(a - b) < 0.001;
const same = (a: Vector3, b: Vector3) => a.distanceToSquared(b) < 1e-6;
function feature(primitive: Feature["primitive"], p: Vector3, y: Vector3, length: number): Feature {
  const x = new Vector3()
    .crossVectors(y, Math.abs(y.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0))
    .normalize();
  const z = new Vector3().crossVectors(x, y);
  return { primitive, length, frame: [x.x, y.x, z.x, p.x, x.y, y.y, z.y, p.y, x.z, y.z, z.z, p.z] };
}

// An isolated cylinder is not evidence. Require both counterbores or a
// complete matching end cap, including radius, plane and axis.
export function primitiveFeatures(refs: { path: string; matrix: Affine }[]): Feature[] {
  if (!refs.length || refs.length > 512) return [];
  const shapes = refs
    .map(({ path, matrix }) => {
      const m = new Matrix4().set(...matrix, 0, 0, 0, 1);
      const [x, y, z, p] = [0, 1, 2, 3].map((i) => new Vector3().setFromMatrixColumn(m, i));
      const r = x.length(),
        length = y.length();
      if (!length || !r || !near(r, z.length())) return;
      x.normalize();
      y.normalize();
      z.normalize();
      if (![x.dot(y), x.dot(z), y.dot(z)].every((v) => Math.abs(v) < 0.0002)) return;
      return { path, p, y, r, length };
    })
    .filter((s) => !!s);
  const found: Feature[] = [];
  for (const { path, p, y, r, length } of shapes) {
    if (path !== "p/4-4cyli.dat") continue;
    const end = p.clone().addScaledVector(y, length);
    const disc = (at: Vector3) =>
      shapes.some(
        (s) => s.path === "p/4-4disc.dat" && near(s.r, r) && same(s.p, at) && Math.abs(s.y.dot(y)) > 0.999999,
      );
    if (near(r, 6) && near(length, 16)) {
      const rim = (at: Vector3, sign: number) =>
        shapes.some(
          (s) =>
            s.path === "p/peghole.dat" &&
            near(s.r, 1) &&
            near(s.length, 1) &&
            same(s.p, at.clone().addScaledVector(y, -2 * sign)) &&
            s.y.dot(y) * sign > 0.999999,
        );
      if (rim(p, 1) && rim(end, -1) && !disc(p) && !disc(end))
        found.push(feature("connhole", p.clone().addScaledVector(y, 8), y, 20));
    } else if (near(r, 6) && near(length, 4) && disc(p) !== disc(end)) {
      found.push(feature("stud", disc(p) ? end : p, disc(p) ? y : y.clone().negate(), 4));
    } else if (near(r, 4) && length >= 8 && length <= 640 && disc(p) && disc(end)) {
      found.push(feature("bar", p.clone().addScaledVector(y, length / 2), y, length));
    }
  }
  return found;
}
