import { describe, expect, it } from "vitest";
import { DEFAULT_INSTRUCTION_PHI, DEFAULT_INSTRUCTION_THETA } from "./instruction-camera";
import { cameraAxisEndpoints, standardCameraAngles } from "./camera-views";

describe("standard camera views", () => {
  it.each([
    ["top", 0, 0.08],
    ["front", 0, Math.PI / 2],
    ["side", Math.PI / 2, Math.PI / 2],
    ["isometric", DEFAULT_INSTRUCTION_THETA, DEFAULT_INSTRUCTION_PHI],
  ] as const)("aligns the %s direction using the scene's Y-up axes", (view, theta, phi) => {
    expect(standardCameraAngles(view)).toEqual({ theta, phi });
  });

  it("projects positive X, Y and Z into the current camera orientation", () => {
    const axes = cameraAxisEndpoints(0, Math.PI / 2);
    expect(axes).toEqual([
      { axis: "x", x: 68, y: 40, towardCamera: false },
      { axis: "y", x: 40, y: 12, towardCamera: false },
      { axis: "z", x: 40, y: 40, towardCamera: true },
    ]);

    const angled = cameraAxisEndpoints(Math.PI / 2, Math.PI / 2);
    expect(angled.find(axis => axis.axis === "x")).toMatchObject({ x: 40, y: 40, towardCamera: true });
    expect(angled.find(axis => axis.axis === "z")).toMatchObject({ x: 12, y: 40, towardCamera: false });
  });
});
