import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import { parseInventory } from "@/features/inventory/import";
import { parseLDraw } from "@/features/formats/ldraw/parser";
import { resolveGeometry } from "@/features/formats/geometry-resolver";
import { compilePart } from "@/features/engine/ldraw-geometry";
import { exportInternal, importInternal } from "@/features/formats/internal/adapter";
import type { RetrievalSnapshot } from "@/features/formats/types";
import type { LibraryFile } from "@/features/parts/types";
import {
  builderDatabase, loadCurrentProject, listProjectPreviewIds, loadProject, loadProjectPreviews, saveProject, saveProjectPreview,
} from "./database";
import {
  clearPdfResumeCache, estimatePdfResumeCacheBytes, hasPdfResumeCache,
} from "../platform/pdf-resume-cache";
import {
  clearProjectPdfResumeData, clearRemovableStorage, estimateRecordBytes, getStorageOverview, projectStorageBytes,
  removeGeometrySnapshot, removeInstalledPackage, removeStoredProject, removeUntouchedProject,
  retryProjectPdfCacheCleanup,
} from "./management";

vi.mock("../platform/pdf-resume-cache", () => ({
  clearPdfResumeCache: vi.fn(async () => undefined),
  estimatePdfResumeCacheBytes: vi.fn(async () => null),
  hasPdfResumeCache: vi.fn(async () => false),
  withPdfResumeLease: vi.fn(async (_id: string, operation: () => Promise<unknown>) => operation()),
}));

const file: LibraryFile = {
  path: "parts/storage-test.dat", author: "Fixture author", license: "CC-BY-4.0",
  sourceUrl: "https://library.ldraw.org/library/official/parts/storage-test.dat",
  content: "0 Storage fixture\n0 Author: Fixture author\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n3 16 0 0 0 20 0 0 0 20 0\n",
};
const legalDocuments = [{
  name: "CAreadme.txt", sourceUrl: "https://library.ldraw.org/library/official/CAreadme.txt",
  content: "Unmodified legal fixture — attribution retained.",
}];
const snapshot: RetrievalSnapshot = {
  version: 1, id: "snapshot-one", createdAt: "2026-11-01T00:00:00Z",
  roots: ["storage-test.dat"], graph: { [file.path]: [] }, files: [file], legalDocuments,
};

