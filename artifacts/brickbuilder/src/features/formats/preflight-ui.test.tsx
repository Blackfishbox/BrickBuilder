// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import { setRemoteGeometryEnabled } from "@/features/privacy/geometry-consent";
import { I18nProvider } from "@/i18n/I18nProvider";
import FormatDialog from "./FormatDialog";
import type { ModelImportPreflight } from "./preflight";

const { preflighter, importer, premium } = vi.hoisted(() => ({
  premium: { active: false },
  preflighter: vi.fn(),
  importer: vi.fn(),
}));

vi.mock("./adapters", async () => {
  const actual = await vi.importActual<typeof import("./adapters")>("./adapters");
  return {
    ...actual,
    preflightModelFile: preflighter,
    importModelFile: importer,
  };
});
vi.mock("../premium/usePremium", () => ({ usePremium: () => premium }));
vi.mock("../catalog/CatalogPanel", () => ({ default: () => null }));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  preflighter.mockReset();
  importer.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  premium.active = false;
});

function renderDialog(options: {
  document?: ReturnType<typeof createEmptyDocument>;
  onImport?: ReturnType<typeof vi.fn>;
  onClose?: ReturnType<typeof vi.fn>;
} = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = window.document.createElement("div");
  window.document.body.appendChild(host);
  root = createRoot(host);
  const current = options.document ?? createEmptyDocument("Existing Project");
  const onImport = options.onImport ?? vi.fn().mockResolvedValue(undefined);
  const onClose = options.onClose ?? vi.fn();
  act(() => {
    root!.render(
      <I18nProvider>
        <FormatDialog document={current} initialMode="import" onClose={onClose} onImport={onImport} />
      </I18nProvider>,
    );
  });
  return { current, onImport, onClose };
}

