import { beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";

const memory = vi.hoisted(() => new Map<string, string>());
const fs = vi.hoisted(() => ({
  readFile: vi.fn(), writeFile: vi.fn(), appendFile: vi.fn(),
  rename: vi.fn(), readdir: vi.fn(), rmdir: vi.fn(), deleteFile: vi.fn(),
}));
const renderer = vi.hoisted(() => ({ create: vi.fn(), image: vi.fn(), dispose: vi.fn(), part: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
  registerPlugin: () => ({ resumeVersion: async () => ({ version: "1", build: "1" }) }),
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Encoding: { UTF8: "utf8" }, Filesystem: fs }));
vi.mock("../storage/database", () => ({ builderDatabase: { partPackages: { toArray: async () => [] } } }));
vi.mock("../features/instructions/export-renderer", () => ({ createExportInstructionRenderer: renderer.create }));
vi.mock("../features/instructions/part-images", () => ({ instructionPartImage: renderer.part }));
import { clearPdfResumeCache, hasPdfResumeCache, openPdfResumeCache, pdfCacheKey, withPdfResumeLease } from "./pdf-resume-cache";
import { createPdfRenderResume } from "./pdf-render-resume";
import { createEmptyDocument } from "../features/editor/model";
import { exportInstructionPdfChunks } from "../features/instructions/pdf";
import { collectByteSource } from "../types/byte-source";
import { instructionPartGroups } from "../features/instructions/parts";

const absent = () => new Error("File does not exist");
const signal = () => new AbortController().signal;
const image = (text: string) => `data:image/png;base64,${text}`;
const png = `data:image/png;base64,${readFileSync(new URL("../../public/icons/brickbuilder-192.png", import.meta.url)).toString("base64")}`;

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  memory.clear(); vi.resetAllMocks();
  renderer.create.mockResolvedValue({ image: renderer.image, dispose: renderer.dispose });
  renderer.image.mockReturnValue(png);
  renderer.part.mockResolvedValue(png);
  fs.readFile.mockImplementation(async ({ path }) => {
    if (!memory.has(path)) throw absent();
    return { data: memory.get(path) };
  });
  fs.writeFile.mockImplementation(async ({ path, data }) => { memory.set(path, data); });
  fs.appendFile.mockImplementation(async ({ path, data }) => { memory.set(path, memory.get(path)! + data); });
  fs.rename.mockImplementation(async ({ from, to }) => {
    if (memory.has(to)) throw new Error("Destination already exists");
    memory.set(to, memory.get(from)!); memory.delete(from);
  });
  fs.deleteFile.mockImplementation(async ({ path }) => { memory.delete(path); });
  fs.readdir.mockImplementation(async ({ path }) => {
    const names = [...memory.keys()].filter(key => key.startsWith(`${path}/`))
      .map(key => key.slice(path.length + 1).split("/")[0]!);
    if (!names.length) throw absent();
    return { files: [...new Set(names)].map(name => ({ name })) };
  });
  fs.rmdir.mockImplementation(async ({ path }) => {
    for (const key of memory.keys()) if (key.startsWith(`${path}/`)) memory.delete(key);
  });
});

it("reuses committed images after a fresh cache instance and continues missing work", async () => {
  const first = await openPdfResumeCache("a", { plan: 1 }, signal());
  await first.image(["model", 1], async () => image("one"));
  await first.checkpoint(1, 3);
  const next = await openPdfResumeCache("a", { plan: 1 }, signal());
  expect(next.completed).toBe(1);
  const render = vi.fn(async () => image("unexpected"));
  expect(await next.image(["model", 1], render)).toBe(image("one"));
  expect(render).not.toHaveBeenCalled();
  expect(await next.image(["model", 2], async () => image("two"))).toBe(image("two"));
  expect(await hasPdfResumeCache("a")).toBe(true);
  for (const call of fs.writeFile.mock.calls) expect(call[0].directory).toBe("DATA");
});

it("isolates model IDs and incompatible render settings", async () => {
  for (const [id, variant, value] of [["a", "normal", "A"], ["a", "studio", "B"], ["b", "normal", "C"]]) {
    const cache = await openPdfResumeCache(id!, variant, signal());
    await cache.image("page", async () => image(value!));
  }
  expect(await hasPdfResumeCache("a")).toBe(true);
  expect(await hasPdfResumeCache("b")).toBe(true);
  await clearPdfResumeCache("a");
  expect(await hasPdfResumeCache("a")).toBe(false);
  expect(await hasPdfResumeCache("b")).toBe(true);
  const remaining = await openPdfResumeCache("b", "normal", signal());
  expect(await remaining.image("page", async () => { throw Error("must not render"); })).toBe(image("C"));
});