async function seed() {
  const project = createEmptyDocument("Original upload");
  const sourceText = "0 Original upload\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 storage-test.dat\n";
  project.imported = {
    version: 1, format: "ldr", sourceName: "original.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  project.imported.resources[file.path] = file;
  project.imported.legalDocuments = legalDocuments;
  project.imported.instances[0].part.status = "resolved";
  project.imported.retrievalSnapshots = [{ ...snapshot, files: [] }];
  await saveProject(project);
  await builderDatabase.geometrySnapshots.add(snapshot);
  await builderDatabase.partPackages.add({
    id: "fixture-package", title: "Installed fixture", version: "1", description: "",
    url: "", sha256: "", bytes: 1, partCount: 1, fileCount: 1, sourceUrl: "",
    licenseUrl: "", licenses: ["CC-BY-4.0"], attribution: "Fixture author", changes: "",
    installedAt: snapshot.createdAt, legalDocuments,
  });
  await builderDatabase.libraryFiles.add({ ...file, id: `fixture-package:${file.path}`, packageId: "fixture-package" });
  await builderDatabase.libraryParts.add({
    id: "fixture-package:storage-test", packageId: "fixture-package", ldrawId: "storage-test",
    name: "Fixture", category: "Test", keywords: [], file: file.path,
  });
  return (await loadProject(project.id))!;
}

beforeEach(async () => {
  vi.mocked(estimatePdfResumeCacheBytes).mockReset().mockResolvedValue(null);
  vi.mocked(hasPdfResumeCache).mockReset().mockResolvedValue(false);
  await builderDatabase.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await builderDatabase.delete();
});

describe("user-controlled offline storage", () => {
  it("separates logical payload estimates from whole-origin browser usage", async () => {
    const project = await seed();
    vi.mocked(estimatePdfResumeCacheBytes).mockResolvedValue(2048);
    vi.stubGlobal("navigator", { storage: { estimate: vi.fn().mockResolvedValue({ usage: 50000, quota: 100000 }) } });
    const overview = await getStorageOverview();
    expect(overview.browser).toEqual({ usage: 50000, quota: 100000 });
    expect(overview.pdfResumeData).toEqual({ bytes: 2048 });
    expect(overview.projects[0].bytes).toBe(estimateRecordBytes(project));
    expect(overview.snapshots[0].bytes).toBe(estimateRecordBytes(snapshot));
    expect(overview.packages[0].bytes).toBeGreaterThan(1); // Not compressed download size.
    expect(estimateRecordBytes("ä")).toBe(4);
  });

  it("measures records like their JSON text, but files by their real size", async () => {
    const record = { text: "Ä \"x\"\n", list: [1, -2.5, null, undefined, true, { a: [] }], skipped: undefined, empty: {} };
    expect(estimateRecordBytes(record)).toBe(new TextEncoder().encode(JSON.stringify(record)).byteLength);
    expect(estimateRecordBytes({ file: new Uint8Array(1000) })).toBe('{"file":}'.length + 1000);
  });

  it("gives a single project the same size as the overview", async () => {
    const project = await seed();
    await builderDatabase.projectHistory.put({ projectId: project.id, steps: ["x".repeat(500)] } as never);
    const size = await projectStorageBytes(project);
    expect(size).toBeGreaterThan(estimateRecordBytes(project) + 500);
    expect((await getStorageOverview()).projects[0].bytes).toBe(size);
  });

  it("keeps the IndexedDB read transaction out of the external PDF cache check", async () => {
    const project = await seed();
    vi.mocked(hasPdfResumeCache).mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      return true;
    });

    const overview = await getStorageOverview();

    expect(overview.projects).toHaveLength(1);
    expect(overview.projects[0]).toMatchObject({ id: project.id, pdfResumeCache: true });
    expect(overview.packages).toHaveLength(1);
    expect(overview.snapshots).toHaveLength(1);
  });

  it("still lists records when browser storage estimates are unsupported or rejected", async () => {
    await seed();
    expect((await getStorageOverview()).pdfResumeData.error).toContain("Android");
    vi.mocked(estimatePdfResumeCacheBytes).mockRejectedValueOnce(new Error("metadata missing"));
    const unavailablePdfEstimate = await getStorageOverview();
    expect(unavailablePdfEstimate.pdfResumeData).toEqual({ error: expect.stringContaining("saved PDF progress") });
    expect(unavailablePdfEstimate.projects).toHaveLength(1);
    vi.stubGlobal("navigator", {});
    expect((await getStorageOverview()).browser).toEqual({ error: expect.any(String) });
    vi.stubGlobal("navigator", { storage: { estimate: vi.fn().mockRejectedValue(new Error("denied")) } });
    const overview = await getStorageOverview();
    expect(overview.browser.usage).toBeUndefined();
    expect(overview.browser.error).toBeTruthy();
    expect(overview.projects).toHaveLength(1);
    vi.stubGlobal("navigator", { storage: { estimate: vi.fn().mockResolvedValue({ quota: NaN }) } });
    expect((await getStorageOverview()).browser.error).toBeTruthy();
  });

  it("clears only the selected project's PDF progress and retains every saved project", async () => {
    const selected = await seed();
    const other = createEmptyDocument("Other saved project");
    await builderDatabase.projects.add(other);
    vi.mocked(hasPdfResumeCache).mockImplementation(async id => id === selected.id);

    await clearProjectPdfResumeData(selected.id);

    expect(clearPdfResumeCache).toHaveBeenCalledExactlyOnceWith(selected.id);
    expect(await loadProject(selected.id)).toEqual(selected);
    expect(await loadProject(other.id)).toEqual(other);
  });

  it("removes only the selected reusable snapshot and keeps project uploads, credits and legal bytes unchanged", async () => {
    const project = await seed();
    await builderDatabase.geometrySnapshots.add({ ...snapshot, id: "keep" });
    await removeGeometrySnapshot(snapshot.id);
    expect(await builderDatabase.geometrySnapshots.toArray()).toEqual([{ ...snapshot, id: "keep" }]);
    expect(await loadProject(project.id)).toEqual(project);
    expect(await builderDatabase.partPackages.count()).toBe(1);
    expect(await builderDatabase.libraryFiles.count()).toBe(1);
  });

  it("keeps retained projects renderable, re-resolvable offline and exportable after removing all external copies", async () => {
    const project = await seed();
    await removeGeometrySnapshot(snapshot.id);
    await removeInstalledPackage("fixture-package");
    const retained = (await loadProject(project.id))!;
    expect(retained).toEqual(project);
    const fetch = vi.fn().mockRejectedValue(new Error("Must not fetch"));
    vi.stubGlobal("fetch", fetch);
    await resolveGeometry(retained.imported!, { online: false });
    expect(retained.imported!.instances[0].part.status).toBe("resolved");
    expect(compilePart(retained.imported!, "storage-test.dat", "4")[0].positions.length).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
    const restored = importInternal(exportInternal(retained));
    expect([...restored.imported!.originalBytes]).toEqual([...project.imported!.originalBytes]);
    expect(restored.imported!.resources).toEqual(project.imported!.resources);
    expect(restored.imported!.legalDocuments).toEqual(expect.arrayContaining(legalDocuments));
    expect(await builderDatabase.partPackages.count()).toBe(0);
    expect(await builderDatabase.libraryParts.count()).toBe(0);
    expect(await builderDatabase.libraryFiles.count()).toBe(0);
  });

  it("rolls package deletion back on failure and leaves unrelated packages and snapshots alone", async () => {
    await seed();
    const before = await builderDatabase.libraryFiles.toArray();
    vi.spyOn(builderDatabase.partPackages, "delete").mockRejectedValueOnce(new Error("write failed"));
    await expect(removeInstalledPackage("fixture-package")).rejects.toThrow("write failed");
    expect(await builderDatabase.libraryFiles.toArray()).toEqual(before);
    expect(await builderDatabase.libraryParts.count()).toBe(1);
    const pkg = (await builderDatabase.partPackages.toArray())[0];
    await builderDatabase.partPackages.add({ ...pkg, id: "other" });
    await removeInstalledPackage("fixture-package");
    expect((await builderDatabase.partPackages.toArray()).map(p => p.id)).toEqual(["other"]);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(1);
  });

  it("protects both mounted and persisted active projects, deletes only the selected inactive project", async () => {
    vi.mocked(clearPdfResumeCache).mockClear();
    const retained = await seed();
    const active = createEmptyDocument("Active");
    await saveProject(active);
    await expect(removeStoredProject(retained.id, retained.id)).rejects.toThrow("geöffnet");
    await expect(removeStoredProject(active.id, retained.id)).rejects.toThrow("geöffnet");
    for (const { id } of [retained, active]) await saveProjectPreview(id, "data:image/webp;base64,AA");
    await removeStoredProject(retained.id, active.id);
    // A picture that was still being drawn must not come back after the deletion.
    await saveProjectPreview(retained.id, "data:image/webp;base64,BB");
    expect([...(await loadProjectPreviews([retained.id, active.id])).keys()]).toEqual([active.id]);
    expect(await listProjectPreviewIds()).toEqual([active.id]);
    await saveProjectPreview(active.id, null);
    expect((await loadProjectPreviews([active.id])).size).toBe(0);
    expect(clearPdfResumeCache).toHaveBeenCalledExactlyOnceWith(retained.id);
    expect(await loadProject(retained.id)).toBeNull();
    expect((await loadCurrentProject())!.id).toBe(active.id);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(1);
    expect(await builderDatabase.partPackages.count()).toBe(1);
  });

  it("removes only projects that were never named, built on or given a parts list", async () => {
    const open = createEmptyDocument("Open");
    const untouched = createEmptyDocument(), english = createEmptyDocument("New model");
    const kept = [
      createEmptyDocument("Castle"),
      { ...createEmptyDocument(), bricks: [{ id: "one", type: "brick-2x2" as const, color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 as const }] },
      { ...createEmptyDocument(), inventory: parseInventory("part_id,color_id,quantity\n3022,5,1", "parts.csv") },
      { ...createEmptyDocument(), metadata: { note: "mine" } },
    ];
    // Everything was deleted again, but undo could still bring it back.
    const emptied = createEmptyDocument();
    for (const project of [untouched, english, ...kept]) await saveProject(project);
    await saveProject(emptied, { past: [{ ...emptied, bricks: kept[1].bricks }], future: [] });
    await saveProject(open);
    const removed = [];
    for (const { id } of [untouched, english, ...kept, emptied]) if (await removeUntouchedProject(id, open.id)) removed.push(id);
    expect(removed).toEqual([untouched.id, english.id]);
    expect(await loadProject(untouched.id)).toBeNull();
    expect(await removeUntouchedProject("gone", open.id)).toBe(false);
  });

  it("keeps project deletion committed and allows retry when PDF cache cleanup fails", async () => {
    const project = createEmptyDocument("Inactive project");
    await builderDatabase.projects.add(project);
    vi.mocked(clearPdfResumeCache).mockRejectedValueOnce(new Error("filesystem unavailable"));

    await expect(removeStoredProject(project.id, "another-project"))
      .rejects.toMatchObject({ name: "ProjectDeletedCacheCleanupError", projectId: project.id });

    expect(await loadProject(project.id)).toBeNull();
    expect(await getStorageOverview()).toMatchObject({
      pendingPdfCacheCleanups: [{ projectId: project.id, projectName: "Inactive project" }],
    });
    builderDatabase.close();
    await builderDatabase.open();
    expect((await getStorageOverview()).pendingPdfCacheCleanups)
      .toEqual([{ projectId: project.id, projectName: "Inactive project" }]);

    vi.mocked(clearPdfResumeCache).mockRejectedValueOnce(new Error("filesystem still unavailable"));
    await expect(retryProjectPdfCacheCleanup(project.id)).rejects.toThrow("filesystem still unavailable");
    expect((await getStorageOverview()).pendingPdfCacheCleanups)
      .toEqual([{ projectId: project.id, projectName: "Inactive project" }]);

    await expect(retryProjectPdfCacheCleanup(project.id)).resolves.toBeUndefined();
    expect(clearPdfResumeCache).toHaveBeenCalledTimes(3);
    expect(clearPdfResumeCache).toHaveBeenLastCalledWith(project.id);
    expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual([]);
  });

  it("retries one deleted project's PDF cleanup without clearing another pending retry", async () => {
    const first = createEmptyDocument("First inactive project");
    const second = createEmptyDocument("Second inactive project");
    await builderDatabase.projects.bulkAdd([first, second]);
    vi.mocked(clearPdfResumeCache)
      .mockRejectedValueOnce(new Error("first cleanup failed"))
      .mockRejectedValueOnce(new Error("second cleanup failed"));

    await expect(removeStoredProject(first.id, "current-project")).rejects.toMatchObject({
      name: "ProjectDeletedCacheCleanupError", projectId: first.id,
    });
    await expect(removeStoredProject(second.id, "current-project")).rejects.toMatchObject({
      name: "ProjectDeletedCacheCleanupError", projectId: second.id,
    });

    expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual(expect.arrayContaining([
      { projectId: first.id, projectName: first.name },
      { projectId: second.id, projectName: second.name },
    ]));
    await expect(retryProjectPdfCacheCleanup(first.id)).resolves.toBeUndefined();
    expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual([
      { projectId: second.id, projectName: second.name },
    ]);
    expect(clearPdfResumeCache).toHaveBeenLastCalledWith(first.id);
  });

  it("clears all removable records in one operation but protects open projects and their embedded resources", async () => {
    vi.mocked(clearPdfResumeCache).mockClear();
    const current = await seed();
    const persistedActive = createEmptyDocument("Active in another tab");
    const oldProject = createEmptyDocument("Old project");
    const secondOldProject = createEmptyDocument("Another old project");
    await builderDatabase.projects.add(persistedActive);
    await builderDatabase.projects.add(oldProject);
    await builderDatabase.projects.add(secondOldProject);
    await builderDatabase.metadata.put({ key: "activeProjectId", value: persistedActive.id });
    await builderDatabase.metadata.put({ key: `project-summary:${oldProject.id}`, value: "stale summary" });
    await builderDatabase.metadata.put({ key: `project-summary:${secondOldProject.id}`, value: "stale summary" });
    await builderDatabase.catalogSnapshots.add({ id: "cached-catalog", bytes: new Uint8Array([1, 2, 3]) });

    for (const { id } of [current, oldProject]) await saveProjectPreview(id, "data:image/webp;base64,AA");

    const removed = await clearRemovableStorage(current.id);

    expect([...(await loadProjectPreviews([current.id, oldProject.id])).keys()]).toEqual([current.id]);
    expect(removed).toEqual({ projects: 2, packages: 1, snapshots: 1, catalogSnapshots: 1 });
    expect(clearPdfResumeCache).toHaveBeenCalledTimes(2);
    expect(clearPdfResumeCache).toHaveBeenCalledWith(oldProject.id);
    expect(clearPdfResumeCache).toHaveBeenCalledWith(secondOldProject.id);
    expect(clearPdfResumeCache).not.toHaveBeenCalledWith(current.id);
    expect(clearPdfResumeCache).not.toHaveBeenCalledWith(persistedActive.id);
    expect(await loadProject(current.id)).toEqual(current);
    expect(await loadProject(persistedActive.id)).toEqual(persistedActive);
    expect(await loadProject(oldProject.id)).toBeNull();
    expect(await loadProject(secondOldProject.id)).toBeNull();
    expect(await builderDatabase.metadata.get(`project-summary:${oldProject.id}`)).toBeUndefined();
    expect(await builderDatabase.metadata.get(`project-summary:${secondOldProject.id}`)).toBeUndefined();
    expect((await builderDatabase.metadata.get("activeProjectId"))?.value).toBe(persistedActive.id);
    expect(await builderDatabase.partPackages.count()).toBe(0);
    expect(await builderDatabase.libraryParts.count()).toBe(0);
    expect(await builderDatabase.libraryFiles.count()).toBe(0);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(0);
    expect(await builderDatabase.catalogSnapshots.count()).toBe(0);
    expect(current.imported?.resources[file.path]).toEqual(file);
  });

  it("keeps only failed bulk PDF cleanups retryable", async () => {
    const first = createEmptyDocument("First inactive project");
    const second = createEmptyDocument("Second inactive project");
    await builderDatabase.projects.bulkAdd([first, second]);
    let failedFirstAttempt = false;
    vi.mocked(clearPdfResumeCache).mockImplementation(async (id) => {
      if (id === first.id && !failedFirstAttempt) {
        failedFirstAttempt = true;
        throw new Error("filesystem unavailable");
      }
    });

    const removed = await clearRemovableStorage("current-project");

    expect(removed).toEqual({ projects: 2, packages: 0, snapshots: 0, catalogSnapshots: 0 });
    expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual([
      { projectId: first.id, projectName: first.name },
    ]);
    await expect(retryProjectPdfCacheCleanup(first.id)).resolves.toBeUndefined();
    expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual([]);
  });
});
