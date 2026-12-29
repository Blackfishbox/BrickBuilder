import { Vector3 } from "three";
import { expect, it } from "vitest";
import type { Brick } from "../editor/model";
import { hasClearInsertionPath } from "./insertion-path";

const part = (id: string, type: Brick["type"], x: number, y: number): Brick =>
  ({ id, type, x, y, z: 0, rotation: 0, color: "#fff" });

function check(id: string, placed: string[], items: Brick[]) {
  return hasClearInsertionPath(id, new Set(placed), undefined, new Map(),
    new Map(items.map(item => [item.id, item])), new Map());
}

it("allows an insertion onto a supported brick", async () => {
  const base = part("base", "brick-2x4", 0, 0), top = part("top", "brick-2x2", 0, 1.2);
  expect(await check(top.id, [base.id], [base, top])).toBe(true);
});

it("allows a supported bridge to be inserted onto two columns", async () => {
  const foot = part("foot", "brick-2x2", -1, 0);
  const column = part("column", "brick-2x2", -1, 1.2);
  const bridge = part("bridge", "brick-2x4", 0, 2.4);
  expect(await check(bridge.id, [foot.id, column.id], [foot, column, bridge])).toBe(true);
});

it("allows a hanging brick to move upward into an open underside", async () => {
  const column = part("column", "brick-2x2", -1, 1.2);
  const bridge = part("bridge", "brick-2x4", 0, 2.4);
  const hanging = part("hanging", "brick-2x2", 1, 1.2);
  expect(await check(hanging.id, [column.id, bridge.id], [column, bridge, hanging])).toBe(true);
});

it("rejects insertion through an already installed wall", async () => {
  const base = part("base", "brick-2x4", 0, 0);
  const wall = part("wall", "brick-2x2", 0, 1.2);
  const blocked = part("blocked", "brick-2x2", 0, 1.2);
  expect(await check(blocked.id, [base.id, wall.id], [base, wall, blocked])).toBe(false);
});

it("checks only the part of a long route that overlaps an obstacle", async () => {
  const moving = part("moving", "brick-2x2", 0, 0);
  const distant = part("distant", "brick-2x2", 0, -1000);
  let finalProgress = { completed: 0, total: 0 };
  const clear = await hasClearInsertionPath(moving.id, new Set([distant.id]), undefined, new Map(),
    new Map([[moving.id, moving], [distant.id, distant]]), new Map(), undefined,
    progress => { finalProgress = progress; });
  expect(clear).toBe(true);
  expect(finalProgress.completed).toBe(finalProgress.total);
  expect(finalProgress.total).toBeGreaterThan(0);
  expect(finalProgress.total).toBeLessThan(20);
});

it("updates its cached obstacle index when the assembly grows", async () => {
  const moving = part("moving-cache", "brick-2x2", 0, 0);
  const distant = part("distant-cache", "brick-2x2", 1000, 0);
  const blocker = part("blocker-cache", "brick-2x2", 0, 0);
  const placed = new Set([distant.id]);
  const bricks = new Map([[moving.id, moving], [distant.id, distant], [blocker.id, blocker]]);
  const bounds = new Map();

  expect(await hasClearInsertionPath(moving.id, placed, undefined, bounds, bricks, new Map())).toBe(true);
  placed.add(blocker.id);
  expect(await hasClearInsertionPath(moving.id, placed, undefined, bounds, bricks, new Map())).toBe(false);
});

it("invalidates blocked directions when an obstacle is removed from a reused placement set", async () => {
  const moving = part("moving", "brick-2x2", 0, 0);
  const wall = part("wall", "brick-2x2", 0, 0);
  const far = part("far", "brick-2x2", 20, 0);
  const placed = new Set([wall.id]);
  const bricks = new Map([moving, wall, far].map(brick => [brick.id, brick]));
  const bounds = new Map(), links = new Map();
  const testRoute = () => hasClearInsertionPath(moving.id, placed, undefined, bounds, bricks, links);
  expect(await testRoute()).toBe(false);
  placed.add(far.id);
  expect(await testRoute()).toBe(false);
  placed.delete(wall.id);
  expect(await testRoute()).toBe(true);
});

it("does not substitute a vertical route when both axial approaches are blocked", async () => {
  const moving = part("axial", "brick-2x2", 0, 0);
  const left = part("left", "brick-2x2", -4, 0), right = part("right", "brick-2x2", 4, 0);
  const bricks = new Map([moving, left, right].map(brick => [brick.id, brick]));
  const placed = new Set([left.id, right.id]);
  const bounds = new Map(), links = new Map();
  const axial = () => hasClearInsertionPath(moving.id, placed, undefined, bounds, bricks, links,
    undefined, undefined, undefined, [new Vector3(1, 0, 0), new Vector3(-1, 0, 0)]);
  expect(await hasClearInsertionPath(moving.id, placed, undefined, bounds, bricks, links)).toBe(true);
  expect(await axial()).toBe(false);
  placed.delete(right.id);
  expect(await axial()).toBe(true);
});
