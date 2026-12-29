import { expect, it } from "vitest";
import { indexFor } from "../connections/engine-spatial";
import { activeConnections } from "../connections/engine";
import { connectionFixture, partLine } from "../connections/fixtures";
import { insertionOrder, repairInsertionOrder } from "./insertion-order";

it("keeps a long stud stack open until the intervening bricks are in place", () => {
  const model = connectionFixture([0, -24, -48, -72].map(y => partLine("3001", 0, y)).join("\n"));
  const contacts = model.instances.flatMap(p => activeConnections(model, p.id));
  const plan = insertionOrder(indexFor(model), contacts);
  const [a, b, c, d] = model.instances.map(p => p.id);
  expect(plan.closesPath(d, new Set([a]))).toBe(true);
  expect(plan.closesPath(d, new Set([a, b, c]))).toBe(false);
  expect(plan.constrained(b, new Set([a, c]))).toBe(true);
  expect(plan.constrained(b, new Set([a]))).toBe(false);
  // A second connection holds the top independently. Even so, closing it
  // before the third brick makes straight insertion impossible.
  const neighbours = new Map([[a, new Set([b, d])], [b, new Set([a, c])],
    [c, new Set([b, d])], [d, new Set([c, a])]]);
  const repaired = repairInsertionOrder([[a], [b], [d], [c]], neighbours, plan);
  expect(repaired).toEqual([[a], [b], [c], [d]]);
});

it("starts at a capped shaft end and leaves the other end accessible", () => {
  const model = connectionFixture([
    partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"),
    ...[-20, 0, 20].map(z => partLine("3700", 0, 0, z)),
  ].join("\n"));
  const [shaft, left, middle, right] = model.instances.map(p => p.id);
  const contacts = activeConnections(model, shaft);
  const index = indexFor(model);
  const connector = index.entries.get(shaft)!.connectors.find(c => c.id === contacts[0].movingConnectorId)!;
  connector.caps = "A";
  const plan = insertionOrder(index, contacts);
  expect(plan.seed(model.instances)).toBe(left);
  expect(plan.accessible(middle, new Set())).toBe(false);
  expect(plan.accessible(right, new Set([left, shaft]))).toBe(false);
  expect(plan.accessible(middle, new Set([left, shaft]))).toBe(true);
  expect(plan.accessible(right, new Set([left, shaft, middle]))).toBe(true);
});

it("keeps intermediate axle receivers accessible until they are mounted", () => {
  const model = connectionFixture([
    partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"),
    partLine("3700", 0, 0, -30), partLine("3700"), partLine("3700", 0, 0, 30),
  ].join("\n"));
  const [shaft, firstEnd, middle, lastEnd] = model.instances.map(part => part.id);
  const index = indexFor(model);
  const connector = index.entries.get(shaft)!.connectors.find(part => part.gender === "M")!;
  connector.caps = "none";
  const plan = insertionOrder(index, activeConnections(model, shaft));
  const bothEndsAndShaft = new Set([shaft, firstEnd, lastEnd]);

  expect(plan.accessible(middle, bothEndsAndShaft)).toBe(false);
  expect(plan.accessible(lastEnd, new Set([shaft, firstEnd]))).toBe(false);
  expect(plan.accessible(lastEnd, new Set([shaft, firstEnd, middle]))).toBe(true);
});
