import { beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { Capacitor } from "@capacitor/core";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const memory = vi.hoisted(() => new Map<string, string>());
const nativeRenderer = vi.hoisted(() => ({ version: "1", build: "1" }));
const storage = vi.hoisted(() => ({
  projectDataDelete: vi.fn(async () => 0), projectDelete: vi.fn(),
  projectGet: vi.fn(),
  metadataGet: vi.fn(),
  metadataPut: vi.fn(),
  metadataDelete: vi.fn(),
  transaction: vi.fn(),
  packagesToArray: vi.fn(),
  libraryFilesToArray: vi.fn(),
}));
const fs = vi.hoisted(() => ({
  readFile: vi.fn(), writeFile: vi.fn(), appendFile: vi.fn(),
  rename: vi.fn(), readdir: vi.fn(), rmdir: vi.fn(), deleteFile: vi.fn(),
}));
const renderer = vi.hoisted(() => ({ create: vi.fn(), image: vi.fn(), dispose: vi.fn(), part: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: vi.fn(() => true), getPlatform: vi.fn(() => "android") },
  registerPlugin: () => ({ resumeVersion: async () => ({ ...nativeRenderer }) }),
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Encoding: { UTF8: "utf8" }, Filesystem: fs }));
vi.mock("../storage/database", () => ({
  clearPendingPdfCacheCleanup: vi.fn(async () => undefined),
  listPendingPdfCacheCleanups: vi.fn(async () => []),
  projectMetadataKeys: (id: string) => [`project-summary:${id}`, `project-preview:${id}`],
  pdfCacheCleanupRetryMetadata: (projectId: string, projectName: string) => ({
    key: `pdf-cache-cleanup-retry:${projectId}`,
    value: projectName,
  }),
  builderDatabase: {
    partPackages: { toArray: storage.packagesToArray },
    libraryFiles: { toArray: storage.libraryFilesToArray },
    projects: { delete: storage.projectDelete, get: storage.projectGet },
    projectHistory: { delete: vi.fn() },
    collisionResults: { delete: vi.fn() },
    projectData: { where: () => ({ equals: () => ({ delete: storage.projectDataDelete }) }) },
    metadata: { get: storage.metadataGet, put: storage.metadataPut, delete: storage.metadataDelete,
      bulkDelete: storage.metadataDelete },
    transaction: storage.transaction,
  },
}));
vi.mock("../features/instructions/export-renderer", () => ({ createExportInstructionRenderer: renderer.create }));
vi.mock("../features/instructions/part-images", () => ({ instructionPartImage: renderer.part }));
import { clearPdfResumeCache, estimatePdfResumeCacheBytes, hasPdfResumeCache, openPdfResumeCache, pdfCacheHash, pdfCacheKey, PdfResumeCacheWriteError, withPdfResumeLease } from "./pdf-resume-cache";
import { createPdfRenderResume } from "./pdf-render-resume";
import { createEmptyDocument } from "../features/editor/model";
import { exportInstructionPdfChunks } from "../features/instructions/pdf";
import { exportStudioLayoutPdfChunks } from "../features/instructions/studio-pdf";
import { collectByteSource } from "../types/byte-source";
import { instructionPartGroups } from "../features/instructions/parts";
import { parseLDraw } from "../features/formats/ldraw/parser";
import { readStudioInstructions } from "../features/instructions/studio";
import { sourceInstructionPlan } from "../features/instructions/model";
import { removeStoredProject } from "../storage/management";

const absent = () => new Error("File does not exist");
const signal = () => new AbortController().signal;
const image = (text: string) => `data:image/png;base64,${text}`;
const png = `data:image/png;base64,${readFileSync(new URL("../../public/icons/brickbuilder-192.png", import.meta.url)).toString("base64")}`;

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  memory.clear(); vi.resetAllMocks();
  nativeRenderer.version = "1";
  nativeRenderer.build = "1";
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  vi.mocked(Capacitor.getPlatform).mockReturnValue("android");
  storage.projectDelete.mockResolvedValue(undefined);
  storage.projectGet.mockResolvedValue(undefined);
  storage.metadataGet.mockResolvedValue(undefined);
  storage.metadataPut.mockResolvedValue(undefined);
  storage.metadataDelete.mockResolvedValue(undefined);
  storage.transaction.mockImplementation(async (...args) => args.at(-1)!());
  storage.packagesToArray.mockResolvedValue([]);
  storage.libraryFilesToArray.mockResolvedValue([]);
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

it("estimates app-private PDF resume data from nested filesystem sizes", async () => {
  const projectDir = `instruction-pdf-resume/${await pdfCacheHash("project")}`;
  const variantDir = `${projectDir}/fingerprint`;
  fs.readdir.mockImplementation(async ({ path }) => {
    const contents = path === "instruction-pdf-resume"
      ? [{ name: await pdfCacheHash("project"), type: "directory", size: 0 }]
      : path === projectDir
        ? [{ name: "fingerprint", type: "directory", size: 0 }]
        : [
          { name: "page-1-3.json", type: "file", size: 123 },
          { name: "image-pixels.json", type: "file", size: 456 },
        ];
    return { files: contents } as Awaited<ReturnType<typeof fs.readdir>>;
  });

  await expect(estimatePdfResumeCacheBytes()).resolves.toBe(579);
  expect(fs.readdir).toHaveBeenCalledWith({ path: variantDir, directory: "DATA" });
});

it("explains unsupported PDF resume storage and unavailable size metadata", async () => {
  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
  await expect(estimatePdfResumeCacheBytes()).resolves.toBeNull();
  expect(fs.readdir).not.toHaveBeenCalled();

  vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
  fs.readdir.mockResolvedValueOnce({
    files: [{ name: "resume.json", type: "file", size: undefined }],
  } as never);
  await expect(estimatePdfResumeCacheBytes()).rejects.toThrow("size metadata is unavailable");
});

