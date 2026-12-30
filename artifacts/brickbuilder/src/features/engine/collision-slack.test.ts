import { describe, expect, it } from "vitest";
import { Matrix4, Vector3 } from "three";
import { nearMissMovements } from "../connections/engine";
import { affine, matrix4 } from "../connections/description";
import { connectionFixture, partLine } from "../connections/fixtures";
import type { Brick } from "../editor/model";
import type { Affine, ImportedModel } from "../formats/types";
import { BUILDING_SLACK, createSlackTest } from "./collision-slack";
import { collisionWarnings } from "./collision-warning";
import { importedDepthQuery } from "./imported-collision";
import { collisionFixture, identity, solidBox } from "./stacking-fixtures";

const check = async (model: ImportedModel | undefined, bricks: Brick[] = []) =>
  (await collisionWarnings(bricks, model, new AbortController().signal)).pairs.length;
/** Two 2×1.2×2 stud blocks; the second one is placed by the given matrix. */
function blocks(matrix: Matrix4) {
  const block = solidBox([-1, -1.2, -1], [1, 0, 1]);
  const model = collisionFixture({ "a.dat": block, "b.dat": block }, ["a.dat", "b.dat"]);
  model.instances = model.instances.map((instance, i) => ({ ...instance, matrix: i ? affine(matrix) : [...identity] }));
  return model;
}
const at = (x: number, y: number, z: number, turn = 0) => new Matrix4().makeRotationZ(turn).setPosition(x, y, z);

describe("building slack", () => {
  it.each([
    ["a wall one LDU off the grid", at(39, 0, 0), 0],
    ["a wall at the limit", at(40 - BUILDING_SLACK + 0.02, 0, 0), 0],
    ["a wall beyond the limit", at(37.5, 0, 0), 1],
    ["blocks meeting slightly inside each other's corner", at(39, 23, 39), 0],
    ["half of the block", at(20, 0, 0), 1],
    ["the same position", at(0, 0, 0), 1],
  ] as const)("judges %s", async (_name, matrix, expected) => {
    expect(await check(blocks(matrix))).toBe(expected);
  });
  it("judges a leaning part along its own faces", async () => {
    // Lower face of a tilted block, moved into the other block's upper edge.
    const turn = Math.PI / 5, normal = new Vector3(0, 1, 0).applyMatrix4(new Matrix4().makeRotationZ(turn));
    const place = (depth: number) => {
      const corner = new Vector3(20, -24, 0).addScaledVector(normal, depth);
      return at(corner.x, corner.y, corner.z, turn);
    };
    expect(await check(blocks(place(1)))).toBe(0);
    expect(await check(blocks(place(4)))).toBe(1);
  });
  it("accepts studs which narrowly miss their sockets, but not studs inside a wall", async () => {
    const stack = (x: number, z = 0) => connectionFixture([partLine("3001"), partLine("3001", x, -24, z)].join("\n"));
    expect(await check(stack(20))).toBe(0);
    expect(await check(stack(21))).toBe(0);
    expect(await check(stack(20.8, 0.9))).toBe(0);
    expect(await check(stack(25))).toBe(1);
  });
  it("names the movement that lines up a displaced stud", () => {
    const model = connectionFixture([partLine("3001"), partLine("3001", 21, -24)].join("\n")), [a, b] = model.instances;
    const movements = nearMissMovements(model, BUILDING_SLACK)(a.reference, a.matrix, b.reference, b.matrix);
    expect(movements).toHaveLength(1);
    expect(movements[0][0]).toBeCloseTo(-1);
    expect(Math.hypot(movements[0][1], movements[0][2])).toBeLessThan(1e-6);
  });
  it("applies the same limit to bricks placed in the editor", async () => {
    const brick = (id: string, x: number): Brick => ({ id, type: "brick-2x4", x, y: 0, z: 0, rotation: 0, color: "#ffffff" } as Brick);
    expect(await check(undefined, [brick("a", 0), brick("b", 1.95)])).toBe(0);
    expect(await check(undefined, [brick("a", 0), brick("b", 1.8)])).toBe(1);
  });
  it("proves deep overlap only where no movement within reach could help", () => {
    const deep = (x: number) => {
      const model = blocks(at(x, 0, 0)), [a, b] = model.instances;
      return importedDepthQuery(model, BUILDING_SLACK)(a.reference, a.matrix, b.reference, b.matrix);
    };
    expect(deep(20)).toBe(true);
    expect(deep(39)).toBe(false);
  });
  it("tries no movement longer than the slack and repeats what worked before", () => {
    const yields = createSlackTest(), tried: number[] = [], a = [...identity] as Affine;
    const position = (m: Affine) => new Vector3().setFromMatrixPosition(matrix4(m));
    expect(yields(a, a, m => { tried.push(position(m).length()); return "overlap"; })).toBe(false);
    expect(Math.max(...tried)).toBeLessThanOrEqual(BUILDING_SLACK + 1e-9);
    const only = (m: Affine) => position(m).z < -1 ? "clear" as const : "overlap" as const;
    expect(yields(a, a, only)).toBe(true);
    let calls = 0;
    expect(yields(a, a, m => { calls++; return only(m); })).toBe(true);
    expect(calls).toBe(1);
  });
});
