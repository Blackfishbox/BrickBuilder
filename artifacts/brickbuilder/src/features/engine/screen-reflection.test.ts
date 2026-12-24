import { OrthographicCamera, Vector3 } from "three";
import { expect, it } from "vitest";
import { standardCameraAngles } from "./camera-views";
import { setInstructionCameraMirrorX } from "./instruction-camera";
import { worldMatrix } from "./ldraw-geometry";

it("shows the LDraw front view unmirrored: +X stays on the right, -Y stays up", () => {
  const world = worldMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  const { theta, phi } = standardCameraAngles("front");
  const camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  camera.position.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta))
    .multiplyScalar(20);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  setInstructionCameraMirrorX(camera, true);
  const screen = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(world).project(camera);
  expect(screen(20, 0, 0).x).toBeGreaterThan(0);
  expect(screen(0, -20, 0).y).toBeGreaterThan(0);
  // The front of an LDraw model (-Z) is nearer to the viewer than its back.
  expect(screen(0, 0, -20).z).toBeLessThan(screen(0, 0, 20).z);
});