it("reuses committed images after a fresh cache instance and continues missing work", async () => {
  const first = await openPdfResumeCache("a", { plan: 1 }, signal());
  await first.image(["model", 1], async () => image("one"));
  const imagePath = [...memory.keys()].find(key => /\/image-[a-f0-9]{64}\.json$/.test(key))!;
  memory.set(imagePath, JSON.stringify({ version: 1, image: image("one") }));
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

it("reuses raster pages across PDF-only settings but resets page progress", async () => {
  const document = createEmptyDocument("PDF composition settings");
  const plan = { version: 1 as const, steps: [] };
  await withPdfResumeLease(document.id, async lease => {
    const first = await createPdfRenderResume(document, plan, {
      locale: "en", highlight: false, fadePreviousParts: false, omitBranding: false, maxContentPages: 5,
    }, signal(), true, lease);
    const firstRender = vi.fn(async () => image("pixels"));
    await first.cache.image(["model", "page"], firstRender);
    await first.cache.checkpoint(1, 2);

    const compositionChange = await createPdfRenderResume(document, plan, {
      locale: "de", highlight: false, fadePreviousParts: false, omitBranding: true, maxContentPages: 10,
    }, signal(), true, lease);
    expect(compositionChange.cache.completed).toBe(0);
    const shouldNotRender = vi.fn(async () => image("unexpected"));
    expect(await compositionChange.cache.image(["model", "page"], shouldNotRender)).toBe(image("pixels"));
    expect(shouldNotRender).not.toHaveBeenCalled();

    for (const changedRasterSetting of [
      { highlight: true, fadePreviousParts: false },
      { highlight: false, fadePreviousParts: true },
    ]) {
      const changedPixels = await createPdfRenderResume(document, plan, {
        locale: "de", ...changedRasterSetting, omitBranding: true, maxContentPages: 10,
      }, signal(), true, lease);
      const rerender = vi.fn(async () => image("fresh pixels"));
      expect(await changedPixels.cache.image(["model", "page"], rerender)).toBe(image("fresh pixels"));
      expect(rerender).toHaveBeenCalledOnce();
    }
  }, "busy");
});

it("reuses Studio pages for the same native renderer and rerenders after a renderer upgrade", async () => {
  const document = createEmptyDocument("Native renderer PDF resume");
  const plan = { version: 1 as const, steps: [] };
  const first = await createPdfRenderResume(document, plan, {}, signal(), true);
  await first.cache.image(["studio-page", 1], async () => image("renderer-one"));
  await first.cache.checkpoint(1, 1);

  const unchanged = await createPdfRenderResume(document, plan, {}, signal(), true);
  expect(unchanged.cache.completed).toBe(1);
  const shouldReuse = vi.fn(async () => image("unexpected"));
  expect(await unchanged.cache.image(["studio-page", 1], shouldReuse)).toBe(image("renderer-one"));
  expect(shouldReuse).not.toHaveBeenCalled();

  for (const [field, value] of [["version", "2"], ["build", "2"]] as const) {
    nativeRenderer[field] = value;
    const upgraded = await createPdfRenderResume(document, plan, {}, signal(), true);
    expect(upgraded.cache.completed).toBe(0);
    const rerender = vi.fn(async () => image(`renderer-${field}-${value}`));
    expect(await upgraded.cache.image(["studio-page", 1], rerender)).toBe(image(`renderer-${field}-${value}`));
    expect(rerender).toHaveBeenCalledOnce();
    await upgraded.cache.checkpoint(1, 1);
  }
});

it("reuses Studio images when installed package files are unchanged and rerenders after content changes", async () => {
  const document = createEmptyDocument("Installed package PDF resume");
  const plan = { version: 1 as const, steps: [] };
  storage.packagesToArray.mockResolvedValue([
    { id: "geometry", version: "1", sha256: "manifest-hash", installedAt: "unchanged" },
  ]);
  const installedFile = { id: "geometry:parts/brick.dat", packageId: "geometry", path: "parts/brick.dat",
    content: "0 original geometry" };
  storage.libraryFilesToArray.mockResolvedValue([installedFile]);

  const first = await createPdfRenderResume(document, plan, {}, signal(), true);
  await first.cache.image(["studio-part", "brick"], async () => image("original"));
  await first.cache.checkpoint(1, 1);

  const unchanged = await createPdfRenderResume(document, plan, {}, signal(), true);
  expect(unchanged.cache.completed).toBe(1);
  const shouldReuse = vi.fn(async () => image("unexpected"));
  expect(await unchanged.cache.image(["studio-part", "brick"], shouldReuse)).toBe(image("original"));
  expect(shouldReuse).not.toHaveBeenCalled();

  storage.libraryFilesToArray.mockResolvedValue([{ ...installedFile, content: "0 updated geometry" }]);
  const updated = await createPdfRenderResume(document, plan, {}, signal(), true);
  expect(updated.cache.completed).toBe(0);
  const rerender = vi.fn(async () => image("updated"));
  expect(await updated.cache.image(["studio-part", "brick"], rerender)).toBe(image("updated"));
  expect(rerender).toHaveBeenCalledOnce();
});

it("ignores archive-only edits for standard PDFs but invalidates Studio PDFs", async () => {
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat";
  const document = createEmptyDocument("Archive-only PDF change");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: [1, 2, 3], resources: {}, legalDocuments: [],
  };
  const plan = { version: 1 as const, steps: [] };
  const editedDocument = {
    ...document,
    imported: { ...document.imported, originalBytes: [1, 2, 4] },
  };

  const standard = await createPdfRenderResume(document, plan, {}, signal(), false);
  await standard.cache.image(["model", "page"], async () => image("standard"));
  await standard.cache.checkpoint(1, 2);
  const resumedStandard = await createPdfRenderResume(editedDocument, plan, {}, signal(), false);
  expect(resumedStandard.cache.completed).toBe(1);
  expect(await resumedStandard.cache.image(["model", "page"], async () => image("unexpected"))).toBe(image("standard"));

  const studio = await createPdfRenderResume(document, plan, {}, signal(), true);
  await studio.cache.image(["model", "page"], async () => image("studio"));
  await studio.cache.checkpoint(1, 2);
  expect(studio.cache.completed).toBe(1);
  const changedStudio = await createPdfRenderResume(editedDocument, plan, {}, signal(), true);
  expect(changedStudio.cache.completed).toBe(0);
});

it("restarting one project preserves another project's resumable PDF cache", async () => {
  const firstProject = await openPdfResumeCache("a", "normal", signal());
  await firstProject.image("page", async () => image("A"));
  await firstProject.checkpoint(1, 4);
  const firstProjectStudio = await openPdfResumeCache("a", "studio", signal());
  await firstProjectStudio.image("page", async () => image("A-studio"));

  const secondProject = await openPdfResumeCache("b", "normal", signal());
  await secondProject.image("page", async () => image("B"));
  await secondProject.checkpoint(2, 4);

  expect(await hasPdfResumeCache("a")).toBe(true);
  expect(await hasPdfResumeCache("b")).toBe(true);

  // Restart clears all variants and saved progress only for the selected project.
  await clearPdfResumeCache("a");
  expect(await hasPdfResumeCache("a")).toBe(false);
  expect(await hasPdfResumeCache("b")).toBe(true);

  const restarted = await openPdfResumeCache("a", "normal", signal());
  expect(restarted.completed).toBe(0);
  const rerendered = vi.fn(async () => image("fresh"));
  expect(await restarted.image("page", rerendered)).toBe(image("fresh"));
  expect(rerendered).toHaveBeenCalledOnce();

  const remaining = await openPdfResumeCache("b", "normal", signal());
  expect(remaining.completed).toBe(2);
  expect(await remaining.image("page", async () => { throw Error("must not render"); })).toBe(image("B"));
});

it("deleting one project clears its PDF cache and preserves another project's resumable work", async () => {
  const deleted = await openPdfResumeCache("deleted-project", "normal", signal());
  await deleted.image("page", async () => image("deleted"));
  await deleted.checkpoint(1, 3);

  const retained = await openPdfResumeCache("retained-project", "normal", signal());
  await retained.image("page", async () => image("retained"));
  await retained.checkpoint(2, 4);

  await removeStoredProject("deleted-project", "currently-open-project");

  expect(storage.projectDataDelete).toHaveBeenCalledOnce();
  expect(await hasPdfResumeCache("deleted-project")).toBe(false);
  expect(await hasPdfResumeCache("retained-project")).toBe(true);
  const resumed = await openPdfResumeCache("retained-project", "normal", signal());
  expect(resumed.completed).toBe(2);
  expect(await resumed.image("page", async () => { throw Error("must not render"); })).toBe(image("retained"));
});

it("removes stale fingerprints under the project lease and keeps the current and other projects", async () => {
  const oldGeometry = await openPdfResumeCache("a", { geometry: "old" }, signal());
  await oldGeometry.image("thumbnail", async () => image("old geometry"));
  await oldGeometry.checkpoint(1, 3);
  const oldSettings = await openPdfResumeCache("a", { settings: "old" }, signal());
  await oldSettings.image("thumbnail", async () => image("old settings"));

  const otherProject = await openPdfResumeCache("b", { geometry: "other" }, signal());
  await otherProject.image("thumbnail", async () => image("other project"));
  await otherProject.checkpoint(2, 4);

  const currentFingerprint = { geometry: "current" };
  await withPdfResumeLease("a", async token => {
    const current = await openPdfResumeCache("a", currentFingerprint, signal(), token);
    await current.image("thumbnail", async () => image("current geometry"));
    await current.checkpoint(1, 2);
  }, "busy");

  const rootA = `instruction-pdf-resume/${await pdfCacheHash("a")}`;
  const rootB = `instruction-pdf-resume/${await pdfCacheHash("b")}`;
  const currentPath = `${rootA}/${await pdfCacheKey({ format: 1, fingerprint: currentFingerprint })}`;
  const otherPath = `${rootB}/${await pdfCacheKey({ format: 1, fingerprint: { geometry: "other" } })}`;
  expect([...memory.keys()].some(path => path.startsWith(`${currentPath}/image-`))).toBe(true);
  expect([...memory.keys()].some(path => path.startsWith(`${currentPath}/page-1-2.json`))).toBe(true);
  expect([...memory.keys()].some(path => path.startsWith(`${otherPath}/image-`))).toBe(true);
  expect([...memory.keys()].some(path => path.startsWith(`${rootA}/`) && !path.startsWith(`${currentPath}/`))).toBe(false);
  expect(await hasPdfResumeCache("b")).toBe(true);
  const resumedCurrent = await openPdfResumeCache("a", currentFingerprint, signal());
  expect(resumedCurrent.completed).toBe(1);
  expect(await resumedCurrent.image("thumbnail", async () => { throw Error("must not render"); }))
    .toBe(image("current geometry"));
});

it("keeps asynchronous cache checks scoped to their own model IDs", async () => {
  const cache = await openPdfResumeCache("a", "normal", signal());
  await cache.image("page", async () => image("cached"));

  const modelAPath = `instruction-pdf-resume/${await pdfCacheHash("a")}`;
  const readDirectory = fs.readdir.getMockImplementation()!;
  let releaseModelA!: () => void;
  const modelAReadPending = new Promise<void>(resolve => { releaseModelA = resolve; });
  fs.readdir.mockImplementation(async options => {
    if (options.path === modelAPath) await modelAReadPending;
    return readDirectory(options);
  });

  const modelACheck = hasPdfResumeCache("a");
  expect(await hasPdfResumeCache("b")).toBe(false);
  releaseModelA();
  expect(await modelACheck).toBe(true);
});

it("preserves earlier records when a new atomic write fails", async () => {
  const cache = await openPdfResumeCache("a", 1, signal());
  await cache.image(1, async () => image("old"));
  fs.rename.mockRejectedValueOnce(new Error("Disk full"));
  await expect(cache.image(2, async () => image("new"))).rejects.toBeInstanceOf(PdfResumeCacheWriteError);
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
  // A newly opened instructions panel discovers the persisted cache by project ID.
  expect(await hasPdfResumeCache(document.id)).toBe(true);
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

it("exports a valid PDF with unavailable-preview text before reporting the page complete", async () => {
  const document = createEmptyDocument("Unavailable part preview");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
  ] };
  const resumed = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), false);
  let failThumbnail!: () => void;
  let thumbnailStarted!: () => void;
  const thumbnailFailure = new Promise<void>(resolve => { failThumbnail = resolve; });
  const started = new Promise<void>(resolve => { thumbnailStarted = resolve; });
  let thumbnailFailureReleased = false;
  renderer.part.mockImplementationOnce(async () => {
    thumbnailStarted();
    await thumbnailFailure;
    thumbnailFailureReleased = true;
    throw new Error("part-thumbnail renderer failed");
  });

  const progress: Array<[number, number]> = [];
  const progressAfterFailure: boolean[] = [];
  const exportPromise = (async () => {
    const chunks = await exportInstructionPdfChunks(document, plan, {
      locale: "en",
      onCheckpoint: resumed.cache.checkpoint,
      onProgress: (done, total) => {
        progress.push([done, total]);
        if (done === 1) progressAfterFailure.push(thumbnailFailureReleased);
      },
    }, resumed.createRenderer, resumed.normalPart);
    return collectByteSource(chunks);
  })();

  await started;
  const progressWhileThumbnailPending = progress.slice();
  const completedWhileThumbnailPending = resumed.cache.completed;
  failThumbnail();
  const bytes = await exportPromise;

  expect(progressWhileThumbnailPending).toEqual([[0, 1]]);
  expect(completedWhileThumbnailPending).toBe(0);
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(progress).toEqual([[0, 1], [1, 1]]);
  expect(progressAfterFailure).toEqual([true]);
  expect(resumed.cache.completed).toBe(1);

  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    expect(pdf.numPages).toBeGreaterThan(0);
    const extractedText = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      return content.items.filter((item): item is typeof item & { str: string } => "str" in item)
        .map(item => item.str).join(" ");
    }));
    expect(extractedText.join(" ")).toContain("Preview unavailable");
  } finally {
    await loadingTask.destroy();
  }
});

