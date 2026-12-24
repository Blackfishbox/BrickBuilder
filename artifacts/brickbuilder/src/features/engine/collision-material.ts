import { Box3, Ray, Triangle, Vector3 } from "three";

const CELL = 0.05; // Studs (1 LDU).
const MAX_CELLS = 3_000_000, MAX_RASTER_TESTS = 20_000_000;

export interface OpenEdge { face: number; a: Vector3; b: Vector3 }

/** Local-space material test for surfaces that are not watertight.
 *
 * LDraw parts leave primitives such as studs and tubes open where they rest on
 * another face, so parity rays cannot tell inside from outside there. Instead,
 * flood the empty grid cells from outside the part: a point is air when it has
 * an unobstructed line to such a cell, otherwise it may be material. Cavities
 * that open to the outside therefore stay empty, while attached studs do not.
 *
 * Returns null if any open edge is at least one grid cell away from every other
 * face. That indicates a hole through which the flood could wrongly empty a
 * solid; narrower seams cannot pass the grid.
 */
export function materialClassifier(triangles: Triangle[], openEdges: OpenEdge[]):
  ((point: Vector3, tolerance: number) => boolean) | null {
  const bounds = new Box3();
  for (const t of triangles) bounds.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
  if (bounds.isEmpty()) return null;
  const size = bounds.getSize(new Vector3());
  let cell = CELL;
  const dimensions = () => size.toArray().map(n => Math.ceil(n / cell) + 5);
  while (dimensions().reduce((a, b) => a * b) > MAX_CELLS) cell *= 1.25;
  const [nx, ny, nz] = dimensions();
  // An irrational-looking offset keeps LDraw's integer planes off cell walls.
  const origin = bounds.min.clone().subScalar(cell * 2.0137);
  const index = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const coordinates = (p: Vector3) => [
    Math.floor((p.x - origin.x) / cell), Math.floor((p.y - origin.y) / cell), Math.floor((p.z - origin.z) / cell),
  ];
  // Very large slanted faces would make rasterization too slow; such parts keep
  // the coarser fallback.
  let work = 0;
  for (const t of triangles) {
    const [low, high] = [new Box3().setFromPoints([t.a, t.b, t.c])].flatMap(area => [coordinates(area.min), coordinates(area.max)]);
    work += (high[0] - low[0] + 1) * (high[1] - low[1] + 1) * (high[2] - low[2] + 1);
    if (work > MAX_RASTER_TESTS) return null;
  }
  const surface = new Map<number, number[]>();
  const box = new Box3(), normal = new Vector3();
  triangles.forEach((triangle, i) => {
    const area = new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).expandByScalar(1e-6);
    const [x0, y0, z0] = coordinates(area.min), [x1, y1, z1] = coordinates(area.max);
    // Most cells of a slanted face's bounds are far from its plane; rejecting
    // them arithmetically avoids the much costlier exact overlap test.
    triangle.getNormal(normal);
    const reach = (cell / 2 + 2e-6) * (Math.abs(normal.x) + Math.abs(normal.y) + Math.abs(normal.z));
    const offset = normal.dot(triangle.a);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      if (Math.abs(normal.x * (origin.x + (x + 0.5) * cell) + normal.y * (origin.y + (y + 0.5) * cell) +
        normal.z * (origin.z + (z + 0.5) * cell) - offset) > reach) continue;
      box.min.set(x, y, z).multiplyScalar(cell).add(origin).subScalar(1e-6);
      box.max.set(x + 1, y + 1, z + 1).multiplyScalar(cell).add(origin).addScalar(1e-6);
      if (!box.intersectsTriangle(triangle)) continue;
      const key = index(x, y, z), list = surface.get(key);
      if (list) list.push(i); else surface.set(key, [i]);
    }
  });
  const blocks = new Map<number, number[]>();
  /** Faces in the 3×3×3 cells around one cell. */
  const nearby = (x: number, y: number, z: number) => {
    const key = index(x, y, z);
    let block = blocks.get(key);
    if (block) return block;
    const found = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const i of surface.get(index(x + dx, y + dy, z + dz)) ?? []) found.add(i);
    }
    block = [...found];
    blocks.set(key, block);
    return block;
  };
  const closest = new Vector3();
  for (const edge of openEdges) {
    for (const at of [0.25, 0.5, 0.75]) {
      const sample = edge.a.clone().lerp(edge.b, at);
      const [x, y, z] = coordinates(sample);
      if (!nearby(x, y, z).some(i => i !== edge.face &&
        triangles[i].closestPointToPoint(sample, closest).distanceTo(sample) < cell)) return null;
    }
  }
  // Flood the empty cells; typed buffers keep large parts allocation-free.
  const total = nx * ny * nz, exterior = new Uint8Array(total), blocked = new Uint8Array(total);
  for (const key of surface.keys()) blocked[key] = 1;
  const queue = new Int32Array(total);
  let queued = 1;
  exterior[0] = 1;
  const visit = (next: number) => {
    if (exterior[next] || blocked[next]) return;
    exterior[next] = 1; queue[queued++] = next;
  };
  for (let head = 0; head < queued; head++) {
    const key = queue[head];
    const x = key % nx, y = Math.floor(key / nx) % ny, z = Math.floor(key / (nx * ny));
    if (x > 0) visit(key - 1);
    if (x < nx - 1) visit(key + 1);
    if (y > 0) visit(key - nx);
    if (y < ny - 1) visit(key + nx);
    if (z > 0) visit(key - nx * ny);
    if (z < nz - 1) visit(key + nx * ny);
  }
  const ray = new Ray(), hit = new Vector3();
  return (point, tolerance) => {
    if (!bounds.containsPoint(point)) return false;
    const [x, y, z] = coordinates(point);
    // Reached cells contain no surface at all: cheap, unambiguous air.
    if (exterior[index(x, y, z)]) return false;
    const faces = nearby(x, y, z);
    if (faces.some(i => triangles[i].closestPointToPoint(point, closest).distanceTo(point) <= tolerance)) return false;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (!exterior[index(x + dx, y + dy, z + dz)]) continue;
      const target = new Vector3(x + dx + 0.5, y + dy + 0.5, z + dz + 0.5).multiplyScalar(cell).add(origin);
      const length = point.distanceTo(target);
      ray.set(point, target.sub(point).normalize());
      // The line stays within the 3×3×3 block, whose faces were collected.
      if (!faces.some(i => {
        const t = triangles[i];
        return ray.intersectTriangle(t.a, t.b, t.c, false, hit) !== null && hit.distanceTo(point) <= length;
      })) return false;
    }
    return true;
  };
}
