import { Box3, Line3, Matrix4, Plane, Ray, Triangle, Vector3 } from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";
import type { Affine, ImportedModel } from "../formats/types";
import { compilePart, getCompiledPart, worldMatrix, type Surface } from "./ldraw-geometry";
import { collisionComponents } from "./collision-topology";
import { materialClassifier, type OpenEdge } from "./collision-material";
import { capTriangles } from "./collision-closure";
import { faceCountOf, faceTree, joinFaces, LEAF_FACES, meshOf, PlacedBoxes, readBox, readFace, type FaceTree, type Mesh } from "./collision-mesh";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";

/** Unknown is deliberately distinct from geometric clearance. */
export type CollisionResult = "overlap" | "clear" | "unknown";
interface Shape { mesh: Mesh; faces: ArrayLike<number>; tree: FaceTree; bounds: Box3; closed: boolean;
  solids?: Shape[]; cover?: Shape[]; unresolved?: Box3[];
  material?: (point: Vector3, tolerance: number) => boolean; flooded?: () => Shape | null }
interface Body { shape: Shape; matrix: Matrix4; inverse: Matrix4; boxes: PlacedBoxes; bounds: Box3;
  /** Bodies of components, reused between checks. */
  components: Map<Shape, Body> }
const shapes = new WeakMap<Surface[], Shape | null>();
const diagnosticShapes = new WeakMap<Surface[], Shape | null>();
const EPS = 0.0001; // Studs; matches the automatic stacking contact tolerance.
// Diagnostic contact precision: 0.05 LDU (0.02 mm), also used to recognize
// committed connectors. Rounded, nested Studio transforms must not turn a
// nominal face contact into a warning. Interactive placement keeps EPS.
const WARNING_CONTACT_TOLERANCE = 0.05 / 20;
// Nominal LDraw contact surfaces do not model manufacturing clearance.
// An open-shell crossing needs a witness inside both materials, not a sliver
// at a nominal contact: 0.05 mm per body, 0.1 mm combined contact allowance.
const WARNING_MATERIAL_MARGIN = 0.05 / 8;
// Open shells sharing no more than that allowance can never yield a witness
// inside both materials, so such a sliver is contact, not an open question.
const WARNING_CONTACT_ALLOWANCE = WARNING_MATERIAL_MARGIN * 2 + EPS;
const MAX_FACES = 20000, MAX_WORK = 100000, MAX_DEPTH_PROBES = 600;
const directions = [[0.37139, 0.55709, 0.74278], [-0.613, 0.217, 0.76], [0.433, -0.821, 0.372]]
  .map(v => new Vector3(...v).normalize());
class Budget {
  constructor(public left = MAX_WORK) {}
  spend(amount = 1) { this.left -= amount; if (this.left < 0) throw new Error("Collision work budget exhausted"); }
}

function shapeOf(mesh: Mesh, faces: ArrayLike<number>, closed: boolean): Shape {
  const tree = faceTree(mesh, faces);
  return { mesh, faces, tree, bounds: readBox(tree.boxes, 0, new Box3()), closed };
}

/** Separate from `shapeFor`: a function created there would keep all of its
 * temporary triangles alive. */
function floodedShape(shape: Shape, faceCount: number, openEdges: OpenEdge[]): () => Shape | null {
  let pending: OpenEdge[] | undefined = openEdges, flooded: Shape | null = null;
  return () => {
    if (!pending) return flooded;
    const material = materialClassifier(shape.mesh, faceCount, pending);
    pending = undefined;
    return flooded = material ? { ...shape, closed: true, material, flooded: undefined } : null;
  };
}

/** Shared with the renderer's compiled buffers, including across immutable edits.
 * Only watertight, two-manifold triangle soups may establish clearance. Open
 * meshes, non-manifold seams and excessive complexity retain conservative bounds.
 */