it.each([
  { locale: "en" as const, previewLabel: "Preview unavailable" },
  { locale: "de" as const, previewLabel: "Vorschau fehlt" },
])("keeps $locale inventory part details readable when its thumbnail fails", async ({ locale, previewLabel }) => {
  const document = createEmptyDocument("Unavailable inventory preview");
  document.bricks = [
    { id: "inventory-part", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "step", title: "", notes: "", partIds: ["inventory-part"] },
  ] };
  const inventoryThumbnail = vi.fn(async (
    _document: typeof document,
    _entry: ReturnType<typeof instructionPartGroups>[number],
    _signal: AbortSignal,
    _upright?: boolean,
    targetSize?: { fitContent?: boolean },
  ) => {
    if (targetSize?.fitContent) throw new Error("inventory thumbnail renderer failed");
    return png;
  });

  const bytes = await collectByteSource(await exportInstructionPdfChunks(
    document, plan, { locale }, undefined, inventoryThumbnail,
  ));
  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    const extractedText = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      return content.items.filter((item): item is typeof item & { str: string } => "str" in item)
        .map(item => item.str).join(" ");
    }));
    const allText = extractedText.join(" ");
    const entry = instructionPartGroups(document, ["inventory-part"])[0]!;
    expect(allText).toContain(previewLabel);
    expect(allText).toContain(entry.number);
    expect(allText).toContain(entry.colorName);
    expect(allText).toContain("1×");
  } finally {
    await loadingTask.destroy();
  }
});

