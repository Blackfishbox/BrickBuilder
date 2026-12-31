import { describe, expect, it } from "vitest";
import { BoxGeometry, Triangle, Vector3 } from "three";
import { meshOf } from "./collision-mesh";
import { collisionComponents } from "./collision-topology";

function cube() {
  const indexed = new BoxGeometry(2, 2, 2), geometry = indexed.toNonIndexed();
  const positions = geometry.getAttribute("position"), faces: Triangle[] = [];
  for (let i = 0; i < positions.count; i += 3) {
    faces.push(new Triangle(...[0, 1, 2].map(j =>
      new Vector3().fromBufferAttribute(positions, i + j)) as [Vector3, Vector3, Vector3]));
  }
  geometry.dispose(); indexed.dispose();
  return faces;
}
const components = (faces: Triangle[]) => collisionComponents(meshOf(faces), () => {});
describe("geometric collision topology", () => {
  it("joins a coarse primitive edge to subdivided edges without changing faces", () => {
    const faces = cube(), first = faces.shift()!, mid = first.a.clone().lerp(first.b, .5);
    faces.push(new Triangle(first.a, mid, first.c), new Triangle(mid, first.b, first.c));
    const result = components(faces);
    expect(result).toHaveLength(1);
    expect(result[0].closed).toBe(true);
    expect(result[0].boundaries).toEqual([]);
    expect(faces).toHaveLength(13);
    expect(collisionComponents(meshOf(faces), () => {}, false).some(group => !group.closed)).toBe(true);
  });
  it("ignores repeated coincident faces when deciding closure", () => {
    const faces = cube(), duplicate = faces[0];
    faces.push(new Triangle(duplicate.c.clone(), duplicate.b.clone(), duplicate.a.clone()));
    expect(components(faces).map(group => group.closed)).toEqual([true]);
  });
  it("does not fill actual missing faces or non-manifold junctions", () => {
    const faces = cube(), first = faces.shift()!;
    expect(components(faces).some(group => !group.closed)).toBe(true);
    faces.unshift(first);
    faces.push(new Triangle(first.a, first.b, first.a.clone().add(new Vector3(3, 4, 5))));
    expect(components(faces).some(group => !group.closed)).toBe(true);
  });
  it("does not weld visibly separated boundaries", () => {
    const faces = cube();
    faces[0] = faces[0].clone();
    faces[0].a.x += .01;
    expect(components(faces).some(group => !group.closed)).toBe(true);
  });
  it("welds numerical seams across spatial hash cell boundaries", () => {
    const faces = cube();
    faces[0] = faces[0].clone();
    faces[0].a.x += 8e-6;
    expect(components(faces).map(group => group.closed)).toEqual([true]);
  });
  it("retains separate boundary loops for an open tube", () => {
    const faces = cube().slice(4);
    const result = components(faces);
    expect(result).toHaveLength(1);
    expect(result[0].closed).toBe(false);
    expect(result[0].loops?.map(loop => loop.length)).toEqual([4, 4]);
  });
  it("propagates the interactive caller's work budget", () => {
    expect(() => collisionComponents(meshOf(cube()), () => { throw new Error("exhausted"); })).toThrow("exhausted");
  });
});
