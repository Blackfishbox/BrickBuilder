import { describe, expect, it } from "vitest";
import { parseLDraw } from "../formats/ldraw/parser";
import type { ImportedModel } from "../formats/types";
import { modelSubmodels, submodelHiddenPartIds } from "./submodels";

const ref = (name: string) => `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
function model(source: string): ImportedModel {
  return {
    version: 1, format: "io", sourceName: "synthetic.io",
    sourceText: source, originalBytes: [], resources: {}, legalDocuments: [],
    ...parseLDraw(source),
  };
}
function assemblies() {
  return model([
    "0 FILE Main.ldr", ref("Cabin.ldr"), ref("Cabin.ldr"), ref("3001.dat"),
    "0 FILE Cabin.ldr", ref("Seat.ldr"), ref("3002.dat"),
    "0 FILE Seat.ldr", ref("3003.dat"),
    "0 FILE Unused.ldr", ref("3004.dat"),
  ].join("\n"));
}

describe("submodel visibility membership", () => {
  it("omits root models, flat files and unused definitions", () => {
    expect(modelSubmodels(undefined)).toEqual([]);
    expect(modelSubmodels(model(ref("3001.dat")))).toEqual([]);
    expect(modelSubmodels(assemblies()).map(group => group.name))
      .toEqual(["Cabin", "Seat", "Cabin", "Seat"]);
  });

  it("keeps repeated placements independent and includes nested descendants", () => {
    const groups = modelSubmodels(assemblies());
    expect(groups.map(group => group.occurrence)).toEqual([[0], [0, 0], [1], [1, 0]]);
    expect(groups.map(group => group.depth)).toEqual([0, 1, 0, 1]);
    expect(groups[0].partIds).toHaveLength(2);
    expect(groups[1].partIds).toEqual([groups[0].partIds[0]]);
    expect(groups[2].partIds.some(id => groups[0].partIds.includes(id))).toBe(false);
    expect(new Set(groups.map(group => group.id)).size).toBe(4);
  });

  it("hides multiple occurrences without changing source instances", () => {
    const doc = assemblies();
    const original = JSON.stringify(doc);
    const groups = modelSubmodels(doc);
    const hidden = submodelHiddenPartIds(groups, new Set([groups[0].id, groups[3].id]));
    expect(hidden.size).toBe(3);
    expect(hidden.has(doc.instances.at(-1)!.id)).toBe(false);
    expect(JSON.stringify(doc)).toBe(original);
  });

  it("does not reveal nested parts while a parent remains hidden", () => {
    const groups = modelSubmodels(assemblies());
    const hidden = new Set([groups[0].id, groups[1].id]);
    hidden.delete(groups[1].id);
    expect(submodelHiddenPartIds(groups, hidden)).toEqual(new Set(groups[0].partIds));
    expect(submodelHiddenPartIds(groups, new Set())).toEqual(new Set());
    expect(submodelHiddenPartIds(groups, new Set(["obsolete-id"]))).toEqual(new Set());
  });

  it("excludes custom DAT geometry but retains actual subassemblies", () => {
    const doc = model([
      "0 FILE Main.ldr", ref("custom.dat"),
      "0 FILE custom.dat", ref("Seat.ldr"),
      "0 FILE Seat.ldr", ref("3003.dat"),
    ].join("\n"));
    expect(modelSubmodels(doc).map(group => group.name)).toEqual(["Seat"]);
  });

  it("uses current surviving instance membership after edits", () => {
    const doc = assemblies();
    doc.instances = doc.instances.filter(part => part.sourceOccurrence?.[0] !== 0);
    expect(modelSubmodels(doc).map(group => group.occurrence)).toEqual([[1], [1, 0]]);
  });

  it("keeps named legacy imports accessible without inventing occurrence paths", () => {
    const doc = assemblies();
    for (const part of doc.instances) delete part.sourceOccurrence;
    const groups = modelSubmodels(doc);
    expect(groups.map(group => group.name)).toEqual(["Cabin", "Seat"]);
    expect(groups[0].partIds).toHaveLength(4);
    expect(groups[0].occurrence).toEqual([]);
  });
});
