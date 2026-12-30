import { Box3, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { nativeBrickLinks } from "../connections/connected-move";
import { BRICK_DEFINITIONS, createEmptyDocument, type Brick } from "../editor/model";
import { generateAutomaticInstructionSteps } from "./auto-generate";
import { MAX_PARTS_PER_STEP, planAssembly, type PlannerInput } from "./disassembly-planner";
import { hasClearInsertionPath } from "./insertion-path";
import type { Joint } from "./joint-kinematics";
import { SweepGeometry, type SweepPart } from "./sweep-geometry";

type Corner = [number, number, number];
type Block = [Corner, Corner];
const pause = () => Promise.resolve();

/** Parts made of plain boxes, in LDU with Y pointing up. */
function input(blocks: Block[][], joints: [number, number, "x" | "y"][]): PlannerInput {
  const shapes = blocks.map((list, index): SweepPart => ({
    box: list.reduce((box, [min, max]) => box.union(new Box3(new Vector3(...min), new Vector3(...max))), new Box3()),
    shape: `part-${index}`, basis: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: new Vector3(),
    mesh: () => list.map(([min, max]) => Float32Array.from([
      0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
    ].flatMap(i => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]))),
  }));
  return {
    parts: shapes.map(({ box }) => ({ box })), geometry: new SweepGeometry(shapes), contacts: [], ground: 0, pause,
    // The first part of each pair leaves the second along the positive axis.
    joints: joints.map(([a, b, name]): Joint => {
      const axis = name === "x" ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      return { a, b, kind: "shaft", axis, plus: true, minus: false, directions: [axis] };
    }),
  };
}

/** A stack that only fits sideways into a bracket, below its roof. */
function niche(height: number): PlannerInput {
  const top = 24 + height * 20;
  const bracket: Block[] = [[[0, 24, 0], [20, top + 20, 80]], [[0, top, 0], [120, top + 20, 80]]];
  const stack = Array.from({ length: height }, (_, i): Block[] => [[[20, 24 + i * 20, 0], [100, 44 + i * 20, 80]]]);
  return input([[[[0, 0, 0], [20, 24, 80]]], bracket, ...stack], [
    [1, 0, "y"], [2, 1, "x"], ...stack.slice(1).map((_, i): [number, number, "y"] => [3 + i, 2 + i, "y"]),
  ]);
}

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Random connected buildings, listed in random order. */
function building(seed: number): Brick[] {
  const next = random(seed), types = ["brick-1x2", "brick-2x2", "brick-2x4"] as const, bricks: Brick[] = [];
  const taken = new Set<string>();
  const cells = (brick: Brick) => {
    const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type], turned = brick.rotation === 90;
    const [width, depth] = turned ? [studsZ, studsX] : [studsX, studsZ];
    return Array.from({ length: width * depth }, (_, i) =>
      `${Math.round(brick.y / 1.2)}:${Math.round(brick.x - width / 2) + i % width}:${Math.round(brick.z - depth / 2) + Math.floor(i / width)}`);
  };
  for (let attempt = 0; bricks.length < 24 && attempt < 4000; attempt++) {
    const type = types[Math.floor(next() * types.length)], rotation = next() < 0.5 ? 0 : 90, level = Math.floor(next() * 6);
    const { studsX, studsZ } = BRICK_DEFINITIONS[type], [width, depth] = rotation ? [studsZ, studsX] : [studsX, studsZ];
    const brick: Brick = { id: `part-${bricks.length}`, type, color: "#ccc", rotation, y: level * 1.2,
      x: Math.floor(next() * 7) - 3 + width / 2, z: Math.floor(next() * 7) - 3 + depth / 2 };
    const own = cells(brick);
    if (own.some(cell => taken.has(cell))) continue;
    if (level && !nativeBrickLinks(undefined, [...bricks, brick]).get(brick.id)?.size) continue;
    own.forEach(cell => taken.add(cell));
    bricks.push(brick);
  }
  return bricks.map(brick => ({ brick, key: next() })).sort((a, b) => a.key - b.key).map(({ brick }) => brick);
}

/** The body of a brick, and of the space it sweeps while moving. */
const swept = (brick: Brick, shift: Corner = [0, 0, 0]) => {
  const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type], [width, depth] = brick.rotation ? [studsZ, studsX] : [studsX, studsZ];
  const box = new Box3(new Vector3(brick.x - width / 2, brick.y, brick.z - depth / 2), new Vector3(brick.x + width / 2, brick.y + 1.2, brick.z + depth / 2))
    .expandByScalar(-0.01);
  return box.union(box.clone().translate(new Vector3(...shift)));
};

/** Straight in, or slid past an overhang first and then pressed into place. */
async function insertable(id: string, built: ReadonlySet<string>, bricks: ReadonlyMap<string, Brick>, links: Map<string, Set<string>>) {
  if (await hasClearInsertionPath(id, new Set(built), undefined, new Map(), bricks, links)) return true;
  const brick = bricks.get(id)!, obstacles = [...built].map(other => swept(bricks.get(other)!));
  const free = (box: Box3) => box.min.y > -0.1 && !obstacles.some(other => other.intersectsBox(box));
  const sides: Corner[] = [[100, 0, 0], [-100, 0, 0], [0, 0, 100], [0, 0, -100]];
  // More than a stud's height away from its place, the brick can move sideways.
  return [0.4, 1.4, 3.4, 6.4].flatMap(distance => [distance, -distance]).some(lift => free(swept(brick, [0, lift, 0])) &&
    sides.some(side => free(swept({ ...brick, y: brick.y + lift }, side))));
}

