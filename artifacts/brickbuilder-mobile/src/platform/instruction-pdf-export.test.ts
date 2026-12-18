import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "../features/editor/model";
import type { PreparedExport } from "./export-file";
import { PdfResumeCacheWriteError } from "./pdf-resume-cache";
const mocks = vi.hoisted(() => ({
  normal: vi.fn(async () => new Uint8Array([1, 2])),
  studio: vi.fn(async () => new Uint8Array([3, 4])),
  prepare: vi.fn(async (..._args: unknown[]): Promise<PreparedExport> => ({ share: vi.fn(async () => {}) })),
  share: vi.fn(async (_prepared: PreparedExport) => {}),
  protect: vi.fn(),
  resume: vi.fn(),
  clearCache: vi.fn(async () => {}),
}));
const resumePlatform = vi.hoisted(() => ({ enabled: false }));
vi.mock("./pdf-resume-cache", async original => ({
  ...await original<typeof import("./pdf-resume-cache")>(),
  supportsPdfResume: () => resumePlatform.enabled,
  clearPdfResumeCache: mocks.clearCache,
}));
vi.mock("./pdf-render-resume", () => ({ createPdfRenderResume: mocks.resume }));
vi.mock("../features/instructions/pdf", () => ({ exportInstructionPdfChunks: mocks.normal }));
vi.mock("../features/instructions/studio-pdf", () => ({ exportStudioLayoutPdfChunks: mocks.studio }));
vi.mock("./export-file", () => ({
  MAX_NATIVE_FILENAME_LENGTH: 180,
  prepareExportFile: mocks.prepare,
  sharePreparedExport: mocks.share,
}));
vi.mock("./pdf-background", () => ({ withPdfBackgroundExport: mocks.protect }));
import { exportInstructionPdfFile } from "./instruction-pdf-export";
const premium = vi.hoisted(() => ({ active: false }));
vi.mock("../features/premium/store", () => ({ premiumActive: () => premium.active }));
beforeEach(() => {
  vi.clearAllMocks(); premium.active = false; resumePlatform.enabled = false;
  mocks.share.mockReset();
  mocks.prepare.mockImplementation(async () => ({ share: vi.fn(async () => {}) }));
  mocks.resume.mockResolvedValue({
    cache: { completed: 2, checkpoint: vi.fn(async () => {}) },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["true", false, 10], ["true", true, undefined],
  ["false", false, undefined], ["false", true, undefined],
])("sets the full-export limit only for free Android: native=%s premium=%s", async (native, active, limit) => {
  vi.stubEnv("VITE_NATIVE_ANDROID", native);
  premium.active = active;
  for (const studio of [false, true]) {
    mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
    await exportInstructionPdfFile({
      document: createEmptyDocument("Model"), plan: { version: 1, steps: [] }, locale: "en",
       signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, studio, onPrepared: vi.fn(),
    });
    expect(studio ? mocks.studio : mocks.normal).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.objectContaining({ maxContentPages: limit }));
  }
});

it.each([
  ["PWA", "false", false, true],
  ["free Android", "true", false, false],
  ["Premium Android", "true", true, true],
] as const)("applies the branding policy for %s", async (_platform, nativeAndroid, active, expected) => {
  vi.stubEnv("VITE_NATIVE_ANDROID", nativeAndroid);
  premium.active = active;
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  await exportInstructionPdfFile({
    document: createEmptyDocument("Model"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, omitBranding: true, onPrepared: vi.fn(),
  });
  expect(mocks.normal).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ omitBranding: expected }));
});

it.each([false, true])("protects rendering and local saving before sharing for Studio=%s", async studio => {
  const signal = new AbortController().signal, progress = vi.fn(), retained = vi.fn();
  let saved!: unknown;
  mocks.protect.mockImplementationOnce(async (_locale, currentSignal, onProgress, operation) => {
    expect(currentSignal).toBe(signal);
    const result = await operation(currentSignal, onProgress);
    saved = result;
    expect(retained).toHaveBeenCalledWith(result);
    expect(mocks.share).not.toHaveBeenCalled();
    return result;
  });
  await exportInstructionPdfFile({
    document: createEmptyDocument("Truck"), plan: { version: 1, steps: [] },
     locale: "en", signal, highlight: true, fadePreviousParts: true, studio, onProgress: progress, onPrepared: retained,
  });
  expect(studio ? mocks.studio : mocks.normal).toHaveBeenCalledWith(expect.anything(), expect.anything(),
    { signal, onProgress: progress, highlight: true, fadePreviousParts: true, locale: "en", omitBranding: false, maxContentPages: undefined });
  expect(mocks.prepare).toHaveBeenCalledWith(new Uint8Array(studio ? [3, 4] : [1, 2]),
    studio ? "Truck-Studio-Layout.pdf" : "Truck-Instructions.pdf", "application/pdf", signal);
  expect(mocks.share).toHaveBeenCalledWith(saved);
});

