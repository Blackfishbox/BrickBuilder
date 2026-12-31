import { Vector3 } from "three";
import { type Feature, primitiveFeatures } from "./geometry-evidence";
import type { Affine } from "../formats/types";
import { certifiedWinding } from "../formats/ldraw/headers";

// Recognize a regular triangulated cap and its entire extruded wall, not
// just bounds or a few vertices. Operate in part coordinates before IO offsets.
export function meshFeatures(text: string): Feature[] {
  if (text.length > 512_000) return [];
  const faces: Vector3[][] = [];
  const key = (v: Vector3) =>
    v
      .toArray()
      .map((n) => Math.round(n * 1000))
      .join(",");
  const incident = new Map<string, Vector3[][]>();
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*[34]\s/.test(line)) continue;
    const tokens = line.trim().split(/\s+/),
      n = Number(tokens[0]),
      coords = tokens.slice(2).map(Number);
    if (coords.length !== 3 * n || !coords.every(Number.isFinite) || faces.length >= 4096) return [];
    const face = Array.from({ length: n }, (_, i) => new Vector3().fromArray(coords, i * 3));
    faces.push(face);
    for (const v of face) {
      const id = key(v),
        list = incident.get(id) ?? [];
      list.push(face);
      incident.set(id, list);
    }
  }
  const cylinders: { path: string; matrix: Affine }[] = [];
  for (const [id, fan] of incident) {
    if (fan.length < 12 || fan.length > 48 || fan.some((f) => f.length !== 3)) continue;
    const p = fan[0].find((v) => key(v) === id)!;
    const ring = fan.map((f) => {
      const i = f.findIndex((v) => key(v) === id);
      return [f[(i + 1) % 3], f[(i + 2) % 3]];
    });

    const edges = new Set(ring.map((pair) => pair.map(key).sort().join("|")));
    if (edges.size !== fan.length) continue;
    const r = ring[0][0].distanceTo(p);
    if (Math.min(Math.abs(r - 4), Math.abs(r - 6)) > 0.001) continue;
    const normal = ring[0][0].clone().sub(p).cross(ring[0][1].clone().sub(p)).normalize();
    const points = new Map(ring.flat().map((v) => [key(v), v]));
    const chord = 2 * r * Math.sin(Math.PI / fan.length);
    if (
      points.size !== fan.length ||
      ring.some(([a, b]) => Math.abs(a.distanceTo(b) - chord) > 0.003) ||
      [...points.values()].some(
        (v) => Math.abs(v.distanceTo(p) - r) > 0.001 || Math.abs(v.clone().sub(p).dot(normal)) > 0.001,
      )
    )
      continue;
    const adjacent = (v: Vector3) => incident.get(key(v))!.filter((f) => !fan.includes(f));
    const start = ring[0][0];
    const offset = adjacent(start)
      .flat()
      .map((v) => v.clone().sub(start))
      .find((d) => d.length() >= 3.999 && d.clone().cross(normal).length() < 0.001);
    if (!offset) continue;
    // A blind recess can also end in a disc. Only infer an exposed cap;
    // a certified inward-facing fan or material beyond it is not a stud.
    const direction = offset.clone().normalize();
    const winding = certifiedWinding(text);
    if (winding && normal.dot(direction) * (winding === "CCW" ? 1 : -1) >= 0) continue;
    if (faces.some((f) => f.some((v) => v.clone().sub(p).dot(direction) < -0.001))) continue;
    const translated = (v: Vector3) => key(v.clone().add(offset));
    if (
      !ring.every(([a, b]) => {
        const corners = new Set([key(a), key(b), translated(a), translated(b)]);
        const walls = new Set([...adjacent(a), ...adjacent(b)].filter((f) => f.every((v) => corners.has(key(v)))));
        const covered = new Set([...walls].flat().map(key));
        return (
          covered.size === 4 && (walls.size === 1 || (walls.size === 2 && [...walls].every((f) => f.length === 3)))
        );
      })
    )
      continue;
    const y = offset.clone().normalize(),
      x = start.clone().sub(p).normalize().multiplyScalar(r),
      z = x.clone().cross(y);
    const matrix = (d: Vector3): Affine => [x.x, d.x, z.x, p.x, x.y, d.y, z.y, p.y, x.z, d.z, z.z, p.z];
    cylinders.push({ path: "p/4-4disc.dat", matrix: matrix(y) });
    if (r > 5 || id < translated(p)) cylinders.push({ path: "p/4-4cyli.dat", matrix: matrix(offset) });
  }
  return primitiveFeatures(cylinders);
}
