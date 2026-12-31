import { Box3, Triangle, Vector3 } from "three";
import { faceCountOf, readFace, type Mesh } from "./collision-mesh";

// Below both diagnostic contact tolerances, but above Float32 primitive seams.
const WELD = 1e-5;
interface Vertex { id: number; point: Vector3 }
interface Edge { a: Vertex; b: Vertex; faces: number[] }

const hashOf = (x: number, y: number, z: number) =>
  Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
/** Slots of a hash table that is at most half full. */
const tableSize = (entries: number) => 2 ** Math.ceil(Math.log2(Math.max(1, entries) * 2));

/** Numbers equal corners, so that faces and edges can be compared by integers. */
function vertexIndex(capacity: number) {
  // Chains per slot; equal hashes of distant points do no harm because the
  // coordinates decide. Objects per corner would need many times the memory.
  const mask = tableSize(capacity) - 1;
  const knownSlots = new Int32Array(mask + 1), knownNext = new Int32Array(capacity), knownId = new Int32Array(capacity);
  const known = new Float64Array(capacity * 3);
  const slots = new Int32Array(mask + 1), next = new Int32Array(capacity), hashes = new Int32Array(capacity);
  const points = new Float64Array(capacity * 3);
  let knownCount = 0, count = 0;
  /** The first vertex of a grid cell that lies within the welding distance. */
  const close = (hash: number, p: Vector3): number => {
    for (let at = slots[hash & mask]; at; at = next[at - 1]) {
      if (hashes[at - 1] !== hash) continue;
      const i = (at - 1) * 3, dx = points[i] - p.x, dy = points[i + 1] - p.y, dz = points[i + 2] - p.z;
      if (dx * dx + dy * dy + dz * dz <= WELD * WELD) return at - 1;
    }
    return -1;
  };
  const add = (hash: number, p: Vector3): number => {
    p.toArray(points, count * 3); hashes[count] = hash;
    // Earlier vertices keep precedence.
    let last = slots[hash & mask];
    if (!last) slots[hash & mask] = count + 1;
    else { while (next[last - 1]) last = next[last - 1]; next[last - 1] = count + 1; }
    return count++;
  };
  const idOf = (p: Vector3): number => {
    const x = Math.floor(p.x / WELD), y = Math.floor(p.y / WELD), z = Math.floor(p.z / WELD);
    const hash = hashOf(x, y, z), slot = hash & mask;
    for (let at = knownSlots[slot]; at; at = knownNext[at - 1]) {
      const i = (at - 1) * 3;
      if (known[i] === p.x && known[i + 1] === p.y && known[i + 2] === p.z) return knownId[at - 1];
    }
    let id = -1;
    for (let dx = -1; dx <= 1 && id < 0; dx++) for (let dy = -1; dy <= 1 && id < 0; dy++) for (let dz = -1; dz <= 1 && id < 0; dz++) {
      id = close(hashOf(x + dx, y + dy, z + dz), p);
    }
    if (id < 0) id = add(hash, p);
    p.toArray(known, knownCount * 3); knownId[knownCount] = id;
    knownNext[knownCount] = knownSlots[slot]; knownSlots[slot] = ++knownCount;
    return id;
  };
  /** Only for the few vertices at open edges. */
  const objects = new Map<number, Vertex>();
  const vertex = (id: number): Vertex => {
    let value = objects.get(id);
    if (!value) objects.set(id, value = { id, point: new Vector3().fromArray(points, id * 3) });
    return value;
  };
  return { add, idOf, vertex };
}

/** Finds the entry with the same integers, or adds a new one. */
class IntegerKeys {
  private readonly mask: number;
  private readonly slots: Int32Array;
  readonly keys: Int32Array;
  count = 0;
  constructor(capacity: number, private readonly width: number) {
    this.mask = tableSize(capacity) - 1;
    this.slots = new Int32Array(this.mask + 1);
    this.keys = new Int32Array(capacity * width);
  }
  indexOf(a: number, b: number, c = 0): number {
    const { keys, slots, mask, width } = this;
    let hash = hashOf(a, b, c);
    hash = Math.imul(hash ^ hash >>> 15, 0x45d9f3b);
    for (let slot = (hash ^ hash >>> 13) & mask; ; slot = slot + 1 & mask) {
      const at = slots[slot] - 1, key = at * width;
      if (at < 0) {
        keys[this.count * width] = a; keys[this.count * width + 1] = b;
        if (width > 2) keys[this.count * width + 2] = c;
        slots[slot] = ++this.count;
        return this.count - 1;
      }
      if (keys[key] === a && keys[key + 1] === b && (width < 3 || keys[key + 2] === c)) return at;
    }
  }
}

/** Match geometric edges, including coarse edges abutting several finer ones.
 * LDraw primitives need not share triangulation at their common boundary.
 * This repairs topology only: no holes are filled and no render faces change.
 */