it.each([
  ["en", "Studio-Layout"],
  ["de", "Studio-Seitenlayout"],
] as const)("uses the %s locale in the Studio PDF filename", async (locale, suffix) => {
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  await exportInstructionPdfFile({
    document: createEmptyDocument("Truck"), plan: { version: 1, steps: [] }, locale,
    signal: new AbortController().signal, highlight: false, fadePreviousParts: false,
    studio: true, onProgress: vi.fn(), onPrepared: vi.fn(),
  });
  expect(mocks.prepare).toHaveBeenCalledWith(
    new Uint8Array([3, 4]), `Truck-${suffix}.pdf`, "application/pdf", expect.anything(),
  );
});

it.each([
  ["en", false, "Instructions"],
  ["en", true, "Studio-Layout"],
  ["de", true, "Studio-Seitenlayout"],
] as const)("keeps the project prefix and localized suffix for long %s PDF names, Studio=%s", async (locale, studio, suffix) => {
  const projectName = "ProjectName".repeat(30);
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  await exportInstructionPdfFile({
    document: createEmptyDocument(projectName), plan: { version: 1, steps: [] }, locale,
    signal: new AbortController().signal, highlight: false, fadePreviousParts: false,
    studio, onProgress: vi.fn(), onPrepared: vi.fn(),
  });

  const filename = mocks.prepare.mock.calls[0]![1] as string;
  const fixedPart = `-${suffix}.pdf`;
  const expectedPrefix = projectName.slice(0, 180 - fixedPart.length);
  expect(filename).toBe(`${expectedPrefix}${fixedPart}`);
  expect(filename.length).toBe(180);
  expect(filename.startsWith("ProjectName")).toBe(true);
});

it("does not save or share stale images after a lost graphics context", async () => {
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.normal.mockRejectedValueOnce(Object.assign(new Error("PDF_WEBGL_CONTEXT_LOST"), { code: "PDF_WEBGL_CONTEXT_LOST" }));
  await expect(exportInstructionPdfFile({
    document: createEmptyDocument("Model"), plan: { version: 1, steps: [] }, locale: "de",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: vi.fn(),
  })).rejects.toThrow("Es wurde keine unvollständige PDF geteilt");
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.share).not.toHaveBeenCalled();
});

it("does not prepare or share a zero-byte file after serialization fails", async () => {
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.studio.mockRejectedValueOnce(new RangeError("Invalid string length"));
  await expect(exportInstructionPdfFile({
    document: createEmptyDocument("Model"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, studio: true, onPrepared: vi.fn(),
  })).rejects.toThrow("Invalid string length");
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.share).not.toHaveBeenCalled();
});

it.each([false, true])("clears only the current model after confirmed native saving, Studio=%s", async studio => {
  resumePlatform.enabled = true;
  const source = createEmptyDocument();
  const saved = vi.fn(async () => {
    expect(mocks.clearCache).not.toHaveBeenCalled();
    return true;
  });
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: saved });
  mocks.protect.mockImplementationOnce(async (_l, signal, progress, operation) => operation(signal, progress));
  mocks.share.mockImplementationOnce(async prepared => prepared.share());
  await exportInstructionPdfFile({
    document: source, plan: { version: 1, steps: [] }, locale: "en", studio,
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: vi.fn(),
  });
  expect(saved).toHaveBeenCalledOnce();
  expect(mocks.clearCache).toHaveBeenCalledExactlyOnceWith(source.id);
  expect(mocks.resume).toHaveBeenCalledOnce();
});