function shapeFor(model: ImportedModel, reference: string, budget: Budget): Shape | null {
  const surfaces = getCompiledPart(model, reference) ?? compilePart(model, reference, "16");
  const cache = budget.left === Infinity ? diagnosticShapes : shapes;
  if (cache.has(surfaces)) return cache.get(surfaces)!;
  const faceCount = surfaces.reduce((n, s) => n + s.positions.length / 9, 0);
  if (budget.left !== Infinity && faceCount > MAX_FACES) {
    cache.set(surfaces, null); return null;
  }
  // Cold preparation is part of the same per-placement budget too. A crowd
  // of previously unseen parts must not each receive a fresh build allowance.
  budget.spend(faceCount * 2);
  const triangle = new Triangle(), buffers = surfaces.map(surface => surface.positions);
  const all = meshOf([], joinFaces(buffers), 1 / 20), keep = new Uint8Array(faceCount);
  // Keep a well-scaled local coordinate system; the instance carries the
  // original affine transform, including reflections and non-uniform scales.
  for (let face = 0; face < faceCount; face++) keep[face] = readFace(all, face, triangle).getArea() < 1e-14 ? 0 : 1;
  // One mesh instead of objects per face: a part can have 100,000 faces.
  // The renderer's buffer is shared where possible.
  const own = meshOf([], joinFaces([all.source], keep), 1 / 20), ownCount = faceCountOf(own);
  const topology = collisionComponents(own, () => budget.spend(), budget.left === Infinity);
  let closed = topology.every(component => component.closed);
  // LDraw parts often combine overlapping primitive shells. Global parity
  // would incorrectly subtract their intersection (XOR instead of union).
  // Accept independent shells only when their bounds are entirely disjoint.
  // Nested shells and touching/overlapping envelopes are unsupported rather
  // than silently interpreted as empty space. Connect by EDGES, not vertices:
  // shells touching at a single vertex must still receive this safeguard.
  const boxes = topology.map(component => {
    const box = new Box3();
    for (const i of component.indices) {
      const { a, b, c } = readFace(own, i, triangle);
      box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
    }
    return box;
  });
  const sorted = [...boxes].sort((a, b) => a.min.x - b.min.x);
  for (let i = 0; closed && i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].min.x <= sorted[i].max.x; j++) {
      budget.spend();
      if (sorted[i].intersectsBox(sorted[j])) { closed = false; break; }
    }
  }
  // Clearance uses a closed stand-in for each open component. Ordinary LDraw
  // studs/tubes end at a planar attachment seam, rather than a cap mesh: cap
  // those rims and keep cavities. Non-planar rims fall back to the convex hull,
  // which only ever adds material. Disjoint stand-ins certify clearance;
  // intersecting ones prove nothing. Flat sheets stay unknown.
  const unresolved: Box3[] = [], stands: { faces: number[]; closed: boolean }[] = [];
  const extra: Triangle[] = [], covered = !closed && budget.left === Infinity;
  const append = (added: Triangle[]) => added.map(triangle => ownCount + extra.push(triangle) - 1);
  if (covered) topology.forEach((component, i) => {
    if (component.closed) { stands.push({ faces: component.indices, closed: true }); return; }
    // A flat sheet bounds no volume of its own, so nothing can be certified.
    const normal = readFace(own, component.indices[0], triangle).getNormal(new Vector3()), origin = triangle.a.clone();
    const flat = component.indices.every(index => {
      const { a, b, c } = readFace(own, index, triangle);
      return [a, b, c].every(p => Math.abs(normal.dot(p.sub(origin))) < EPS);
    });
    if (flat) { unresolved.push(boxes[i]); return; }
    const caps = component.rims && capTriangles(component.rims);
    if (caps) { stands.push({ faces: [...component.indices, ...append(caps)], closed: false }); return; }
    // Curved rims: the convex hull still contains all possible material.
    const unique = new Map(component.indices.flatMap(index => {
      const { a, b, c } = readFace(own, index, new Triangle());
      return [a, b, c].map(p => [p.toArray().join(","), p] as const);
    }));
    const geometry = new ConvexGeometry([...unique.values()]);
    try {
      const positions = geometry.getAttribute("position"), hull: Triangle[] = [];
      for (let i = 0; i < positions.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map(j => new Vector3().fromBufferAttribute(positions, i + j));
        hull.push(new Triangle(a, b, c));
      }
      if (hull.length >= 4) stands.push({ faces: append(hull), closed: false }); else unresolved.push(boxes[i]);
    } finally { geometry.dispose(); }
  });
  if (!ownCount) { cache.set(surfaces, null); return null; }
  // Stand-ins share the buffer of the part's own faces.
  const mesh = meshOf(extra, own.source, own.scale);
  const shape = shapeOf(mesh, Int32Array.from({ length: ownCount }, (_, i) => i), closed);
  if (covered) {
    const cover = stands.map(stand => ({ own: stand.closed, shape: shapeOf(mesh, Int32Array.from(stand.faces), true) }));
    shape.cover = cover.map(stand => stand.shape);
    shape.unresolved = unresolved;
    // Independently closed components also serve containment checks when an
    // otherwise usable LDraw surface has open seams or overlapping shells.
    shape.solids = cover.filter(stand => stand.own).map(stand => stand.shape);
    // Built on demand: only pairs the cheap stand-ins cannot separate need it.
    const openEdges = topology.flatMap(component => component.boundaries.filter(edge => edge.manifold))
      .map(({ face, a, b }) => ({ face, a, b }));
    shape.flooded = floodedShape(shape, ownCount, openEdges);
  } else if (!closed) {
    shape.solids = topology.filter(component => component.closed)
      .map(component => shapeOf(mesh, Int32Array.from(component.indices), true));
  }
  cache.set(surfaces, shape); return shape;
}

function body(shape: Shape, affine: Affine): Body | null {
  const matrix = worldMatrix(affine).multiply(new Matrix4().makeScale(20, 20, 20));
  return bodyFromMatrix(shape, matrix);
}
function bodyFromMatrix(shape: Shape, matrix: Matrix4): Body | null {
  if (Math.abs(matrix.determinant()) < 1e-12) return null;
  return placedBody(shape, matrix, matrix.clone().invert());
}
function placedBody(shape: Shape, matrix: Matrix4, inverse: Matrix4): Body {
  const boxes = new PlacedBoxes(shape.tree, matrix);
  return { shape, matrix, inverse, boxes, bounds: boxes.read(0, new Box3()), components: new Map() };
}
/** A component shares its part's transform. */
function componentBody(shape: Shape, part: Body): Body {
  let component = part.components.get(shape);
  if (!component) { component = placedBody(shape, part.matrix, part.inverse); part.components.set(shape, component); }
  return component;
}
/** Read a face at its place in the world into a reused triangle. */
function worldFace(body: Body, face: number, target: Triangle): Triangle {
  readFace(body.shape.mesh, face, target);
  target.a.applyMatrix4(body.matrix); target.b.applyMatrix4(body.matrix); target.c.applyMatrix4(body.matrix);
  return target;
}

