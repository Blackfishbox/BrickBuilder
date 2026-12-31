import { Box3, Vector3, type Matrix4, type Triangle } from "three";

/** Faces of a part in compact buffers. A part has thousands of them, so objects
 * per vertex or face would dominate the memory needed for a whole model. */
export interface Mesh {
  /** Nine coordinates per face. */
  vertices: Float64Array;
}

/** Bounding volume hierarchy over some faces of a mesh. Nodes are stored in
 * depth-first order: the first child of an inner node directly follows it. */
export interface FaceTree {
  /** Minimum and maximum corner per node. */
  boxes: Float64Array;
  /** Second child of an inner node, or 0 for a leaf. */
  second: Int32Array;
  /** Range of `order` covered by a node; only used for leaves. */
  start: Int32Array;
  end: Int32Array;
  order: Int32Array;
}
export const LEAF_FACES = 8;

export function meshOf(triangles: readonly Triangle[]): Mesh {
  const vertices = new Float64Array(triangles.length * 9);
  triangles.forEach(({ a, b, c }, i) => {
    a.toArray(vertices, i * 9); b.toArray(vertices, i * 9 + 3); c.toArray(vertices, i * 9 + 6);
  });
  return { vertices };
}

/** Read one face into a reused triangle. */
export function readFace(mesh: Mesh, face: number, target: Triangle): Triangle {
  const { vertices } = mesh, at = face * 9;
  target.a.set(vertices[at], vertices[at + 1], vertices[at + 2]);
  target.b.set(vertices[at + 3], vertices[at + 4], vertices[at + 5]);
  target.c.set(vertices[at + 6], vertices[at + 7], vertices[at + 8]);
  return target;
}

export function readBox(boxes: Float64Array, index: number, target: Box3): Box3 {
  const at = index * 6;
  target.min.set(boxes[at], boxes[at + 1], boxes[at + 2]);
  target.max.set(boxes[at + 3], boxes[at + 4], boxes[at + 5]);
  return target;
}

export function writeBox(boxes: Float64Array, index: number, box: Box3): void {
  box.min.toArray(boxes, index * 6); box.max.toArray(boxes, index * 6 + 3);
}

export function faceTree(mesh: Mesh, faces: ArrayLike<number>): FaceTree {
  const { vertices } = mesh, order = Int32Array.from(faces);
  const boxes: number[] = [], second: number[] = [], start: number[] = [], end: number[] = [];
  const low = (face: number, axis: number) =>
    Math.min(vertices[face * 9 + axis], vertices[face * 9 + 3 + axis], vertices[face * 9 + 6 + axis]);
  const high = (face: number, axis: number) =>
    Math.max(vertices[face * 9 + axis], vertices[face * 9 + 3 + axis], vertices[face * 9 + 6 + axis]);
  const build = (from: number, to: number) => {
    const node = second.length, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], low(order[i], axis)); max[axis] = Math.max(max[axis], high(order[i], axis));
    }
    boxes.push(...min, ...max); second.push(0); start.push(from); end.push(to);
    if (to - from <= LEAF_FACES) return;
    const x = max[0] - min[0], y = max[1] - min[1], z = max[2] - min[2];
    const axis = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
    order.subarray(from, to).sort((a, b) => (low(a, axis) + high(a, axis)) - (low(b, axis) + high(b, axis)));
    const middle = from + Math.floor((to - from) / 2);
    build(from, middle);
    second[node] = second.length;
    build(middle, to);
  };
  build(0, order.length);
  return { boxes: Float64Array.from(boxes), second: Int32Array.from(second),
    start: Int32Array.from(start), end: Int32Array.from(end), order };
}

const sourceBox = new Box3();
/** Boxes of a tree's nodes after a transform, computed when first needed. */
export class PlacedBoxes {
  private values: Float64Array;
  constructor(private tree: FaceTree, private matrix: Matrix4) {
    this.values = new Float64Array(tree.second.length * 6).fill(NaN);
  }
  private at(node: number): number {
    const at = node * 6;
    if (Number.isNaN(this.values[at])) {
      writeBox(this.values, node, readBox(this.tree.boxes, node, sourceBox).applyMatrix4(this.matrix));
    }
    return at;
  }
  read(node: number, target: Box3): Box3 { this.at(node); return readBox(this.values, node, target); }
  intersects(node: number, other: PlacedBoxes, otherNode: number): boolean {
    const a = this.at(node), b = other.at(otherNode), av = this.values, bv = other.values;
    return !(bv[b + 3] < av[a] || bv[b] > av[a + 3] || bv[b + 4] < av[a + 1] || bv[b + 1] > av[a + 4] ||
      bv[b + 5] < av[a + 2] || bv[b + 2] > av[a + 5]);
  }
  distanceTo(node: number, point: Vector3): number {
    const at = this.at(node), v = this.values;
    const dx = Math.max(v[at] - point.x, 0, point.x - v[at + 3]);
    const dy = Math.max(v[at + 1] - point.y, 0, point.y - v[at + 4]);
    const dz = Math.max(v[at + 2] - point.z, 0, point.z - v[at + 5]);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