it("preserves earlier records when a new atomic write fails", async () => {
  const cache = await openPdfResumeCache("a", 1, signal());
  await cache.image(1, async () => image("old"));
  fs.rename.mockRejectedValueOnce(new Error("Disk full"));
  await expect(cache.image(2, async () => image("new"))).rejects.toThrow("Disk full");
  const recovered = await openPdfResumeCache("a", 1, signal());
  expect(await recovered.image(1, async () => { throw Error("must not render"); })).toBe(image("old"));
  expect([...memory.keys()].some(key => key.endsWith(".tmp"))).toBe(false);
});

it("does not mistake an interrupted temporary write for a finished page", async () => {
  const cache = await openPdfResumeCache("a", 1, signal());
  await cache.image(1, async () => image("old"));
  const record = [...memory.keys()][0]!;
  memory.set(`${record}.interrupted.tmp`, '{"version":1,');
  const recovered = await openPdfResumeCache("a", 1, signal());
  expect(recovered.completed).toBe(0);
  expect(memory.has(`${record}.interrupted.tmp`)).toBe(false);
  memory.set(record, '{"version":1,');
  expect(await recovered.image(1, async () => image("repaired"))).toBe(image("repaired"));
});

it("retains completed work when cancelled during a later render", async () => {
  const controller = new AbortController();
  const cache = await openPdfResumeCache("a", 1, controller.signal);
  await cache.image(1, async () => image("old"));
  await expect(cache.image(2, async () => {
    controller.abort(); return image("interrupted");
  })).rejects.toThrow();
  expect(await hasPdfResumeCache("a")).toBe(true);
  expect([...memory.keys()].length).toBe(1);
});

it("coalesces concurrent identical image requests and uses bounded bridge writes", async () => {
  const cache = await openPdfResumeCache("a", 1, signal());
  const render = vi.fn(async () => image("x".repeat(500_000)));
  await Promise.all([cache.image(1, render), cache.image(1, render)]);
  expect(render).toHaveBeenCalledTimes(1);
  for (const call of [...fs.writeFile.mock.calls, ...fs.appendFile.mock.calls]) {
    expect(call[0].data.length).toBeLessThanOrEqual(128 * 1024);
  }
});

it("fails explicitly on read permissions instead of pretending a cache is absent", async () => {
  fs.readdir.mockRejectedValueOnce(new Error("Permission denied"));
  await expect(hasPdfResumeCache("a")).rejects.toThrow("Permission denied");
});

it("canonicalizes model property order and sets", async () => {
  expect(await pdfCacheKey({ b: 2, a: new Set(["b", "a"]) }))
    .toBe(await pdfCacheKey({ a: new Set(["a", "b"]), b: 2 }));
});

it("does not let an older save overlap a newer export for the same model", async () => {
  await withPdfResumeLease("a", async token => {
    await withPdfResumeLease("a", async () => {}, "busy", token);
    await expect(withPdfResumeLease("a", async () => {}, "busy")).rejects.toThrow("busy");
    await withPdfResumeLease("b", async () => {}, "busy");
  }, "busy");
  await withPdfResumeLease("a", async () => {}, "busy");
});

it("reassembles a real PDF after interruption without rendering the completed page again", async () => {
  const document = createEmptyDocument("Synthetic persistent rendering");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-1x2", color: "#ff0000", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
    { id: "second", title: "", notes: "", partIds: ["two"] },
  ] };
  const first = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), false);
  expect(renderer.create).not.toHaveBeenCalled();
  await expect(exportInstructionPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated process interruption");
    },
  }, first.createRenderer, first.normalPart))
    .rejects.toThrow("simulated process interruption");
  const next = await createPdfRenderResume({ ...document, updatedAt: "later" }, plan, { locale: "en" }, signal(), false);
  expect(next.cache.completed).toBe(1);
  const bytes = await collectByteSource(await exportInstructionPdfChunks(document, plan, {
    onCheckpoint: next.cache.checkpoint,
  }, next.createRenderer, next.normalPart));
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(renderer.image.mock.calls.filter(args => args[1].id === "first")).toHaveLength(1);
  expect(await hasPdfResumeCache(document.id)).toBe(true);
  const changed = await createPdfRenderResume(document, plan, { locale: "de" }, signal(), false);
  expect(changed.cache.completed).toBe(0);
  const studio = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), true);
  expect(studio.cache.completed).toBe(0);
  const part = instructionPartGroups(document, ["one"])[0]!;
  renderer.part.mockClear();
  await studio.studioPart(document, part, signal(), { width: 100, height: 80 });
  await studio.studioPart(document, part, signal(), { width: 100, height: 80 });
  expect(renderer.part).toHaveBeenCalledTimes(1);
  await studio.studioPart(document, part, signal(), { width: 200, height: 160 });
  expect(renderer.part).toHaveBeenCalledTimes(2);
});