/** The placed faces of one leaf. Recomputing them for every visited leaf is
 * cheap; keeping them for whole parts took most of the memory of a check. */
class Leaf {
  private triangles = Array.from({ length: LEAF_FACES }, () => new Triangle());
  private boxes = Array.from({ length: LEAF_FACES }, () => new Box3());
  private node = -1;
  count = 0;
  reset() { this.node = -1; }
  load(body: Body, node: number) {
    if (this.node === node) return;
    const { start, end, order } = body.shape.tree;
    this.node = node; this.count = end[node] - start[node];
    for (let i = 0; i < this.count; i++) {
      const { a, b, c } = worldFace(body, order[start[node] + i], this.triangles[i]);
      this.boxes[i].makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
    }
  }
  triangle(i: number) { return this.triangles[i]; }
  box(i: number) { return this.boxes[i]; }
}
const leafA = new Leaf(), leafB = new Leaf();

/** Whether `test` holds for any two faces whose bounds intersect. The triangles
 * are reused afterwards. `test` must not start another traversal. */
function someFacePair(a: Body, b: Body, budget: Budget, test: (at: Triangle, bt: Triangle) => boolean,
  stopped?: () => boolean): boolean {
  leafA.reset(); leafB.reset();
  const aSecond = a.shape.tree.second, bSecond = b.shape.tree.second;
  const visit = (an: number, bn: number): boolean => {
    budget.spend();
    if (stopped?.() || !a.boxes.intersects(an, b.boxes, bn)) return false;
    if (aSecond[an]) return visit(an + 1, bn) || visit(aSecond[an], bn);
    if (bSecond[bn]) return visit(an, bn + 1) || visit(an, bSecond[bn]);
    leafA.load(a, an); leafB.load(b, bn);
    for (let i = 0; i < leafA.count; i++) for (let j = 0; j < leafB.count; j++) {
      budget.spend();
      if (leafA.box(i).intersectsBox(leafB.box(j)) && test(leafA.triangle(i), leafB.triangle(j))) return true;
    }
    return false;
  };
  return visit(0, 0);
}

const localPoint = new Vector3(), hitPoint = new Vector3(), barycentric = new Vector3(), column = new Vector3();
const localRay = new Ray(), nodeBox = new Box3(), localTriangle = new Triangle(), hits: number[] = [];
/** Squared distance from a point to a triangle's bounds, a cheap lower limit. */
function boundsDistanceSq(p: Vector3, { a, b, c }: Triangle): number {
  const dx = Math.max(Math.min(a.x, b.x, c.x) - p.x, 0, p.x - Math.max(a.x, b.x, c.x));
  const dy = Math.max(Math.min(a.y, b.y, c.y) - p.y, 0, p.y - Math.max(a.y, b.y, c.y));
  const dz = Math.max(Math.min(a.z, b.z, c.z) - p.z, 0, p.z - Math.max(a.z, b.z, c.z));
  return dx * dx + dy * dy + dz * dz;
}
/** Whether the triangle comes within `reach` of the point. */
const touches = (triangle: Triangle, p: Vector3, reach: number) =>
  boundsDistanceSq(p, triangle) <= reach * reach * 1.001 &&
  triangle.closestPointToPoint(p, hitPoint).distanceTo(p) <= reach;

/** Strict interior, never counting a face/edge/vertex as solid penetration.
 * Ray hits on triangulation seams are retried rather than double-counted.
 */