it("keeps every part number, color, and quantity in a dense row of failed inventory thumbnails", async () => {
  const document = createEmptyDocument("Dense unavailable inventory previews");
  const groups = [
    { reference: "3004.dat", color: 4, count: 2 },
    { reference: "3003.dat", color: 1, count: 3 },
    { reference: "3020.dat", color: 2, count: 1 },
    { reference: "3021.dat", color: 14, count: 1 },
    { reference: "3010.dat", color: 7, count: 1 },
    { reference: "3001.dat", color: 15, count: 1 },
  ];
  const sourceText = groups.flatMap(({ reference, color, count }, groupIndex) =>
    Array.from({ length: count }, (_, occurrence) =>
      `1 ${color} ${groupIndex * 100 + occurrence * 10} 10 200 0 0 1 0 1 0 -1 0 0 ${reference}`,
    ),
  ).join("\n");
  document.imported = {
    version: 1, format: "ldr", sourceName: "dense-inventory.ldr", sourceText, originalBytes: [],
    ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  const partIds = document.imported.instances.map(part => part.id);
  const plan = { version: 1 as const, steps: [
    { id: "step", title: "", notes: "", partIds },
  ] };
  const inventoryThumbnail = vi.fn(async (
    _document: typeof document,
    _entry: ReturnType<typeof instructionPartGroups>[number],
    _signal: AbortSignal,
    _upright?: boolean,
    targetSize?: { fitContent?: boolean },
  ) => {
    if (targetSize?.fitContent) throw new Error("inventory thumbnail renderer failed");
    return png;
  });

  const entries = instructionPartGroups(document, partIds);
  expect(entries).toHaveLength(6);
  expect(entries.map(entry => entry.count)).toEqual([2, 3, 1, 1, 1, 1]);
  const bytes = await collectByteSource(await exportInstructionPdfChunks(
    document, plan, { locale: "en" }, undefined, inventoryThumbnail,
  ));
  expect(inventoryThumbnail.mock.calls.filter(([, , , , targetSize]) => targetSize?.fitContent)).toHaveLength(6);

  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    const extractedText = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      return content.items.filter((item): item is typeof item & { str: string } => "str" in item)
        .map(item => item.str).join(" ");
    }));
    const inventoryText = extractedText.find(pageText => pageText.includes("Complete parts list"))?.replace(/\s+/g, " ");
    expect(inventoryText).toBeDefined();

    for (const entry of entries) {
      expect(inventoryText).toContain(entry.number);
      expect(inventoryText).toContain(entry.colorName.replaceAll("_", " "));
      expect(inventoryText).toContain(`${entry.count}×`);
    }
    expect(inventoryText!.match(/Preview unavailable/g)).toHaveLength(6);
  } finally {
    await loadingTask.destroy();
  }
});

