import { expect, it } from "vitest";
import { connectionFixture, partLine } from "../connections/fixtures";
import { createEmptyDocument } from "../editor/model";
import { generateAutomaticInstructionSteps } from "./auto-generate";
import { assemblyOrder, promoteMountingBatches, stabilizeBatches } from "./assembly-order";

it("holds an isolated root part until a later step supplies its connection", () => {
  const batches = [["base"], ["loose-pin"], ["mount", "side-plate"]];
  const neighbours = new Map([
    ["base", new Set<string>()],
    ["loose-pin", new Set(["mount"])],
    ["mount", new Set(["base", "loose-pin"])],
    ["side-plate", new Set(["base"])],
  ]);
  const result = stabilizeBatches(batches, neighbours, new Set(["base"]));
  expect(result.batches).toEqual([["base"], ["mount", "side-plate", "loose-pin"]]);
  expect(result.unresolved).toEqual([]);
});

it("holds a connected preassembly until its mount reaches the grounded build", () => {
  const batches = [["base"], ["subpart-a", "subpart-b"], ["mount"]];
  const neighbours = new Map([
    ["base", new Set(["mount"])],
    ["subpart-a", new Set(["subpart-b", "mount"])],
    ["subpart-b", new Set(["subpart-a"])],
    ["mount", new Set(["base", "subpart-a"])],
  ]);

  const result = stabilizeBatches(batches, neighbours, new Set(["base"]));
  expect(result.batches).toEqual([["base"], ["mount", "subpart-a", "subpart-b"]]);
  expect(result.unresolved).toEqual([]);
});

it("retains a root part with no later mounting connection for a warning fallback", () => {
  const batches = [["base"], ["isolated"]];
  const neighbours = new Map([["base", new Set<string>()], ["isolated", new Set<string>()]]);
  const result = stabilizeBatches(batches, neighbours, new Set(["base"]));
  expect(result.batches.flat()).toEqual(["base", "isolated"]);
  expect(result.unresolved).toEqual(["isolated"]);
});

it("splits large connected batches into compact steps by default", () => {
  const ids = Array.from({ length: 10 }, (_, index) => `part-${index}`);
  const neighbours = new Map(ids.map((id, index) => [
    id,
    new Set([ids[index - 1], ids[index + 1]].filter((other): other is string => !!other)),
  ]));

  const result = stabilizeBatches([ids], neighbours, new Set([ids[0]]));
  expect(result.batches.map(batch => batch.length)).toEqual([4, 4, 2]);
  expect(result.batches.flat()).toEqual(ids);
});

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

it("promotes every verified mount before a nested module's separate branches", () => {
  const batches = [["body"], ["arm-core"], ["arm-mount-a"], ["arm-plate"], ["arm-mount-b"], ["arm-end"]];
  const scope = new Map([
    ["body", ""], ["arm-core", "arm"], ["arm-mount-a", "arm"],
    ["arm-plate", "arm"], ["arm-mount-b", "arm"], ["arm-end", "arm"],
  ]);
  const neighbours = new Map([
    ["body", new Set(["arm-mount-a", "arm-mount-b"])],
    ["arm-core", new Set<string>()],
    ["arm-mount-a", new Set(["body"])],
    ["arm-plate", new Set<string>()],
    ["arm-mount-b", new Set(["body"])],
    ["arm-end", new Set<string>()],
  ]);

  expect(promoteMountingBatches(batches, neighbours, scope)).toEqual([
    ["body"], ["arm-mount-a"], ["arm-mount-b"], ["arm-core"], ["arm-plate"], ["arm-end"],
  ]);
});

it("preserves the authored order when a nested module has no verified mount", () => {
  const batches = [["body"], ["module-core"], ["module-cover"]];
  const scope = new Map([
    ["body", ""], ["module-core", "module"], ["module-cover", "module"],
  ]);
  const neighbours = new Map([
    ["body", new Set<string>()],
    ["module-core", new Set<string>()],
    ["module-cover", new Set<string>()],
  ]);

  expect(promoteMountingBatches(batches, neighbours, scope)).toBe(batches);
});