function inside(point: Vector3, body: Body, budget: Budget, consensus = false,
  rays = directions, contactTolerance = EPS): boolean {
  const { shape, inverse } = body, { mesh, tree } = shape;
  const p = localPoint.copy(point).applyMatrix4(inverse);
  if (!shape.bounds.containsPoint(p)) return false;
  const tolerance = contactTolerance * Math.max(column.setFromMatrixColumn(inverse, 0).length(),
    column.setFromMatrixColumn(inverse, 1).length(), column.setFromMatrixColumn(inverse, 2).length());
  if (shape.material) return shape.material(p, tolerance);
  let interiorVotes = 0;
  for (const direction of rays) {
    const ray = localRay.set(p, direction);
    let ambiguous = false;
    hits.length = 0;
    const visit = (node: number) => {
      budget.spend();
      // An ambiguous ray is discarded; only limited budgets still count its work.
      if (ambiguous && budget.left === Infinity) return;
      if (!ray.intersectsBox(readBox(tree.boxes, node, nodeBox).expandByScalar(tolerance))) return;
      if (tree.second[node]) { visit(node + 1); visit(tree.second[node]); return; }
      for (let i = tree.start[node]; i < tree.end[node]; i++) {
        budget.spend();
        const triangle = readFace(mesh, tree.order[i], localTriangle);
        if (touches(triangle, p, tolerance)) { ambiguous = true; continue; }
        if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, hitPoint)) continue;
        const bary = triangle.getBarycoord(hitPoint, barycentric);
        if (!bary || Math.min(bary.x, bary.y, bary.z) < 1e-8) { ambiguous = true; continue; }
        hits.push(p.distanceTo(hitPoint));
      }
    };
    visit(0);
    // Boundary points are rejected by every direction. For an unlucky edge
    // hit use another ray; a genuinely ambiguous query falls back to bounds.
    if (!ambiguous) {
      hits.sort((a, b) => a - b);
      // Contact tolerance is NOT a duplicate-hit tolerance. Merging a nearby
      // entry and exit invents an interior just outside a grazing thin wall.
      const enclosed = hits.filter((v, i) => i === 0 || v - hits[i - 1] > 1e-9).length % 2 === 1;
      if (!consensus || !enclosed) return enclosed;
      interiorVotes++;
      continue;
    }
    // Distinguish a boundary from an unlucky distant ray hit.
    const near = (node: number): boolean => {
      budget.spend();
      if (readBox(tree.boxes, node, nodeBox).distanceToPoint(p) > tolerance) return false;
      if (tree.second[node]) return near(node + 1) || near(tree.second[node]);
      for (let i = tree.start[node]; i < tree.end[node]; i++) {
        budget.spend();
        if (touches(readFace(mesh, tree.order[i], localTriangle), p, tolerance)) return true;
      }
      return false;
    };
    if (near(0)) return false;
  }
  if (consensus && interiorVotes === rays.length) return true;
  throw new Error("Ambiguous solid parity");
}

const normalA = new Vector3(), normalB = new Vector3(), crossed = new Vector3(), planeA = new Plane(), planeB = new Plane();
function beside({ a, b, c }: Triangle, plane: Plane): boolean {
  const x = plane.distanceToPoint(a), y = plane.distanceToPoint(b), z = plane.distanceToPoint(c);
  return x >= 1e-9 && y >= 1e-9 && z >= 1e-9 || x <= -1e-9 && y <= -1e-9 && z <= -1e-9;
}

/** The common segment of non-coplanar triangles, or the centroid of their
 * coplanar overlap polygon. Testing both sides handles coincident solids while
 * rejecting face-only contact, independent of LDraw winding/BFC conventions.
 */
function intersection(a: Triangle, b: Triangle, endpoints?: Vector3[]): Vector3 | null {
  const na = a.getNormal(normalA), nb = b.getNormal(normalB);
  const pa = planeA.setFromNormalAndCoplanarPoint(na, a.a), pb = planeB.setFromNormalAndCoplanarPoint(nb, b.a);
  const parallel = crossed.crossVectors(na, nb).lengthSq() < 1e-14;
  // Most candidates end here: one triangle lies entirely beside the other's plane.
  if (!parallel && (beside(a, pb) || beside(b, pa))) return null;
  const av = [a.a, a.b, a.c], bv = [b.a, b.b, b.c];
  if (parallel) {
    if (Math.abs(pb.distanceToPoint(a.a)) > EPS / 10) return null;
    let polygon = av.map(v => v.clone());
    for (let i = 0; i < 3 && polygon.length; i++) {
      const start = bv[i], end = bv[(i + 1) % 3];
      const inward = new Vector3().crossVectors(nb, end.clone().sub(start)).normalize();
      const output: Vector3[] = [];
      for (let j = 0; j < polygon.length; j++) {
        const p = polygon[j], q = polygon[(j + 1) % polygon.length];
        const d = inward.dot(p.clone().sub(start)), e = inward.dot(q.clone().sub(start));
        if (d >= 0) output.push(p);
        if ((d < 0) !== (e < 0)) output.push(p.clone().lerp(q, d / (d - e)));
      }
      polygon = output;
    }
    return polygon.length ? polygon.reduce((sum, v) => sum.add(v), new Vector3()).divideScalar(polygon.length) : null;
  }
  const slice = (vertices: Vector3[], plane: Plane): Vector3[] => {
    const points: Vector3[] = [];
    for (let i = 0; i < 3; i++) {
      const p = vertices[i], q = vertices[(i + 1) % 3], d = plane.distanceToPoint(p), e = plane.distanceToPoint(q);
      if (Math.abs(d) < 1e-9) points.push(p.clone());
      if (d * e < 0) points.push(p.clone().lerp(q, d / (d - e)));
    }
    return points;
  };
  const aa = slice(av, pb), bb = slice(bv, pa);
  if (!aa.length || !bb.length) return null;
  const axis = new Vector3().crossVectors(na, nb).normalize();
  const range = (vs: Vector3[]) => vs.map(v => v.dot(axis)).sort((x, y) => x - y);
  const ar = range(aa), br = range(bb), low = Math.max(ar[0], br[0]), high = Math.min(ar.at(-1)!, br.at(-1)!);
  if (high < low - 1e-9) return null;
  if (endpoints) {
    endpoints.push(aa[0].clone().addScaledVector(axis, low - aa[0].dot(axis)));
    endpoints.push(aa[0].clone().addScaledVector(axis, high - aa[0].dot(axis)));
  }
  return aa[0].clone().addScaledVector(axis, (low + high) / 2 - aa[0].dot(axis));
}