it("regenerates a damaged regular instruction thumbnail before completing a resumed PDF", async () => {
  const document = createEmptyDocument("Damaged instruction thumbnail");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-1x2", color: "#ff0000", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
    { id: "second", title: "", notes: "", partIds: ["two"] },
  ] };

  const first = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), false);
  await expect(exportInstructionPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated instruction export interruption");
    },
  }, first.createRenderer, first.normalPart))
    .rejects.toThrow("simulated instruction export interruption");
  expect(renderer.part).toHaveBeenCalledOnce();
  expect(first.cache.completed).toBe(1);

  const partCall = renderer.part.mock.calls[0]!;
  const thumbnailKey = await pdfCacheKey(["part", partCall[1].key, partCall[3], partCall[4]]);
  const thumbnailPath = [...memory.keys()].find(key => key.endsWith(`/image-${thumbnailKey}.json`));
  expect(thumbnailPath).toBeDefined();
  const savedRecord = JSON.parse(memory.get(thumbnailPath!)!) as { image: string; imageHash: string };
  const originalHash = savedRecord.imageHash;
  savedRecord.image = "data:image/png;base64,AAAA";
  memory.set(thumbnailPath!, JSON.stringify(savedRecord));
  expect(originalHash).not.toBe(await pdfCacheHash(savedRecord.image));

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, { locale: "en" }, signal(), false,
  );
  expect(resumed.cache.completed).toBe(1);
  let finishRegeneration!: () => void;
  let regenerationStarted!: () => void;
  const regeneration = new Promise<void>(resolve => { finishRegeneration = resolve; });
  const started = new Promise<void>(resolve => { regenerationStarted = resolve; });
  renderer.part.mockImplementationOnce(async () => {
    regenerationStarted();
    await regeneration;
    return png;
  });
  const progress: Array<[number, number]> = [];
  const resumedExport = exportInstructionPdfChunks(document, plan, {
    onCheckpoint: resumed.cache.checkpoint,
    onProgress: (done, total) => progress.push([done, total]),
  }, resumed.createRenderer, resumed.normalPart);

  await started;
  expect(resumed.cache.completed).toBe(1);
  expect(progress.at(-1)).toEqual([0, 2]);

  finishRegeneration();
  const bytes = await collectByteSource(await resumedExport);

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(progress).toContainEqual([1, 2]);
  const renderedThumbnailKeys = await Promise.all(renderer.part.mock.calls.map(args =>
    pdfCacheKey(["part", args[1].key, args[3], args[4]])));
  expect(renderedThumbnailKeys.filter(key => key === thumbnailKey)).toHaveLength(2);
  const repairedRecord = JSON.parse(memory.get(thumbnailPath!)!) as { image: string; imageHash: string };
  expect(repairedRecord.image).toBe(png);
  expect(repairedRecord.imageHash).toBe(originalHash);
  expect(repairedRecord.imageHash).toBe(await pdfCacheHash(repairedRecord.image));
  expect(resumed.cache.completed).toBeGreaterThan(1);
});

it("keeps the saved checkpoint when damaged page-image regeneration fails and can be retried", async () => {
  const document = createEmptyDocument("Failed damaged instruction page");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-1x2", color: "#ff0000", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
    { id: "second", title: "", notes: "", partIds: ["two"] },
  ] };

  const first = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), false);
  await collectByteSource(await exportInstructionPdfChunks(document, plan, {
    onCheckpoint: first.cache.checkpoint,
  }, first.createRenderer, first.normalPart));
  expect(first.cache.completed).toBe(2);

  const secondPageCall = renderer.image.mock.calls.find(args => args[1].id === "second");
  expect(secondPageCall).toBeDefined();
  const modelPageKey = await pdfCacheKey(["model", secondPageCall]);
  const modelPagePath = [...memory.keys()].find(key => key.endsWith(`/image-${modelPageKey}.json`));
  expect(modelPagePath).toBeDefined();
  const damagedRecord = JSON.parse(memory.get(modelPagePath!)!) as { image: string; imageHash: string };
  damagedRecord.image = "data:image/png;base64,AAAA";
  expect(damagedRecord.imageHash).not.toBe(await pdfCacheHash(damagedRecord.image));
  memory.set(modelPagePath!, JSON.stringify(damagedRecord));
  const laterCheckpoint = [...memory.keys()].find(key => key.endsWith("/page-2-2.json"));
  expect(laterCheckpoint).toBeDefined();
  memory.delete(laterCheckpoint!);

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, { locale: "en" }, signal(), false,
  );
  expect(resumed.cache.completed).toBe(1);
  const renderError = new Error("Model-page renderer failed");
  renderer.image.mockImplementationOnce(() => { throw renderError; });
  const progress: Array<[number, number]> = [];
  const renderCallsBeforeResume = renderer.image.mock.calls.length;

  await expect((async () => collectByteSource(await exportInstructionPdfChunks(document, plan, {
    onCheckpoint: resumed.cache.checkpoint,
    onProgress: (done, total) => progress.push([done, total]),
  }, resumed.createRenderer, resumed.normalPart)))()).rejects.toBe(renderError);

  expect(progress.at(-1)).toEqual([1, 2]);
  expect(progress).not.toContainEqual([2, 2]);
  expect(renderer.image).toHaveBeenCalledTimes(renderCallsBeforeResume + 1);
  expect(resumed.cache.completed).toBe(1);
  expect(await hasPdfResumeCache(document.id)).toBe(true);
  const afterFailure = await createPdfRenderResume(
    { ...document, updatedAt: "retry" }, plan, { locale: "en" }, signal(), false,
  );
  expect(afterFailure.cache.completed).toBe(1);

  const bytes = await collectByteSource(await exportInstructionPdfChunks(document, plan, {
    onCheckpoint: afterFailure.cache.checkpoint,
    onProgress: (done, total) => progress.push([done, total]),
  }, afterFailure.createRenderer, afterFailure.normalPart));
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(afterFailure.cache.completed).toBeGreaterThan(1);
  expect(progress.at(-1)).toEqual([2, 2]);
  expect(await hasPdfResumeCache(document.id)).toBe(true);
});

