import { afterEach, describe, expect, it, vi } from "vitest";
import { OBB } from "three/examples/jsm/math/OBB.js";
import { createCollisionChecker } from "./collision-checker";
import type { Brick } from "../editor/model";
import { engineFixture } from "./engine-fixtures";
import { collisionSourceSignature, stabilizeCollisionSources } from "./collision-sources";
import { localPartBounds } from "./stacking";
import { collisionModelSnapshot } from "./collision-warning";

class WorkerStub {
  static all: WorkerStub[] = [];
  onmessage?: (event: MessageEvent) => void;
  onerror?: (event: ErrorEvent) => void;
  onmessageerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { WorkerStub.all.push(this); }
  reply(data: object) { this.onmessage?.({ data } as MessageEvent); }
}
const brick: Brick = { id: "a", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
const signal = () => new AbortController().signal;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); WorkerStub.all = []; });

describe("project-scoped collision checker", () => {
  it("preserves and invalidates reviewed connection evidence without changing mesh text", async () => {
    const previous = engineFixture(1, 1);
    previous.resources["parts/test.dat"].sha256 = "a".repeat(64);
    const before = collisionSourceSignature(previous, "test.dat");
    const snapshot = await collisionModelSnapshot(previous, signal());
    expect(snapshot.resources["parts/test.dat"].sha256).toBe("a".repeat(64));
    const next = structuredClone(previous);
    next.resources["parts/test.dat"].sha256 = "b".repeat(64);
    stabilizeCollisionSources(previous, next);
    expect(next.resources["parts/test.dat"].sha256).toBe("b".repeat(64));
    expect(collisionSourceSignature(next, "test.dat")).not.toBe(before);
  });
  it("keeps one worker and request identity across completed edits", async () => {
    vi.stubGlobal("Worker", WorkerStub);
    const checker = createCollisionChecker();
    const a = checker.check([], undefined, signal()), worker = WorkerStub.all[0];
    worker.reply({ requestId: 1, boxes: [], uncertain: false }); await a;
    const b = checker.check([brick], undefined, signal());
    expect(WorkerStub.all).toHaveLength(1);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(worker.postMessage.mock.calls[1][0].requestId).toBe(2);
    worker.reply({ requestId: 2, boxes: [], uncertain: false }); await b;
    checker.dispose(); expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
  it("cancels an old edit without terminating the worker or accepting stale progress/results", async () => {
    vi.stubGlobal("Worker", WorkerStub);
    const checker = createCollisionChecker(), controller = new AbortController(), progress = vi.fn();
    const old = checker.check([], undefined, controller.signal, undefined, progress);
    const rejected = expect(old).rejects.toHaveProperty("name", "AbortError");
    const worker = WorkerStub.all[0]; controller.abort(); await rejected;
    expect(worker.postMessage).toHaveBeenCalledWith({ cancel: 1 });
    expect(worker.terminate).not.toHaveBeenCalled();
    progress.mockClear();
    const current = checker.check([brick], undefined, signal());
    worker.reply({ requestId: 1, progress: { phase: "checking", percent: 90 } });
    worker.reply({ requestId: 1, boxes: [], pairs: [["stale-a", "stale-b"]], uncertain: true });
    expect(progress).not.toHaveBeenCalled();
    worker.reply({ requestId: 2, boxes: [["a", [0, 0, 0], [1, 1, 1]]], pairs: [["a", "b"]], uncertain: true, uncertainIds: ["a"] });
    const result = await current;
    expect(result.boxes.has("a")).toBe(true);
    expect(result.pairs).toEqual([["a", "b"]]);
    expect(result.uncertainIds).toEqual(["a"]);
    checker.dispose();
  });
  it("disposes project state and can restart after React's setup/cleanup cycle", async () => {
    vi.stubGlobal("Worker", WorkerStub);
    const checker = createCollisionChecker(), active = checker.check([], undefined, signal());
    const rejected = expect(active).rejects.toHaveProperty("name", "AbortError");
    checker.dispose(); await rejected;
    const next = checker.check([], undefined, signal());
    expect(WorkerStub.all).toHaveLength(2);
    WorkerStub.all[1].reply({ requestId: 2, boxes: [], uncertain: false }); await next;
    checker.dispose();
  });
  it("starts helpers only on demand and releases them after the check", async () => {
    vi.stubGlobal("Worker", WorkerStub);
    vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8, userAgent: "Desktop" });
    const checker = createCollisionChecker("project"), active = checker.check([], undefined, signal());
    const [worker] = WorkerStub.all;
    expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ projectId: "project", helpers: 2 });
    expect(WorkerStub.all).toHaveLength(1);
    worker.reply({ needHelpers: true });
    const helpers = WorkerStub.all.slice(1);
    expect(helpers).toHaveLength(2);
    expect(worker.postMessage.mock.calls[1][0].ports).toHaveLength(2);
    helpers[1].onerror?.({} as ErrorEvent);
    expect(worker.postMessage).toHaveBeenLastCalledWith({ lost: 1 });
    worker.reply({ requestId: 1, boxes: [], uncertain: false }); await active;
    expect(helpers[0].terminate).toHaveBeenCalled(); expect(worker.terminate).not.toHaveBeenCalled();
    checker.dispose();
  });
  it("reuses completed fallback checks and recalculates only changed local geometry", async () => {
    vi.stubGlobal("Worker", undefined);
    const query = vi.spyOn(OBB.prototype, "intersectsOBB");
    const checker = createCollisionChecker(), b = { ...brick, id: "b" };
    await checker.check([brick, b], undefined, signal()); expect(query).toHaveBeenCalledTimes(1);
    query.mockClear();
    await checker.check([{ ...brick, color: "#000" }, b], undefined, signal());
    expect(query).not.toHaveBeenCalled();
    expect((await checker.check([brick, { ...b, x: 20 }], undefined, signal())).pairs).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    const restored = await checker.check([brick, b], undefined, signal());
    expect(restored.boxes.size).toBe(2);
    expect(restored.pairs).toEqual([["a", "b"]]);
    expect(query).toHaveBeenCalledTimes(1);
    checker.dispose();
  });
  it("keeps identical part IDs isolated between projects", async () => {
    vi.stubGlobal("Worker", undefined);
    const first = createCollisionChecker(), second = createCollisionChecker();
    expect((await first.check([brick, { ...brick, id: "b" }], undefined, signal())).boxes.size).toBe(2);
    expect((await second.check([brick, { ...brick, id: "b", x: 10 }], undefined, signal())).boxes.size).toBe(0);
    first.dispose(); second.dispose();
  });
  it("transfers authoritative mesh provenance to the persistent worker", async () => {
    vi.stubGlobal("Worker", WorkerStub);
    const checker = createCollisionChecker(), model = engineFixture(1, 1);
    model.resources["parts/test.dat"].license = "Project-source";
    const pending = checker.check([], model, signal());
    await vi.waitFor(() => expect(WorkerStub.all).toHaveLength(1));
    const worker = WorkerStub.all[0], payload = worker.postMessage.mock.calls[0][0];
    expect(payload.model.resources["parts/test.dat"].license).toBe("Project-source");
    worker.reply({ requestId: payload.requestId, boxes: [], uncertain: false }); await pending;
    checker.dispose();
  });
});

