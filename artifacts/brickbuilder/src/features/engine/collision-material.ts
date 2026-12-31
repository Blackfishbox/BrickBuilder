import { Box3, Ray, Triangle, Vector3 } from "three";
import { readFace, type Mesh } from "./collision-mesh";

/** Kinds of grid cells; two bits each. */
const UNREACHED = 0, EXTERIOR = 1, SURFACE = 2;
const MAX_BLOCKS = 4096, MAX_POOL = 1 << 18;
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
export function materialClassifier(mesh: Mesh, faceCount: number, openEdges: OpenEdge[]):
  ((point: Vector3, tolerance: number) => boolean) | null {
  const bounds = new Box3(), t = new Triangle(), area = new Box3();
  const faceArea = (face: number) => {
    readFace(mesh, face, t);
    return area.makeEmpty().expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
  };
  for (let face = 0; face < faceCount; face++) readFace(mesh, face, t), bounds.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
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
  for (let face = 0; face < faceCount; face++) {
    const { min, max } = faceArea(face), low = coordinates(min), high = coordinates(max);
    work += (high[0] - low[0] + 1) * (high[1] - low[1] + 1) * (high[2] - low[2] + 1);
    if (work > MAX_RASTER_TESTS) return null;
  }
  // Occupied cells and their faces as one sorted list of `cell * faceCount + face`.
  let entries = new Float64Array(1024), used = 0;
  const box = new Box3(), normal = new Vector3();
  for (let face = 0; face < faceCount; face++) {
    faceArea(face).expandByScalar(1e-6);
    const [x0, y0, z0] = coordinates(area.min), [x1, y1, z1] = coordinates(area.max);
    // Most cells of a slanted face's bounds are far from its plane; rejecting
    // them arithmetically avoids the much costlier exact overlap test.
    t.getNormal(normal);
    const reach = (cell / 2 + 2e-6) * (Math.abs(normal.x) + Math.abs(normal.y) + Math.abs(normal.z));
    const offset = normal.dot(t.a);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      if (Math.abs(normal.x * (origin.x + (x + 0.5) * cell) + normal.y * (origin.y + (y + 0.5) * cell) +
        normal.z * (origin.z + (z + 0.5) * cell) - offset) > reach) continue;
      box.min.set(x, y, z).multiplyScalar(cell).add(origin).subScalar(1e-6);
      box.max.set(x + 1, y + 1, z + 1).multiplyScalar(cell).add(origin).addScalar(1e-6);
      if (!box.intersectsTriangle(t)) continue;
      if (used === entries.length) { const grown = new Float64Array(used * 2); grown.set(entries); entries = grown; }
      entries[used++] = index(x, y, z) * faceCount + face;
    }
  }
  entries.subarray(0, used).sort();
  const total = nx * ny * nz, kinds = new Uint8Array((total + 3) >> 2);
  const kind = (key: number) => kinds[key >> 2] >> ((key & 3) << 1) & 3;
  const mark = (key: number, value: number) => { kinds[key >> 2] |= value << ((key & 3) << 1); };
  // Compressed rows: faces of `cells[i]` are `faces[starts[i]…starts[i + 1]]`.
  const faces = new Int32Array(used), cellList: number[] = [], startList: number[] = [];
  for (let i = 0; i < used; i++) {
    const key = Math.floor(entries[i] / faceCount);
    faces[i] = entries[i] - key * faceCount;
    if (cellList[cellList.length - 1] !== key) { cellList.push(key); startList.push(i); mark(key, SURFACE); }
  }
  startList.push(used);
  const cells = Int32Array.from(cellList), starts = Int32Array.from(startList);
  const rowOf = (key: number) => {
    let low = 0, high = cells.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (cells[middle] < key) low = middle + 1; else high = middle; }
    return low;
  };
  // One buffer for all lists, each preceded by its length: a buffer per cell
  // would need many times the memory of the few numbers in it.
  const blocks = new Map<number, number>(), found = new Set<number>();
  let pool = new Int32Array(0), pooled = 0;
  /** Position of the list of faces in the 3×3×3 cells around one cell. */
  const nearby = (x: number, y: number, z: number) => {
    const key = index(x, y, z);
    const known = blocks.get(key);
    if (known !== undefined) return known;
    found.clear();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const neighbor = index(x + dx, y + dy, z + dz);
      if (kind(neighbor) !== SURFACE) continue;
      const row = rowOf(neighbor);
      for (let i = starts[row]; i < starts[row + 1]; i++) found.add(faces[i]);
    }
    if (blocks.size >= MAX_BLOCKS || pooled > MAX_POOL) { blocks.clear(); pooled = 0; }
    const at = pooled, end = at + 1 + found.size;
    if (end > pool.length) {
      const grown = new Int32Array(Math.max(end, Math.ceil(pool.length * 1.5), 64));
      grown.set(pool.subarray(0, at)); pool = grown;
    }
    pool[pooled++] = found.size;
    for (const face of found) pool[pooled++] = face;
    blocks.set(key, at);
    return at;
  };
  const someFace = (list: number, test: (face: number) => boolean) => {
    for (let i = list + 1, end = i + pool[list]; i < end; i++) if (test(pool[i])) return true;
    return false;
  };
  const closest = new Vector3();
  for (const edge of openEdges) {
    for (const at of [0.25, 0.5, 0.75]) {
      const sample = edge.a.clone().lerp(edge.b, at);
      const [x, y, z] = coordinates(sample);
      if (!someFace(nearby(x, y, z), i => i !== edge.face &&
        readFace(mesh, i, t).closestPointToPoint(sample, closest).distanceTo(sample) < cell)) return null;
    }
  }
  // Flood the empty cells from outside. The frontier holds each cell once.
  let queue = new Int32Array(4096), head = 0, waiting = 1;
  mark(0, EXTERIOR);
  const visit = (next: number) => {
    if (kind(next) !== UNREACHED) return;
    mark(next, EXTERIOR);
    if (waiting === queue.length) {
      const grown = new Int32Array(waiting * 2);
      grown.set(queue.subarray(head)); grown.set(queue.subarray(0, head), waiting - head);
      queue = grown; head = 0;
    }
    queue[(head + waiting++) % queue.length] = next;
  };
  while (waiting) {
    const key = queue[head];
    head = (head + 1) % queue.length; waiting--;
    const x = key % nx, y = Math.floor(key / nx) % ny, z = Math.floor(key / (nx * ny));
    if (x > 0) visit(key - 1);
    if (x < nx - 1) visit(key + 1);
    if (y > 0) visit(key - nx);
    if (y < ny - 1) visit(key + nx);
    if (z > 0) visit(key - nx * ny);
    if (z < nz - 1) visit(key + nx * ny);
  }
  queue = new Int32Array(0);
  const ray = new Ray(), hit = new Vector3(), target = new Vector3();
  return (point, tolerance) => {
    if (!bounds.containsPoint(point)) return false;
    const [x, y, z] = coordinates(point);
    // Reached cells contain no surface at all: cheap, unambiguous air.
    if (kind(index(x, y, z)) === EXTERIOR) return false;
    const block = nearby(x, y, z);
    if (someFace(block, i => readFace(mesh, i, t).closestPointToPoint(point, closest).distanceTo(point) <= tolerance)) return false;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (kind(index(x + dx, y + dy, z + dz)) !== EXTERIOR) continue;
      target.set(x + dx + 0.5, y + dy + 0.5, z + dz + 0.5).multiplyScalar(cell).add(origin);
      const length = point.distanceTo(target);
      ray.set(point, target.sub(point).normalize());
      // The line stays within the 3×3×3 block, whose faces were collected.
      if (!someFace(block, i => {
        readFace(mesh, i, t);
        return ray.intersectTriangle(t.a, t.b, t.c, false, hit) !== null && hit.distanceTo(point) <= length;
      })) return false;
    }
    return true;
  };
}
