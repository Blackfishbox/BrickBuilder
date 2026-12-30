import { Box3, Vector3 } from "three";
import { expect, it } from "vitest";
import { SweepGeometry, type SweepPart } from "./sweep-geometry";

const UP = new Vector3(0, 1, 0), RIGHT = new Vector3(1, 0, 0);

function boxPart(min: [number, number, number], max: [number, number, number], mesh = true): SweepPart {
  const at = (i: number) => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
  const triangles = Float32Array.from([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ].flatMap(at));
  return {
    box: new Box3(new Vector3(...min), new Vector3(...max)), shape: `${min}|${max}`,
    basis: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: new Vector3(), mesh: () => mesh ? [triangles] : undefined,
  };
}

it("finds a thin plate anywhere along the path but ignores neighbours that only touch", () => {
  const geometry = new SweepGeometry([
    boxPart([0, 0, 0], [40, 24, 40]), boxPart([10, 400, 10], [30, 402, 30]), boxPart([40, 0, 0], [80, 200, 40]),
  ]);
  const up = geometry.direction(UP), right = geometry.direction(RIGHT);
  expect(geometry.ahead(0, up)).toEqual([1]);
  expect(geometry.obstruction(0, 1, up)).toBe("blocked");
  expect(geometry.obstruction(0, 2, up)).toBe("clear");
  expect(geometry.obstruction(0, 2, right)).toBe("blocked");
  // A short lift does not reach the plate; from above it the way is free.
  expect(geometry.obstruction(0, 1, up, { reach: 100 })).toBe("clear");
  expect(geometry.obstruction(0, 1, up, { offset: new Vector3(0, 500, 0) })).toBe("clear");
  expect(geometry.obstruction(1, 0, up)).toBe("clear");
});

it("reports missing geometry instead of guessing", () => {
  const geometry = new SweepGeometry([boxPart([0, 0, 0], [20, 20, 20]), boxPart([0, 40, 0], [20, 60, 20], false)]);
  expect(geometry.hasGeometry(1)).toBe(false);
  expect(geometry.obstruction(0, 1, geometry.direction(UP))).toBe("unknown");
});

it("separates a placement that already intrudes from an obstacle further ahead", () => {
  const parts = [boxPart([0, 0, 0], [40, 24, 40]), boxPart([10, 10, 10], [60, 60, 30]), boxPart([0, 80, 0], [40, 90, 40])];
  const geometry = new SweepGeometry(parts, (a, b) => a + b === 1);
  const up = geometry.direction(UP);
  expect(geometry.obstruction(0, 1, up)).toBe("overlap");
  expect(geometry.obstruction(0, 2, up)).toBe("blocked");
  expect(new SweepGeometry(parts).obstruction(0, 1, up)).toBe("blocked");
});