function overlaps(a: Body, b: Body, budget: Budget, allowed?: (point: Vector3) => boolean,
  contactTolerance = EPS): boolean {
  const within = (p: Vector3, target: Body) => inside(p, target, budget, false, directions, contactTolerance);
  // Points outside either part's bounds cannot be shared; reject them first.
  // Probes sit beside `near`'s own surface, so ask the other part first: it
  // rejects them more cheaply and far more often.
  const aBounds = a.bounds, bBounds = b.bounds, probe = new Vector3(), unit = new Vector3();
  const commonInterior = (p: Vector3, near?: Body) => aBounds.containsPoint(p) && bBounds.containsPoint(p) &&
    !allowed?.(p) && within(p, near === a ? b : a) && within(p, near === a ? a : b);
  const probes = (p: Vector3, normals: Vector3[], near?: Body): boolean => {
    for (const n of normals) for (const sign of [-1, 1]) {
      if (n.lengthSq() <= 1e-16) continue;
      unit.copy(n).normalize();
      if (commonInterior(probe.copy(p).addScaledVector(unit, contactTolerance * 1.1 * sign), near) ||
        commonInterior(probe.copy(p).addScaledVector(unit, contactTolerance * 4 * sign), near)) return true;
    }
    return false;
  };
  if (someFacePair(a, b, budget, (at, bt) => {
    const p = intersection(at, bt);
    if (!p) return false;
    const na = at.getNormal(new Vector3()), nb = bt.getNormal(new Vector3());
    return probes(p, [na, nb, na.clone().add(nb), na.clone().sub(nb)]);
  })) return true;
  // No surface crossing: test every disconnected component, not a fixed
  // sample of 32 faces that could miss a small fully enclosed solid.
  const triangle = new Triangle(), center = new Vector3(), normals = [new Vector3()];
  for (const [source, target] of [[a, b], [b, a]]) for (let i = 0; i < source.shape.faces.length; i++) {
    budget.spend();
    worldFace(source, source.shape.faces[i], triangle).getMidpoint(center);
    if (!allowed?.(center) && within(center, target)) return true;
    triangle.getNormal(normals[0]);
    if (probes(center, normals, source)) return true;
  }
  return false;
}

const placedTriangle = new Triangle();
/** Reject nominal surface slivers and require unambiguous material evidence. */
function warningMaterial(point: Vector3, part: Body, budget: Budget): boolean {
  try {
    const { tree } = part.shape;
    const nearSurface = (node: number): boolean => {
      budget.spend();
      if (part.boxes.distanceTo(node, point) > WARNING_MATERIAL_MARGIN) return false;
      if (tree.second[node]) return nearSurface(node + 1) || nearSurface(tree.second[node]);
      for (let i = tree.start[node]; i < tree.end[node]; i++) {
        budget.spend();
        if (touches(worldFace(part, tree.order[i], placedTriangle), point, WARNING_MATERIAL_MARGIN)) return true;
      }
      return false;
    };
    if (nearSurface(0)) return false;
    return part.shape.closed ? inside(point, part, budget) :
      inside(point, part, budget, true) &&
      inside(point, part, budget, true, directions.map(direction => direction.clone().negate()));
  } catch {
    // An ambiguous witness does not skip later faces in this pair.
    return false;
  }
}

/** A transverse crossing of face interiors proves surface penetration even
 * when an LDraw shell is open. Coplanar faces, shared edges and tangencies do
 * not. Absence of a crossing cannot prove clearance for an open mesh.
 */
