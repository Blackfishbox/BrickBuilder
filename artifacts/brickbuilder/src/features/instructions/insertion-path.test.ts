import { expect, it } from "vitest";
import type { Brick } from "../editor/model";
import { hasClearInsertionPath } from "./insertion-path";

const part = (id: string, type: Brick["type"], x: number, y: number): Brick =>
  ({ id, type, x, y, z: 0, rotation: 0, color: "#fff" });

function check(id: string, placed: string[], items: Brick[]) {
  return hasClearInsertionPath(id, new Set(placed), undefined, new Map(),
    new Map(items.map(item => [item.id, item])), new Map());
}

it("allows a top-down insertion onto a supported brick", () => {
  const base = part("base", "brick-2x4", 0, 0), top = part("top", "brick-2x2", 0, 1.2);
  expect(check(top.id, [base.id], [base, top])).toBe(true);
});

it("allows a supported bridge to descend onto two columns", () => {
  const foot = part("foot", "brick-2x2", -1, 0);
  const column = part("column", "brick-2x2", -1, 1.2);
  const bridge = part("bridge", "brick-2x4", 0, 2.4);
  expect(check(bridge.id, [foot.id, column.id], [foot, column, bridge])).toBe(true);
});

it("allows a hanging brick to move upward into an open underside", () => {
  const column = part("column", "brick-2x2", -1, 1.2);
  const bridge = part("bridge", "brick-2x4", 0, 2.4);
  const hanging = part("hanging", "brick-2x2", 1, 1.2);
  expect(check(hanging.id, [column.id, bridge.id], [column, bridge, hanging])).toBe(true);
});

it("rejects insertion through an already installed wall", () => {
  const base = part("base", "brick-2x4", 0, 0);
  const wall = part("wall", "brick-2x2", 0, 1.2);
  const blocked = part("blocked", "brick-2x2", 0, 1.2);
  expect(check(blocked.id, [base.id, wall.id], [base, wall, blocked])).toBe(false);
});