describe("assembly planning", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("replays random building %s without floating or trapped parts", async seed => {
    const document = createEmptyDocument();
    document.bricks = building(seed);
    expect(document.bricks.length).toBeGreaterThan(15);
    const { bricks } = document, links = nativeBrickLinks(undefined, bricks);
    const byId = new Map(bricks.map(brick => [brick.id, brick]));
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.flatMap(step => step.partIds).sort()).toEqual(bricks.map(brick => brick.id).sort());
    expect(result.steps.every(step => step.partIds.length <= MAX_PARTS_PER_STEP)).toBe(true);
    const uncertain = new Set(result.fallbackPartIds), built = new Set<string>();
    for (const [index, step] of result.steps.entries()) {
      for (const id of step.partIds) {
        // Only parts that no order can free may carry a warning.
        if (result.stepKinds![index] === "add" && !uncertain.has(id)) {
          expect(await insertable(id, built, byId, links), `${id} in step ${index + 1}`).toBe(true);
        }
      }
      step.partIds.forEach(id => built.add(id));
      const held = [...built].filter(id => byId.get(id)!.y === 0), seen = new Set(held);
      for (const id of held) for (const next of links.get(id) ?? []) if (built.has(next) && !seen.has(next)) { seen.add(next); held.push(next); }
      expect(seen.size, `held parts after step ${index + 1}`).toBe(built.size);
    }
    expect(uncertain.size).toBe(0);
  });

  it("joins a small group that only fits in as a whole", async () => {
    const { steps, blocked } = await planAssembly(niche(3));
    expect(steps.map(({ parts, kind }) => ({ parts, kind }))).toEqual([
      { parts: [0], kind: "add" }, { parts: [1], kind: "add" }, { parts: [2, 3, 4], kind: "join" },
    ]);
    expect(blocked.size).toBe(0);
  });

  it("builds a larger group separately before mounting it", async () => {
    const { steps, uncertain, blocked } = await planAssembly(niche(8));
    const mount = steps.findIndex(step => step.kind === "mount"), group = Array.from({ length: 8 }, (_, i) => i + 2);
    expect(mount).toBe(steps.length - 1);
    expect([...steps[mount].mounts!].sort((a, b) => a - b)).toEqual(group);
    const separate = steps.filter(step => step.assembly);
    expect(separate.flatMap(step => step.parts).sort((a, b) => a - b)).toEqual(group);
    expect(separate.every(step => step.parts.length <= MAX_PARTS_PER_STEP)).toBe(true);
    expect(uncertain.size + blocked.size).toBe(0);
  });

  it("adds a frame's locked key last and never slides parts through it", async () => {
    // Two blocks stand on a base; a bar behind them may only come from the side.
    const { steps, uncertain } = await planAssembly(input([
      [[[0, 0, 0], [120, 20, 40]]], [[[0, 20, 0], [40, 60, 40]]], [[[80, 20, 0], [120, 60, 40]]], [[[0, 60, 0], [120, 80, 40]]],
      [[[120, 30, 0], [160, 50, 40]]],
    ], [[1, 0, "y"], [2, 0, "y"], [3, 1, "y"], [3, 2, "y"], [4, 2, "x"]]));
    const order = steps.flatMap(step => step.parts);
    expect(order[0]).toBe(0);
    expect(order.indexOf(3)).toBeGreaterThan(Math.max(order.indexOf(1), order.indexOf(2)));
    expect(order.indexOf(4)).toBeGreaterThan(order.indexOf(2));
    expect(uncertain.size).toBe(0);
  });

  it("fills steps with independent parts instead of adding them one by one", async () => {
    const document = createEmptyDocument();
    document.bricks = Array.from({ length: 5 }, (_, column) => Array.from({ length: 4 }, (_, level): Brick => ({
      id: `${column}-${level}`, type: "brick-2x2", color: "#ccc", x: column * 2, y: level * 1.2, z: 0, rotation: 0,
    }))).flat();
    const { steps } = await generateAutomaticInstructionSteps(document);
    expect(steps.length).toBeLessThanOrEqual(8);
  });

  it("marks parts that no build order can free, yet still includes them", async () => {
    // A ball inside a closed box: every side is shut and there is no joint.
    const wall = (min: Corner, max: Corner): Block => [min, max];
    const { steps, blocked } = await planAssembly(input([[
      wall([0, 0, 0], [100, 10, 100]), wall([0, 90, 0], [100, 100, 100]), wall([0, 0, 0], [10, 100, 100]),
      wall([90, 0, 0], [100, 100, 100]), wall([0, 0, 0], [100, 100, 10]), wall([0, 0, 90], [100, 100, 100]),
    ], [wall([40, 10, 40], [60, 30, 60])]], []));
    expect(steps.flatMap(step => step.parts).sort()).toEqual([0, 1]);
    expect(blocked.size).toBe(1);
  });
});