async function selectFile(file: File) {
  const input = host.querySelector<HTMLInputElement>('[data-testid="input-import-file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("FormatDialog import preflight step", () => {
  it("does not show data from the already-open imported project", () => {
    const current = createEmptyDocument("Previously imported project");
    current.imported = {
      version: 1,
      format: "ldr",
      sourceName: "previous-import.ldr",
      originalBytes: [],
      sourceText: "",
      root: "main.ldr",
      sections: {},
      instances: [{
        id: "old-part",
        reference: "99999.dat",
        colorCode: "4",
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
        sourcePath: ["main.ldr", "1"],
        part: { ldrawId: "99999", status: "missing" },
      }],
      issues: [{ code: "missing-part", reference: "99999.dat", message: "Previous import issue" }],
      resources: {},
      legalDocuments: [],
    };

    renderDialog({ document: current });

    expect(host.querySelector('[data-testid="format-report"]')).toBeNull();
    expect(host.querySelector('[data-testid="notification-import-parts"]')).toBeNull();
    expect(host.textContent).not.toContain("Previously imported project");
    expect(host.textContent).not.toContain("previous-import.ldr");
    expect(host.textContent).not.toContain("Aktuelles Projekt");
  });

  it("shows IO preflight summary before geometry loading and cancels without touching the project", async () => {
    const preflight: ModelImportPreflight = {
      format: "io",
      fileName: "castle.io",
      fileSizeBytes: 256 * 1024,
      instanceCount: 42,
      uniquePartCount: 11,
      locallyAvailablePartCount: 7,
      requiresOnlineLookupPartCount: 4,
      submodelCount: 3,
      issues: [
        { code: "io-geometry-file-limit", reference: "huge.dat", message: "Skipped" },
      ],
      archive: {
        entryCount: 8,
        hasInstructions: true,
        instructionsBytes: 120 * 1024,
        instructionsSkipped: false,
        customPartCount: 2,
        customPartBytes: 9 * 1024 * 1024,
        embeddedAssemblyCount: 1,
        skippedCustomPartCount: 1,
        otherEntryCount: 4,
      },
    };
    preflighter.mockResolvedValue(preflight);
    const { onImport, onClose } = renderDialog();

    await selectFile(new File(["archive"], "castle.io"));

    const card = host.querySelector('[data-testid="import-preflight"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("castle.io");
    expect(card?.textContent).toContain("IO");
    expect(card?.textContent).toContain("256,0 KiB");
    expect(host.querySelector('[data-testid="import-preflight-local-parts"]')?.textContent).toContain("7");
    expect(host.querySelector('[data-testid="import-preflight-online-parts"]')?.textContent).toContain("4");
    expect(host.querySelector('[data-testid="import-preflight-archive"]')?.textContent).toContain("8 enthaltene Dateien");
    expect(host.querySelector('[data-testid="import-preflight-warnings"]')).not.toBeNull();
    expect(importer).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-cancel-preflight"]')!.click();
    });

    expect(host.querySelector('[data-testid="import-preflight"]')).toBeNull();
    expect(host.textContent).not.toContain("Aktuelles Projekt");
    expect(importer).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["de", "Import kann unvollständig sein"],
    ["en", "The import may be incomplete"],
  ])("warns on Android only if parts of the file are missing on the device (%s)", async (locale, title) => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "true");
    localStorage.setItem("brickbuilder-language", locale);
    const warning = () => host.querySelector('[data-testid="warning-offline-import-incomplete"]');
    const checked = (missing: number) => preflighter.mockResolvedValue({
      format: "io", fileName: "house.io", fileSizeBytes: 1024, instanceCount: 42, uniquePartCount: 11,
      locallyAvailablePartCount: 11 - missing, requiresOnlineLookupPartCount: missing, submodelCount: 1, issues: [],
    } satisfies ModelImportPreflight);
    renderDialog();
    expect(warning()).toBeNull();

    checked(0);
    await selectFile(new File(["archive"], "house.io"));
    expect(host.querySelector('[data-testid="import-preflight"]')).not.toBeNull();
    expect(warning()).toBeNull();

    checked(2);
    await selectFile(new File(["archive"], "house.io"));
    expect(warning()?.textContent).toContain(title);

    // With Premium and the opt-in, the missing parts are loaded.
    premium.active = true;
    expect(setRemoteGeometryEnabled(true)).toBe(true);
    await selectFile(new File(["archive"], "house.io"));
    expect(warning()).toBeNull();

    // The web version loads missing parts itself.
    premium.active = false;
    vi.stubEnv("VITE_NATIVE_ANDROID", "false");
    await selectFile(new File(["archive"], "house.io"));
    expect(warning()).toBeNull();
  });

  it("continues into geometry resolution and preserves the detailed preview and missing-part report", async () => {
    const file = new File(["1 4 0 0 0 1 0 0 0 1 0 0 0 1 99999.dat"], "ship.ldr");
    preflighter.mockResolvedValue({
      format: "ldr",
      fileName: "ship.ldr",
      fileSizeBytes: file.size,
      instanceCount: 1,
      uniquePartCount: 1,
      locallyAvailablePartCount: 0,
      requiresOnlineLookupPartCount: 1,
      submodelCount: 1,
      issues: [],
    } satisfies ModelImportPreflight);

    const preview = createEmptyDocument("ship");
    preview.imported = {
      version: 1,
      format: "ldr",
      sourceName: "ship.ldr",
      originalBytes: [],
      sourceText: "",
      root: "main.ldr",
      sections: {},
      instances: [{
        id: "inst-1",
        reference: "99999.dat",
        colorCode: "4",
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
        sourcePath: ["main.ldr", "1"],
        part: { ldrawId: "99999", status: "missing" },
      }],
      issues: [{ code: "missing-part", reference: "99999.dat", message: "Missing geometry" }],
      resources: {},
      legalDocuments: [],
    };
    importer.mockResolvedValue(preview);

    const { onImport, onClose } = renderDialog();
    await selectFile(file);

    expect(importer).not.toHaveBeenCalled();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-continue-import"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importer).toHaveBeenCalledWith(file, expect.objectContaining({
      signal: expect.any(AbortSignal),
      retry: true,
      online: true,
    }));
    expect(host.querySelector('[data-testid="import-preflight"]')).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="button-import-details"]')!.click(); });
    expect(host.querySelector('[data-testid="notification-import-parts"]')?.textContent).toContain("99999");
    expect(host.querySelector('[data-testid="button-create-imported"]')).not.toBeNull();
    expect(onImport).not.toHaveBeenCalled();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-create-imported"]')!.click();
      await Promise.resolve();
    });
    expect(onImport).toHaveBeenCalledWith(preview);
    expect(onClose).toHaveBeenCalledOnce();
  });

  describe("after loading", () => {
    const checked = (missing: number): ModelImportPreflight => ({
      format: "ldr", fileName: "ship.ldr", fileSizeBytes: 10, instanceCount: 1, uniquePartCount: 1,
      locallyAvailablePartCount: 1 - missing, requiresOnlineLookupPartCount: missing, submodelCount: 1, issues: [],
    });
    const model = (status: "resolved" | "missing", codes: string[] = []) => {
      const document = createEmptyDocument("ship");
      document.imported = {
        version: 1, format: "ldr", sourceName: "ship.ldr", originalBytes: [], sourceText: "", root: "main.ldr", sections: {},
        instances: [{ id: "one", reference: "3001.dat", colorCode: "4", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
          sourcePath: [], part: { ldrawId: "3001", status } }],
        issues: codes.map(code => ({ code, reference: "3001.dat", message: "Something in the model could not be read." })), resources: {}, legalDocuments: [],
      };
      return document;
    };
    async function load(missing: number, document: ReturnType<typeof model>, onImport = vi.fn().mockResolvedValue(undefined)) {
      preflighter.mockResolvedValue(checked(missing));
      importer.mockResolvedValue(document);
      const callbacks = renderDialog({ onImport });
      await selectFile(new File(["model"], "ship.ldr"));
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="button-continue-import"]')!.click();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      return callbacks;
    }
    const openAnyway = () => host.querySelector<HTMLButtonElement>('[data-testid="button-create-imported"]');

    it.each([
      ["a complete model", []],
      ["a model with mere notes", ["missing-bl-part", "io-scope", "geometry-fallback"]],
      ["a model with open BrickLink numbers", ["ambiguous-bl-part", "ambiguous-bl-color"]],
    ])("opens %s without asking again", async (_name, codes) => {
      const document = model("resolved", codes);
      const { onImport, onClose } = await load(0, document);
      expect(onImport).toHaveBeenCalledExactlyOnceWith(document);
      expect(onClose).toHaveBeenCalledOnce();
      expect(openAnyway()).toBeNull();
    });

    it.each(["missing-color", "geometry-color", "io-submodel-unresolved", "geometry-cancelled"])(
      "stops for the warning %s", async code => {
        const { onImport } = await load(0, model("resolved", [code]));
        expect(onImport).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="status-import-review"]')).not.toBeNull();
        expect(openAnyway()).not.toBeNull();
        // The reason is readable without another tap, in words instead of its internal code.
        const warnings = host.querySelector<HTMLDetailsElement>('[data-testid="import-warnings"]')!;
        expect(warnings.open).toBe(false);
        expect(warnings.querySelector("summary small")!.textContent!.length).toBeGreaterThan(20);
        expect(warnings.textContent).not.toContain(code);
        // The file is named once.
        expect(host.querySelector(".fmt-drop")?.textContent).not.toContain("ship.ldr");
      });

    it.each([
      ["without Premium", false, true, true],
      ["without consent", true, false, true],
      ["with Premium and consent", true, true, false],
    ])("on Android %s, a model whose parts have to be loaded online", async (_name, premiumActive, consent, stops) => {
      vi.stubEnv("VITE_NATIVE_ANDROID", "true");
      premium.active = premiumActive;
      if (consent) setRemoteGeometryEnabled(true);
      const document = model("resolved");
      const { onImport, onClose } = await load(1, document);
      expect(onImport).toHaveBeenCalledTimes(stops ? 0 : 1);
      // The reason stays visible beside the report.
      expect(host.querySelector('[data-testid="warning-offline-import-incomplete"]') !== null).toBe(stops);
      if (!stops) return;
      await act(async () => { openAnyway()!.click(); await Promise.resolve(); });
      expect(onImport).toHaveBeenCalledExactlyOnceWith(document);
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("does not stop on the web, where missing parts are loaded", async () => {
      vi.stubEnv("VITE_NATIVE_ANDROID", "false");
      expect((await load(1, model("resolved"))).onImport).toHaveBeenCalledOnce();
    });

    it("offers to try again if the project could not be created", async () => {
      const onImport = vi.fn().mockRejectedValueOnce(new Error("Speicher voll")).mockResolvedValue(undefined);
      const { onClose } = await load(0, model("resolved"), onImport);
      expect(onClose).not.toHaveBeenCalled();
      expect(host.querySelector('[data-testid="status-import-error"]')).not.toBeNull();
      await act(async () => { openAnyway()!.click(); await Promise.resolve(); });
      expect(onImport).toHaveBeenCalledTimes(2);
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  it("aborts an obsolete preflight when the user picks another file", async () => {
    let resolveFirst!: (value: ModelImportPreflight) => void;
    let firstSignal: AbortSignal | undefined;
    preflighter
      .mockImplementationOnce((_file: File, options?: { signal?: AbortSignal }) => {
        firstSignal = options?.signal;
        return new Promise<ModelImportPreflight>(resolve => { resolveFirst = resolve; });
      })
      .mockResolvedValueOnce({
        format: "mpd",
        fileName: "second.mpd",
        fileSizeBytes: 512,
        instanceCount: 4,
        uniquePartCount: 2,
        locallyAvailablePartCount: 1,
        requiresOnlineLookupPartCount: 1,
        submodelCount: 2,
        issues: [],
      } satisfies ModelImportPreflight);

    renderDialog();
    const firstFile = new File(["first"], "first.io");
    const secondFile = new File(["second"], "second.mpd");

    await selectFile(firstFile);
    expect(host.querySelector('[data-testid="status-preflight-loading"]')).not.toBeNull();

    await selectFile(secondFile);
    expect(firstSignal?.aborted).toBe(true);

    // Resolving the obsolete first preflight must not replace the second preflight.
    await act(async () => {
      resolveFirst({
        format: "io",
        fileName: "first.io",
        fileSizeBytes: 1024,
        instanceCount: 99,
        uniquePartCount: 9,
        locallyAvailablePartCount: 0,
        requiresOnlineLookupPartCount: 9,
        submodelCount: 1,
        issues: [],
      });
      await Promise.resolve();
    });

    const card = host.querySelector('[data-testid="import-preflight"]');
    expect(card?.textContent).toContain("second.mpd");
    expect(card?.textContent).not.toContain("first.io");
    expect(importer).not.toHaveBeenCalled();
  });

  it("shows a localized error for malformed files without starting geometry downloads", async () => {
    preflighter.mockRejectedValue(new Error("IO-Variante ohne model.ldr wird nicht unterstützt."));
    const { onImport } = renderDialog();

    await selectFile(new File(["broken"], "broken.io"));

    expect(host.querySelector('[data-testid="import-preflight"]')).toBeNull();
    expect(host.querySelector('[data-testid="status-import-error"]')?.textContent)
      .toContain("model.ldr");
    expect(importer).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });
});
