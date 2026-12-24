import { describe, expect, it } from "vitest";
import { IDENTITY, parseLDraw } from "../ldraw/parser";
import { readStudioGeometry, restoreMissingStudioSubmodels } from "./studio-geometry";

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

describe("submodels restored from other LDraw archive entries", () => {
  const source = (name: string, content: string) =>
    ({ name, bytes: new TextEncoder().encode(content) });
  const main = new TextEncoder().encode([
    "0 FILE main.ldr",
    "1 16 10 0 0 1 0 0 0 1 0 0 0 1 First",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 known.dat",
    "1 16 30 0 0 1 0 0 0 1 0 0 0 1 present",
    "0 NOFILE",
    "0 FILE present",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 existing.dat",
    "0 NOFILE",
  ].join("\n"));

  it("rebuilds a referenced hierarchy from any standard LDraw file without importing part definitions", () => {
    const restored = restoreMissingStudioSubmodels(main, [
      source("models/extra.ldr", [
        "0 FILE first",
        "1 15 5 0 0 1 0 0 0 1 0 0 0 1 Nested",
        "0 NOFILE",
        "0 FILE nested",
        "1 16 0 2 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "0 NOFILE",
        "0 FILE 3001.dat",
        "3 16 0 0 0 1 0 0 0 1 0",
        "0 NOFILE",
      ].join("\n")),
    ]);

    const parsed = parseLDraw(new TextDecoder().decode(restored.bytes));
    expect(restored.addedSections).toEqual(["nested", "first"]);
    expect(parsed.instances.map(instance => [instance.reference, instance.colorCode, instance.matrix[3]])).toEqual([
      ["3001.dat", "15", 15],
      ["known.dat", "16", 0],
      ["existing.dat", "16", 30],
    ]);
    expect(parsed.sections).not.toHaveProperty("3001.dat");
  });

  it("maps Studio BrickLink color IDs only through unambiguous evidence", () => {
    const studio = source("model2.ldr", [
      "0 FILE main.ldr",
      "0 FILE first",
      "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "0 NOFILE",
    ].join("\n"));
    const modelv1 = source("modelv1.ldr", [
      "0 FILE first",
      "10 1 False 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ].join("\n"));
    const restored = restoreMissingStudioSubmodels(main, [modelv1, studio]);
    expect(parseLDraw(new TextDecoder().decode(restored.bytes)).instances
      .find(instance => instance.reference === "3001.dat")?.colorCode).toBe("15");
  });

  it("keeps unmapped Studio colors inherited and reports them", () => {
    const studio = source("model2.ldr", [
      "0 FILE first",
      "1 999999 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ].join("\n"));
    const restored = restoreMissingStudioSubmodels(main, [studio]);
    expect(parseLDraw(new TextDecoder().decode(restored.bytes)).instances
      .find(instance => instance.reference === "3001.dat")?.colorCode).toBe("16");
    expect(restored.issues).toContainEqual(expect.objectContaining({
      code: "io-submodel-color", reference: "999999",
    }));
  });

  it("does not silently drop inline surfaces, ambiguous definitions or unresolved nested refs", () => {
    const inline = restoreMissingStudioSubmodels(main, [source("extra.ldr", [
      "0 FILE first",
      "3 16 0 0 0 1 0 0 0 1 0",
      "0 NOFILE",
    ].join("\n"))]);
    expect(inline.addedSections).toEqual([]);
    expect(inline.issues).toContainEqual(expect.objectContaining({
      code: "io-submodel-unresolved", reference: "first",
    }));

    const conflict = restoreMissingStudioSubmodels(main, [
      source("one.ldr", "0 FILE first\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.dat"),
      source("two.ldr", "0 FILE first\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 b.dat"),
    ]);
    expect(conflict.addedSections).toEqual([]);
    expect(conflict.issues).toContainEqual(expect.objectContaining({
      code: "io-submodel-unresolved", reference: "first",
    }));
  });

  it("uses case-insensitive section names and keeps source sections authoritative", () => {
    const restored = restoreMissingStudioSubmodels(main, [
      source("extra.ldr", [
        "0 FILE FIRST",
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 extra.dat",
        "0 NOFILE",
        "0 FILE present",
        "1 14 0 0 0 1 0 0 0 1 0 0 0 1 from-alt.dat",
        "0 NOFILE",
      ].join("\n")),
    ]);
    const parsed = parseLDraw(new TextDecoder().decode(restored.bytes));
    expect(parsed.instances.map(instance => instance.reference)).toContain("extra.dat");
    expect(parsed.instances.map(instance => instance.reference)).toContain("existing.dat");
    expect(parsed.instances.map(instance => instance.reference)).not.toContain("from-alt.dat");
  });
});