it("regenerates a damaged regular model-page image before completing a resumed PDF", async () => {
  const document = createEmptyDocument("Damaged instruction page");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-1x2", color: "#ff0000", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
    { id: "second", title: "", notes: "", partIds: ["two"] },
  ] };

  const first = await createPdfRenderResume(document, plan, { locale: "en" }, signal(), false);
  await expect(exportInstructionPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated regular page-image interruption");
    },
  }, first.createRenderer, first.normalPart))
    .rejects.toThrow("simulated regular page-image interruption");
  expect(first.cache.completed).toBe(1);
  expect(renderer.image).toHaveBeenCalledOnce();

  const modelPageKey = await pdfCacheKey(["model", renderer.image.mock.calls[0]]);
  const modelPagePath = [...memory.keys()].find(key => key.endsWith(`/image-${modelPageKey}.json`));
  expect(modelPagePath).toBeDefined();
  const savedRecord = JSON.parse(memory.get(modelPagePath!)!) as { image: string; imageHash: string };
  const originalHash = savedRecord.imageHash;
  savedRecord.image = "data:image/png;base64,AAAA";
  memory.set(modelPagePath!, JSON.stringify(savedRecord));
  expect(savedRecord.imageHash).toBe(originalHash);
  expect(savedRecord.imageHash).not.toBe(await pdfCacheHash(savedRecord.image));

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, { locale: "en" }, signal(), false,
  );
  expect(resumed.cache.completed).toBe(1);
  const bytes = await collectByteSource(await exportInstructionPdfChunks(document, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.normalPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  const renderedModelPageKeys = await Promise.all(renderer.image.mock.calls.map(args =>
    pdfCacheKey(["model", args])));
  expect(renderedModelPageKeys.filter(key => key === modelPageKey)).toHaveLength(2);
  const repairedRecord = JSON.parse(memory.get(modelPagePath!)!) as { image: string; imageHash: string };
  expect(repairedRecord.image).toBe(png);
  expect(repairedRecord.imageHash).toBe(originalHash);
  expect(repairedRecord.imageHash).toBe(await pdfCacheHash(repairedRecord.image));
  expect(resumed.cache.completed).toBeGreaterThan(1);
});

