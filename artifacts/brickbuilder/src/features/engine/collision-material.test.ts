import { describe, expect, it } from "vitest";
import { BoxGeometry, CylinderGeometry, type BufferGeometry, Triangle, Vector3 } from "three";
import { capTriangles } from "./collision-closure";
import { materialClassifier } from "./collision-material";
import { meshOf } from "./collision-mesh";
import { collisionComponents } from "./collision-topology";

function triangles(indexed: BufferGeometry): Triangle[] {
  const geometry = indexed.toNonIndexed(), positions = geometry.getAttribute("position");
  return Array.from({ length: positions.count / 3 }, (_, i) => new Triangle(
    ...[0, 1, 2].map(j => new Vector3().fromBufferAttribute(positions, i * 3 + j)) as [Vector3, Vector3, Vector3]));
}
const cube = () => triangles(new BoxGeometry(1, 1, 1));
/** A stud with a top disc but no bottom, standing on the cube. */
const openStud = () => triangles(new CylinderGeometry(.2, .2, .2, 16, 1, true).translate(0, .6, 0))
  .concat(triangles(new CylinderGeometry(.2, .2, 0, 16).translate(0, .7, 0))
    .filter(triangle => triangle.getArea() > 1e-9 && triangle.getNormal(new Vector3()).y > .9));
const classify = (faces: Triangle[]) => materialClassifier(meshOf(faces), faces.length,
  collisionComponents(meshOf(faces), () => {}).flatMap(part => part.boundaries.filter(edge => edge.manifold)));

describe("flooded material test", () => {
  it("fills a stud that rests openly on a face", () => {
    const material = classify([...cube(), ...openStud()])!;
    expect(material(new Vector3(0, .6, 0), .001)).toBe(true);
    expect(material(new Vector3(0, 0, 0), .001)).toBe(true);
    expect(material(new Vector3(.35, .6, 0), .001)).toBe(false);
  });
  it("leaves a cavity that opens to the outside empty", () => {
    // A cup: outer and inner walls joined by a rim, open at the top.
    const vertex = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const quad = (a: Vector3, b: Vector3, c: Vector3, d: Vector3) => [new Triangle(a, b, c), new Triangle(a, c, d)];
    const ring = (size: number, y: number) =>
      [vertex(-size, y, -size), vertex(size, y, -size), vertex(size, y, size), vertex(-size, y, size)];
    const outerLow = ring(.5, 0), outerHigh = ring(.5, 1), innerLow = ring(.3, .2), innerHigh = ring(.3, 1);
    const faces = [...quad(outerLow[0], outerLow[1], outerLow[2], outerLow[3]),
      ...quad(innerLow[0], innerLow[1], innerLow[2], innerLow[3])];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      faces.push(...quad(outerLow[i], outerLow[j], outerHigh[j], outerHigh[i]),
        ...quad(innerLow[i], innerLow[j], innerHigh[j], innerHigh[i]),
        ...quad(outerHigh[i], outerHigh[j], innerHigh[j], innerHigh[i]));
    }
    const material = classify(faces)!;
    expect(material(new Vector3(0, .6, 0), .001)).toBe(false);
    expect(material(new Vector3(.4, .6, 0), .001)).toBe(true);
    expect(material(new Vector3(0, .1, 0), .001)).toBe(true);
  });
  it("refuses a real hole instead of declaring the solid empty", () => {
    expect(classify(cube().slice(2))).toBeNull();
  });
});

describe("rim capping", () => {
  const circle = (radius: number) => Array.from({ length: 16 }, (_, i) =>
    new Vector3(radius * Math.cos(i * Math.PI / 8), 0, radius * Math.sin(i * Math.PI / 8)));
  const area = (faces: Triangle[]) => faces.reduce((sum, face) => sum + face.getArea(), 0);
  it("keeps the bore of a hollow stud open", () => {
    const disc = area(capTriangles([circle(1)])!);
    expect(area(capTriangles([circle(.5), circle(1)])!)).toBeCloseTo(disc * .75);
  });
  it("does not invent a flat cap across a curved rim", () => {
    const rim = circle(1);
    rim[3].y = .2;
    expect(capTriangles([rim])).toBeNull();
  });
});

it("keeps the results when its small cache starts over", () => {
  const material = classify([...cube(), ...openStud()])!;
  const points = Array.from({ length: 9000 }, (_, i) =>
    new Vector3((i % 30) / 30 - .5, Math.floor(i / 30) % 30 / 25 - .5, Math.floor(i / 900) / 10 - .5));
  const first = points.map(point => material(point, .001));
  expect(points.map(point => material(point, .001))).toEqual(first);
  expect(first).toContain(true);
  expect(first).toContain(false);
});