it("keeps render work on save cancellation and retries the same prepared PDF", async () => {
  resumePlatform.enabled = true;
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const retained = vi.fn();
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: save });
  mocks.protect.mockImplementationOnce(async (_l, signal, progress, operation) => operation(signal, progress));
  mocks.share.mockImplementation(async prepared => prepared.share());
  await expect(exportInstructionPdfFile({
    document: createEmptyDocument(), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: retained,
  })).rejects.toThrow("retained");
  expect(mocks.clearCache).not.toHaveBeenCalled();
  await retained.mock.calls[0]![0].share();
  expect(save).toHaveBeenCalledTimes(2);
  expect(mocks.clearCache).toHaveBeenCalledOnce();
  expect(mocks.prepare).toHaveBeenCalledOnce();
});

it("keeps progress on a real save failure", async () => {
  resumePlatform.enabled = true;
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: vi.fn().mockRejectedValue(Error("Provider failed")) });
  mocks.protect.mockImplementationOnce(async (_l, signal, progress, operation) => operation(signal, progress));
  mocks.share.mockImplementationOnce(async prepared => prepared.share());
  await expect(exportInstructionPdfFile({
    document: createEmptyDocument(), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: vi.fn(),
  })).rejects.toThrow("retained");
  expect(mocks.clearCache).not.toHaveBeenCalled();
});

it("only discards old progress before rendering when restart was explicitly chosen", async () => {
  resumePlatform.enabled = true;
  const source = createEmptyDocument();
  mocks.protect.mockImplementationOnce(async () => {
    expect(mocks.clearCache).toHaveBeenCalledExactlyOnceWith(source.id);
    throw Error("interrupted");
  });
  await expect(exportInstructionPdfFile({
    document: source, plan: { version: 1, steps: [] }, locale: "en", restart: true,
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: vi.fn(),
  })).rejects.toThrow("interrupted");
  expect(mocks.clearCache).toHaveBeenCalledOnce();
});

it("stops a restarted export with a recoverable error when old progress cannot be cleared", async () => {
  resumePlatform.enabled = true;
  const source = createEmptyDocument("Restarted model");
  const onPrepared = vi.fn();
  mocks.clearCache.mockRejectedValueOnce(Error("Storage permission denied"));

  await expect(exportInstructionPdfFile({
    document: source, plan: { version: 1, steps: [] }, locale: "en", restart: true,
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared,
  })).rejects.toThrow(
    "The saved PDF render progress could not be cleared, so the restart did not begin. Retry the restart or turn it off to continue with saved progress.",
  );

  expect(mocks.clearCache).toHaveBeenCalledExactlyOnceWith(source.id);
  expect(mocks.protect).not.toHaveBeenCalled();
  expect(mocks.normal).not.toHaveBeenCalled();
  expect(mocks.studio).not.toHaveBeenCalled();
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.share).not.toHaveBeenCalled();
  expect(onPrepared).not.toHaveBeenCalled();
});

it("creates a fresh PDF without resume caching when cache initialization fails", async () => {
  resumePlatform.enabled = true;
  mocks.resume.mockRejectedValueOnce(new Error("Permission denied"));
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));

  await exportInstructionPdfFile({
    document: createEmptyDocument("Fresh export"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false,
    onPrepared: vi.fn(),
  });

  expect(mocks.normal).toHaveBeenCalledOnce();
  expect(mocks.normal.mock.calls[0]![2]).not.toHaveProperty("onCheckpoint");
  expect(mocks.prepare).toHaveBeenCalledOnce();
  expect(mocks.share).toHaveBeenCalledOnce();
});

