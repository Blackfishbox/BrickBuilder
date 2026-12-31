import { describe, expect, it, vi } from "vitest";
import type { Affine, ImportedModel } from "../formats/types";
import type { Nudge } from "./collision-slack";
import { poseExaminer, PoseVerdicts, type PlacedPart, type PoseRunner, type PoseVerdict } from "./collision-poses";

const signal = () => new AbortController().signal;
const at = (x: number, y = 0, z = 0): Affine => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const part = (reference: string, matrix: Affine, source = "1"): PlacedPart => ({ reference, matrix, source });
const runner = (judge: (a: PlacedPart, b: PlacedPart, movements?: Nudge[]) => PoseVerdict, reverse = false) =>
  vi.fn<PoseRunner>(async (tasks, _signal, report) => {
    const order = [...tasks.keys()]; if (reverse) order.reverse();
    for (const i of order) report(i, judge(tasks[i].a, tasks[i].b, tasks[i].movements));
  });

describe("verdicts per relative pose", () => {
  it("examines equal poses once, wherever and in whichever order the parts are given", async () => {
    const run = runner(() => ({ result: "overlap", firm: true })), verdicts = new PoseVerdicts();
    const pairs = [
      { a: part("a.dat", at(0)), b: part("b.dat", at(5)) }, { a: part("b.dat", at(105)), b: part("a.dat", at(100)) },
      { a: part("a.dat", at(0)), b: part("a.dat", at(7)) }, { a: part("a.dat", at(57)), b: part("a.dat", at(50)) },
    ];
    const result = await verdicts.examine(pairs, run, signal());
    expect(run.mock.calls[0][0]).toHaveLength(2);
    expect(pairs.map(({ a, b }) => result(a, b))).toEqual(Array(4).fill("overlap"));
    run.mockClear();
    await verdicts.examine(pairs, run, signal());
    expect(run.mock.calls.every(([tasks]) => !tasks.length)).toBe(true);
    await verdicts.examine([{ a: part("a.dat", at(0), "2"), b: part("b.dat", at(5)) }], run, signal());
    expect(run.mock.calls.some(([tasks]) => tasks.length === 1)).toBe(true);
  });
  it("lets the movement of one pair free others, independent of the order of examination", async () => {
    const pairs = [3, 4, 5, 6].map(x => ({ a: part("a.dat", at(0)), b: part("b.dat", at(x)) }));
    const judge = (_a: PlacedPart, b: PlacedPart, movements?: Nudge[]): PoseVerdict => {
      const x = Math.abs(b.matrix[3]);
      if (movements) return { result: x === 4 && movements.some(m => Math.abs(m[0]) === 1) ? "clear" : "unknown" };
      return x === 3 ? { result: "clear", movement: [-1, 0, 0] } : { result: "overlap", firm: x === 6 };
    };
    for (const reverse of [false, true]) for (const list of [pairs, [...pairs].reverse()]) {
      const run = runner(judge, reverse), result = await new PoseVerdicts().examine(list, run, signal());
      expect(pairs.map(({ a, b }) => result(a, b))).toEqual(["clear", "clear", "overlap", "overlap"]);
      // Pairs that overlap too deeply for any movement are not tried again.
      expect(run.mock.calls[1][0]).toHaveLength(2);
    }
  });
  it("keeps finished verdicts of a canceled check", async () => {
    const controller = new AbortController(), verdicts = new PoseVerdicts();
    const pairs = [5, 6].map(x => ({ a: part("a.dat", at(0)), b: part("b.dat", at(x)) }));
    await expect(verdicts.examine(pairs, async (_tasks, active, report) => {
      report(0, { result: "clear" }); controller.abort(); active.throwIfAborted();
    }, controller.signal)).rejects.toHaveProperty("name", "AbortError");
    const run = runner(() => ({ result: "clear" }));
    await verdicts.examine(pairs, run, signal());
    expect(run.mock.calls[0][0]).toHaveLength(1);
  });
});

const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const corners = [-20, 20].flatMap(x => [-20, 20].flatMap(y => [-20, 20].map(z => `${x} ${y} ${z}`)));
const cube = quads.map(quad => `4 16 ${quad.map(i => corners[i]).join(" ")}`).join("\n");
const file = (path: string, content: string) => ({ path, author: "Synthetic fixture", license: "CC-BY-4.0" as const, content });
const model: ImportedModel = {
  version: 1, format: "ldr", sourceName: "synthetic.ldr", sourceText: "", originalBytes: [], root: "main.ldr",
  sections: {}, issues: [], legalDocuments: [], instances: [],
  resources: {
    "parts/cube.dat": file("parts/cube.dat", cube),
    // A detached sheet around the neighbor leaves clearance unproven everywhere.
    "parts/open.dat": file("parts/open.dat", `${cube}\n4 16 10 0 -60 90 0 -60 90 1 60 10 1 60`),
  },
};
describe("overlap within the building slack", () => {
  const judge = (reference: string, x: number) => poseExaminer(model)({ a: part(reference, at(0)), b: part("cube.dat", at(x)) }).result;
  it("is contact for closed parts and never a confirmed collision for open ones", () => {
    expect(judge("cube.dat", 39)).toBe("clear");
    expect(judge("open.dat", 39)).toBe("unknown");
  });
  it("still reports a deeper overlap for both", () => {
    expect(judge("cube.dat", 30)).toBe("overlap");
    expect(judge("open.dat", 30)).toBe("overlap");
  });
});
