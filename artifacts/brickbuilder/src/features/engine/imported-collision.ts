import { Box3, Line3, Matrix4, Plane, Ray, Triangle, Vector3 } from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";
import type { Affine, ImportedModel } from "../formats/types";
import { compilePart, getCompiledPart, worldMatrix, type Surface } from "./ldraw-geometry";
import { collisionComponents } from "./collision-topology";
import { materialClassifier } from "./collision-material";
import { capTriangles } from "./collision-closure";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";

/** Unknown is deliberately distinct from geometric clearance. */
export type CollisionResult = "overlap" | "clear" | "unknown";
interface Face { triangle: Triangle; box: Box3 }
interface Node { box: Box3; children?: [Node, Node]; faces?: Face[] }
interface Shape { root: Node; faces: Face[]; closed: boolean; solids?: Shape[]; cover?: Shape[]; unresolved?: Box3[];
  material?: (point: Vector3, tolerance: number) => boolean; flooded?: () => Shape | null }
interface Body { shape: Shape; matrix: Matrix4; inverse: Matrix4; boxes: Map<Node, Box3>;
  /** Transformed faces, and bodies of components, reused between checks. */
  placed: Map<Face, Face>; components: Map<Shape, Body> }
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

function faceFor(triangle: Triangle): Face {
  return { triangle, box: new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]) };
}

function tree(faces: Face[]): Node {
  const box = new Box3();
  for (const face of faces) box.union(face.box);
  if (faces.length <= 8) return { box, faces };
  const size = box.getSize(new Vector3());
  const axis = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
  faces.sort((a, b) => (a.box.min[axis] + a.box.max[axis]) - (b.box.min[axis] + b.box.max[axis]));
  const mid = Math.floor(faces.length / 2);
  return { box, children: [tree(faces.slice(0, mid)), tree(faces.slice(mid))] };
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
  const faces: Face[] = [];
  for (const surface of surfaces) for (let i = 0; i < surface.positions.length; i += 9) {
    // Keep a well-scaled local coordinate system; the instance carries the
    // original affine transform, including reflections and non-uniform scales.
    const vs = [0, 3, 6].map(offset => new Vector3().fromArray(surface.positions, i + offset).divideScalar(20));
    const triangle = new Triangle(vs[0], vs[1], vs[2]);
    if (triangle.getArea() < 1e-14) continue;
    faces.push({ triangle, box: new Box3().setFromPoints(vs) });
  }
  const topology = collisionComponents(faces.map(face => face.triangle), () => budget.spend(), budget.left === Infinity);
  let closed = topology.every(component => component.closed);
  // LDraw parts often combine overlapping primitive shells. Global parity
  // would incorrectly subtract their intersection (XOR instead of union).
  // Accept independent shells only when their bounds are entirely disjoint.
  // Nested shells and touching/overlapping envelopes are unsupported rather
  // than silently interpreted as empty space. Connect by EDGES, not vertices:
  // shells touching at a single vertex must still receive this safeguard.
  const boxes = topology.map(component => {
    const box = new Box3();
    component.indices.forEach(i => box.union(faces[i].box));
    return box;
  }).sort((a, b) => a.min.x - b.min.x);
  for (let i = 0; closed && i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length && boxes[j].min.x <= boxes[i].max.x; j++) {
      budget.spend();
      if (boxes[i].intersectsBox(boxes[j])) { closed = false; break; }
    }
  }
  // Retain independently closed components for containment checks when an
  // otherwise usable LDraw surface also has open seams or overlapping shells.
  const solids = closed ? undefined : topology.filter(component => component.closed)
    .map(component => {
      const group = component.indices.map(i => faces[i]);
      return { root: tree([...group]), faces: group, closed: true };
    });
  // Clearance uses a closed stand-in for each open component. Ordinary LDraw
  // studs/tubes end at a planar attachment seam, rather than a cap mesh: cap
  // those rims and keep cavities. Non-planar rims fall back to the convex hull,
  // which only ever adds material. Disjoint stand-ins certify clearance;
  // intersecting ones prove nothing. Flat sheets stay unknown.
  let cover: Shape[] | undefined;
  let unresolved: Box3[] | undefined;
  if (!closed && budget.left === Infinity) {
    const candidates = topology.map(component => {
      const group = component.indices.map(i => faces[i]);
      if (component.closed) return { root: tree([...group]), faces: group, closed: true };
      const vertices = group.flatMap(face => [face.triangle.a, face.triangle.b, face.triangle.c]);
      // A flat sheet bounds no volume of its own, so nothing can be certified.
      const normal = group[0].triangle.getNormal(new Vector3()), origin = group[0].triangle.a;
      if (vertices.every(p => Math.abs(normal.dot(p.clone().sub(origin))) < EPS)) return null;
      const caps = component.rims && capTriangles(component.rims);
      if (caps) {
        const solid = [...group, ...caps.map(faceFor)];
        return { root: tree([...solid]), faces: solid, closed: true };
      }
      // Curved rims: the convex hull still contains all possible material.
      const unique = new Map(vertices.map(p => [p.toArray().join(","), p]));
      const geometry = new ConvexGeometry([...unique.values()]);
      try {
        const positions = geometry.getAttribute("position"), hull: Face[] = [];
        for (let i = 0; i < positions.count; i += 3) {
          const [a, b, c] = [0, 1, 2].map(j => new Vector3().fromBufferAttribute(positions, i + j));
          hull.push(faceFor(new Triangle(a, b, c)));
        }
        return hull.length >= 4 ? { root: tree([...hull]), faces: hull, closed: true } : null;
      } finally { geometry.dispose(); }
    });
    cover = candidates.filter(candidate => candidate !== null) as Shape[];
    unresolved = candidates.flatMap((candidate, i) => {
      if (candidate) return [];
      const box = new Box3();
      topology[i].indices.forEach(index => box.union(faces[index].box));
      return [box];
    });
  }
  const shape: Shape | null = faces.length
    ? { root: tree([...faces]), faces, closed, solids, cover, unresolved } : null;
  if (shape && !closed && budget.left === Infinity) {
    // Built on demand: only pairs the cheap stand-ins cannot separate need it.
    let flooded: Shape | null | undefined;
    shape.flooded = () => {
      if (flooded !== undefined) return flooded;
      const material = materialClassifier(faces.map(face => face.triangle),
        topology.flatMap(component => component.boundaries.filter(edge => edge.manifold)));
      return flooded = material ? { root: shape.root, faces, closed: true, material } : null;
    };
  }
  cache.set(surfaces, shape); return shape;
}

