import { expect, it } from "vitest";
import { connectionFixture, partLine } from "../connections/fixtures";
import { createEmptyDocument } from "../editor/model";
import { generateAutomaticInstructionSteps } from "./auto-generate";
import { promoteMountingBatches } from "./assembly-order";

it("moves a later nested mounting interface ahead of a loose module", () => {
  const batches = [["body"], ["head-core"], ["head-cover"], ["head-mount"]];
  const scope = new Map([
    ["body", ""], ["head-core", "head"], ["head-cover", "head"], ["head-mount", "head"],
  ]);
  const neighbours = new Map([
    ["body", new Set(["head-mount"])],
    ["head-core", new Set<string>()],
    ["head-cover", new Set<string>()],
    ["head-mount", new Set(["body"])],
  ]);
  expect(promoteMountingBatches(batches, neighbours, scope)).toEqual([
    ["body"], ["head-mount"], ["head-core"], ["head-cover"],
  ]);
});

it("builds the cores of repeated modules before their shared axle and outer covers", async () => {
  const doc = createEmptyDocument();
  const model = connectionFixture([
    "0 FILE main.ldr",
    partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"), "0 STEP",
    "1 16 0 0 -20 1 0 0 0 1 0 0 0 1 module.ldr", "0 STEP",
    "1 16 0 0 20 1 0 0 0 1 0 0 0 1 module.ldr", "0 STEP",
    "0 FILE module.ldr",
    partLine("3700", 0, 0, -10), "0 STEP",
    partLine("3023b", 0, -8, -10), "0 STEP",
    partLine("3700", 0, 0, 10), "0 STEP",
    partLine("3001", 0, -32), "0 STEP",
  ].join("\n"));
  doc.imported = model;
  const result = await generateAutomaticInstructionSteps(doc);
  const ids = model.instances.map(p => p.id);
  const steps = ids.map(id => result.steps.findIndex(step => step.partIds.includes(id)));
  expect(result.steps.flatMap(step => step.partIds).sort()).toEqual([...ids].sort());
  for (const first of [1, 5]) {
    expect(steps[first]).toBeLessThan(steps[first + 1]);
    expect(steps[first + 1]).toBeLessThan(steps[first + 2]);
    expect(steps[first + 2]).toBeLessThan(steps[0]);
    expect(steps[0]).toBeLessThan(steps[first + 3]);
  }
});
