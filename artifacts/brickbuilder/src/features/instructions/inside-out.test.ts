import { expect, it } from "vitest";
import { createEmptyDocument, type Brick } from "../editor/model";
import { stackingBounds } from "../engine/stacking";
import { connectionFixture, partLine } from "../connections/fixtures";
import { nativeBrickLinks } from "../connections/connected-move";
import { hasClearInsertionPath } from "./insertion-path";
import { generateAutomaticInstructionSteps } from "./auto-generate";

const brick = (id: string, x: number, z: number, y = 0): Brick => ({
  id, x, y, z, rotation: 0, type: "brick-2x2", color: "#bbb",
});

async function expectClearBuildPrefixes(
  doc: ReturnType<typeof createEmptyDocument>,
  partIds: string[],
  missingGeometryPartIds: string[] = [],
) {
  const importedBounds = doc.imported ? stackingBounds(doc.imported) : new Map();
  const bricks = new Map(doc.bricks.map(part => [part.id, part]));
  const connections = nativeBrickLinks(doc.imported, doc.bricks);
  const placed = new Set<string>();
  for (const id of partIds) {
    if (!missingGeometryPartIds.includes(id)) {
      expect(await hasClearInsertionPath(id, placed, doc.imported, importedBounds, bricks, connections)).toBe(true);
    }
    placed.add(id);
  }
}

it("keeps a disconnected four-sided shell open for the core regardless of input order", async () => {
  for (const reverse of [false, true]) {
    const doc = createEmptyDocument();
    doc.bricks = [brick("north", 0, -3), brick("west", -3, 0), brick("east", 3, 0),
      brick("south", 0, 3), brick("core", 0, 0)];
    if (reverse) doc.bricks.reverse();
    const result = await generateAutomaticInstructionSteps(doc);
    expect(result.steps[0].partIds).toEqual(["core"]);
    expect(result.steps.flatMap(s => s.partIds)).toHaveLength(5);
    await expectClearBuildPrefixes(doc, result.steps.flatMap(step => step.partIds), result.missingGeometryPartIds);
  }
});

it("splits a shared foundation layer, keeping the base first and covers last", async () => {
  const doc = createEmptyDocument();
  doc.bricks = [{ ...brick("base", 0, 0), type: "brick-2x4" },
    ...[-1, 0, 1].map(z => ({ ...brick(String(z), 0, z, 1.2), type: "brick-1x2" as const, rotation: 90 }))];
  const { steps } = await generateAutomaticInstructionSteps(doc);
  expect(steps.slice(0, 2).map(step => step.partIds)).toEqual([["base"], ["0"]]);
  expect(steps.slice(2).flatMap(step => step.partIds).sort()).toEqual(["-1", "1"]);
});

it.each([1, 2.5])("delays a roof until the inner brick at depth %s is in place", async depth => {
  const doc = createEmptyDocument();
  doc.bricks = [brick("column", 0, -1), brick("upper", 0, -1, 1.2),
    { ...brick("roof", 0, 0, 2.4), type: "brick-2x4" }, brick("inside", 0, depth)];
  const order = (await generateAutomaticInstructionSteps(doc)).steps.flatMap(s => s.partIds);
  expect(order.indexOf("inside")).toBeLessThan(order.indexOf("roof"));
  expect(order.indexOf("upper")).toBeLessThan(order.indexOf("roof"));
});

it("protects flat imported and mixed models without axle or source step metadata", async () => {
  for (const mixed of [false, true]) {
    const doc = createEmptyDocument();
    doc.imported = connectionFixture([partLine("3001", -100), partLine("3001", 100),
      ...(mixed ? [] : [partLine("3001")])].join("\n"));
    if (mixed) doc.bricks = [brick("center", 0, 0, -1.2)];
    const core = mixed ? "center" : doc.imported.instances[2].id;
    const result = await generateAutomaticInstructionSteps(doc);
    const { steps } = result;
    expect(steps[0].partIds).toEqual([core]);
    await expectClearBuildPrefixes(doc, steps.flatMap(step => step.partIds), result.missingGeometryPartIds);
  }
});

it("orders multiple concentric layers and permits cancellation during access checks", async () => {
  const doc = createEmptyDocument();
  doc.bricks = [-6, -3, 0, 3, 6].map(x => brick(String(x), x, 0));
  const { steps } = await generateAutomaticInstructionSteps(doc);
  const order = steps.flatMap(step => step.partIds);
  expect(order[0]).toBe("0");
  for (const side of [-1, 1]) expect(order.indexOf(String(3 * side))).toBeLessThan(order.indexOf(String(6 * side)));
  const abort = new AbortController();
  await expect(generateAutomaticInstructionSteps(doc, abort.signal, progress => {
    if (progress.phase === "access" && progress.completed === 1) abort.abort();
  })).rejects.toHaveProperty("name", "AbortError");
});

it("builds covered layers from the core outward whatever order they were modelled in", async () => {
  const doc = createEmptyDocument();
  // An outer cover over an inner cover over a core, listed from outside to inside.
  doc.bricks = [
    { ...brick("outer-cover", 0, 0, 3.6), type: "brick-2x4" },
    brick("outer-post", 0, 3, 0), brick("outer-post-2", 0, 3, 1.2), brick("outer-post-3", 0, 3, 2.4),
    { ...brick("inner-cover", 0, 0, 2.4), type: "brick-2x4" },
    brick("core-top", 0, 0, 1.2), brick("core", 0, 0),
  ];
  const result = await generateAutomaticInstructionSteps(doc);
  const order = result.steps.flatMap(step => step.partIds);
  const sequence = ["core", "core-top", "inner-cover", "outer-cover"].map(id => order.indexOf(id));
  expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  expect(result.fallbackPartIds).toEqual([]);
  await expectClearBuildPrefixes(doc, order);
});
