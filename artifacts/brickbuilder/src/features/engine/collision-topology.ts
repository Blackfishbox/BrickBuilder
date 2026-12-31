import { Box3, Triangle, Vector3 } from "three";

// Below both diagnostic contact tolerances, but above Float32 primitive seams.
const WELD = 1e-5;
interface Edge { a: Vector3; b: Vector3; faces: number[] }

/** Match geometric edges, including coarse edges abutting several finer ones.
 * LDraw primitives need not share triangulation at their common boundary.
 * This repairs topology only: no holes are filled and no render faces change.
 */
export function collisionComponents(triangles: Triangle[], spend: () => void, repair = true) {
  const parents = triangles.map((_, i) => i);
  const find = (i: number): number => {
    while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; }
    return i;
  };
  const join = (a: number, b: number) => { parents[find(a)] = find(b); };
  const vertices = new Map<string, { id: string; point: Vector3 }>();
  // Numeric hashes avoid building strings for every corner. Equal hashes of
  // distant points do no harm: the coordinates decide.
  const buckets = new Map<number, { id: string; point: Vector3 }[]>();
  const known = new Map<number, { x: number; y: number; z: number; value: { id: string; point: Vector3 } }[]>();
  const hash = (x: number, y: number, z: number) =>
    Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  let vertexCount = 0;
  const vertex = (p: Vector3) => {
    if (!repair) {
      const exact = p.toArray().map(n => Math.round(n * 1e7)).join(",");
      let value = vertices.get(exact);
      if (!value) { value = { id: String(vertexCount++), point: p }; vertices.set(exact, value); }
      return value;
    }
    const x = Math.floor(p.x / WELD), y = Math.floor(p.y / WELD), z = Math.floor(p.z / WELD);
    const key = hash(x, y, z), exact = known.get(key) ?? [];
    const cached = exact.find(entry => entry.x === p.x && entry.y === p.y && entry.z === p.z);
    if (cached) return cached.value;
    if (!exact.length) known.set(key, exact);
    let value: { id: string; point: Vector3 } | undefined;
    for (let dx = -1; dx <= 1 && !value; dx++) for (let dy = -1; dy <= 1 && !value; dy++) for (let dz = -1; dz <= 1 && !value; dz++) {
      value = buckets.get(hash(x + dx, y + dy, z + dz))
        ?.find(candidate => candidate.point.distanceToSquared(p) <= WELD * WELD);
    }
    if (!value) {
      value = { id: String(vertexCount++), point: p };
      const bucket = buckets.get(key);
      if (bucket) bucket.push(value); else buckets.set(key, [value]);
    }
    exact.push({ x: p.x, y: p.y, z: p.z, value });
    return value;
  };
  const edges = new Map<string, Edge>(), unique = new Map<string, number>();
  triangles.forEach((triangle, i) => {
    if (repair) spend();
    const vertices = [triangle.a, triangle.b, triangle.c].map(vertex), keys = vertices.map(v => v.id);
    const faceKey = [...keys].sort().join("|"), duplicate = unique.get(faceKey);
    if (repair && duplicate !== undefined) { join(i, duplicate); return; }
    unique.set(faceKey, i);
    for (let j = 0; j < 3; j++) {
      const edgeKey = [keys[j], keys[(j + 1) % 3]].sort().join("|");
      const previous = edges.get(edgeKey);
      if (previous) { previous.faces.push(i); join(i, previous.faces[0]); }
      else edges.set(edgeKey, { a: vertices[j].point, b: vertices[(j + 1) % 3].point, faces: [i] });
    }
  });
  if (!repair) {
    // Preserve the strict legacy topology and work allowance for interactive
    // placement. Diagnostic certificates must not silently change snapping.
    const open = new Set([...edges.values()].filter(edge => edge.faces.length !== 2)
      .map(edge => find(edge.faces[0])));
    const groups = new Map<number, number[]>();
    triangles.forEach((_, i) => {
      const root = find(i), group = groups.get(root) ?? [];
      group.push(i); groups.set(root, group);
    });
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
  const odd: { face: number; a: Vector3; b: Vector3 }[] = [];
  const boundaries: { face: number; a: Vector3; b: Vector3; manifold: boolean }[] = [];
  const unmatched = [...edges.values()].filter(edge => edge.faces.length !== 2);
  const endpoints = [...new Set(unmatched.flatMap(edge => [vertex(edge.a), vertex(edge.b)]))];
  type Vertex = typeof endpoints[number];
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
    const direction = edge.b.clone().sub(edge.a), lengthSq = direction.lengthSq();
    if (lengthSq <= WELD * WELD) {
      edge.faces.forEach(face => {
        open.add(face); boundaries.push({ face, a: edge.a, b: edge.b, manifold: false });
      });
      continue;
    }
    const cuts = [{ at: 0, vertex: vertex(edge.a) }, { at: 1, vertex: vertex(edge.b) }];
    const box = new Box3().setFromPoints([edge.a, edge.b]).expandByScalar(WELD);
    const visit = (node: PointNode) => {
      spend();
      if (!box.intersectsBox(node.box)) return;
      if (node.children) { node.children.forEach(visit); return; }
      for (const p of node.points!) {
        spend();
        const at = p.point.clone().sub(edge.a).dot(direction) / lengthSq;
        if (at <= 0 || at >= 1) continue;
        if (edge.a.clone().addScaledVector(direction, at).distanceToSquared(p.point) <= WELD * WELD) {
          cuts.push({ at, vertex: p });
        }
      }
    };
    visit(root); cuts.sort((a, b) => a.at - b.at);
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1].vertex, b = cuts[i].vertex;
      if (a.id === b.id) continue;
      const key = [a.id, b.id].sort().join("|"), segment = segments.get(key);
      if (segment) segment.faces.push(...edge.faces);
      else segments.set(key, { a: a.point, b: b.point, faces: [...edge.faces] });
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
  triangles.forEach((_, i) => {
    const root = find(i), indices = groups.get(root) ?? [];
    indices.push(i); groups.set(root, indices);
  });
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
    const neighbors = new Map<string, string[]>(), points = new Map<string, Vector3>();
    for (const edge of edgeSet) {
      const a = vertex(edge.a), b = vertex(edge.b);
      for (const [p, q] of [[a, b], [b, a]]) {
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
    const neighbors = new Map<string, string[]>(), points = new Map<string, Vector3>();
    for (const edge of boundary) {
      const a = vertex(edge.a), b = vertex(edge.b);
      for (const [p, q] of [[a, b], [b, a]]) {
        const adjacent = neighbors.get(p.id) ?? [];
        adjacent.push(q.id); neighbors.set(p.id, adjacent); points.set(p.id, p.point);
      }
    }
    let loops: Vector3[][] | undefined;
    if (boundary.every(edge => edge.manifold) &&
        [...neighbors.values()].every(adjacent => adjacent.length === 2)) {
      loops = [];
      const seen = new Set<string>();
      for (const start of neighbors.keys()) {
        if (seen.has(start)) continue;
        const loop: Vector3[] = [];
        let current = start, previous = "";
        while (!seen.has(current)) {
          seen.add(current); loop.push(points.get(current)!);
          const next = neighbors.get(current)!.find(id => id !== previous)!;
          previous = current; current = next;
        }
        if (current !== start || loop.length < 3) { loops = undefined; break; }
        loops.push(loop);
      }
    }
    return { indices, closed: !openRoots.has(root), boundaries: boundary, loops, rims: cycles(oddByRoot.get(root) ?? []) };
  });
}