function body(shape: Shape, affine: Affine): Body | null {
  const matrix = worldMatrix(affine).multiply(new Matrix4().makeScale(20, 20, 20));
  return bodyFromMatrix(shape, matrix);
}
function bodyFromMatrix(shape: Shape, matrix: Matrix4): Body | null {
  if (Math.abs(matrix.determinant()) < 1e-12) return null;
  return { shape, matrix, inverse: matrix.clone().invert(), boxes: new Map(), placed: new Map(), components: new Map() };
}
/** A component shares its part's transform, and therefore its placed faces. */
function componentBody(shape: Shape, part: Body): Body {
  let component = part.components.get(shape);
  if (!component) {
    component = { ...part, shape, boxes: new Map(), components: new Map() };
    part.components.set(shape, component);
  }
  return component;
}
function bounds(body: Body, node: Node): Box3 {
  let box = body.boxes.get(node);
  if (!box) { box = node.box.clone().applyMatrix4(body.matrix); body.boxes.set(node, box); }
  return box;
}
function placedFace(body: Body, face: Face): Face {
  let placed = body.placed.get(face);
  if (!placed) {
    const { a, b, c } = face.triangle;
    placed = faceFor(new Triangle(a.clone().applyMatrix4(body.matrix), b.clone().applyMatrix4(body.matrix),
      c.clone().applyMatrix4(body.matrix)));
    body.placed.set(face, placed);
  }
  return placed;
}
const worldFace = (body: Body, face: Face): Triangle => placedFace(body, face).triangle;

