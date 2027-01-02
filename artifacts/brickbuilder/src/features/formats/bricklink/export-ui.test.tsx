// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { createEmptyDocument } from "@/features/editor/model";
import FormatDialog from "../FormatDialog";
import { BrickLinkExportError } from "./export";
const { exporter, importer, preflighter } = vi.hoisted(() => ({ exporter: vi.fn(), importer: vi.fn(), preflighter: vi.fn() }));
vi.mock("../adapters", () => ({ exportModel: exporter, importModelFile: importer, preflightModelFile: preflighter, validateImportFile: vi.fn() }));
vi.mock("../../catalog/CatalogPanel", () => ({ default: () => null }));
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined; host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers();
});
function open(
  initialMode: 'import' | 'export' = 'import',
  document = createEmptyDocument(),
  onImport = vi.fn(),
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = window.document.createElement("div"); window.document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<FormatDialog document={document} initialMode={initialMode} onClose={vi.fn()} onImport={onImport} />));
  return document;
}
it("exports the current document through the existing file download action", async () => {
  vi.useFakeTimers();
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const create = vi.fn(() => "blob:parts-list"), revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  exporter.mockResolvedValue({ bytes: new TextEncoder().encode("<INVENTORY/>"), filename: "model-bricklink.xml", mime: "application/xml" });
  const document = open('export');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-export-bricklink"]')!.click());
  expect(exporter).toHaveBeenCalledWith(document, "bricklink");
  expect(create, host.textContent ?? '').toHaveBeenCalledOnce(); expect(click).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("BrickLink-XML erstellt");
  act(() => vi.runAllTimers()); expect(revoke).toHaveBeenCalledWith("blob:parts-list");
});
it("names parts without a BrickLink number below the button and lists the others only on request", async () => {
  exporter.mockReset();
  exporter.mockRejectedValueOnce(new BrickLinkExportError([
    { reference: "unknown.dat", color: "LDraw 4", quantity: 3, missing: "part" },
  ], 12)).mockResolvedValue({ bytes: new Uint8Array([1]), filename: "rest.xml", mime: "application/xml" });
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:rest"; static revokeObjectURL = () => {}; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const document = open('export');
  const button = host.querySelector<HTMLButtonElement>('[data-testid="button-export-bricklink"]')!;
  await act(async () => button.click());
  const issues = host.querySelector('[data-testid="bricklink-export-issues"]')!;
  expect(button.nextElementSibling?.contains(issues)).toBe(true);
  expect(issues.getAttribute("role")).toBe("alert");
  expect(issues.textContent).toContain("Noch keine Liste: 3 Teile");
  expect(issues.textContent).toContain("3× unknown · LDraw 4 (keine Nummer)");
  expect(click).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-export-bricklink-partial"]')!.click());
  expect(exporter).toHaveBeenLastCalledWith(document, "bricklink", { skipUnknownParts: true });
  expect(click).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Diese 3 Teile fehlen in der Liste:");
  expect(host.textContent).toContain("BrickLink-XML erstellt");
  expect(host.querySelector('[data-testid="button-export-bricklink-partial"]')).toBeNull();
});

it("opens directly on the requested import or export action without redundant tabs", () => {
  const document = createEmptyDocument();
  open("import", document);
  expect(host.querySelector('[data-testid="input-import-file"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="button-export-io"]')).toBeNull();
  expect(host.querySelector('[data-testid^="tab-format-"]')).toBeNull();
  expect(host.textContent).not.toMatch(/\b0[12]\s+(?:Importieren|Exportieren)\b/);
  expect(host.querySelector(".fmt-section h3")).toBeNull();
  act(() => root!.unmount()); root = undefined; host.remove();

  open("export", document);
  expect(host.querySelector('[data-testid="input-import-file"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-export-io"]')).not.toBeNull();
  expect(host.querySelector('[data-testid^="tab-format-"]')).toBeNull();
  expect(host.textContent).not.toMatch(/\b0[12]\s+(?:Importieren|Exportieren)\b/);
  expect(host.querySelector(".fmt-section h3")?.textContent).not.toMatch(/^(Importieren|Exportieren)$/);
});

