import { afterEach, beforeEach, expect, it, vi } from "vitest";
import manifest from "./manifest.json";

const stored = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("@/storage/database", () => ({ builderDatabase: { catalogSnapshots: stored } }));
vi.mock("virtual:brickbuilder/catalog-fallback", () => ({ default: async () => "" }));

class WorkerStub {
  static all: WorkerStub[] = [];
  static failing = false;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  loaded = false;
  received: Record<string, unknown>[] = [];
  terminate = vi.fn();
  constructor() { WorkerStub.all.push(this); }
  postMessage(message: Record<string, unknown>) {
    this.received.push(message);
    queueMicrotask(() => {
      if (WorkerStub.failing) { this.onerror?.(); return; }
      if (message.type === "load") this.loaded = true;
      this.onmessage?.({ data: { id: message.id, ...(message.type === "load" ? { version: manifest.version, index: { parts: {}, colors: {}, allColors: [] } }
        : this.loaded ? { results: [`${message.query}`], total: 1 } : { error: "Katalog noch nicht geladen." }) } });
    });
  }
}
let client: typeof import("./client");
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetModules(); WorkerStub.all = []; WorkerStub.failing = false;
  vi.stubGlobal("Worker", WorkerStub);
  stored.get.mockResolvedValue({ bytes: new Uint8Array(manifest.bytes) });
  client = await import("./client");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("ends the worker when idle and restarts it for the next search without another download", async () => {
  const download = vi.fn(); vi.stubGlobal("fetch", download);
  await client.ensureCatalog();
  const [first] = WorkerStub.all;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(client.getCatalogState().status).toBe("ready");
  // Searches at the same moment share one restart.
  const found = await Promise.all([client.searchBuildingCatalog("cone"), client.searchBuildingCatalog("arch")]);
  expect(found.map(page => page.results)).toEqual([["cone"], ["arch"]]);
  expect(WorkerStub.all).toHaveLength(2);
  expect(WorkerStub.all[1].received.map(message => message.type)).toEqual(["load", "search-page", "search-page"]);
  expect(WorkerStub.all[1].received[0].searchOnly).toBe(true);
  expect(download).not.toHaveBeenCalled();
});
it("stays available between searches and after loading", async () => {
  await client.ensureCatalog();
  await client.searchFullCatalog("a", "parts");
  await vi.advanceTimersByTimeAsync(50_000);
  await client.searchFullCatalog("b", "parts");
  await vi.advanceTimersByTimeAsync(50_000);
  await client.searchFullCatalog("c", "parts");
  expect(WorkerStub.all).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(WorkerStub.all[0].terminate).toHaveBeenCalledOnce();
});
it("recovers with the next search after the worker failed", async () => {
  await client.ensureCatalog();
  WorkerStub.failing = true;
  await expect(client.searchFullCatalog("a", "parts")).rejects.toThrow("fehlgeschlagen");
  WorkerStub.failing = false;
  await expect(client.searchFullCatalog("b", "parts")).resolves.toEqual(["b"]);
});