it("does not count a resumed step while its damaged image is regenerating", async () => {
  resumePlatform.enabled = true;
  let finishRegeneration!: () => void;
  let regenerationStarted!: () => void;
  const regeneration = new Promise<void>(resolve => { finishRegeneration = resolve; });
  const started = new Promise<void>(resolve => { regenerationStarted = resolve; });
  const progress = vi.fn();
  const normalPart = vi.fn(async () => {
    regenerationStarted();
    await regeneration;
    return "data:image/png;base64,cmVuZGVyZWQ=";
  });
  mocks.resume.mockResolvedValueOnce({
    cache: { completed: 1, checkpoint: vi.fn(async () => {}) },
    createRenderer: vi.fn(), normalPart, studioPart: vi.fn(),
  });
  mocks.normal.mockImplementationOnce(async (_document, _plan, options) => {
    const report = (options as { onProgress: (done: number, total: number) => void }).onProgress;
    report(0, 2);
    await normalPart();
    report(1, 2);
    return new Uint8Array([1, 2]);
  });
  mocks.protect.mockImplementationOnce(async (_locale, signal, onProgress, operation) =>
    operation(signal, onProgress));

  const exporting = exportInstructionPdfFile({
    document: createEmptyDocument("Damaged cached image"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: progress, highlight: false, fadePreviousParts: false,
    onPrepared: vi.fn(),
  });

  await started;
  expect(progress).toHaveBeenCalledWith(0, 2);
  expect(progress).not.toHaveBeenCalledWith(1, 2);

  finishRegeneration();
  await exporting;
  expect(progress).toHaveBeenCalledWith(1, 2);
});

it("does not advance resumed progress when damaged-image regeneration fails", async () => {
  resumePlatform.enabled = true;
  const progress = vi.fn();
  const renderError = new Error("Renderer failed");
  const normalPart = vi.fn()
    .mockRejectedValueOnce(renderError)
    .mockResolvedValueOnce("data:image/png;base64,cmVuZGVyZWQ=");
  const checkpoint = vi.fn(async () => {});
  mocks.resume.mockResolvedValue({
    cache: { completed: 1, checkpoint },
    createRenderer: vi.fn(), normalPart, studioPart: vi.fn(),
  });
  mocks.normal.mockImplementation(async (_document, _plan, options) => {
    const pdfOptions = options as {
      onProgress: (done: number, total: number) => void;
      onCheckpoint?: (done: number, total: number) => Promise<void>;
    };
    const report = pdfOptions.onProgress;
    report(0, 2);
    await normalPart();
    await pdfOptions.onCheckpoint?.(1, 2);
    report(1, 2);
    return new Uint8Array([1, 2]);
  });
  mocks.protect.mockImplementation(async (_locale, signal, onProgress, operation) =>
    operation(signal, onProgress));

  const options = {
    document: createEmptyDocument("Failed damaged image repair"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: progress, highlight: false, fadePreviousParts: false,
    onPrepared: vi.fn(),
  };
  await expect(exportInstructionPdfFile(options)).rejects.toBe(renderError);

  expect(progress).toHaveBeenLastCalledWith(0, 2);
  expect(progress).not.toHaveBeenCalledWith(1, 2);
  expect(checkpoint).not.toHaveBeenCalled();

  await exportInstructionPdfFile(options);
  expect(progress).toHaveBeenLastCalledWith(1, 2);
  expect(checkpoint).toHaveBeenCalledOnce();
});

it("keeps resumed progress moving normally when the cached image is valid", async () => {
  resumePlatform.enabled = true;
  const progress = vi.fn();
  const normalPart = vi.fn(async () => "data:image/png;base64,Y2FjaGVk");
  mocks.resume.mockResolvedValueOnce({
    cache: { completed: 1, checkpoint: vi.fn(async () => {}) },
    createRenderer: vi.fn(), normalPart, studioPart: vi.fn(),
  });
  mocks.normal.mockImplementationOnce(async (_document, _plan, options) => {
    const report = (options as { onProgress: (done: number, total: number) => void }).onProgress;
    report(0, 2);
    await normalPart();
    report(1, 2);
    return new Uint8Array([1, 2]);
  });
  mocks.protect.mockImplementationOnce(async (_locale, signal, onProgress, operation) =>
    operation(signal, onProgress));

  await exportInstructionPdfFile({
    document: createEmptyDocument("Valid cached image"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: progress, highlight: false, fadePreviousParts: false,
    onPrepared: vi.fn(),
  });

  expect(normalPart).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenNthCalledWith(1, 0, 2);
  expect(progress).toHaveBeenLastCalledWith(1, 2);
});

it("finishes the PDF without resume caching after a page checkpoint write fails", async () => {
  resumePlatform.enabled = true;
  const warning = vi.fn(), save = vi.fn(async () => true);
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: save });
  mocks.share.mockImplementationOnce(async prepared => prepared.share());
  mocks.normal.mockImplementationOnce(async (_document, _plan, options) => {
    await (options as { onCheckpoint?: (done: number, total: number) => Promise<void> }).onCheckpoint?.(1, 2);
    return new Uint8Array([1, 2]);
  });

  mocks.resume.mockResolvedValueOnce({
    cache: {
      completed: 0,
      checkpoint: vi.fn(async () => { throw new PdfResumeCacheWriteError(Error("Disk full")); }),
    },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });

  await exportInstructionPdfFile({
    document: createEmptyDocument("Cache write failed"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false,
    onResumeCacheWriteFailure: warning, onPrepared: vi.fn(),
  });

  expect(mocks.normal).toHaveBeenCalledTimes(2);
  expect(mocks.normal.mock.calls[0]![2]).toHaveProperty("onCheckpoint");
  expect(mocks.normal.mock.calls[1]![2]).not.toHaveProperty("onCheckpoint");
  expect(warning).toHaveBeenCalledOnce();
  expect(mocks.prepare).toHaveBeenCalledOnce();
  expect(mocks.share).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(mocks.clearCache).toHaveBeenCalledOnce();
});

it("finishes a Studio PDF without resume caching after a page checkpoint write fails", async () => {
  resumePlatform.enabled = true;
  const warning = vi.fn(), save = vi.fn(async () => true);
  const checkpoint = vi.fn(async () => {
    throw new PdfResumeCacheWriteError(Error("Disk full"));
  });
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: save });
  mocks.share.mockImplementationOnce(async prepared => prepared.share());
  mocks.studio
    .mockImplementationOnce(async (_document, _plan, options) => {
      await (options as { onCheckpoint?: (done: number, total: number) => Promise<void> }).onCheckpoint?.(1, 2);
      return new Uint8Array([9]);
    })
    .mockResolvedValueOnce(new Uint8Array([3, 4]));
  mocks.resume.mockResolvedValueOnce({
    cache: { completed: 0, checkpoint },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });

  await exportInstructionPdfFile({
    document: createEmptyDocument("Studio cache write failed"), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false,
    studio: true, onResumeCacheWriteFailure: warning, onPrepared: vi.fn(),
  });

  expect(mocks.normal).not.toHaveBeenCalled();
  expect(mocks.studio).toHaveBeenCalledTimes(2);
  expect(mocks.studio.mock.calls[0]![2]).toHaveProperty("onCheckpoint", checkpoint);
  expect(mocks.studio.mock.calls[1]![2]).not.toHaveProperty("onCheckpoint");
  expect(mocks.studio.mock.calls[1]).toHaveLength(3);
  expect(warning).toHaveBeenCalledOnce();
  expect(mocks.prepare).toHaveBeenCalledExactlyOnceWith(
    new Uint8Array([3, 4]), "Studio_cache_write_failed-Studio-Layout.pdf", "application/pdf", expect.anything(),
  );
  expect(mocks.share).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(mocks.clearCache).toHaveBeenCalledOnce();
});