it("places project creation before the preview and omits the geometry retry button", async () => {
  const imported = {
    version: 1 as const, format: "ldr" as const, sourceName: "missing.ldr", originalBytes: [], sourceText: "",
    root: "main", sections: {}, instances: [{
      id: "missing-instance", reference: "99999.dat", colorCode: "4",
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
      sourcePath: [], part: { ldrawId: "99999", status: "missing" as const },
    }], issues: [], resources: {}, legalDocuments: [],
  };
  const preview = createEmptyDocument();
  preview.imported = imported;
  preflighter.mockResolvedValue({
    format: "ldr", fileName: "model.ldr", fileSizeBytes: 5,
    instanceCount: 1, uniquePartCount: 1, submodelCount: 1, issues: [],
  });
  importer.mockResolvedValue(preview);
  const onImport = vi.fn().mockResolvedValue(undefined);
  open("import", createEmptyDocument(), onImport);
  const input = host.querySelector<HTMLInputElement>('[data-testid="input-import-file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["model"], "model.ldr")] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-continue-import"]')!.click();
    await Promise.resolve();
  });

  const createButton = host.querySelector<HTMLButtonElement>('[data-testid="button-create-imported"]')!;
  const report = host.querySelector('[data-testid="format-report"]')!;
  expect(createButton).not.toBeNull();
  expect(Boolean(createButton.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(host.querySelector('[data-testid="button-retry-geometry"]')).toBeNull();
});

it("automatically creates a project when Android opens a Studio IO file", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = window.document.createElement("div"); window.document.body.appendChild(host);
  root = createRoot(host);
  const file = new File(["studio archive"], "opened-from-files.io");
  const imported = createEmptyDocument("Imported from Android");
  const onImport = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  importer.mockResolvedValue(imported);
  await act(async () => {
    root!.render(<FormatDialog document={createEmptyDocument()} initialFile={file}
      autoImportInitialFile onClose={onClose} onImport={onImport} />);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(importer).toHaveBeenCalledWith(file, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(onImport).toHaveBeenCalledWith(imported);
  expect(onClose).toHaveBeenCalledOnce();
});

it("opens a project backup at once", async () => {
  const backup = createEmptyDocument("Backup");
  importer.mockResolvedValue(backup);
  preflighter.mockResolvedValue(null);
  const onImport = vi.fn().mockResolvedValue(undefined);
  open("import", createEmptyDocument(), onImport);
  const input = host.querySelector<HTMLInputElement>('[data-testid="input-import-file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["{}"], "backup.json")] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onImport).toHaveBeenCalledExactlyOnceWith(backup);
});

it("stops with the notes when a file opened on Android needs parts that may not be loaded", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  host = window.document.createElement("div"); window.document.body.appendChild(host);
  root = createRoot(host);
  const imported = createEmptyDocument("Imported from Android");
  const onImport = vi.fn().mockResolvedValue(undefined);
  preflighter.mockResolvedValue({
    format: "io", fileName: "opened.io", fileSizeBytes: 5, instanceCount: 2, uniquePartCount: 2,
    locallyAvailablePartCount: 1, requiresOnlineLookupPartCount: 1, submodelCount: 1, issues: [],
  });
  importer.mockResolvedValue(imported);
  await act(async () => {
    root!.render(<FormatDialog document={createEmptyDocument()} initialFile={new File(["archive"], "opened.io")}
      autoImportInitialFile onClose={vi.fn()} onImport={onImport} />);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onImport).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="warning-offline-import-incomplete"]')).not.toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-create-imported"]')!.click();
    await Promise.resolve();
  });
  expect(onImport).toHaveBeenCalledWith(imported);
});
