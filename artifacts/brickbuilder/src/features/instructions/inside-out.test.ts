import { Box3, Vector3 } from "three";
import { expect, it } from "vitest";
import { createEmptyDocument, type Brick } from "../editor/model";
import { stackingBounds } from "../engine/stacking";
import { connectionFixture, partLine } from "../connections/fixtures";
import { nativeBrickLinks } from "../connections/connected-move";
import { hasClearInsertionPath } from "./insertion-path";
import { generateAutomaticInstructionSteps } from "./auto-generate";
import { insideOutOrder } from "./inside-out";
import { insertionOrder } from "./insertion-order";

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

it("installs the core before a nested cover that was already mounted", async () => {
  const batches = [["base"], ["nested-cover"], ["parent-core"]];
  const bounds = new Map([
    ["base", new Box3(new Vector3(0, 0, 0), new Vector3(4, 0.4, 4))],
    ["nested-cover", new Box3(new Vector3(0, 1.2, 0), new Vector3(4, 1.6, 4))],
    ["parent-core", new Box3(new Vector3(1, 0.4, 1), new Vector3(3, 1.2, 3))],
  ]);
  const scope = new Map([
    ["base", "parent"],
    ["nested-cover", "parent/mounted-subassembly"],
    ["parent-core", "parent"],
  ]);
  const links = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  const result = await insideOutOrder(batches, bounds, links, links, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);
  const order = result.batches.flat();

  expect(order.indexOf("parent-core")).toBeLessThan(order.indexOf("nested-cover"));
});

it("keeps a nested cover before every part that depends on its support", async () => {
  const batches = [["base"], ["nested-cover"], ["parent-core"], ["supported-part"]];
  const bounds = new Map([
    ["base", new Box3(new Vector3(20, 0, 20), new Vector3(21, 0.4, 21))],
    ["nested-cover", new Box3(new Vector3(0, 1.2, 0), new Vector3(4, 1.8, 4))],
    ["parent-core", new Box3(new Vector3(1, 0.4, 1), new Vector3(3, 1.2, 3))],
    ["supported-part", new Box3(new Vector3(30, 1.2, 30), new Vector3(31, 1.6, 31))],
  ]);
  const scope = new Map([
    ["base", "parent"],
    ["nested-cover", "parent/subassembly"],
    ["parent-core", "parent"],
    ["supported-part", "parent"],
  ]);
  const neighbours = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  neighbours.get("nested-cover")!.add("supported-part");
  neighbours.get("supported-part")!.add("nested-cover");
  const supports = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  supports.get("parent-core")!.add("base");
  supports.get("supported-part")!.add("nested-cover");
  const result = await insideOutOrder(batches, bounds, neighbours, supports, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);
  const order = result.batches.flat();

  expect(order.indexOf("parent-core")).toBeLessThan(order.indexOf("nested-cover"));
  expect(order.indexOf("nested-cover")).toBeLessThan(order.indexOf("supported-part"));
});

it("moves a complete step ahead of an already installed nested plate", async () => {
  const batches = [
    ["cover-step-first", "nested-cover", "cover-step-third", "cover-step-fourth"],
    ["core-step-first", "core-step-second", "parent-core", "core-step-fourth"],
  ];
  const bounds = new Map<string, Box3>([
    ["cover-step-first", new Box3(new Vector3(20, 0, 20), new Vector3(21, 0.4, 21))],
    ["nested-cover", new Box3(new Vector3(0, 1.2, 0), new Vector3(4, 1.8, 4))],
    ["cover-step-third", new Box3(new Vector3(22, 0, 20), new Vector3(23, 0.4, 21))],
    ["cover-step-fourth", new Box3(new Vector3(24, 0, 20), new Vector3(25, 0.4, 21))],
    ["core-step-first", new Box3(new Vector3(30, 0, 30), new Vector3(31, 0.4, 31))],
    ["core-step-second", new Box3(new Vector3(32, 0, 30), new Vector3(33, 0.4, 31))],
    ["parent-core", new Box3(new Vector3(1, 0, 1), new Vector3(3, 1.2, 3))],
    ["core-step-fourth", new Box3(new Vector3(34, 0, 30), new Vector3(35, 0.4, 31))],
  ]);
  const scope = new Map([
    ...batches[0].map(id => [id, id === "nested-cover" ? "parent/subassembly" : "parent"] as const),
    ...batches[1].map(id => [id, "parent"] as const),
  ]);
  const links = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  const result = await insideOutOrder(batches, bounds, links, links, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);
  const order = result.batches.flat();

  expect(order.indexOf("parent-core")).toBeLessThan(order.indexOf("nested-cover"));
  expect(result.batches.every(batch => batch.length <= 4)).toBe(true);
  expect([...order].sort()).toEqual(batches.flat().sort());
});