/** Strict interior, never counting a face/edge/vertex as solid penetration.
 * Ray hits on triangulation seams are retried rather than double-counted.
 */
function inside(point: Vector3, body: Body, budget: Budget, consensus = false,
  rays = directions, contactTolerance = EPS): boolean {
  const p = point.clone().applyMatrix4(body.inverse);
  if (!body.shape.root.box.containsPoint(p)) return false;
  const tolerance = contactTolerance * Math.max(...[0, 1, 2].map(i => new Vector3().setFromMatrixColumn(body.inverse, i).length()));
  if (body.shape.material) return body.shape.material(p, tolerance);
  let interiorVotes = 0;
  for (const direction of rays) {
    const ray = new Ray(p, direction), hits: number[] = [], hit = new Vector3();
    let ambiguous = false;
    const visit = (node: Node) => {
      budget.spend();
      if (!ray.intersectsBox(node.box.clone().expandByScalar(tolerance))) return;
      if (node.children) { node.children.forEach(visit); return; }
      for (const { triangle } of node.faces!) {
        budget.spend();
        if (triangle.closestPointToPoint(p, hit).distanceTo(p) <= tolerance) { ambiguous = true; continue; }
        if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, hit)) continue;
        const bary = triangle.getBarycoord(hit, new Vector3());
        if (!bary || Math.min(bary.x, bary.y, bary.z) < 1e-8) { ambiguous = true; continue; }
        hits.push(p.distanceTo(hit));
      }
    };
    visit(body.shape.root);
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
    const near = (node: Node): boolean => {
      budget.spend();
      if (node.box.distanceToPoint(p) > tolerance) return false;
      if (node.children) return node.children.some(near);
      return node.faces!.some(f => { budget.spend(); return f.triangle.closestPointToPoint(p, hit).distanceTo(p) <= tolerance; });
    };
    if (near(body.shape.root)) return false;
  }
  if (consensus && interiorVotes === rays.length) return true;
  throw new Error("Ambiguous solid parity");
}

/** The common segment of non-coplanar triangles, or the centroid of their
 * coplanar overlap polygon. Testing both sides handles coincident solids while
 * rejecting face-only contact, independent of LDraw winding/BFC conventions.
 */