it("moves a late mount ahead without disturbing the remaining module or sibling steps", () => {
  const batches = [
    ["body"], ["head-core"], ["head-cover"], ["head-mount"],
    ["arm-core"], ["arm-cover"], ["arm-mount"],
  ];
  const scope = new Map([
    ["body", ""], ["head-core", "head"], ["head-cover", "head"], ["head-mount", "head"],
    ["arm-core", "arm"], ["arm-cover", "arm"], ["arm-mount", "arm"],
  ]);
  const neighbours = new Map([
    ["body", new Set(["head-mount"])],
    ["head-core", new Set<string>()],
    ["head-cover", new Set<string>()],
    ["head-mount", new Set(["body"])],
    ["arm-core", new Set<string>()],
    ["arm-cover", new Set<string>()],
    ["arm-mount", new Set<string>()],
  ]);

  expect(promoteMountingBatches(batches, neighbours, scope)).toEqual([
    ["body"], ["head-mount"], ["head-core"], ["head-cover"],
    ["arm-core"], ["arm-cover"], ["arm-mount"],
  ]);
});

it("keeps promoted mounts from sibling modules in their own authored sequences", () => {
  const batches = [
    ["body"],
    ["left-core"], ["left-cover"],
    ["right-core"], ["right-cover"],
    ["left-mount-a", "right-mount-a"],
    ["left-mount-b", "right-mount-b"],
  ];
  const scope = new Map([
    ["body", ""],
    ["left-core", "left"], ["left-cover", "left"],
    ["left-mount-a", "left"], ["left-mount-b", "left"],
    ["right-core", "right"], ["right-cover", "right"],
    ["right-mount-a", "right"], ["right-mount-b", "right"],
  ]);
  const neighbours = new Map([
    ["body", new Set(["left-mount-a", "left-mount-b", "right-mount-a", "right-mount-b"])],
    ["left-core", new Set<string>()],
    ["left-cover", new Set<string>()],
    ["left-mount-a", new Set(["body"])],
    ["left-mount-b", new Set(["body"])],
    ["right-core", new Set<string>()],
    ["right-cover", new Set<string>()],
    ["right-mount-a", new Set(["body"])],
    ["right-mount-b", new Set(["body"])],
  ]);

  const promoted = promoteMountingBatches(batches, neighbours, scope);
  expect(promoted).toEqual([
    ["body"],
    ["left-mount-a"], ["left-mount-b"], ["left-core"], ["left-cover"],
    ["right-mount-a"], ["right-mount-b"], ["right-core"], ["right-cover"],
  ]);
  expect(promoted.flat().sort()).toEqual(batches.flat().sort());
});

