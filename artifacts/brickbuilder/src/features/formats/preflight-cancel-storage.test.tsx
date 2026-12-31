// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import { I18nProvider } from "@/i18n/I18nProvider";
import { builderDatabase, saveProject } from "@/storage/database";
import type { InstalledPackage, StoredLibraryFile } from "@/features/parts/types";
import type { RetrievalSnapshot } from "./types";
import FormatDialog from "./FormatDialog";
import { writeZip } from "./zip";

vi.mock("../catalog/CatalogPanel", () => ({ default: () => null }));

const encode = (text: string) => new TextEncoder().encode(text);
const ref = (part: string) => `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${part}`;

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;

beforeEach(async () => {
  await builderDatabase.open();
  await builderDatabase.delete();
  await builderDatabase.open();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await builderDatabase.delete();
});

function makeImportFile(format: "io" | "ldr"): File {
  if (format === "ldr") {
    return new File([encode(`0 Synthetic LDR\n${ref("3001.dat")}\n3 16 0 0 0 10 0 0 0 10 0`)], "synthetic.ldr");
  }
  const bytes = writeZip({
    "model.ldr": encode(`${ref("3001.dat")}\n3 16 0 0 0 10 0 0 0 10 0`),
  });
  return new File([bytes], "synthetic.io");
}

async function seedExistingStorage() {
  const project = createEmptyDocument("Saved project");
  project.bricks.push({
    id: "saved-brick",
    type: "brick-2x2",
    color: "#d75b3f",
    x: 1,
    y: 0,
    z: 2,
    rotation: 0,
  });
  await saveProject(project);

  const installedPackage: InstalledPackage = {
    id: "fixture-package",
    version: "1",
    title: "Fixture package",
    description: "Test data",
    url: "https://example.invalid/fixture.zip",
    sha256: "fixture",
    bytes: 1,
    partCount: 1,
    fileCount: 1,
    sourceUrl: "https://example.invalid/fixture",
    licenseUrl: "https://example.invalid/license",
    licenses: ["CC0-1.0"],
    attribution: "Fixture",
    changes: "Fixture",
    installedAt: "2026-01-01T00:00:00.000Z",
    legalDocuments: [],
  };
  const libraryFile: StoredLibraryFile = {
    id: "fixture-file",
    packageId: installedPackage.id,
    path: "parts/3001.dat",
    sourceUrl: "https://library.ldraw.org/library/official/parts/3001.dat",
    author: "Fixture",
    license: "CC0-1.0",
    content: "0 Fixture part",
  };
  const snapshot: RetrievalSnapshot = {
    version: 1,
    id: "fixture-snapshot",
    createdAt: "2026-01-01T00:00:00.000Z",
    roots: ["3001.dat"],
    graph: { "parts/3001.dat": [] },
    files: [{
      path: "parts/3001.dat",
      sourceUrl: libraryFile.sourceUrl,
      author: libraryFile.author,
      license: libraryFile.license,
      content: libraryFile.content,
    }],
    legalDocuments: [],
  };
  await builderDatabase.partPackages.add(installedPackage);
  await builderDatabase.libraryParts.add({
    id: "fixture-part",
    packageId: installedPackage.id,
    ldrawId: "3001",
    name: "Fixture brick",
    category: "fixture",
    keywords: [],
    file: "parts/3001.dat",
  });
  await builderDatabase.libraryFiles.add(libraryFile);
  await builderDatabase.geometrySnapshots.add(snapshot);
  await builderDatabase.catalogSnapshots.add({ id: "fixture-catalog", bytes: new Uint8Array([1, 2, 3]) });
  return (await builderDatabase.projects.get(project.id))!;
}

async function readPersistentState() {
  return {
    projects: await builderDatabase.projects.toArray(),
    metadata: await builderDatabase.metadata.toArray(),
    partPackages: await builderDatabase.partPackages.toArray(),
    libraryParts: await builderDatabase.libraryParts.toArray(),
    libraryFiles: await builderDatabase.libraryFiles.toArray(),
    geometrySnapshots: await builderDatabase.geometrySnapshots.toArray(),
    catalogSnapshots: await builderDatabase.catalogSnapshots.toArray(),
  };
}

describe("cancelling real import preflight", () => {
  it.each(["io", "ldr"] as const)("leaves saved projects and offline data unchanged for %s files", async format => {
    const project = await seedExistingStorage();
    const before = await readPersistentState();
    const fetchSpy = vi.fn(() => {
      throw new Error("Import preflight must not fetch geometry");
    });
    vi.stubGlobal("fetch", fetchSpy);

    host = window.document.createElement("div");
    window.document.body.appendChild(host);
    root = createRoot(host);
    const onImport = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    act(() => {
      root!.render(
        <I18nProvider>
          <FormatDialog document={project} initialMode="import" onClose={onClose} onImport={onImport} />
        </I18nProvider>,
      );
    });

    const input = host.querySelector<HTMLInputElement>('[data-testid="input-import-file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [makeImportFile(format)] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // The list of bundled files is loaded with the first check.
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
      expect(host!.querySelector('[data-testid="import-preflight"]')).not.toBeNull();
    });
    expect(host.querySelector('[data-testid="import-preflight-warnings"]')).not.toBeNull();
    expect(onImport).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-cancel-preflight"]')!.click();
    });

    expect(host.querySelector('[data-testid="import-preflight"]')).toBeNull();
    expect(onImport).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await readPersistentState();
    expect(after).toEqual(before);
    expect(after.projects).toHaveLength(1);
    expect(after.projects[0]).toEqual(project);
  });
});