function intersection(a: Triangle, b: Triangle, endpoints?: Vector3[]): Vector3 | null {
  const na = a.getNormal(new Vector3()), nb = b.getNormal(new Vector3());
  const pa = new Plane().setFromNormalAndCoplanarPoint(na, a.a);
  const pb = new Plane().setFromNormalAndCoplanarPoint(nb, b.a);
  const av = [a.a, a.b, a.c], bv = [b.a, b.b, b.c];
  if (new Vector3().crossVectors(na, nb).lengthSq() < 1e-14) {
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
  const aBounds = bounds(a, a.shape.root), bBounds = bounds(b, b.shape.root);
  const commonInterior = (p: Vector3, near?: Body) => aBounds.containsPoint(p) && bBounds.containsPoint(p) &&
    !allowed?.(p) && within(p, near === a ? b : a) && within(p, near === a ? a : b);
  const probes = (p: Vector3, normals: Vector3[], near?: Body): boolean => {
    for (const n of normals) for (const sign of [-1, 1]) {
      if (n.lengthSq() <= 1e-16) continue;
      for (const distance of [contactTolerance * 1.1, contactTolerance * 4]) {
        if (commonInterior(p.clone().addScaledVector(n.clone().normalize(), distance * sign), near)) return true;
      }
    }
    return false;
  };
  const visit = (an: Node, bn: Node): boolean => {
    budget.spend();
    if (!bounds(a, an).intersectsBox(bounds(b, bn))) return false;
    if (an.children) return an.children.some(child => visit(child, bn));
    if (bn.children) return bn.children.some(child => visit(an, child));
    for (const af of an.faces!) for (const bf of bn.faces!) {
      budget.spend();
      if (!placedFace(a, af).box.intersectsBox(placedFace(b, bf).box)) continue;
      const at = worldFace(a, af), bt = worldFace(b, bf), p = intersection(at, bt);
      if (!p) continue;
      const na = at.getNormal(new Vector3()), nb = bt.getNormal(new Vector3());
      if (probes(p, [na, nb, na.clone().add(nb), na.clone().sub(nb)])) return true;
    }
    return false;
  };
  if (visit(a.shape.root, b.shape.root)) return true;
  // No surface crossing: test every disconnected component, not a fixed
  // sample of 32 faces that could miss a small fully enclosed solid.
  for (const [source, target] of [[a, b], [b, a]]) for (const face of source.shape.faces) {
    budget.spend();
    const t = worldFace(source, face), center = t.getMidpoint(new Vector3());
    if (!allowed?.(center) && within(center, target)) return true;
    if (probes(center, [t.getNormal(new Vector3())], source)) return true;
  }
  return false;
}

/** Reject nominal surface slivers and require unambiguous material evidence. */
function warningMaterial(point: Vector3, part: Body, budget: Budget): boolean {
  try {
    const nearSurface = (node: Node): boolean => {
      budget.spend();
      if (bounds(part, node).distanceToPoint(point) > WARNING_MATERIAL_MARGIN) return false;
      if (node.children) return node.children.some(nearSurface);
      return node.faces!.some(face => {
        budget.spend();
        return worldFace(part, face).closestPointToPoint(point, new Vector3())
          .distanceTo(point) <= WARNING_MATERIAL_MARGIN;
      });
    };
    if (nearSurface(part.shape.root)) return false;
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
  const visit = (an: Node, bn: Node): boolean => {
    budget.spend();
    if (!bounds(a, an).intersectsBox(bounds(b, bn))) return false;
    if (an.children) return an.children.some(child => visit(child, bn));
    if (bn.children) return bn.children.some(child => visit(an, child));
    for (const af of an.faces!) for (const bf of bn.faces!) {
      budget.spend();
      if (!placedFace(a, af).box.intersectsBox(placedFace(b, bf).box)) continue;
      if (crosses(worldFace(a, af), worldFace(b, bf))) return true;
    }
    return false;
  };
  return visit(a.shape.root, b.shape.root);
}

/** Whether some point lies at least `depth` studs inside both parts. No movement
 * shorter than twice that depth can then separate them. Probes start at surface
 * crossings and face centers, so a negative answer proves nothing.
 */
function sharesDepth(a: Body, b: Body, budget: Budget, depth: number, allowed?: (point: Vector3) => boolean): boolean {
  const common = bounds(a, a.shape.root).clone().intersect(bounds(b, b.shape.root));
  const size = common.getSize(new Vector3());
  if (common.isEmpty() || Math.min(size.x, size.y, size.z) < depth * 2) return false;
  common.expandByScalar(-depth);
  let probes = MAX_DEPTH_PROBES;
  const deep = (point: Vector3) => {
    if (!common.containsPoint(point) || allowed?.(point) || probes-- <= 0) return false;
    try { return inside(point, a, budget, false, directions, depth) && inside(point, b, budget, false, directions, depth); }
    catch { return false; }
  };
  const visit = (an: Node, bn: Node): boolean => {
    if (probes <= 0 || !bounds(a, an).intersectsBox(bounds(b, bn))) return false;
    if (an.children) return an.children.some(child => visit(child, bn));
    if (bn.children) return bn.children.some(child => visit(an, child));
    for (const af of an.faces!) for (const bf of bn.faces!) {
      if (!placedFace(a, af).box.intersectsBox(placedFace(b, bf).box)) continue;
      const at = worldFace(a, af), bt = worldFace(b, bf), point = intersection(at, bt);
      if (!point) continue;
      const na = at.getNormal(new Vector3()), nb = bt.getNormal(new Vector3());
      for (const s of [-1, 1]) for (const t of [-1, 1]) for (const distance of [depth * 1.1, depth * 2]) {
        if (deep(point.clone().addScaledVector(na, s * distance).addScaledVector(nb, t * distance))) return true;
      }
    }
    return false;
  };
  if (visit(a.shape.root, b.shape.root)) return true;
  probes = MAX_DEPTH_PROBES;
  for (const source of [a, b]) for (const face of source.shape.faces) {
    if (probes <= 0) return false;
    const triangle = worldFace(source, face), normal = triangle.getNormal(new Vector3());
    for (const sign of [-1, 1]) {
      if (deep(triangle.getMidpoint(new Vector3()).addScaledVector(normal, sign * depth * 1.1))) return true;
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
      other !== shape && shape.root.box.intersectsBox(other.root.box)))
      .map(shape => componentBody(shape, part));
  };
  for (const ac of components(a)) for (const bc of components(b)) {
    budget.spend();
    if (!bounds(ac, ac.shape.root).intersectsBox(bounds(bc, bc.shape.root))) continue;
    for (const source of [ac, bc]) for (const face of source.shape.faces) {
      const triangle = worldFace(source, face), center = triangle.getMidpoint(new Vector3());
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
  const faces = triangles.map(([a, b, c]) => {
    const triangle = new Triangle(vertices[a], vertices[b], vertices[c]);
    return { triangle, box: new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]) };
  });
  return { root: tree(faces), faces, closed: true };
}
const localBrickShape = brickShape();

function bodyForBox(box: OBB): Body | null {
  const matrix = new Matrix4().setFromMatrix3(box.rotation)
    .scale(box.halfSize).setPosition(box.center);
  return bodyFromMatrix(localBrickShape, matrix);
}

function warningResult(a: Body, b: Body, budget: Budget, allowed?: (point: Vector3) => boolean,
  clearanceOnly = false): CollisionResult {
  if (!bounds(a, a.shape.root).intersectsBox(bounds(b, b.shape.root))) return "clear";
  if (a.shape.closed && b.shape.closed) return overlaps(a, b, budget, allowed) ? "overlap" : "clear";
  type Entry = { box: Box3; body?: Body };
  const entry = (shape: Shape, part: Body): Entry => {
    const component = componentBody(shape, part);
    return { box: bounds(component, shape.root), body: component };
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
      const ab = bounds(a, sa.root), bb = bounds(b, sb.root);
      if ((["x", "y", "z"] as const).some(axis => ab.max[axis] <= bb.min[axis] + EPS ||
        bb.max[axis] <= ab.min[axis] + EPS)) return "clear";
      if (sa.closed && sb.closed) return overlaps(a, b, budget) ? "overlap" : "clear";
      if ([sa, sb].some(shape => shape.faces.length < 4 ||
        Math.min(...shape.root.box.getSize(new Vector3()).toArray()) <= EPS)) return "unknown";
      if (sa === sb && matrixA.every((n, i) => Math.abs(n - matrixB[i]) < 1e-8)) return "overlap";
      if (surfacesCross(a, b, budget)) return "overlap";
      for (const [source, target] of [[a, b], [b, a]]) {
        // Parity on an OPEN shell invents an interior and rejects legitimate
        // mating surfaces. Only closed components establish solid containment.
        const solids = target.shape.closed ? [target.shape] : target.shape.solids ?? [];
        for (const shape of solids) {
          const solid = componentBody(shape, target);
          if (!bounds(source, source.shape.root).intersectsBox(bounds(solid, shape.root))) continue;
          for (const face of source.shape.faces) {
            budget.spend();
            const point = worldFace(source, face).getMidpoint(new Vector3());
            if (inside(point, solid, budget)) return "overlap";
          }
        }
        if (!target.shape.closed) for (const face of source.shape.faces) {
          budget.spend();
          const point = worldFace(source, face).getMidpoint(new Vector3());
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
      if (!bounds(a, as.root).intersectsBox(bounds(b, bs.root))) return "clear";
      return overlaps(a, b, budget) ? "overlap" : "clear";
    } catch {
      return "unknown";
    }
  };
}
