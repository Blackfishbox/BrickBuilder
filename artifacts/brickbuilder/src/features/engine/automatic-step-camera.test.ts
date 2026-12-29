import { Box3, PerspectiveCamera, Ray, Vector3 } from "three";
import { expect, it } from "vitest";
import { automaticStepCamera } from "./automatic-step-camera";

const box = (x: number, y: number, z: number, width = 1, height = 1, depth = 1) =>
  new Box3(new Vector3(x, y, z), new Vector3(x + width, y + height, z + depth));

it.each([0.42, 2.4])("frames this step and its placed context below zero at aspect %s", aspect => {
  const boxes = new Map([["far-model-section", box(-90, 30, 100)], ["base", box(20, -10, 0, 4)],
    ["left", box(20, -9, 0)], ["right", box(23, -9, 0)]]);
  const pose = automaticStepCamera(boxes, ["left", "right"], aspect, 42)!;
  expect(pose.distance).toBeLessThan(25);
  const camera = new PerspectiveCamera(42, aspect, 0.1, 4000);
  camera.position.setFromSphericalCoords(pose.distance, pose.phi, pose.theta).add(pose.target);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld();
  for (const id of ["base", "left", "right"]) {
    const bounds = boxes.get(id)!;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const p = new Vector3(x, y, z).project(camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(0.84);
        expect(Math.abs(p.z)).toBeLessThan(1);
      }
    }
  }
});

it("does not zoom out to an unrelated built section when framing the current step", () => {
  const local = new Map([["base", box(0, 0, 0, 12, 1, 8)], ["new", box(0, 1, 0)]]);
  const withRemote = new Map([...local, ["remote", box(65, 18, -30, 5, 3, 4)]]);
  expect(automaticStepCamera(withRemote, ["new"], 1.7, 42))
    .toEqual(automaticStepCamera(local, ["new"], 1.7, 42));
});

it("looks under a large overhead plate for a suspended addition", () => {
  const boxes = new Map([["roof", box(-40, 1, -40, 80, 1, 80)], ["new", box(0, 0, 0)]]);
  const pose = automaticStepCamera(boxes, ["new"], 1, 42)!;
  expect(pose.phi).toBeGreaterThan(Math.PI / 2);
  // Keep the entire overhead part in frame, not just its contact point.
  expect(pose.distance).toBeGreaterThan(40);
  expect(pose.distance).toBeLessThan(250);
});

it("turns around to show a part behind a wall", () => {
  const boxes = new Map([["wall", box(-20, -20, 1, 40, 40)], ["new", box(0, 0, 0)]]);
  expect(Math.cos(automaticStepCamera(boxes, ["new"], 1, 42)!.theta)).toBeLessThan(0);
});

it("chooses an angle that exposes every part added in the current step", () => {
  const boxes = new Map([
    ["wall", box(-20, -20, 1, 40, 40)],
    ["new-left", box(-2, 0, 0)],
    ["new-right", box(2, 0, 0)],
  ]);
  const ids = ["new-left", "new-right"];
  const pose = automaticStepCamera(boxes, ids, 1, 42)!;
  const eye = new Vector3().setFromSphericalCoords(1, pose.phi, pose.theta).multiplyScalar(pose.distance).add(pose.target);
  const ray = new Ray(eye, new Vector3());
  const hit = new Vector3(), surface = new Vector3();
  for (const id of ids) {
    const target = boxes.get(id)!;
    const center = target.getCenter(new Vector3());
    const points = [center];
    for (const x of [target.min.x, target.max.x]) for (const y of [target.min.y, target.max.y]) {
      for (const z of [target.min.z, target.max.z]) points.push(new Vector3(x, y, z).lerp(center, 0.18));
    }
    let visible = 0;
    for (const point of points) {
      ray.direction.subVectors(point, eye).normalize();
      const targetSurface = ray.intersectBox(target, surface);
      if (!targetSurface) continue;
      const depth = targetSurface.distanceToSquared(eye);
      const blocked = [...boxes].some(([otherId, other]) => otherId !== id &&
        (other.containsPoint(eye) || ray.intersectBox(other, hit) && hit.distanceToSquared(eye) < depth - 1e-5));
      if (!blocked) visible++;
    }
    expect(visible / points.length).toBeGreaterThanOrEqual(0.34);
  }
  expect(Math.cos(pose.theta)).toBeLessThan(0);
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