it("does not prepare or share a partial Studio PDF when fallback rendering is cancelled", async () => {
  resumePlatform.enabled = true;
  const controller = new AbortController(), warning = vi.fn(), onPrepared = vi.fn();
  const checkpoint = vi.fn(async () => {
    throw new PdfResumeCacheWriteError(Error("Disk full"));
  });
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.studio
    .mockImplementationOnce(async (_document, _plan, options) => {
      await (options as { onCheckpoint?: (done: number, total: number) => Promise<void> }).onCheckpoint?.(1, 2);
      return new Uint8Array([9]);
    })
    .mockImplementationOnce(async (_document, _plan, options) => {
      expect(options).not.toHaveProperty("onCheckpoint");
      controller.abort();
      return new Uint8Array([7]);
    });
  mocks.resume.mockResolvedValueOnce({
    cache: { completed: 0, checkpoint },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });

  await expect(exportInstructionPdfFile({
    document: createEmptyDocument("Cancelled Studio export"), plan: { version: 1, steps: [] }, locale: "en",
    signal: controller.signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, studio: true,
    onResumeCacheWriteFailure: warning, onPrepared,
  })).rejects.toThrow();

  expect(mocks.studio).toHaveBeenCalledTimes(2);
  expect(mocks.studio.mock.calls[0]![2]).toHaveProperty("onCheckpoint", checkpoint);
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.share).not.toHaveBeenCalled();
  expect(onPrepared).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledOnce();
});

