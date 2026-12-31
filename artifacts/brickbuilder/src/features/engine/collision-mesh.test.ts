import { Triangle, Vector3 } from "three";
import { expect, it } from "vitest";
import { faceTree, joinFaces, meshOf, readFace } from "./collision-mesh";

const face = (start: number) => Array.from({ length: 9 }, (_, i) => start + i);
const read = (mesh: ReturnType<typeof meshOf>, index: number) => {
  const { a, b, c } = readFace(mesh, index, new Triangle());
  return [a, b, c].flatMap(point => point.toArray());
};

it("shares the renderer's buffer and appends further faces", () => {
  const source = new Float32Array([...face(20), ...face(40)]);
  expect(joinFaces([source], new Uint8Array([1, 1]))).toBe(source);
  const mesh = meshOf([new Triangle(new Vector3(1, 2, 3), new Vector3(4, 5, 6), new Vector3(7, 8, 9))], source, 1 / 20);
  expect(read(mesh, 1)).toEqual(face(40).map(value => value * (1 / 20)));
  expect(read(mesh, 2)).toEqual(face(1));
  expect([...faceTree(mesh, [0, 2]).boxes.slice(0, 6)]).toEqual([1, 21 * (1 / 20), 22 * (1 / 20), 7, 8, 9]);
});

it("leaves out dropped faces across buffers", () => {
  const buffers = [new Float32Array([...face(0), ...face(10)]), new Float32Array(face(20))];
  expect([...joinFaces(buffers, new Uint8Array([1, 0, 1]))]).toEqual([...face(0), ...face(20)]);
  expect([...joinFaces([buffers[0]], new Uint8Array([0, 1]))]).toEqual(face(10));
});
