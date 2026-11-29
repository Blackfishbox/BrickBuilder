import { describe, expect, it } from "vitest";
import { snapFloorCoordinate } from "./floor-snapping";

describe("floor footprint alignment", () => {
  it("aligns even-width parts at whole studs and odd-width parts at half studs", () => {
    expect(snapFloorCoordinate(0.28, -1, 0)).toBe(0);
    expect(snapFloorCoordinate(0.28, -0.5, 0)).toBe(0.5);
    expect(snapFloorCoordinate(-1.28, -0.5, 0)).toBe(-1.5);
  });
  it("accounts for translated origins, rotated footprints and LDraw moulding clearance", () => {
    expect(snapFloorCoordinate(4.28, 3.5, 4)).toBe(4.5);
    expect(snapFloorCoordinate(0.28, -0.49, 0)).toBe(0.5);
    expect(snapFloorCoordinate(0.28, -1.99, 0)).toBe(0);
  });
});