describe("incremental geometry dependency signatures", () => {
  it("updates bounds when an unchanged source reference selects different fallback geometry", () => {
    const previous = engineFixture(1, 1);
    previous.resources["parts/alternate.dat"] = { ...previous.resources["parts/test.dat"],
      path: "parts/alternate.dat", content: "3 16 0 0 0 100 20 0 0 0 20" };
    const original = localPartBounds(previous, "test.dat").clone();
    const next = { ...previous, geometryFallbacks: { "test.dat": "alternate.dat" } };
    expect(collisionSourceSignature(next, "test.dat")).not.toBe(collisionSourceSignature(previous, "test.dat"));
    expect(localPartBounds(next, "test.dat").max.x).toBe(100);
    expect(localPartBounds(next, "test.dat")).not.toEqual(original);
  });
  it("keeps unchanged signatures stable after structured-clone transfer", () => {
    const previous = engineFixture(1, 1), next = structuredClone(previous);
    const signature = collisionSourceSignature(previous, "test.dat");
    stabilizeCollisionSources(previous, next);
    expect(collisionSourceSignature(next, "test.dat")).toBe(signature);
  });
  it("invalidates only roots that depend on a changed subpart, including restored missing geometry", () => {
    const previous = engineFixture(1, 1);
    previous.resources["parts/other.dat"] = { ...previous.resources["parts/test.dat"], path: "parts/other.dat" };
    previous.resources["parts/test.dat"] = { ...previous.resources["parts/test.dat"],
      content: "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/child.dat" };
    const before = collisionSourceSignature(previous, "test.dat"), other = collisionSourceSignature(previous, "other.dat");
    const next = structuredClone(previous);
    next.resources["parts/s/child.dat"] = { ...next.resources["parts/other.dat"], path: "parts/s/child.dat" };
    stabilizeCollisionSources(previous, next);
    expect(collisionSourceSignature(next, "test.dat")).not.toBe(before);
    expect(collisionSourceSignature(next, "other.dat")).toBe(other);
  });
});
