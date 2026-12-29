import { Box3, PerspectiveCamera, Vector3 } from "three";
import { expect, it } from "vitest";
import { automaticStepCamera } from "./automatic-step-camera";

const box = (x: number, y: number, z: number, width = 1, height = 1, depth = 1) =>
  new Box3(new Vector3(x, y, z), new Vector3(x + width, y + height, z + depth));

it.each([0.42, 2.4])("frames all additions and local support below zero at aspect %s", aspect => {
  const boxes = new Map([["far", box(-90, 30, 100)], ["base", box(20, -10, 0, 4)],
    ["left", box(20, -9, 0)], ["right", box(23, -9, 0)]]);
  const pose = automaticStepCamera(boxes, ["left", "right"], aspect, 42)!;
  expect(pose.distance).toBeLessThan(25);
  const camera = new PerspectiveCamera(42, aspect, 0.1, 4000);
  camera.position.setFromSphericalCoords(pose.distance, pose.phi, pose.theta).add(pose.target);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld();
  for (const [id, bounds] of boxes) {
    if (id === "far") continue;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const p = new Vector3(x, y, z).project(camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(0.84);
        expect(Math.abs(p.z)).toBeLessThan(1);
      }
    }
  }
});

it("looks under a large overhead plate for a suspended addition", () => {
  const boxes = new Map([["roof", box(-40, 1, -40, 80, 1, 80)], ["new", box(0, 0, 0)]]);
  const pose = automaticStepCamera(boxes, ["new"], 1, 42)!;
  expect(pose.phi).toBeGreaterThan(Math.PI / 2);
  // Include a wide patch of the roof, not just the immediate contact point.
  expect(pose.distance).toBeGreaterThan(40);
  expect(pose.distance).toBeLessThan(160);
});

it("turns around to show a part behind a wall", () => {
  const boxes = new Map([["wall", box(-20, -20, 1, 40, 40)], ["new", box(0, 0, 0)]]);
  expect(Math.cos(automaticStepCamera(boxes, ["new"], 1, 42)!.theta)).toBeLessThan(0);
});

it.each([0.45, 2])("includes the wider assembly around an edge addition at aspect %s", aspect => {
  const boxes = new Map([["base", box(0, 0, 0, 12, 1, 8)], ["new", box(0, 1, 0)]]);
  const pose = automaticStepCamera(boxes, ["new"], aspect, 42)!;
  const camera = new PerspectiveCamera(42, aspect, 0.1, 4000);
  camera.position.setFromSphericalCoords(pose.distance, pose.phi, pose.theta).add(pose.target);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld();
  for (const x of [0, 12]) for (const y of [0, 2]) for (const z of [0, 8]) {
    const point = new Vector3(x, y, z).project(camera);
    expect(Math.max(Math.abs(point.x), Math.abs(point.y))).toBeLessThan(0.84);
  }
});