function surfacesCross(a: Body, b: Body, budget: Budget, allowed?: (point: Vector3) => boolean,
  tolerance = EPS, requireMaterial = false): boolean {
  const crosses = (at: Triangle, bt: Triangle): boolean => {
    const na = at.getNormal(new Vector3()), nb = bt.getNormal(new Vector3());
    const sine = new Vector3().crossVectors(na, nb).length();
    if (sine < 1e-5) return false;
    const straddles = (triangle: Triangle, plane: Plane) => {
      const distances = [triangle.a, triangle.b, triangle.c].map(v => plane.distanceToPoint(v));
      return Math.min(...distances) < -tolerance && Math.max(...distances) > tolerance;
    };
    if (!straddles(at, new Plane().setFromNormalAndCoplanarPoint(nb, bt.a)) ||
        !straddles(bt, new Plane().setFromNormalAndCoplanarPoint(na, at.a))) return false;
    const endpoints: Vector3[] = [];
    const point = intersection(at, bt, allowed ? endpoints : undefined);
    if (!point) return false;
    if (allowed?.(point) && endpoints.every(p => allowed(p))) return false;
    const interior = (triangle: Triangle) => {
      const bary = triangle.getBarycoord(point, new Vector3());
      if (!bary || Math.min(bary.x, bary.y, bary.z) <= 0) return false;
      // Barycentric fractions are not distances: on a large face, a rounded
      // Studio transform can move mere face contact past the old 1e-6 cutoff.
      // Apply the existing world-space contact tolerance at the crossing too,
      // not just to vertices straddling the other face's infinite plane.
      const vertices = [triangle.a, triangle.b, triangle.c];
      return vertices.every((v, i) => new Line3(v, vertices[(i + 1) % 3])
        .closestPointToPoint(point, true, new Vector3()).distanceTo(point) * (requireMaterial ? sine : 1) > tolerance);
    };
    if (!interior(at) || !interior(bt)) return false;
    if (!requireMaterial) return true;
    // An open LDraw shell may include internal/cavity surfaces. Their crossing
    // alone does not establish shared plastic. Require a common material
    // witness, enclosed in both directions of all three independent rays.
    for (const normal of [na, nb, na.clone().add(nb), na.clone().sub(nb)]) {
      if (normal.lengthSq() < 1e-16) continue;
      normal.normalize();
      for (const distance of [WARNING_MATERIAL_MARGIN * 2, WARNING_MATERIAL_MARGIN * 4]) for (const sign of [-1, 1]) {
        const probe = point.clone().addScaledVector(normal, distance * sign);
        if (!allowed?.(probe) && warningMaterial(probe, a, budget) && warningMaterial(probe, b, budget)) return true;
      }
    }
    return false;
  };
  return someFacePair(a, b, budget, crosses);
}

/** Whether some point lies at least `depth` studs inside both parts. No movement
 * shorter than twice that depth can then separate them. Probes start at surface
 * crossings and face centers, so a negative answer proves nothing.
 */
function sharesDepth(a: Body, b: Body, budget: Budget, depth: number, allowed?: (point: Vector3) => boolean): boolean {
  const common = a.bounds.clone().intersect(b.bounds);
  const size = common.getSize(new Vector3());
  if (common.isEmpty() || Math.min(size.x, size.y, size.z) < depth * 2) return false;
  common.expandByScalar(-depth);
  let probes = MAX_DEPTH_PROBES;
  const deep = (point: Vector3) => {
    if (!common.containsPoint(point) || allowed?.(point) || probes-- <= 0) return false;
    try { return inside(point, a, budget, false, directions, depth) && inside(point, b, budget, false, directions, depth); }
    catch { return false; }
  };
  if (someFacePair(a, b, budget, (at, bt) => {
    const point = intersection(at, bt);
    if (!point) return false;
    const na = at.getNormal(new Vector3()), nb = bt.getNormal(new Vector3());
    for (const s of [-1, 1]) for (const t of [-1, 1]) for (const distance of [depth * 1.1, depth * 2]) {
      if (deep(point.clone().addScaledVector(na, s * distance).addScaledVector(nb, t * distance))) return true;
    }
    return false;
  }, () => probes <= 0)) return true;
  probes = MAX_DEPTH_PROBES;
  const triangle = new Triangle(), normal = new Vector3(), center = new Vector3();
  for (const source of [a, b]) for (let i = 0; i < source.shape.faces.length; i++) {
    if (probes <= 0) return false;
    worldFace(source, source.shape.faces[i], triangle).getNormal(normal);
    for (const sign of [-1, 1]) {
      if (deep(triangle.getMidpoint(center).addScaledVector(normal, sign * depth * 1.1))) return true;
    }
  }
  return false;
}

/** Positive containment evidence only. Disconnected open sheets contribute no
 * volume. Nor can an independently closed boundary be filled in isolation when
 * another closed boundary overlaps it: nested shells could describe a cavity.
 * A single connected watertight cavity boundary retains its actual parity.
 */
function closedMaterialContainment(a: Body, b: Body, budget: Budget,
  allowed?: (point: Vector3) => boolean): boolean {
  const components = (part: Body): Body[] => {
    if (part.shape.closed) return [part];
    const solids = part.shape.solids ?? [];
    return solids.filter(shape => !solids.some(other =>
      other !== shape && shape.bounds.intersectsBox(other.bounds)))
      .map(shape => componentBody(shape, part));
  };
  for (const ac of components(a)) for (const bc of components(b)) {
    budget.spend();
    if (!ac.bounds.intersectsBox(bc.bounds)) continue;
    for (const source of [ac, bc]) for (let i = 0; i < source.shape.faces.length; i++) {
      const triangle = worldFace(source, source.shape.faces[i], new Triangle()), center = triangle.getMidpoint(new Vector3());
      const normal = triangle.getNormal(new Vector3());
      // Both sides handle winding and coincident surfaces. The same material
      // margin as transverse crossings rejects nominal contact/sliver overlap.
      for (const distance of [WARNING_MATERIAL_MARGIN * 2, WARNING_MATERIAL_MARGIN * 4]) {
        for (const sign of [-1, 1]) {
          const probe = center.clone().addScaledVector(normal, distance * sign);
          if (!allowed?.(probe) && warningMaterial(probe, ac, budget) &&
              warningMaterial(probe, bc, budget)) return true;
        }
      }
    }
  }
  return false;
}

