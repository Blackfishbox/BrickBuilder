import { describe, expect, it } from "vitest";
import { DEFAULT_INSTRUCTION_PHI, DEFAULT_INSTRUCTION_THETA } from "./instruction-camera";
import { cameraAlignedNudge, cameraAxisEndpoints, cameraGroundBasis, gridAlignedNudge, standardCameraAngles, EDITOR_DEFAULT_THETA, initialViewTheta } from "./camera-views";

describe("movement along the stud grid", () => {
  it.each(Array.from({ length: 24 }, (_, index) => [index * 15]))("gives each arrow its own floor axis at %i degrees", degrees => {
    const theta = degrees * Math.PI / 180;
    const basis = cameraGroundBasis(theta, 1);
    const right = gridAlignedNudge({ x: 1, y: 0, z: 0 }, basis), up = gridAlignedNudge({ x: 0, y: 0.4, z: -1 }, basis);
    for (const step of [right, up]) expect([Math.abs(step.x), Math.abs(step.z)].sort()).toEqual([0, 1]);
    expect(Math.abs(right.x * up.x + right.z * up.z)).toBe(0);
    expect(up.y).toBe(0.4);
    // Never more than half a quarter turn away from what the eye expects.
    expect(right.x * basis.right.x + right.z * basis.right.z).toBeGreaterThan(0.7);
    expect(up.x * basis.up.x + up.z * basis.up.z).toBeGreaterThan(0.7);
  });
});

describe("standard camera views", () => {
  it.each([
    ["top", Math.PI, 0.08],
    ["front", Math.PI, Math.PI / 2],
    ["side", Math.PI / 2, Math.PI / 2],
    ["isometric", EDITOR_DEFAULT_THETA, DEFAULT_INSTRUCTION_PHI],
  ] as const)("aligns the %s direction using the scene's Y-up axes", (view, theta, phi) => {
    expect(standardCameraAngles(view)).toEqual({ theta, phi });
  });

  it("projects positive X, Y and Z into the current camera orientation", () => {
    const axes = cameraAxisEndpoints(0, Math.PI / 2);
    expect(axes).toEqual([
      { axis: "x", x: 12, y: 40, towardCamera: false },
      { axis: "y", x: 40, y: 12, towardCamera: false },
      { axis: "z", x: 40, y: 40, towardCamera: true },
    ]);

    const angled = cameraAxisEndpoints(Math.PI / 2, Math.PI / 2);
    expect(angled.find(axis => axis.axis === "x")).toMatchObject({ x: 40, y: 40, towardCamera: true });
    expect(angled.find(axis => axis.axis === "z")).toMatchObject({ x: 68, y: 40, towardCamera: false });
  });

  it.each([
    ["front", 0, Math.PI / 2, { x: -1, z: 0 }, { x: 0, z: 0 }],
    ["side", Math.PI / 2, Math.PI / 2, { x: 0, z: 1 }, { x: 0, z: 0 }],
    ["top", 0, 0.08, { x: -1, z: 0 }, { x: 0, z: -1 }],
    ["angled", Math.PI / 4, Math.PI / 3,
      { x: -Math.SQRT1_2, z: Math.SQRT1_2 },
      { x: -Math.SQRT1_2, z: -Math.SQRT1_2 }],
  ] as const)("aligns fine adjustments with the %s camera view", (_view, theta, phi, right, up) => {
    const basis = cameraGroundBasis(theta, phi);
    expect(basis.right.x).toBeCloseTo(right.x);
    expect(basis.right.z).toBeCloseTo(right.z);
    expect(basis.up.x).toBeCloseTo(up.x);
    expect(basis.up.z).toBeCloseTo(up.z);
    const rightNudge = cameraAlignedNudge({ x: 0.05, y: 0, z: 0 }, basis);
    expect(rightNudge.x).toBeCloseTo(right.x * 0.05);
    expect(rightNudge.z).toBeCloseTo(right.z * 0.05);
    const upNudge = cameraAlignedNudge({ x: 0, y: 0, z: -0.05 }, basis);
    expect(upNudge.x).toBeCloseTo(up.x * 0.05);
    expect(upNudge.z).toBeCloseTo(up.z * 0.05);
  });

  it("keeps the height adjustment vertical regardless of camera view", () => {
    const angled = cameraGroundBasis(Math.PI / 4, Math.PI / 3);
    expect(cameraAlignedNudge({ x: 0, y: 0.05, z: 0 }, angled)).toEqual({ x: 0, y: 0.05, z: 0 });
  });
});

it("starts the editor in front of the LDraw model and leaves instruction steps unchanged", () => {
  // Negative Z is the front; the camera's Z offset has the sign of cos(theta).
  expect(Math.cos(initialViewTheta())).toBeLessThan(0);
  expect(Math.cos(standardCameraAngles("isometric").theta)).toBeLessThan(0);
  expect(initialViewTheta("step-1")).toBe(DEFAULT_INSTRUCTION_THETA);
});
