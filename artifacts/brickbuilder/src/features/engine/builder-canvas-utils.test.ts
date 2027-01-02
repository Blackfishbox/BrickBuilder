import { Box3, PerspectiveCamera, Vector3 } from "three";
import { expect, it } from "vitest";
import { shiftAbovePanel } from "./builder-canvas-utils";

const view = { top: 100, height: 500 };
const camera = new PerspectiveCamera(42, 0.7, 0.1, 1000);
camera.position.set(0, 0, 20);
camera.updateMatrixWorld(true);
const box = (low: number, high: number) => new Box3(new Vector3(-1, low, -1), new Vector3(1, high, 1));

it("moves only what a panel covers, and never past the upper edge", () => {
  // The middle of the view is at 350 px.
  expect(shiftAbovePanel(camera, box(-1, 1), view, 500)).toBe(0);
  const shift = shiftAbovePanel(camera, box(-1, 1), view, 350);
  expect(shift).toBeGreaterThan(40);
  expect(shift).toBeLessThan(70);
  // Too tall for the free space: its upper end stays in sight.
  expect(shiftAbovePanel(camera, box(-6, 6), view, 350)).toBeLessThan(40);
  expect(shiftAbovePanel(camera, box(-20, 20), view, 350)).toBe(0);
});

it("ignores parts that reach behind the camera", () => {
  expect(shiftAbovePanel(camera, new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 30)), view, 200)).toBe(0);
});
