import { describe, expect, it } from "vitest";
import { IDENTITY } from "../ldraw/parser";
import { readStudioGeometry } from "./studio-geometry";

const model = new TextEncoder().encode([
  "0 FILE synthetic.io",
  "1 -1 10 0 0 1 0 0 0 1 0 0 0 1 Group",
  "0 FILE Group",
  "1 4 5 0 0 1 0 0 0 1 0 0 0 1 print.dat",
  "0 NOFILE",
  "0 FILE print.dat",
  "1 -1 0 0 0 1 0 0 0 1 0 0 0 1 face.dat",
  "2 -2 0 0 0 1 0 0",
  "0 NOFILE",
  "0 FILE face.dat",
  "3 -1 0 0 0 1 0 0 0 0 1",
  "0 NOFILE",
].join("\r\n"));
const at = (x: number) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0] as typeof IDENTITY;

describe("Studio embedded geometry", () => {
  it("finds a renamed part by its placement and keeps dependencies private", () => {
    const files = readStudioGeometry(model, [{ reference: "bl_other.dat", matrix: at(15) }]);
    expect(Object.keys(files).sort()).toEqual(["parts/bbio/face.dat", "parts/bl_other.dat"]);
    expect(files["parts/bl_other.dat"].content).toContain("1 16 0 0 0 1 0 0 0 1 0 0 0 1 bbio/face.dat");
    expect(files["parts/bl_other.dat"].content).toContain("2 24 0 0 0 1 0 0");
    expect(files["parts/bbio/face.dat"].content).toMatch(/^3 16 /);
    expect(files["parts/bl_other.dat"].license).toBe("Project-source");
  });
  it("adds nothing for a part the archive does not contain", () => {
    expect(readStudioGeometry(model, [{ reference: "unknown.dat", matrix: at(99) }])).toEqual({});
  });
});