it("defers a nested plate instead of leaving parent parts underneath it", async () => {
  const batches = [
    ["foundation-a", "foundation-b", "foundation-c", "foundation-d"],
    ["parent-side-a", "nested-cover", "parent-side-b", "parent-side-c"],
    ["parent-wall-a", "parent-wall-b", "parent-wall-c", "parent-wall-d"],
    ["parent-floor", "nested-detail", "parent-core-a", "parent-core-b"],
  ];
  const bounds = new Map<string, Box3>([
    ["foundation-a", new Box3(new Vector3(20, 0, 20), new Vector3(21, 0.4, 21))],
    ["foundation-b", new Box3(new Vector3(22, 0, 20), new Vector3(23, 0.4, 21))],
    ["foundation-c", new Box3(new Vector3(24, 0, 20), new Vector3(25, 0.4, 21))],
    ["foundation-d", new Box3(new Vector3(26, 0, 20), new Vector3(27, 0.4, 21))],
    ["parent-side-a", new Box3(new Vector3(30, 0, 30), new Vector3(31, 0.4, 31))],
    ["nested-cover", new Box3(new Vector3(0, 1.2, 0), new Vector3(4, 1.8, 4))],
    ["parent-side-b", new Box3(new Vector3(32, 0, 30), new Vector3(33, 0.4, 31))],
    ["parent-side-c", new Box3(new Vector3(34, 0, 30), new Vector3(35, 0.4, 31))],
    ["parent-wall-a", new Box3(new Vector3(40, 0, 40), new Vector3(41, 0.4, 41))],
    ["parent-wall-b", new Box3(new Vector3(42, 0, 40), new Vector3(43, 0.4, 41))],
    ["parent-wall-c", new Box3(new Vector3(44, 0, 40), new Vector3(45, 0.4, 41))],
    ["parent-wall-d", new Box3(new Vector3(46, 0, 40), new Vector3(47, 0.4, 41))],
    ["parent-floor", new Box3(new Vector3(8, 0, 8), new Vector3(9, 0.4, 9))],
    ["nested-detail", new Box3(new Vector3(10, 0, 10), new Vector3(11, 0.4, 11))],
    ["parent-core-a", new Box3(new Vector3(1, 0.4, 1), new Vector3(2, 1.2, 2))],
    ["parent-core-b", new Box3(new Vector3(2, 0.4, 2), new Vector3(3, 1.2, 3))],
  ]);
  const scope = new Map<string, string>([
    ...batches.flatMap(batch => batch.map(id => [
      id, id === "nested-cover" || id === "nested-detail" ? "parent/subassembly" : "parent",
    ] as const)),
  ]);
  const links = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  const result = await insideOutOrder(batches, bounds, links, links, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);
  const order = result.batches.flat();

  expect(order.indexOf("parent-core-a")).toBeLessThan(order.indexOf("nested-cover"));
  expect(order.indexOf("parent-core-b")).toBeLessThan(order.indexOf("nested-cover"));
});

it("builds nested cover layers from the core outward", async () => {
  const batches = [["foundation"], ["outer-cover"], ["inner-cover"], ["core"]];
  const bounds = new Map<string, Box3>([
    ["foundation", new Box3(new Vector3(20, 0, 20), new Vector3(21, 0.4, 21))],
    ["outer-cover", new Box3(new Vector3(0, 1.2, 0), new Vector3(4, 1.6, 4))],
    ["inner-cover", new Box3(new Vector3(0, 0.8, 0), new Vector3(4, 1.2, 4))],
    ["core", new Box3(new Vector3(1, 0.4, 1), new Vector3(3, 0.8, 3))],
  ]);
  const scope = new Map([
    ["foundation", "parent"],
    ["outer-cover", "parent/outer"],
    ["inner-cover", "parent/inner"],
    ["core", "parent"],
  ]);
  const links = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  const result = await insideOutOrder(batches, bounds, links, links, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);
  const order = result.batches.flat();

  expect(order.indexOf("core")).toBeLessThan(order.indexOf("inner-cover"));
  expect(order.indexOf("inner-cover")).toBeLessThan(order.indexOf("outer-cover"));
  expect([...order].sort()).toEqual(batches.flat().sort());
});

it("does not treat a not-yet-mounted sibling cover as an installed obstacle", async () => {
  const batches = [["parent-core"], ["future-cover"]];
  const bounds = new Map([
    ["parent-core", new Box3(new Vector3(0, 0, 0), new Vector3(4, 0.4, 4))],
    ["future-cover", new Box3(new Vector3(0, 0.4, 0), new Vector3(4, 0.8, 4))],
  ]);
  const scope = new Map([["parent-core", "parent"], ["future-cover", "parent/sibling"]]);
  const links = new Map([...bounds.keys()].map(id => [id, new Set<string>()]));
  const result = await insideOutOrder(batches, bounds, links, links, insertionOrder(undefined, []),
    0, () => Promise.resolve(), scope);

  expect(result.batches).toEqual(batches);
});