it("keeps deep mounts attached through a promoted parent without dropping other branches", () => {
  const batches = [
    ["base"],
    ["middle-core"], ["middle-cover"], ["middle-mount-a"], ["middle-branch"], ["middle-mount-b"],
    ["deep-core"], ["deep-cover"], ["deep-mount-a"], ["deep-branch"], ["deep-mount-b"],
    ["uncertain-core"], ["uncertain-mount"],
  ];
  const scope = new Map([
    ["base", ""],
    ["middle-core", "middle"], ["middle-cover", "middle"],
    ["middle-mount-a", "middle"], ["middle-branch", "middle"], ["middle-mount-b", "middle"],
    ["deep-core", "middle/deep"], ["deep-cover", "middle/deep"],
    ["deep-mount-a", "middle/deep"], ["deep-branch", "middle/deep"], ["deep-mount-b", "middle/deep"],
    ["uncertain-core", "middle/uncertain"], ["uncertain-mount", "middle/uncertain"],
  ]);
  const neighbours = new Map([
    ["base", new Set(["middle-mount-a", "middle-mount-b"])],
    ["middle-core", new Set<string>()],
    ["middle-cover", new Set<string>()],
    ["middle-mount-a", new Set(["base", "deep-mount-a"])],
    ["middle-branch", new Set(["middle-mount-a"])],
    ["middle-mount-b", new Set(["base", "deep-mount-b"])],
    ["deep-core", new Set<string>()],
    ["deep-cover", new Set<string>()],
    ["deep-mount-a", new Set(["middle-mount-a"])],
    ["deep-branch", new Set(["deep-mount-a"])],
    ["deep-mount-b", new Set(["middle-mount-b"])],
    ["uncertain-core", new Set<string>()],
    ["uncertain-mount", new Set<string>()],
  ]);

  const promoted = promoteMountingBatches(batches, neighbours, scope);
  expect(promoted).toEqual([
    ["base"],
    ["middle-mount-a"], ["middle-mount-b"], ["middle-core"], ["middle-cover"], ["middle-branch"],
    ["deep-mount-a"], ["deep-mount-b"], ["deep-core"], ["deep-cover"], ["deep-branch"],
    ["uncertain-core"], ["uncertain-mount"],
  ]);
  expect(promoted.flat().sort()).toEqual(batches.flat().sort());
});

it("keeps mounts from repeated deep branches with their own parent occurrence", () => {
  const batches = [
    ["base"],
    ["parent-a-core"], ["parent-a-cover"], ["parent-a-mount"],
    ["parent-b-core"], ["parent-b-cover"], ["parent-b-mount"],
    ["deep-a-core"], ["deep-a-branch"], ["deep-a-mount"], ["deep-a-detail"],
    ["deep-b-core"], ["deep-b-branch"], ["deep-b-mount"], ["deep-b-detail"],
  ];
  const scope = new Map([
    ["base", ""],
    ["parent-a-mount", "parent/0"], ["parent-a-core", "parent/0"], ["parent-a-cover", "parent/0"],
    ["parent-b-mount", "parent/1"], ["parent-b-core", "parent/1"], ["parent-b-cover", "parent/1"],
    ["deep-a-mount", "parent/0/deep/0"], ["deep-a-core", "parent/0/deep/0"],
    ["deep-a-branch", "parent/0/deep/0"], ["deep-a-detail", "parent/0/deep/0"],
    ["deep-b-mount", "parent/1/deep/0"], ["deep-b-core", "parent/1/deep/0"],
    ["deep-b-branch", "parent/1/deep/0"], ["deep-b-detail", "parent/1/deep/0"],
  ]);
  const neighbours = new Map([
    ["base", new Set(["parent-a-mount", "parent-b-mount"])],
    ["parent-a-mount", new Set(["base"])],
    ["parent-a-core", new Set<string>()],
    ["parent-a-cover", new Set<string>()],
    ["parent-b-mount", new Set(["base"])],
    ["parent-b-core", new Set<string>()],
    ["parent-b-cover", new Set<string>()],
    ["deep-a-mount", new Set(["parent-a-cover"])],
    ["deep-a-core", new Set<string>()],
    ["deep-a-branch", new Set<string>()],
    ["deep-a-detail", new Set<string>()],
    ["deep-b-mount", new Set(["parent-b-cover"])],
    ["deep-b-core", new Set<string>()],
    ["deep-b-branch", new Set<string>()],
    ["deep-b-detail", new Set<string>()],
  ]);

  const promoted = promoteMountingBatches(batches, neighbours, scope);
  expect(promoted).toEqual([
    ["base"],
    ["parent-a-mount"], ["parent-a-core"], ["parent-a-cover"],
    ["parent-b-mount"], ["parent-b-core"], ["parent-b-cover"],
    ["deep-a-mount"], ["deep-a-core"], ["deep-a-branch"], ["deep-a-detail"],
    ["deep-b-mount"], ["deep-b-core"], ["deep-b-branch"], ["deep-b-detail"],
  ]);
  expect(promoted.flat().sort()).toEqual(batches.flat().sort());
});