export function collisionComponents(mesh: Mesh, spend: () => void, repair = true) {
  const faceCount = faceCountOf(mesh), triangle = new Triangle();
  const parents = Int32Array.from({ length: faceCount }, (_, i) => i);
  const find = (i: number): number => {
    while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; }
    return i;
  };
  const join = (a: number, b: number) => { parents[find(a)] = find(b); };
  const { add, idOf, vertex } = vertexIndex(faceCount * 3), rounded = new Map<string, number>();
  const cornerId = (p: Vector3): number => {
    if (repair) return idOf(p);
    const exact = p.toArray().map(n => Math.round(n * 1e7)).join(",");
    let id = rounded.get(exact);
    if (id === undefined) rounded.set(exact, id = add(0, p));
    return id;
  };
  // Edges in the order of their first use, each with its first two faces.
  const uniqueFaces = new IntegerKeys(faceCount, 3), edgeKeys = new IntegerKeys(faceCount * 3, 2);
  const firstFace = new Int32Array(faceCount), start = new Int32Array(faceCount * 3), end = new Int32Array(faceCount * 3);
  const uses = new Int32Array(faceCount * 3), used = new Int32Array(faceCount * 6), further = new Map<number, number[]>();
  for (let i = 0; i < faceCount; i++) {
    if (repair) spend();
    readFace(mesh, i, triangle);
    const ids = [cornerId(triangle.a), cornerId(triangle.b), cornerId(triangle.c)];
    if (repair) {
      const [a, b, c] = [...ids].sort((x, y) => x - y), before = uniqueFaces.count, face = uniqueFaces.indexOf(a, b, c);
      if (face < before) { join(i, firstFace[face]); continue; }
      firstFace[face] = i;
    }
    for (let j = 0; j < 3; j++) {
      const a = ids[j], b = ids[(j + 1) % 3], edge = edgeKeys.indexOf(Math.min(a, b), Math.max(a, b));
      const use = uses[edge]++;
      if (!use) { start[edge] = a; end[edge] = b; }
      if (use < 2) used[edge * 2 + use] = i;
      else if (use === 2) further.set(edge, [i]); else further.get(edge)!.push(i);
      if (use) join(i, used[edge * 2]);
    }
  }
  if (!repair) {
    // Preserve the strict legacy topology and work allowance for interactive
    // placement. Diagnostic certificates must not silently change snapping.
    const open = new Set<number>();
    for (let edge = 0; edge < edgeKeys.count; edge++) if (uses[edge] !== 2) open.add(find(used[edge * 2]));
    const groups = new Map<number, number[]>();
    for (let i = 0; i < faceCount; i++) {
      const root = find(i), group = groups.get(root) ?? [];
      group.push(i); groups.set(root, group);
    }
    return [...groups].map(([root, indices]) => ({
      indices, closed: !open.has(root),
      boundaries: [] as { face: number; a: Vector3; b: Vector3; manifold: boolean }[],
      loops: undefined as Vector3[][] | undefined,
      rims: [] as Vector3[][] | null,
    }));
  }
  const open = new Set<number>();
  // Edges used by an odd number of faces are what keeps a surface from
  // enclosing a volume.
  const odd: { face: number; a: Vertex; b: Vertex }[] = [];
  const boundaries: { face: number; a: Vertex; b: Vertex; manifold: boolean }[] = [];
  const unmatched: Edge[] = [];
  for (let edge = 0; edge < edgeKeys.count; edge++) if (uses[edge] !== 2) unmatched.push({
    a: vertex(start[edge]), b: vertex(end[edge]), faces: [used[edge * 2],
      ...(uses[edge] > 2 ? [used[edge * 2 + 1], ...further.get(edge)!] : [])],
  });
  const endpoints = [...new Set(unmatched.flatMap(edge => [edge.a, edge.b]))];
  interface PointNode { box: Box3; points?: Vertex[]; children?: PointNode[] }
  const pointTree = (points: Vertex[]): PointNode => {
    spend();
    const box = new Box3().setFromPoints(points.map(p => p.point));
    if (points.length <= 8) return { box, points };
    const size = box.getSize(new Vector3());
    const axis = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
    points.sort((a, b) => a.point[axis] - b.point[axis]);
    const mid = Math.floor(points.length / 2);
    return { box, children: [pointTree(points.slice(0, mid)), pointTree(points.slice(mid))] };
  };
  const root = pointTree(endpoints), segments = new Map<string, Edge>();
  for (const edge of unmatched) {
    const from = edge.a.point, direction = edge.b.point.clone().sub(from), lengthSq = direction.lengthSq();
    if (lengthSq <= WELD * WELD) {
      edge.faces.forEach(face => {
        open.add(face); boundaries.push({ face, a: edge.a, b: edge.b, manifold: false });
      });
      continue;
    }
    const cuts = [{ at: 0, vertex: edge.a }, { at: 1, vertex: edge.b }];
    const box = new Box3().setFromPoints([from, edge.b.point]).expandByScalar(WELD);
    const visit = (node: PointNode) => {
      spend();
      if (!box.intersectsBox(node.box)) return;
      if (node.children) { node.children.forEach(visit); return; }
      for (const p of node.points!) {
        spend();
        const at = p.point.clone().sub(from).dot(direction) / lengthSq;
        if (at <= 0 || at >= 1) continue;
        if (from.clone().addScaledVector(direction, at).distanceToSquared(p.point) <= WELD * WELD) {
          cuts.push({ at, vertex: p });
        }
      }
    };
    visit(root); cuts.sort((a, b) => a.at - b.at);
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1].vertex, b = cuts[i].vertex;
      if (a.id === b.id) continue;
      const key = `${Math.min(a.id, b.id)}|${Math.max(a.id, b.id)}`, segment = segments.get(key);
      if (segment) segment.faces.push(...edge.faces);
      else segments.set(key, { a, b, faces: [...edge.faces] });
    }
  }
  for (const segment of segments.values()) {
    const faces = [...new Set(segment.faces)];
    if (segment.faces.length % 2 === 1) odd.push({ face: faces[0], a: segment.a, b: segment.b });
    if (faces.length === 2) join(faces[0], faces[1]);
    else faces.forEach(face => {
      open.add(face); boundaries.push({ face, a: segment.a, b: segment.b, manifold: faces.length === 1 });
    });
  }
  const groups = new Map<number, number[]>(), openRoots = new Set([...open].map(find));
  for (let i = 0; i < faceCount; i++) {
    const root = find(i), indices = groups.get(root) ?? [];
    indices.push(i); groups.set(root, indices);
  }
  const byRoot = new Map<number, typeof boundaries>();
  for (const boundary of boundaries) {
    const root = find(boundary.face), group = byRoot.get(root) ?? [];
    group.push(boundary); byRoot.set(root, group);
  }
  const oddByRoot = new Map<number, typeof odd>();
  for (const edge of odd) {
    const root = find(edge.face), group = oddByRoot.get(root) ?? [];
    group.push(edge); oddByRoot.set(root, group);
  }
  /** Split an edge set into simple cycles; null if it does not close up. */
  const cycles = (edgeSet: typeof odd): Vector3[][] | null => {
    const neighbors = new Map<number, number[]>(), points = new Map<number, Vector3>();
    for (const edge of edgeSet) {
      for (const [p, q] of [[edge.a, edge.b], [edge.b, edge.a]]) {
        const adjacent = neighbors.get(p.id) ?? [];
        adjacent.push(q.id); neighbors.set(p.id, adjacent); points.set(p.id, p.point);
      }
    }
    if ([...neighbors.values()].some(adjacent => adjacent.length % 2 !== 0)) return null;
    const result: Vector3[][] = [];
    for (const start of neighbors.keys()) {
      while (neighbors.get(start)!.length) {
        const path = [start], position = new Map([[start, 0]]);
        for (;;) {
          const current = path[path.length - 1], next = neighbors.get(current)!.pop();
          if (next === undefined) break;
          const back = neighbors.get(next)!;
          back.splice(back.indexOf(current), 1);
          const seen = position.get(next);
          if (seen === undefined) { position.set(next, path.length); path.push(next); continue; }
          // Rims touching at one vertex are separate simple loops.
          const loop = path.splice(seen + 1);
          loop.forEach(id => position.delete(id));
          result.push([next, ...loop].map(id => points.get(id)!));
        }
      }
    }
    return result;
  };
  return [...groups].map(([root, indices]) => {
    const boundary = byRoot.get(root) ?? [];
    const neighbors = new Map<number, number[]>(), points = new Map<number, Vector3>();
    for (const edge of boundary) {
      for (const [p, q] of [[edge.a, edge.b], [edge.b, edge.a]]) {
        const adjacent = neighbors.get(p.id) ?? [];
        adjacent.push(q.id); neighbors.set(p.id, adjacent); points.set(p.id, p.point);
      }
    }
    let loops: Vector3[][] | undefined;
    if (boundary.every(edge => edge.manifold) &&
        [...neighbors.values()].every(adjacent => adjacent.length === 2)) {
      loops = [];
      const seen = new Set<number>();
      for (const start of neighbors.keys()) {
        if (seen.has(start)) continue;
        const loop: Vector3[] = [];
        let current = start, previous = -1;
        while (!seen.has(current)) {
          seen.add(current); loop.push(points.get(current)!);
          const next = neighbors.get(current)!.find(id => id !== previous)!;
          previous = current; current = next;
        }
        if (current !== start || loop.length < 3) { loops = undefined; break; }
        loops.push(loop);
      }
    }
    return { indices, closed: !openRoots.has(root), boundaries: boundary.map(edge => ({ ...edge, a: edge.a.point, b: edge.b.point })), loops, rims: cycles(oddByRoot.get(root) ?? []) };
  });
}