it("keeps the fallback PDF ready after save cancellation and clears cache only after retry succeeds", async () => {
  resumePlatform.enabled = true;
  const document = createEmptyDocument("Cache write failed");
  const warning = vi.fn(), retained = vi.fn();
  const save = vi.fn()
    .mockImplementationOnce(async () => {
      expect(mocks.clearCache).not.toHaveBeenCalled();
      return false;
    })
    .mockImplementationOnce(async () => {
      expect(mocks.clearCache).not.toHaveBeenCalled();
      return true;
    });
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: save });
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.share.mockImplementation(async prepared => prepared.share());
  mocks.normal.mockImplementationOnce(async (_document, _plan, options) => {
    await (options as { onCheckpoint?: (done: number, total: number) => Promise<void> }).onCheckpoint?.(1, 2);
    return new Uint8Array([1, 2]);
  });
  mocks.resume.mockResolvedValueOnce({
    cache: {
      completed: 0,
      checkpoint: vi.fn(async () => { throw new PdfResumeCacheWriteError(Error("Disk full")); }),
    },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });

  await expect(exportInstructionPdfFile({
    document, plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false,
    onResumeCacheWriteFailure: warning, onPrepared: retained,
  })).rejects.toThrow("Saving was cancelled");

  expect(warning).toHaveBeenCalledOnce();
  expect(mocks.normal).toHaveBeenCalledTimes(2);
  expect(mocks.normal.mock.calls[0]![2]).toHaveProperty("onCheckpoint");
  expect(mocks.normal.mock.calls[1]![2]).not.toHaveProperty("onCheckpoint");
  expect(mocks.prepare).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(mocks.clearCache).not.toHaveBeenCalled();

  const prepared = retained.mock.calls[0]![0];
  await prepared.share();

  expect(save).toHaveBeenCalledTimes(2);
  expect(mocks.normal).toHaveBeenCalledTimes(2);
  expect(mocks.prepare).toHaveBeenCalledOnce();
  expect(mocks.clearCache).toHaveBeenCalledExactlyOnceWith(document.id);
});

it("does not retry without a cache when the failed cache write was cancelled", async () => {
  resumePlatform.enabled = true;
  const controller = new AbortController(), warning = vi.fn();
  mocks.protect.mockImplementationOnce(async (_locale, signal, progress, operation) => operation(signal, progress));
  mocks.normal.mockImplementationOnce(async (_document, _plan, options) => {
    try {
      await (options as { onCheckpoint?: (done: number, total: number) => Promise<void> }).onCheckpoint?.(1, 2);
    } catch (error) {
      controller.abort();
      throw error;
    }
    return new Uint8Array([1, 2]);
  });
  mocks.resume.mockResolvedValueOnce({
    cache: {
      completed: 0,
      checkpoint: vi.fn(async () => { throw new PdfResumeCacheWriteError(Error("Disk full")); }),
    },
    createRenderer: vi.fn(), normalPart: vi.fn(), studioPart: vi.fn(),
  });

  await expect(exportInstructionPdfFile({
    document: createEmptyDocument("Cancelled export"), plan: { version: 1, steps: [] }, locale: "en",
    signal: controller.signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false,
    onResumeCacheWriteFailure: warning, onPrepared: vi.fn(),
  })).rejects.toThrow();

  expect(mocks.normal).toHaveBeenCalledOnce();
  expect(warning).not.toHaveBeenCalled();
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.share).not.toHaveBeenCalled();
});

it("retries cache cleanup without saving an already confirmed document twice", async () => {
  resumePlatform.enabled = true;
  const save = vi.fn(async () => true), retained = vi.fn();
  mocks.prepare.mockResolvedValueOnce({ share: vi.fn(), saveDocument: save });
  mocks.clearCache.mockRejectedValueOnce(Error("Temporary delete failure"));
  mocks.protect.mockImplementationOnce(async (_l, signal, progress, operation) => operation(signal, progress));
  mocks.share.mockImplementationOnce(async prepared => prepared.share());
  await expect(exportInstructionPdfFile({
    document: createEmptyDocument(), plan: { version: 1, steps: [] }, locale: "en",
    signal: new AbortController().signal, onProgress: vi.fn(), highlight: false, fadePreviousParts: false, onPrepared: retained,
  })).rejects.toThrow("PDF was saved");
  await retained.mock.calls[0]![0].share();
  expect(save).toHaveBeenCalledOnce();
  expect(mocks.clearCache).toHaveBeenCalledTimes(2);
});