it("keeps three-level mounts with their parent, child, and grandchild sequences", () => {
  const batches = [
    ["foundation"],
    ["parent-core"], ["parent-shell"],
    ["left-core"], ["left-cover"],
    ["right-core"], ["right-cover"],
    ["leaf-core"], ["leaf-cover"], ["leaf-detail"],
    ["leaf-mount-a", "right-mount-a", "parent-mount-a"],
    ["leaf-mount-b", "right-mount-b", "parent-mount-b"],
  ];
  const scope = new Map([
    ["foundation", ""],
    ["parent-core", "parent"], ["parent-shell", "parent"],
    ["parent-mount-a", "parent"], ["parent-mount-b", "parent"],
    ["left-core", "parent/left"], ["left-cover", "parent/left"],
    ["right-core", "parent/right"], ["right-cover", "parent/right"],
    ["right-mount-a", "parent/right"], ["right-mount-b", "parent/right"],
    ["leaf-core", "parent/left/leaf"], ["leaf-cover", "parent/left/leaf"],
    ["leaf-detail", "parent/left/leaf"],
    ["leaf-mount-a", "parent/left/leaf"], ["leaf-mount-b", "parent/left/leaf"],
  ]);
  const neighbours = new Map([
    ["foundation", new Set(["parent-mount-a", "parent-mount-b"])],
    ["parent-core", new Set<string>()],
    ["parent-shell", new Set<string>()],
    ["parent-mount-a", new Set(["foundation"])],
    ["parent-mount-b", new Set(["foundation"])],
    ["left-core", new Set<string>()],
    ["left-cover", new Set<string>()],
    ["right-core", new Set<string>()],
    ["right-cover", new Set<string>()],
    ["right-mount-a", new Set(["parent-shell"])],
    ["right-mount-b", new Set(["parent-shell"])],
    ["leaf-core", new Set<string>()],
    ["leaf-cover", new Set<string>()],
    ["leaf-detail", new Set<string>()],
    ["leaf-mount-a", new Set(["left-cover"])],
    ["leaf-mount-b", new Set(["left-cover"])],
  ]);

  const promoted = promoteMountingBatches(batches, neighbours, scope);
  expect(promoted).toEqual([
    ["foundation"],
    ["parent-mount-a"], ["parent-mount-b"], ["parent-core"], ["parent-shell"],
    ["left-core"], ["left-cover"],
    ["right-mount-a"], ["right-mount-b"], ["right-core"], ["right-cover"],
    ["leaf-mount-a"], ["leaf-mount-b"], ["leaf-core"], ["leaf-cover"], ["leaf-detail"],
  ]);
  expect(promoted.flat().sort()).toEqual(batches.flat().sort());
});

