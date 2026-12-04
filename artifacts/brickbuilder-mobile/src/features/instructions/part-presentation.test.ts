import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createEmptyDocument } from "../editor/model";
import { parseLDraw, IDENTITY } from "../formats/ldraw/parser";
import { instructionPartDocument, instructionPartGroups } from "./parts";
import { instructionPartPresentation, UNDERSIDE_VARIANT_FAMILIES } from "./part-presentation";
import { partProjectedSize } from "./part-projection";

function fixture(parts: [string, number][]) {
  const document = createEmptyDocument("Synthetic part variants");
  const source = parts.map(([id, color], index) => `1 ${color} ${index * 60} 0 0 1 0 0 0 1 0 0 0 1 ${id}.dat`).join("\n");
  document.imported = {
    version: 1, format: "ldr", sourceName: "synthetic.ldr", sourceText: source, originalBytes: [],
    ...parseLDraw(source), resources: {}, legalDocuments: [],
  };
  for (const part of document.imported.instances) {
    part.part.status = "resolved";
    part.part.brickLinkId = part.reference.replace(".dat", "");
    document.imported.resources[`parts/${part.reference}`] = {
      path: `parts/${part.reference}`, content: "0 Synthetic\n3 16 0 0 0 20 0 0 0 20 10",
      source: "https://library.ldraw.org", license: "CC BY 4.0", authors: [], legalTextRefs: [],
    };
  }
  return document;
}

describe("instruction-only part presentation", () => {
  it.each(["22885", "32952", "11211", "87087", "4070", "99207", "99781"])(
    "turns the reviewed rear-stud part %s upright without moving the model", id => {
      const document = fixture([[id, 15]]);
      const original = structuredClone(document);
      const part = document.imported!.instances[0];
      const entry = instructionPartGroups(document, [part.id])[0];
      const isolated = instructionPartDocument(document, entry);
      expect(isolated.imported!.instances[0].matrix).toEqual([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0]);
      expect(document).toEqual(original);
    },
  );

  it.each([
    { name: "rear studs", direction: "1 0 0 0 0 1 0 1 0", turn: true },
    { name: "front studs", direction: "1 0 0 0 0 -1 0 -1 0", turn: false },
    { name: "top studs", direction: "1 0 0 0 1 0 0 0 1", turn: false },
  ])("detects $name through a nested source reference", ({ direction, turn }) => {
    const document = fixture([["900001", 15]]), model = document.imported!;
    model.resources["parts/900001.dat"].content = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/nested.dat";
    model.resources["parts/s/nested.dat"] = { ...model.resources["parts/900001.dat"],
      content: `1 16 0 10 -10 ${direction} stud2a.dat` };
    const pose = instructionPartPresentation(model, "900001.dat");
    expect(pose[0]).toBe(turn ? -1 : 1);
    expect(pose[5]).toBe(1);
  });

  it("does not treat underside tubes as side studs and terminates cyclic resources", () => {
    const model = fixture([["900001", 15]]).imported!;
    model.resources["parts/900001.dat"].content = [
      "1 16 0 0 0 1 0 0 0 0 1 0 1 0 stud3.dat",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 900001.dat",
    ].join("\n");
    expect(instructionPartPresentation(model, "900001.dat")).toEqual(IDENTITY);
  });

  it("keeps physical image bounds aligned with the rotated surfaces", () => {
    const document = fixture([["22885", 15]]), model = document.imported!;
    model.resources["parts/22885.dat"].content = "3 16 0 0 0 100 0 0 0 -30 -10";
    const entry = instructionPartGroups(document, [model.instances[0].id])[0];
    const size = partProjectedSize(document, entry)!;
    expect(size.every(value => value > 0 && Number.isFinite(value))).toBe(true);
  });

  it("keeps opposed side studs balanced instead of inventing a preferred face", () => {
    const model = fixture([["900001", 15]]).imported!;
    model.resources["parts/900001.dat"].content = [
      "1 16 0 10 -10 1 0 0 0 0 1 0 1 0 stud2a.dat",
      "1 16 0 10 10 1 0 0 0 0 -1 0 -1 0 stud2a.dat",
    ].join("\n");
    expect(instructionPartPresentation(model, "900001.dat")).toEqual(IDENTITY);
  });
});

describe("same-color underside variant warnings", () => {
  it.each(UNDERSIDE_VARIANT_FAMILIES)("warns for family %j across separate steps", (...family) => {
    const document = fixture([[family[0], 15], [family[1], 15]]);
    for (const part of document.imported!.instances) {
      const [entry] = instructionPartGroups(document, [part.id]);
      expect(entry.undersideWarning).toBe(true);
      expect(entry.count).toBe(1);
    }
  });

  it("does not warn for different colors, one variant, repeats or unrelated parts", () => {
    const document = fixture([["3794b", 15], ["15573", 4], ["3794b", 15], ["3004", 15]]);
    const entries = instructionPartGroups(document, document.imported!.instances.map(part => part.id));
    expect(entries.every(entry => !entry.undersideWarning)).toBe(true);
    expect(entries.find(entry => entry.number === "3794b")!.count).toBe(2);
  });

  it("recomputes warnings after removing or recoloring the conflicting part", () => {
    const document = fixture([["3794b", 15], ["15573", 15]]);
    const [a, b] = document.imported!.instances;
    expect(instructionPartGroups(document, [a.id])[0].undersideWarning).toBe(true);
    b.colorCode = "4";
    expect(instructionPartGroups(document, [a.id])[0].undersideWarning).toBeUndefined();
    document.imported!.instances.pop();
    expect(instructionPartGroups(document, [a.id])[0].undersideWarning).toBeUndefined();
  });

  it("does not equate different finishes with the same display RGB", () => {
    const document = fixture([["3794b", 15], ["15573", 15]]);
    const [a, b] = document.imported!.instances;
    const color = { ldrawCode: "15", name: "White", hex: "#f4f4f4", alpha: 255, source: "Synthetic" };
    a.color = color;
    b.color = { ...color, ldrawCode: "900", name: "Transparent White", alpha: 128 };
    expect(instructionPartGroups(document, [a.id])[0].undersideWarning).toBeUndefined();
  });
});

const localRoot = "../../generated-artifacts/ldraw-approved-2026-11/parts/";
it.skipIf(!existsSync(`${localRoot}22885.dat`))("faces actual pinned LDraw side studs towards the camera", () => {
  const model = fixture([["22885", 15], ["11211", 15], ["87087", 15], ["4070", 15], ["32952", 15]]).imported!;
  for (const part of model.instances) {
    model.resources[`parts/${part.reference}`].content = readFileSync(`${localRoot}${part.reference}`, "utf8");
    expect(instructionPartPresentation(model, part.reference)[0]).toBe(-1);
  }
});