function brickShape(): Shape {
  const vertices = [
    [-1, -1, -1], [1, -1, -1], [-1, 1, -1], [1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1],
  ].map(([x, y, z]) => new Vector3(x, y, z));
  const triangles = [
    [0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6],
    [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7],
    [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5],
  ];
  return shapeOf(meshOf(triangles.map(([a, b, c]) => new Triangle(vertices[a], vertices[b], vertices[c]))),
    [...triangles.keys()], true);
}
const localBrickShape = brickShape();

function bodyForBox(box: OBB): Body | null {
  const matrix = new Matrix4().setFromMatrix3(box.rotation)
    .scale(box.halfSize).setPosition(box.center);
  return bodyFromMatrix(localBrickShape, matrix);
}

function warningResult(a: Body, b: Body, budget: Budget, allowed?: (point: Vector3) => boolean,
  clearanceOnly = false): CollisionResult {
  if (!a.bounds.intersectsBox(b.bounds)) return "clear";
  if (a.shape.closed && b.shape.closed) return overlaps(a, b, budget, allowed) ? "overlap" : "clear";
  type Entry = { box: Box3; body?: Body };
  const entry = (shape: Shape, part: Body): Entry => {
    const component = componentBody(shape, part);
    return { box: component.bounds, body: component };
  };
  const entries = (part: Body): Entry[] | undefined => {
    const cover = part.shape.closed ? [part.shape] : part.shape.cover;
    if (!cover?.length) return undefined;
    return [
      ...cover.map(shape => entry(shape, part)),
      ...(part.shape.unresolved ?? []).map(box => ({ box: box.clone().applyMatrix4(part.matrix) })),
    ];
  };
  const separated = (ac?: Entry[], bc?: Entry[], exempt?: (point: Vector3) => boolean) =>
    !!ac && !!bc && ac.every(aa => bc.every(bb => {
      // A broken component only makes its own neighborhood uncertain, not
      // unrelated studs at the opposite end of an otherwise usable part.
      if ((["x", "y", "z"] as const).some(axis =>
        aa.box.max[axis] <= bb.box.min[axis] + WARNING_CONTACT_ALLOWANCE ||
        bb.box.max[axis] <= aa.box.min[axis] + WARNING_CONTACT_ALLOWANCE)) return true;
      if (!aa.body || !bb.body) return false;
      try {
        return !overlaps(aa.body, bb.body, budget, exempt, WARNING_CONTACT_TOLERANCE);
      } catch {
        // An ambiguous stand-in cannot certify clearance; try the next method.
        return false;
      }
    }));
  if (separated(entries(a), entries(b))) return "clear";
  // Second opinion for open surfaces: flood the space around a part to tell
  // real material from cavities. Engaged connector volumes are exempt here, as
  // they are for collision evidence. This can only establish clearance.
  const flooded = (part: Body) => {
    const shape = part.shape.flooded?.();
    return shape ? [entry(shape, part)] : entries(part);
  };
  if (separated(flooded(a), flooded(b), allowed)) return "clear";
  if (clearanceOnly) return "unknown";
  return surfacesCross(a, b, budget, allowed, WARNING_CONTACT_TOLERANCE, true) ||
    closedMaterialContainment(a, b, budget, allowed) ? "overlap" : "unknown";
}

/** Editing imported LDraw surfaces must not turn an entire open shell's box
 * into a solid obstacle. Keep missing/planar geometry and exhausted work
 * unknown, test transverse penetration, and check containment in both
 * directions. This is a surface-based placement test, not a watertight-solid
 * guarantee; the strict volume query below deliberately remains separate.
 */
export function importedDragCollisionQuery(model: ImportedModel) {
  const budget = new Budget();
  return (referenceA: string, matrixA: Affine, referenceB: string, matrixB: Affine): CollisionResult => {
    try {
      budget.spend();
      const sa = shapeFor(model, referenceA, budget), sb = shapeFor(model, referenceB, budget);
      if (!sa || !sb) return "unknown";
      const a = body(sa, matrixA), b = body(sb, matrixB);
      if (!a || !b) return "unknown";
      const ab = a.bounds, bb = b.bounds;
      if ((["x", "y", "z"] as const).some(axis => ab.max[axis] <= bb.min[axis] + EPS ||
        bb.max[axis] <= ab.min[axis] + EPS)) return "clear";
      if (sa.closed && sb.closed) return overlaps(a, b, budget) ? "overlap" : "clear";
      if ([sa, sb].some(shape => shape.faces.length < 4 ||
        Math.min(...shape.bounds.getSize(new Vector3()).toArray()) <= EPS)) return "unknown";
      if (sa === sb && matrixA.every((n, i) => Math.abs(n - matrixB[i]) < 1e-8)) return "overlap";
      if (surfacesCross(a, b, budget)) return "overlap";
      const triangle = new Triangle();
      for (const [source, target] of [[a, b], [b, a]]) {
        // Parity on an OPEN shell invents an interior and rejects legitimate
        // mating surfaces. Only closed components establish solid containment.
        const solids = target.shape.closed ? [target.shape] : target.shape.solids ?? [];
        for (const shape of solids) {
          const solid = componentBody(shape, target);
          if (!source.bounds.intersectsBox(solid.bounds)) continue;
          for (let i = 0; i < source.shape.faces.length; i++) {
            budget.spend();
            const point = worldFace(source, source.shape.faces[i], triangle).getMidpoint(new Vector3());
            if (inside(point, solid, budget)) return "overlap";
          }
        }
        if (!target.shape.closed) for (let i = 0; i < source.shape.faces.length; i++) {
          budget.spend();
          const point = worldFace(source, source.shape.faces[i], triangle).getMidpoint(new Vector3());
          // A single parity ray through an open seam is not solid evidence.
          // Agreement of all independent rays catches enclosed components
          // without filling ordinary cavities or stud/socket mating gaps.
          if (inside(point, target, budget, true)) return "overlap";
        }
      }
      return "clear";
    } catch {
      return "unknown";
    }
  };
}