it("keeps four-level mounts with their own authored sibling sequences", () => {
  const batches = [
    ["foundation"],
    ["parent-core"], ["parent-shell"],
    ["left-core"], ["left-cover"],
    ["right-core"], ["right-cover"],
    ["middle-core"], ["middle-cover"],
    ["leaf-core"], ["leaf-cover"], ["leaf-detail"],
    ["leaf-mount-a", "right-mount-a", "parent-mount-a", "middle-mount-a", "left-mount-a"],
    ["leaf-mount-b", "right-mount-b", "parent-mount-b", "middle-mount-b", "left-mount-b"],
  ];
  const scope = new Map([
    ["foundation", ""],
    ["parent-core", "parent"], ["parent-shell", "parent"],
    ["parent-mount-a", "parent"], ["parent-mount-b", "parent"],
    ["left-core", "parent/left"], ["left-cover", "parent/left"],
    ["left-mount-a", "parent/left"], ["left-mount-b", "parent/left"],
    ["right-core", "parent/right"], ["right-cover", "parent/right"],
    ["right-mount-a", "parent/right"], ["right-mount-b", "parent/right"],
    ["middle-core", "parent/left/middle"], ["middle-cover", "parent/left/middle"],
    ["middle-mount-a", "parent/left/middle"], ["middle-mount-b", "parent/left/middle"],
    ["leaf-core", "parent/left/middle/leaf"], ["leaf-cover", "parent/left/middle/leaf"],
    ["leaf-detail", "parent/left/middle/leaf"],
    ["leaf-mount-a", "parent/left/middle/leaf"], ["leaf-mount-b", "parent/left/middle/leaf"],
  ]);
  const neighbours = new Map([
    ["foundation", new Set(["parent-mount-a", "parent-mount-b"])],
    ["parent-core", new Set<string>()],
    ["parent-shell", new Set<string>()],
    ["parent-mount-a", new Set(["foundation"])],
    ["parent-mount-b", new Set(["foundation"])],
    ["left-core", new Set<string>()],
    ["left-cover", new Set<string>()],
    ["left-mount-a", new Set(["parent-shell"])],
    ["left-mount-b", new Set(["parent-shell"])],
    ["right-core", new Set<string>()],
    ["right-cover", new Set<string>()],
    ["right-mount-a", new Set(["parent-shell"])],
    ["right-mount-b", new Set(["parent-shell"])],
    ["middle-core", new Set<string>()],
    ["middle-cover", new Set<string>()],
    ["middle-mount-a", new Set(["left-cover"])],
    ["middle-mount-b", new Set(["left-cover"])],
    ["leaf-core", new Set<string>()],
    ["leaf-cover", new Set<string>()],
    ["leaf-detail", new Set<string>()],
    ["leaf-mount-a", new Set(["middle-cover"])],
    ["leaf-mount-b", new Set(["middle-cover"])],
  ]);

  const promoted = promoteMountingBatches(batches, neighbours, scope);
  expect(promoted).toEqual([
    ["foundation"],
    ["parent-mount-a"], ["parent-mount-b"], ["parent-core"], ["parent-shell"],
    ["left-mount-a"], ["left-mount-b"], ["left-core"], ["left-cover"],
    ["right-mount-a"], ["right-mount-b"], ["right-core"], ["right-cover"],
    ["middle-mount-a"], ["middle-mount-b"], ["middle-core"], ["middle-cover"],
    ["leaf-mount-a"], ["leaf-mount-b"], ["leaf-core"], ["leaf-cover"], ["leaf-detail"],
  ]);
  expect(promoted.flat().sort()).toEqual(batches.flat().sort());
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

it("falls back from cyclic nested mount dependencies without dropping parts", async () => {
  const model = connectionFixture([
    "0 FILE main.ldr",
    partLine("3001"), "0 STEP",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 module.ldr", "0 STEP",
    "0 FILE module.ldr",
    partLine("3001", 0, 0, 0), "0 STEP",
    partLine("3001", 0, 20, 0), "0 STEP",
    partLine("3001", 0, 40, 0), "0 STEP",
  ].join("\n"));
  const root = model.instances.find(part => part.sourceOccurrence?.length === 1)!;
  const nested = model.instances.filter(part => part.sourceOccurrence?.[0] === 2);
  expect(nested).toHaveLength(3);
  const secondMount = nested[2];
  const cyclicInsertion = {
    axleBatch: (id: string) => id === root.id ? [secondMount.id]
      : id === secondMount.id ? [root.id] : [],
  } as unknown as Parameters<typeof assemblyOrder>[1];
  const neighbours = new Map(model.instances.map(part => [part.id, new Set<string>()]));

  expect(assemblyOrder(model, cyclicInsertion, neighbours)).toBeUndefined();

  const document = createEmptyDocument();
  document.imported = model;
  const generated = await generateAutomaticInstructionSteps(document);
  expect(generated.steps.flatMap(step => step.partIds).sort())
    .toEqual(model.instances.map(part => part.id).sort());
});
