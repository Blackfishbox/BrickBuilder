import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImportedModel } from "../formats/types";
import { helperCount, PoseHelpers, serveHelper } from "./collision-helpers";
import { localPoseRunner, type PoseRunner, type PoseTask } from "./collision-poses";

const content = "3 16 0 0 0 20 0 0 0 20 0\n3 16 0 0 0 0 20 0 0 0 20\n3 16 0 0 0 0 0 20 20 0 0\n3 16 20 0 0 0 0 20 0 20 0";
const model: ImportedModel = {
  version: 1, format: "ldr", sourceName: "synthetic.ldr", sourceText: "", originalBytes: [], root: "main.ldr",
  sections: {}, issues: [], legalDocuments: [], instances: [],
  resources: { "parts/tetra.dat": { path: "parts/tetra.dat", author: "Synthetic fixture", license: "CC-BY-4.0", content } },
};
const tasks: PoseTask[] = Array.from({ length: 30 }, (_, i) => ({
  a: { reference: "tetra.dat", source: "1", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
  b: { reference: "tetra.dat", source: "1", matrix: [1, 0, 0, i, 0, 1, 0, 0, 0, 0, 1, 0] },
}));
const ports: MessagePort[] = [];
function channel() { const { port1, port2 } = new MessageChannel(); ports.push(port1, port2); return [port1, port2] as const; }
afterEach(() => { for (const port of ports.splice(0)) port.close(); });
const collect = async (run: PoseRunner, signal = new AbortController().signal) => {
  const results: string[] = [];
  await run(tasks, signal, (i, verdict) => { expect(results[i]).toBeUndefined(); results[i] = verdict.result; });
  return results;
};
const unused = vi.fn<PoseRunner>(async () => { throw new Error("not needed"); });

describe("helper threads", () => {
  it("are only used on desktops with enough cores and known, ample memory", () => {
    const desktop = { hardwareConcurrency: 16, deviceMemory: 8, userAgent: "Mozilla/5.0 (Windows NT 10.0)" };
    expect(helperCount(desktop)).toBe(2);
    expect(helperCount({ ...desktop, deviceMemory: 4 })).toBe(0);
    expect(helperCount({ ...desktop, deviceMemory: undefined })).toBe(0);
    expect(helperCount({ ...desktop, hardwareConcurrency: 2 })).toBe(0);
    expect(helperCount({ ...desktop, userAgent: "Mozilla/5.0 (Linux; Android 16; Tablet)" })).toBe(0);
  });
  it("reach the same verdicts as a single thread", async () => {
    const helpers = new PoseHelpers([0, 1].map(() => { const [a, b] = channel(); serveHelper(a); return b; }));
    const expected = await collect(localPoseRunner(model));
    expect(new Set(expected).size).toBeGreaterThan(1);
    expect(await collect(helpers.runner(model, unused))).toEqual(expected);
  });
  it("hand over the work of a lost helper, and fall back to this thread without any", async () => {
    const [silent, a] = channel(), [server, b] = channel(); serveHelper(server); silent.start();
    const helpers = new PoseHelpers([a, b]), expected = await collect(localPoseRunner(model));
    const running = collect(helpers.runner(model, unused));
    helpers.lose(0);
    expect(await running).toEqual(expected);
    const last = collect(helpers.runner(model, localPoseRunner(model)));
    helpers.lose(1);
    expect(await last).toEqual(expected);
    expect(await collect(helpers.runner(model, localPoseRunner(model)))).toEqual(expected);
  });
  it("stop on cancellation and report errors", async () => {
    const [silent, a] = channel(); silent.start();
    const helpers = new PoseHelpers([a]), controller = new AbortController();
    const canceled = collect(helpers.runner(model, unused), controller.signal);
    controller.abort();
    await expect(canceled).rejects.toHaveProperty("name", "AbortError");
    const [failing, b] = channel();
    failing.onmessage = ({ data }) => { if ("id" in data) failing.postMessage({ id: data.id, error: { name: "RangeError", message: "broken" } }); };
    await expect(collect(new PoseHelpers([b]).runner(model, unused))).rejects.toMatchObject({ name: "RangeError", message: "broken" });
  });
});