/** Neighbouring checks keep returning to the same few parts. */
function recentBodies(limit = 24) {
  const bodies = new Map<Shape, Map<Affine, Body | null>>();
  let count = 0;
  return (shape: Shape, matrix: Affine): Body | null => {
    const known = bodies.get(shape)?.get(matrix);
    if (known !== undefined) return known;
    if (count >= limit) { bodies.clear(); count = 0; }
    const created = body(shape, matrix), group = bodies.get(shape) ?? new Map<Affine, Body | null>();
    group.set(matrix, created); bodies.set(shape, group); count++;
    return created;
  };
}

/** Diagnostic-only positive evidence; never treats unknown bounds as a collision.
 * This intentionally does not change conservative placement/stacking queries.
 */
export function importedWarningQuery(model: ImportedModel) {
  // A model diagnostic must not spend the allowance for later pairs. Interactive
  // placement keeps its separate bounded queries; diagnostics run in a worker.
  const budget = new Budget(Infinity), placed = recentBodies();
  /** `clearanceOnly` skips the search for collision evidence: any other result
   * than "clear" is then merely "not proven clear". */
  return (referenceA: string, matrixA: Affine, referenceB: string, matrixB: Affine,
    allowed?: (point: Vector3) => boolean, clearanceOnly = false): CollisionResult => {
    try {
      const sa = shapeFor(model, referenceA, budget), sb = shapeFor(model, referenceB, budget);
      if (!sa || !sb) return "unknown";
      const a = placed(sa, matrixA), b = placed(sb, matrixB);
      if (!a || !b) return "unknown";
      return warningResult(a, b, budget, allowed, clearanceOnly);
    } catch {
      return "unknown";
    }
  };
}

/** Proof that no movement up to `reach` LDU separates two parts; `false` leaves
 * the question open. */
export function importedDepthQuery(model: ImportedModel, reach: number) {
  const budget = new Budget(Infinity), depth = reach / 40;
  return (referenceA: string, matrixA: Affine, referenceB: string, matrixB: Affine,
    allowed?: (point: Vector3) => boolean): boolean => {
    try {
      const solid = (reference: string, matrix: Affine) => {
        const shape = shapeFor(model, reference, budget);
        const filled = shape?.closed ? shape : shape?.flooded?.();
        return filled ? body(filled, matrix) : null;
      };
      const a = solid(referenceA, matrixA), b = solid(referenceB, matrixB);
      return !!a && !!b && sharesDepth(a, b, budget, depth, allowed);
    } catch {
      return false;
    }
  };
}

/** Diagnostic-only query for imported geometry against a local brick's solid volume. */
export function importedBrickWarningQuery(model: ImportedModel) {
  const budget = new Budget(Infinity), placed = recentBodies();
  return (reference: string, matrix: Affine, brick: OBB,
    allowed?: (point: Vector3) => boolean, clearanceOnly = false): CollisionResult => {
    try {
      const shape = shapeFor(model, reference, budget);
      if (!shape) return "unknown";
      const imported = placed(shape, matrix), local = bodyForBox(brick);
      if (!imported || !local) return "unknown";
      return warningResult(imported, local, budget, allowed, clearanceOnly);
    } catch {
      return "unknown";
    }
  };
}

export function importedPartsOverlap(
  model: ImportedModel, movingReference: string, proposed: Affine, targetReference: string, target: Affine,
): CollisionResult {
  return importedCollisionQuery(model)(movingReference, proposed, targetReference, target);
}

/** One total traversal budget per placement, not one per neighbouring part. */
export function importedCollisionQuery(model: ImportedModel) {
  const budget = new Budget();
  return (movingReference: string, proposed: Affine, targetReference: string, target: Affine): CollisionResult => {
    try {
      budget.spend();
      const as = shapeFor(model, movingReference, budget), bs = shapeFor(model, targetReference, budget);
      if (!as || !bs || !as.closed || !bs.closed) return "unknown";
      const a = body(as, proposed), b = body(bs, target);
      if (!a || !b) return "unknown";
      if (!a.bounds.intersectsBox(b.bounds)) return "clear";
      return overlaps(a, b, budget) ? "overlap" : "clear";
    } catch {
      return "unknown";
    }
  };
}