it("repairs a damaged highlighted and faded regular page image before resuming a PDF", async () => {
  const document = createEmptyDocument("Damaged highlighted instruction page");
  document.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-1x2", color: "#00ff00", x: 0, y: 1.2, z: 0, rotation: 0 },
    { id: "three", type: "brick-1x2", color: "#0000ff", x: 0, y: 2.4, z: 0, rotation: 0 },
  ];
  const plan = { version: 1 as const, steps: [
    { id: "first", title: "", notes: "", partIds: ["one"] },
    { id: "second", title: "", notes: "", partIds: ["two"] },
    { id: "third", title: "", notes: "", partIds: ["three"] },
  ] };
  const settings = { locale: "en", highlight: true, fadePreviousParts: true };

  const first = await createPdfRenderResume(document, plan, settings, signal(), false);
  await expect(exportInstructionPdfChunks(document, plan, {
    ...settings,
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 2) throw Error("simulated highlighted page-image interruption");
    },
  }, first.createRenderer, first.normalPart))
    .rejects.toThrow("simulated highlighted page-image interruption");
  expect(first.cache.completed).toBe(2);
  expect(renderer.image).toHaveBeenCalledTimes(2);
  expect(renderer.image.mock.calls[1]![6]).toMatchObject({
    highlightNewParts: true,
    fadePreviousParts: true,
  });

  const highlightedPageKey = await pdfCacheKey(["model", renderer.image.mock.calls[1]]);
  const highlightedPagePath = [...memory.keys()].find(key => key.endsWith(`/image-${highlightedPageKey}.json`));
  expect(highlightedPagePath).toBeDefined();
  const savedRecord = JSON.parse(memory.get(highlightedPagePath!)!) as { image: string; imageHash: string };
  const originalHash = savedRecord.imageHash;
  savedRecord.image = "data:image/png;base64,AAAA";
  memory.set(highlightedPagePath!, JSON.stringify(savedRecord));
  expect(savedRecord.imageHash).toBe(originalHash);
  expect(savedRecord.imageHash).not.toBe(await pdfCacheHash(savedRecord.image));

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, settings, signal(), false,
  );
  expect(resumed.cache.completed).toBe(2);

  const recoveryError = new Error("Highlighted page renderer failed");
  renderer.image.mockImplementationOnce(() => { throw recoveryError; });
  await expect((async () => collectByteSource(await exportInstructionPdfChunks(document, plan, {
    ...settings,
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.normalPart)))()).rejects.toBe(recoveryError);
  expect(resumed.cache.completed).toBe(2);
  expect(await hasPdfResumeCache(document.id)).toBe(true);
  expect(renderer.create).toHaveBeenCalledTimes(2);

  const retried = await createPdfRenderResume(
    { ...document, updatedAt: "retry" }, plan, settings, signal(), false,
  );
  expect(retried.cache.completed).toBe(2);
  const bytes = await collectByteSource(await exportInstructionPdfChunks(document, plan, {
    ...settings,
    onCheckpoint: retried.cache.checkpoint,
  }, retried.createRenderer, retried.normalPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(renderer.create).toHaveBeenCalledTimes(3);
  const renderedHighlightedPageKeys = await Promise.all(renderer.image.mock.calls.map(args =>
    pdfCacheKey(["model", args])));
  expect(renderedHighlightedPageKeys.filter(key => key === highlightedPageKey)).toHaveLength(3);
  const repairedRecord = JSON.parse(memory.get(highlightedPagePath!)!) as { image: string; imageHash: string };
  expect(repairedRecord.image).toBe(png);
  expect(repairedRecord.imageHash).toBe(originalHash);
  expect(repairedRecord.imageHash).toBe(await pdfCacheHash(repairedRecord.image));
  expect(retried.cache.completed).toBeGreaterThan(2);
});

it("invalidates completed Studio page assets when the saved layout changes after interruption", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Resumable Studio PDF");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: new Uint8Array([1, 2, 3]), resources: {}, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;

  const first = await createPdfRenderResume(document, plan, { locale: "en", studio: true }, signal(), true);
  let totalPages = 0;
  await expect(exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      totalPages = total;
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated Studio export interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated Studio export interruption");
  expect(first.cache.completed).toBe(1);
  expect(renderer.image).toHaveBeenCalledTimes(1);
  expect(renderer.part).toHaveBeenCalledTimes(1);
  const completedAssetKey = await pdfCacheKey(renderer.image.mock.calls[0]);
  const completedThumbnailKey = await pdfCacheKey([
    "studio-part",
    renderer.part.mock.calls[0]![1].key,
    renderer.part.mock.calls[0]![4],
  ]);

  const reopenedDocument = {
    ...document,
    updatedAt: "later",
    instructions: {
      ...document.instructions!,
      studioLayout: {
        ...document.instructions!.studioLayout!,
        sourceXml: document.instructions!.studioLayout!.sourceXml.replace(
          'template="OneByOne"', 'template="TwoByTwo"',
        ),
      },
    },
  };
  const resumed = await createPdfRenderResume(
    reopenedDocument, plan, { locale: "en", studio: true }, signal(), true,
  );
  expect(resumed.cache.completed).toBe(0);
  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(reopenedDocument, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(totalPages).toBeGreaterThan(1);
  const renderedAssetKeys = await Promise.all(renderer.image.mock.calls.map(args => pdfCacheKey(args)));
  expect(renderedAssetKeys.filter(key => key === completedAssetKey)).toHaveLength(2);
  const renderedThumbnailKeys = await Promise.all(renderer.part.mock.calls.map(args => pdfCacheKey([
    "studio-part", args[1].key, args[4],
  ])));
  expect(renderedThumbnailKeys.filter(key => key === completedThumbnailKey)).toHaveLength(2);
  expect(resumed.cache.completed).toBe(totalPages);
});

it("rerenders completed Studio pages when imported archive bytes change after interruption", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Changed Studio archive");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: [1, 2, 3], resources: {}, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;

  const first = await createPdfRenderResume(document, plan, { locale: "en", studio: true }, signal(), true);
  await expect(exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated Studio archive interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated Studio archive interruption");
  expect(first.cache.completed).toBe(1);
  const firstPageCall = renderer.image.mock.calls[0]!;

  const changedDocument = {
    ...document,
    imported: { ...document.imported, originalBytes: [1, 2, 4] },
  };
  const resumed = await createPdfRenderResume(
    changedDocument, plan, { locale: "en", studio: true }, signal(), true,
  );
  expect(changedDocument.id).toBe(document.id);
  expect(resumed.cache.completed).toBe(0);

  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(changedDocument, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  const firstPageKey = await pdfCacheKey(["model", firstPageCall]);
  const renderedPageKeys = await Promise.all(renderer.image.mock.calls.map(args => pdfCacheKey(["model", args])));
  expect(renderedPageKeys.filter(key => key === firstPageKey)).toHaveLength(2);
  const firstPageRecords = [...memory.entries()]
    .filter(([path]) => path.endsWith(`/image-${firstPageKey}.json`))
    .map(([, record]) => JSON.parse(record).image);
  expect(firstPageRecords).toHaveLength(2);
  expect(firstPageRecords).toEqual([png, png]);
});

it("rerenders cached Studio pages when print settings change after interruption", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Resumable Studio PDF settings");
  document.imported = {
    version: 1, format: "io", sourceName: "settings.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: new Uint8Array([1, 2, 3]), resources: {}, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;
  const settings = { locale: "en", highlight: false, fadePreviousParts: false, studio: true };
  const first = await createPdfRenderResume(document, plan, settings, signal(), true);

  await expect(exportStudioLayoutPdfChunks(document, plan, {
    highlight: false, fadePreviousParts: false, locale: "en",
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated Studio settings interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated Studio settings interruption");
  expect(first.cache.completed).toBe(1);
  expect(renderer.image).toHaveBeenCalledTimes(1);

  const changedSettings = { ...settings, highlight: true };
  const resumed = await createPdfRenderResume(document, plan, changedSettings, signal(), true);
  expect(resumed.cache.completed).toBe(0);
  const rendersBeforeResume = renderer.image.mock.calls.length;
  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(document, plan, {
    highlight: true, fadePreviousParts: false, locale: "en",
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(renderer.image.mock.calls.length).toBeGreaterThan(rendersBeforeResume);
  expect(resumed.cache.completed).toBeGreaterThan(1);
});

it("refreshes Studio thumbnails when imported geometry changes without changing the project ID", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Changed Studio geometry");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: new Uint8Array([1, 2, 3]), resources: {
      "parts/3004.dat": {
        path: "parts/3004.dat", sourceUrl: "project://3004.dat", author: "Project",
        license: "CC0-1.0", content: "3 16 -20 0 -20 20 0 -20 0 20 0",
      },
    }, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;

  const first = await createPdfRenderResume(document, plan, { locale: "en", studio: true }, signal(), true);
  await expect(exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated geometry export interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated geometry export interruption");
  expect(renderer.part).toHaveBeenCalledOnce();
  expect(first.cache.completed).toBe(1);

  const changedDocument = {
    ...document,
    updatedAt: "later",
    imported: {
      ...document.imported,
      resources: {
        ...document.imported.resources,
        "parts/3004.dat": {
          ...document.imported.resources["parts/3004.dat"]!,
          content: "3 16 -40 0 -20 40 0 -20 0 40 0",
        },
      },
    },
  };
  const resumed = await createPdfRenderResume(
    changedDocument, plan, { locale: "en", studio: true }, signal(), true,
  );
  expect(changedDocument.id).toBe(document.id);
  expect(resumed.cache.completed).toBe(0);
  renderer.part.mockClear();
  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(changedDocument, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  expect(renderer.part).toHaveBeenCalled();
  expect(resumed.cache.completed).toBeGreaterThan(1);
});

it("regenerates a damaged Studio model-page image before completing a resumed PDF", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Damaged Studio model page");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: new Uint8Array([1, 2, 3]), resources: {}, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;

  const first = await createPdfRenderResume(document, plan, { locale: "en", studio: true }, signal(), true);
  await expect(exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated Studio model-page interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated Studio model-page interruption");
  expect(first.cache.completed).toBe(1);
  expect(renderer.image).toHaveBeenCalledOnce();

  const modelPageKey = await pdfCacheKey(["model", renderer.image.mock.calls[0]]);
  const modelPagePath = [...memory.keys()].find(key => key.endsWith(`/image-${modelPageKey}.json`));
  expect(modelPagePath).toBeDefined();
  const savedRecord = JSON.parse(memory.get(modelPagePath!)!) as { image: string; imageHash: string };
  const originalHash = savedRecord.imageHash;
  savedRecord.image = "data:image/png;base64,AAAA";
  memory.set(modelPagePath!, JSON.stringify(savedRecord));
  expect(savedRecord.imageHash).toBe(originalHash);
  expect(savedRecord.imageHash).not.toBe(await pdfCacheHash(savedRecord.image));

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, { locale: "en", studio: true }, signal(), true,
  );
  expect(resumed.cache.completed).toBe(1);
  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  const renderedModelPageKeys = await Promise.all(renderer.image.mock.calls.map(args =>
    pdfCacheKey(["model", args])));
  expect(renderedModelPageKeys.filter(key => key === modelPageKey)).toHaveLength(2);
  const repairedRecord = JSON.parse(memory.get(modelPagePath!)!) as { image: string; imageHash: string };
  expect(repairedRecord.image).toBe(png);
  expect(repairedRecord.imageHash).toBe(originalHash);
  expect(repairedRecord.imageHash).toBe(await pdfCacheHash(repairedRecord.image));
  expect(resumed.cache.completed).toBeGreaterThan(1);
});

it("regenerates a damaged Studio thumbnail before completing a resumed PDF", async () => {
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
    "0 STEP",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "0 STEP",
  ].join("\n");
  const document = createEmptyDocument("Damaged Studio thumbnail");
  document.imported = {
    version: 1, format: "io", sourceName: "resume.io", sourceText,
    ...parseLDraw(sourceText), originalBytes: new Uint8Array([1, 2, 3]), resources: {}, legalDocuments: [],
  };
  const xml = `<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit>
    <Margins>5 5 5 5</Margins></PageSetup><GlobalStyle>
    <StepNumber IsVisible="False"/><PartsList IsVisible="True"/><SubModelPreview IsVisible="False"/>
    </GlobalStyle></GlobalSetting><Pages>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="0"/></Slot></Page>
    <Page template="OneByOne"><Slot Rect="0 0 200 200"><Step SerializedIndex="1"/></Slot></Page>
    </Pages></Instruction>`;
  const plan = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
  document.instructions = plan;

  const first = await createPdfRenderResume(document, plan, { locale: "en", studio: true }, signal(), true);
  await expect(exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: async (done, total) => {
      await first.cache.checkpoint(done, total);
      if (done === 1) throw Error("simulated Studio export interruption");
    },
  }, first.createRenderer, first.studioPart)).rejects.toThrow("simulated Studio export interruption");
  expect(renderer.part.mock.calls).toHaveLength(1);

  const thumbnailKey = await pdfCacheKey([
    "studio-part", renderer.part.mock.calls[0]![1].key, renderer.part.mock.calls[0]![4],
  ]);
  const thumbnailPath = [...memory.keys()].find(key => key.endsWith(`/image-${thumbnailKey}.json`));
  expect(thumbnailPath).toBeDefined();
  const savedRecord = JSON.parse(memory.get(thumbnailPath!)!) as { image: string; imageHash: string };
  savedRecord.image = "data:image/png;base64,AAAA";
  memory.set(thumbnailPath!, JSON.stringify(savedRecord));

  const resumed = await createPdfRenderResume(
    { ...document, updatedAt: "later" }, plan, { locale: "en", studio: true }, signal(), true,
  );
  expect(resumed.cache.completed).toBe(1);
  const bytes = await collectByteSource(await exportStudioLayoutPdfChunks(document, plan, {
    onCheckpoint: resumed.cache.checkpoint,
  }, resumed.createRenderer, resumed.studioPart));

  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  const renderedThumbnailKeys = await Promise.all(renderer.part.mock.calls.map(args => pdfCacheKey([
    "studio-part", args[1].key, args[4],
  ])));
  expect(renderedThumbnailKeys.filter(key => key === thumbnailKey)).toHaveLength(2);
  expect(resumed.cache.completed).toBeGreaterThan(1);
});
