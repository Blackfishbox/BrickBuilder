// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useBuilder } from "./useBuilder";
import { createGroup, groupViews, setGroupLocked } from "./groups";
import { createEmptyDocument } from "./model";
import { prepareLibraryPart, type PreparedPart } from "./ldraw-editing";
import { parseLDraw } from "../formats/ldraw/parser";
import type { Affine, ImportedModel } from "../formats/types";
import { parseInventory } from "../inventory/import";
import { allocatedCounts, inventorySpreadCandidates } from "../inventory/accounting";
import * as projectStorage from "@/storage/database";
import { builderDatabase, loadCurrentProject, loadProject, saveProject } from "@/storage/database";
import { brickBounds } from "./brick-transform";
import { stackingBounds } from "../engine/stacking";
import { localPartBounds } from "../engine/stacking";
import { installCompiledPart, worldMatrix } from "../engine/ldraw-geometry";
import { activeConnections, activeNativeBrickConnections } from "../connections/engine";
import * as connectionEngine from "../connections/engine";
import { connectedPartComponent } from "../connections/connected-move";
import { affine } from "../connections/description";
import { installPackage, searchLocalParts } from "../parts/library";
import type { LibraryPart } from "../parts/types";
import { playSoundEffect, preloadSoundEffect } from "@/platform/sound-effects";
import { importedControlAngles } from "./imported-control-angles";
import { cameraAlignedNudge, cameraGroundBasis } from "../engine/camera-views";
import { Matrix4 } from "three";

vi.mock("../catalog/client", () => ({
  useCatalog: () => ({ status: "ready" }),
  ensureCatalog: async () => {},
  resolveStoredInventory: async (inventory: ReturnType<typeof parseInventory>) => ({
    inventory, resolutions: Object.fromEntries(inventory.rows.map(row => [row.id, {
      parts: [{ ldrawId: "3022", name: "Plate 2 x 2" }],
      colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }],
    }])),
  }),
}));
vi.mock("./ldraw-editing", async original => ({
  ...await original<typeof import("./ldraw-editing")>(), prepareLibraryPart: vi.fn(),
}));
vi.mock("../parts/library", () => ({
  installPackage: vi.fn(),
  searchLocalParts: vi.fn(),
}));
vi.mock("@/platform/sound-effects", () => ({
  playSoundEffect: vi.fn(),
  preloadSoundEffect: vi.fn(),
}));
const defaultLibraryPart: LibraryPart = {
  id: "ldraw-bricks:3001", packageId: "ldraw-bricks", ldrawId: "3001",
  name: "Brick 2 x 4", category: "Steine", keywords: [], file: "parts/3001.dat",
};
let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.mocked(installPackage).mockReset().mockResolvedValue(undefined);
  vi.mocked(searchLocalParts).mockReset().mockResolvedValue([defaultLibraryPart]);
  vi.mocked(prepareLibraryPart).mockReset().mockImplementation(async part => ({
    part, bottom: 0, model: {} as ImportedModel,
  }));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; await builderDatabase.delete(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks();
});

/** React shows new state only after `act`, so wait between short ones. */
async function untilReady(editor: () => ReturnType<typeof useBuilder> | undefined) {
  for (let i = 0; i < 400 && !editor()?.isReady; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(editor()?.isReady).toBe(true);
}

it("starts new projects in Build with the LDraw 3001 part selected by default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  vi.mocked(searchLocalParts).mockResolvedValueOnce([]).mockResolvedValueOnce([defaultLibraryPart]);
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(editor.selectedPart?.ldrawId).toBe("3001"));
  });
  expect(editor.hasSavedProjectsAtStartup).toBe(false);
  expect(editor.toolMode).toBe("build");
  expect(editor.placementPreview?.part).toEqual(defaultLibraryPart);
  expect(installPackage).toHaveBeenCalledWith("ldraw-bricks", expect.any(AbortSignal));
  expect(searchLocalParts).toHaveBeenCalledWith("3001");
});

it("does not restore the default build preview when its geometry resolves after switching projects", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  let resolveGeometry!: (prepared: PreparedPart) => void;
  const delayedGeometry = new Promise<PreparedPart>(resolve => { resolveGeometry = resolve; });
  let preparationSignal!: AbortSignal;
  vi.mocked(prepareLibraryPart).mockImplementationOnce((_part, signal) => {
    preparationSignal = signal!;
    return delayedGeometry;
  });

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(prepareLibraryPart).toHaveBeenCalledWith(defaultLibraryPart, expect.any(AbortSignal)));
  });

  const openedProject = createEmptyDocument("Opened project");
  openedProject.bricks.push({
    id: "opened-brick", type: "brick-2x4", color: "#FAC80A", x: 2, y: 0, z: 0, rotation: 0,
  });
  await act(async () => { await editor.importProject(openedProject); });
  const switchedDocument = editor.document;
  expect(editor.document.id).toBe(openedProject.id);
  expect(editor.placementPreview).toBeNull();
  expect(preparationSignal.aborted).toBe(true);

  const latePrepared: PreparedPart = {
    part: defaultLibraryPart,
    bottom: 0,
    model: {} as ImportedModel,
  };
  await act(async () => { resolveGeometry(latePrepared); });

  expect(editor.document).toBe(switchedDocument);
  expect(editor.document).toMatchObject({ id: openedProject.id, bricks: openedProject.bricks });
  expect(editor.selectedPart).toBeNull();
  expect(editor.placementPreview).toBeNull();
  expect(editor.selectedInventory).toBeNull();
  expect(editor.partLoading).toBe(false);
  expect(editor.toolMode).toBe("view");
  expect(await loadProject(openedProject.id)).toMatchObject({
    id: openedProject.id,
    bricks: openedProject.bricks,
  });
});

it("recognizes a previously saved project before the empty workspace autosaves", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  const saved = createEmptyDocument("Existing model");
  await saveProject(saved);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  expect(editor.hasSavedProjectsAtStartup).toBe(true);
  expect(editor.document.id).toBe(saved.id);
});

it("keeps both project contents and the active project stable when an earlier save is delayed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const earlier = createEmptyDocument("Earlier project");
  earlier.bricks.push({ id: "earlier-original", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  const opened = createEmptyDocument("Opened project");
  opened.bricks.push({ id: "opened-original", type: "brick-2x4", color: "#FAC80A", x: 2, y: 0, z: 0, rotation: 0 });
  await saveProject(earlier);
  await saveProject(opened);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  await act(async () => { await editor.openProject(earlier.id); });
  await act(async () => {
    editor.updateDocument(document => ({
      ...document,
      name: "Earlier project with edit",
      bricks: [...document.bricks, {
        id: "earlier-edit", type: "brick-1x2", color: "#008C46", x: 4, y: 0, z: 0, rotation: 0,
      }],
    }));
  });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  let hasDelayedSave = false;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (!hasDelayedSave && document.id === earlier.id && document.name === "Earlier project with edit") {
      hasDelayedSave = true;
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });

  let earlierSave!: Promise<void>;
  await act(async () => { earlierSave = editor.save(); });
  await delayedSaveStarted;

  let openingFinished = false;
  let openProject!: Promise<boolean>;
  await act(async () => {
    openProject = editor.openProject(opened.id).then(result => {
      openingFinished = true;
      return result;
    });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(openingFinished).toBe(false);
  releaseDelayedSave();
  await act(async () => {
    await expect(earlierSave).resolves.toBeUndefined();
    await expect(openProject).resolves.toBe(true);
  });

  expect(editor.document.id).toBe(opened.id);
  expect((await loadProject(earlier.id))?.bricks.map(brick => brick.id)).toEqual([
    "earlier-original", "earlier-edit",
  ]);
  expect((await loadProject(earlier.id))?.name).toBe("Earlier project with edit");
  expect((await loadProject(opened.id))?.bricks.map(brick => brick.id)).toEqual(["opened-original"]);
  expect((await loadCurrentProject())?.id).toBe(opened.id);
});

it("keeps the newest project choice when an older project read finishes late", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({ id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  const earlierChoice = createEmptyDocument("Earlier choice");
  earlierChoice.bricks.push({ id: "earlier-choice-brick", type: "brick-2x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0 });
  const latestChoice = createEmptyDocument("Latest choice");
  latestChoice.bricks.push({ id: "latest-choice-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0 });
  await saveProject(earlierChoice);
  await saveProject(latestChoice);
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  await act(async () => {
    editor.updateDocument(document => ({
      ...document,
      name: "Current project with edit",
      bricks: [...document.bricks, {
        id: "current-edit", type: "brick-1x2", color: "#B40000", x: 6, y: 0, z: 0, rotation: 0,
      }],
    }));
  });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  let delayedCurrentSave = false;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (!delayedCurrentSave && document.id === current.id && document.name === "Current project with edit") {
      delayedCurrentSave = true;
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });
  let releaseEarlierRead!: () => void;
  let markEarlierReadStarted!: () => void;
  const earlierRead = new Promise<void>(resolve => { releaseEarlierRead = resolve; });
  const earlierReadStarted = new Promise<void>(resolve => { markEarlierReadStarted = resolve; });
  const loadProjectImplementation = projectStorage.loadProject;
  vi.spyOn(projectStorage, "loadProject").mockImplementation(async id => {
    if (id === earlierChoice.id) {
      markEarlierReadStarted();
      await earlierRead;
    }
    return loadProjectImplementation(id);
  });

  let initialSave!: Promise<void>;
  await act(async () => { initialSave = editor.save(); });
  await delayedSaveStarted;

  let earlierOpen!: Promise<boolean>;
  await act(async () => {
    earlierOpen = editor.openProject(earlierChoice.id);
    await earlierReadStarted;
  });
  let latestOpen!: Promise<boolean>;
  await act(async () => {
    latestOpen = editor.openProject(latestChoice.id);
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  releaseDelayedSave();
  await act(async () => {
    await initialSave;
    await expect(latestOpen).resolves.toBe(true);
  });
  expect(editor.document.id).toBe(latestChoice.id);

  releaseEarlierRead();
  await act(async () => { await expect(earlierOpen).resolves.toBe(false); });

  expect(editor.document).toMatchObject({
    id: latestChoice.id,
    bricks: [expect.objectContaining({ id: "latest-choice-brick" })],
  });
  expect((await loadCurrentProject())?.id).toBe(latestChoice.id);
  await act(async () => { root!.unmount(); });
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root!.render(<Harness />);
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
  });
  expect(editor.document).toMatchObject({
    id: latestChoice.id,
    bricks: [expect.objectContaining({ id: "latest-choice-brick" })],
  });
});

it("keeps imports safe while an earlier project save is delayed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const previous = createEmptyDocument("Previous project");
  previous.bricks.push({ id: "previous-original", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  await saveProject(previous);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  await act(async () => { await editor.openProject(previous.id); });
  await act(async () => {
    editor.updateDocument(document => ({
      ...document,
      name: "Previous project with edit",
      bricks: [...document.bricks, {
        id: "previous-edit", type: "brick-1x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0,
      }],
    }));
  });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  let hasDelayedSave = false;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (!hasDelayedSave && document.id === previous.id && document.name === "Previous project with edit") {
      hasDelayedSave = true;
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });

  let earlierSave!: Promise<void>;
  await act(async () => { earlierSave = editor.save(); });
  await delayedSaveStarted;
  await new Promise(resolve => setTimeout(resolve, 20));

  const imported = createEmptyDocument("Imported project");
  expect(imported.updatedAt.localeCompare(editor.document.updatedAt)).toBeGreaterThan(0);
  imported.bricks.push({ id: "imported-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0 });
  let importingFinished = false;
  let importProject!: Promise<void>;
  await act(async () => {
    importProject = editor.importProject(imported).then(() => { importingFinished = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(importingFinished).toBe(false);

  await new Promise(resolve => setTimeout(resolve, 20));
  releaseDelayedSave();
  await act(async () => {
    await expect(earlierSave).resolves.toBeUndefined();
    await expect(importProject).resolves.toBeUndefined();
  });

  expect(editor.document.id).toBe(imported.id);
  expect((await loadProject(previous.id))?.name).toBe("Previous project with edit");
  expect((await loadProject(previous.id))?.bricks.map(brick => brick.id)).toEqual([
    "previous-original", "previous-edit",
  ]);
  expect((await loadProject(imported.id))?.bricks.map(brick => brick.id)).toEqual(["imported-brick"]);
  expect((await loadCurrentProject())?.id).toBe(imported.id);
  const persistedPrevious = (await loadProject(previous.id))!;
  const persistedImported = (await loadProject(imported.id))!;
  const summaries = await projectStorage.listProjectSummaries();
  expect(persistedPrevious.updatedAt.localeCompare(imported.updatedAt)).toBeGreaterThan(0);
  expect(summaries.map(project => project.id)).toEqual([previous.id, imported.id]);
  expect(summaries[0].updatedAt).toBe(persistedPrevious.updatedAt);
  expect(summaries[1].updatedAt).toBe(persistedImported.updatedAt);
  expect(summaries).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: previous.id, name: "Previous project with edit", brickCount: 2 }),
    expect.objectContaining({ id: imported.id, name: "Imported project", brickCount: 1 }),
  ]));
});

it("counts placed bricks and imported model instances in refreshed saved-project summaries", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ].join("\n");
  const imported: ImportedModel = {
    version: 1,
    format: "ldr",
    sourceName: "summary-count.ldr",
    sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  const mixedProject = createEmptyDocument("Mixed model");
  mixedProject.bricks.push({
    id: "placed-brick", type: "brick-2x4", color: "#FAC80A", x: 0, y: 0, z: 0, rotation: 0,
  }, {
    id: "placed-brick-to-delete", type: "brick-2x2", color: "#B40000", x: 2, y: 0, z: 0, rotation: 0,
  });
  mixedProject.imported = imported;
  expect(imported.instances).toHaveLength(2);

  await act(async () => { await editor.importProject(mixedProject); });
  await act(async () => { await editor.save(); });
  await act(async () => { await editor.refreshProjects(); });

  expect(editor.projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 4 }),
  ]));
  expect(await projectStorage.listProjectSummaries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 4 }),
  ]));

  await act(async () => {
    editor.deleteSelected(["placed-brick-to-delete", imported.instances[0].id]);
  });
  await act(async () => { await editor.save(); });
  await act(async () => { await editor.refreshProjects(); });

  expect(editor.document.bricks).toHaveLength(1);
  expect(editor.imported?.instances).toHaveLength(1);
  expect(editor.projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 2 }),
  ]));
  expect(await projectStorage.listProjectSummaries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 2 }),
  ]));

  const remainingPartIds = [
    ...editor.document.bricks.map(brick => brick.id),
    ...(editor.imported?.instances.map(instance => instance.id) ?? []),
  ];
  const autoSave = vi.spyOn(projectStorage, "saveProject");
  await act(async () => { editor.deleteSelected(remainingPartIds); });
  expect(editor.document.bricks).toHaveLength(0);
  expect(editor.imported?.instances).toHaveLength(0);
  let zeroCountAutoSave: Promise<void> | undefined;
  await act(async () => {
    await vi.waitFor(() => {
      const saveIndex = autoSave.mock.calls.findIndex(([document]) =>
        document.id === mixedProject.id && document.bricks.length === 0 &&
        document.imported?.instances.length === 0);
      expect(saveIndex).toBeGreaterThanOrEqual(0);
      const result = autoSave.mock.results[saveIndex];
      expect(result?.type).toBe("return");
      if (result?.type === "return") zeroCountAutoSave = result.value;
    });
    await zeroCountAutoSave;
  });
  await act(async () => { await editor.refreshProjects(); });

  expect(editor.document.bricks).toHaveLength(0);
  expect(editor.imported?.instances).toHaveLength(0);
  expect(editor.projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 0 }),
  ]));
  expect(await projectStorage.listProjectSummaries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 0 }),
  ]));
  const savedEmptyProject = await loadProject(mixedProject.id);
  expect(savedEmptyProject?.bricks).toHaveLength(0);
  expect(savedEmptyProject?.imported?.instances).toHaveLength(0);

  await act(async () => { editor.undo(); });
  await act(async () => { await editor.save(); });
  await act(async () => { await editor.refreshProjects(); });

  expect(editor.document.bricks).toHaveLength(1);
  expect(editor.imported?.instances).toHaveLength(1);
  expect(editor.projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 2 }),
  ]));
  expect(await projectStorage.listProjectSummaries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, name: mixedProject.name, brickCount: 2 }),
  ]));
  const restoredProject = await loadProject(mixedProject.id);
  expect(restoredProject?.bricks).toHaveLength(1);
  expect(restoredProject?.imported?.instances).toHaveLength(1);
});

it("repairs a mixed project's saved-list total when reopening its refreshed model", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ].join("\n");
  const imported: ImportedModel = {
    version: 1,
    format: "ldr",
    sourceName: "reopened-summary-count.ldr",
    sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  const mixedProject = createEmptyDocument("Reopened mixed model");
  mixedProject.bricks.push({
    id: "reopened-placed-brick", type: "brick-2x4", color: "#FAC80A", x: 0, y: 0, z: 0, rotation: 0,
  }, {
    id: "reopened-placed-brick-2", type: "brick-2x2", color: "#B40000", x: 2, y: 0, z: 0, rotation: 0,
  });
  mixedProject.imported = imported;
  await saveProject(mixedProject);
  const savedAt = (await loadProject(mixedProject.id))!.updatedAt; // Saving stamps the current time.
  await builderDatabase.metadata.put({
    key: `project-summary:${mixedProject.id}`,
    value: JSON.stringify({
      id: mixedProject.id, name: mixedProject.name, updatedAt: mixedProject.updatedAt, brickCount: 2,
    }),
  });

  await act(async () => { await editor.restoreLastProject(); });
  await act(async () => { await editor.refreshProjects(); });

  expect(editor.document.id).toBe(mixedProject.id);
  expect(editor.document.bricks).toHaveLength(2);
  expect(editor.imported?.instances).toHaveLength(2);
  expect(editor.projects).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, brickCount: 4 }),
  ]));
  expect((await loadProject(mixedProject.id))?.updatedAt).toBe(savedAt);
  expect(await projectStorage.listProjectSummaries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: mixedProject.id, brickCount: 4 }),
  ]));
});

it("keeps the previous project open when the imported-project transaction fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const previous = createEmptyDocument("Previous project");
  previous.bricks.push({
    id: "previous-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
  });
  await saveProject(previous);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const imported = createEmptyDocument("Imported project");
  imported.bricks.push({
    id: "imported-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0,
  });
  const storageFailure = new Error("Imported project transaction failed");
  const bulkPutSpy = vi.spyOn(builderDatabase.metadata, "bulkPut").mockRejectedValue(storageFailure);
  let importError: unknown;
  await act(async () => {
    try {
      await editor.importProject(imported);
    } catch (error) {
      importError = error;
    }
  });

  expect(importError).toBe(storageFailure);
  expect(bulkPutSpy).toHaveBeenCalled();
  bulkPutSpy.mockRestore();
  expect(editor.document).toMatchObject({
    id: previous.id,
    name: previous.name,
    bricks: previous.bricks,
  });
  expect(editor.toolMode).toBe("view");
  expect(await loadProject(previous.id)).toMatchObject({
    id: previous.id,
    name: previous.name,
    bricks: previous.bricks,
  });
  expect(await loadProject(imported.id)).toBeNull();
  expect((await loadCurrentProject())?.id).toBe(previous.id);
});

it("keeps the current project recoverable when saving an opened project fails once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({
    id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
  });
  const requested = createEmptyDocument("Requested project");
  requested.bricks.push({
    id: "requested-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0,
  });
  await saveProject(requested);
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  await act(async () => {
    editor.updateDocument(document => ({
      ...document,
      name: "Current project with latest edit",
      bricks: [...document.bricks, {
        id: "current-latest", type: "brick-1x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0,
      }],
    }));
  });

  const saveProjectImplementation = projectStorage.saveProject;
  const storageFailure = new Error("Requested project write failed");
  let failRequestedSave = true;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (failRequestedSave && document.id === requested.id) {
      failRequestedSave = false;
      throw storageFailure;
    }
    await saveProjectImplementation(document);
  });

  await act(async () => {
    await expect(editor.openProject(requested.id)).rejects.toBe(storageFailure);
  });

  const expectedCurrent = {
    id: current.id,
    name: "Current project with latest edit",
    bricks: expect.arrayContaining([
      expect.objectContaining({ id: "current-brick" }),
      expect.objectContaining({ id: "current-latest" }),
    ]),
  };
  expect(editor.document).toMatchObject(expectedCurrent);
  expect(editor.toolMode).toBe("view");
  expect(await loadProject(current.id)).toMatchObject(expectedCurrent);
  expect((await loadCurrentProject())?.id).toBe(current.id);
  expect((await loadProject(requested.id))?.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);

  await act(async () => { root!.unmount(); });
  root = createRoot(document.createElement("div"));
  editor = undefined!;
  await act(async () => { root!.render(<Harness />); });
  await untilReady(() => editor);
  expect(editor.document).toMatchObject(expectedCurrent);

  await act(async () => { await expect(editor.openProject(requested.id)).resolves.toBe(true); });
  expect(editor.document).toMatchObject({
    id: requested.id,
    name: requested.name,
    bricks: requested.bricks,
  });
  expect((await loadCurrentProject())?.id).toBe(requested.id);

  await act(async () => { root!.unmount(); });
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root!.render(<Harness />);
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
  });
  expect(editor.document).toMatchObject({
    id: requested.id,
    name: requested.name,
    bricks: requested.bricks,
  });
});

it("keeps the current project open and offers a retry when saving a blank project fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({
    id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
  });
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const saveProjectImplementation = projectStorage.saveProject;
  let failBlankSave = true;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (failBlankSave && document.id !== current.id) {
      failBlankSave = false;
      throw new Error("Storage write failed");
    }
    await saveProjectImplementation(document);
  });

  await act(async () => {
    await expect(editor.startNewProject()).rejects.toThrow("Storage write failed");
  });

  expect(editor.document).toMatchObject({
    id: current.id,
    name: current.name,
    bricks: current.bricks,
  });
  expect(editor.newProjectError).toBeTruthy();
  expect(await loadProject(current.id)).toMatchObject({ id: current.id, bricks: current.bricks });
  expect((await loadCurrentProject())?.id).toBe(current.id);
  expect((await projectStorage.listProjectSummaries()).some(project => project.id === current.id)).toBe(true);

  await act(async () => root!.unmount());
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  expect(editor.document).toMatchObject({ id: current.id, name: current.name, bricks: current.bricks });

  await act(async () => { await editor.startNewProject(); });
  expect(editor.document).toMatchObject({ bricks: [] });
  expect(editor.document.id).not.toBe(current.id);
  expect(editor.newProjectError).toBeNull();
  expect((await loadCurrentProject())?.id).toBe(editor.document.id);
});

it("retries the latest document after a regular save fails and keeps it open after another failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({
    id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
  });
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const saveProjectImplementation = projectStorage.saveProject;
  let failuresRemaining = 2;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (document.id === current.id && failuresRemaining > 0) {
      failuresRemaining -= 1;
      throw new Error("Storage write failed");
    }
    await saveProjectImplementation(document);
  });

  await act(async () => {
    editor.setProjectName("First edit");
    await expect(editor.save()).rejects.toThrow("Storage write failed");
  });
  expect(editor.saveError).toBe("Storage write failed");
  expect(editor.saveRetryAvailable).toBe(true);
  expect(editor.document.name).toBe("First edit");

  await act(async () => {
    editor.setProjectName("Latest edit");
    await expect(editor.save()).rejects.toThrow("Storage write failed");
  });
  expect(editor.document.name).toBe("Latest edit");
  expect(editor.saveError).toBe("Storage write failed");
  expect(editor.saveRetryAvailable).toBe(true);
  expect(await loadProject(current.id)).toMatchObject({ id: current.id, name: "Current project" });

  await act(async () => { await editor.save(); });
  expect(await loadProject(current.id)).toMatchObject({ id: current.id, name: "Latest edit" });
  expect(editor.document.name).toBe("Latest edit");
  expect(editor.saveError).toBeNull();
  expect(editor.saveRetryAvailable).toBe(false);
});

it("keeps the latest project safe while starting a new project during a delayed save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({ id: "current-original", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  await act(async () => { await editor.openProject(current.id); });
  await act(async () => {
    editor.updateDocument(document => ({
      ...document,
      name: "Current project with latest edit",
      bricks: [...document.bricks, {
        id: "current-latest", type: "brick-1x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0,
      }],
    }));
  });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  let hasDelayedSave = false;
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (!hasDelayedSave && document.id === current.id && document.name === "Current project with latest edit") {
      hasDelayedSave = true;
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });

  let earlierSave!: Promise<void>;
  await act(async () => { earlierSave = editor.save(); });
  await delayedSaveStarted;

  let startingFinished = false;
  let startNewProject!: Promise<void>;
  await act(async () => {
    startNewProject = editor.startNewProject().then(() => { startingFinished = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(editor.document.id).toBe(current.id);
  expect(startingFinished).toBe(false);

  releaseDelayedSave();
  await act(async () => {
    await expect(earlierSave).resolves.toBeUndefined();
    await expect(startNewProject).resolves.toBeUndefined();
  });

  const newProjectId = editor.document.id;
  expect(newProjectId).not.toBe(current.id);
  expect(editor.document).toMatchObject({ id: newProjectId, bricks: [] });
  expect((await loadProject(current.id))?.name).toBe("Current project with latest edit");
  expect((await loadProject(current.id))?.bricks.map(brick => brick.id)).toEqual([
    "current-original", "current-latest",
  ]);
  expect((await loadProject(newProjectId))?.bricks).toEqual([]);
  expect((await loadCurrentProject())?.id).toBe(newProjectId);
});

it.each(["open", "import"] as const)(
  "completes a queued %s after an earlier autosave fails",
  async action => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
    await builderDatabase.open();

    const earlier = createEmptyDocument("Earlier project");
    earlier.bricks.push({
      id: "earlier-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
    });
    const requested = createEmptyDocument(action === "open" ? "Opened project" : "Imported project");
    requested.bricks.push({
      id: "requested-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0,
    });
    if (action === "open") await saveProject(requested);
    await saveProject(earlier);

    let editor!: ReturnType<typeof useBuilder>;
    function Harness() { editor = useBuilder(); return null; }
    root = createRoot(document.createElement("div"));
    await act(async () => { root!.render(<Harness />); });
    await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
    await act(async () => {
      editor.updateDocument(document => ({
        ...document,
        name: "Earlier project with latest edit",
        bricks: [...document.bricks, {
          id: "latest-earlier-brick", type: "brick-1x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0,
        }],
      }));
    });

    let releaseAutosave!: () => void;
    let markAutosaveStarted!: () => void;
    const delayedAutosave = new Promise<void>(resolve => { releaseAutosave = resolve; });
    const autosaveStarted = new Promise<void>(resolve => { markAutosaveStarted = resolve; });
    const saveProjectImplementation = projectStorage.saveProject;
    let failedAutosave = false;
    vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
      if (!failedAutosave && document.id === earlier.id && document.name === "Earlier project with latest edit") {
        failedAutosave = true;
        markAutosaveStarted();
        await delayedAutosave;
        throw new Error("Earlier autosave failed");
      }
      await saveProjectImplementation(document);
    });

    await autosaveStarted;
    let startNewProject!: Promise<void>;
    let switchProject!: Promise<unknown>;
    let switchFinished = false;
    await act(async () => {
      startNewProject = editor.startNewProject();
      switchProject = (action === "open"
        ? editor.openProject(requested.id)
        : editor.importProject(requested)).then(result => {
        switchFinished = true;
        return result;
      });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(switchFinished).toBe(false);

    releaseAutosave();
    await act(async () => {
      await startNewProject;
      await expect(switchProject).resolves.toBe(action === "open" ? true : undefined);
    });

    expect(failedAutosave).toBe(true);
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadProject(earlier.id))).toMatchObject({
      id: earlier.id,
      name: "Earlier project with latest edit",
      bricks: expect.arrayContaining([
        expect.objectContaining({ id: "earlier-brick" }),
        expect.objectContaining({ id: "latest-earlier-brick" }),
      ]),
    });
    expect((await loadProject(requested.id))?.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    const projects = await projectStorage.listProjects();
    const intermediateNewProject = projects.find(project =>
      project.id !== earlier.id && project.id !== requested.id && project.name === "Neues Modell");
    expect(intermediateNewProject).toBeUndefined();
    expect((await loadCurrentProject())?.id).toBe(requested.id);

    await act(async () => { root!.unmount(); });
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(<Harness />);
      await vi.waitFor(() => expect(editor.isReady).toBe(true));
    });
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadProject(earlier.id))?.bricks.map(brick => brick.id)).toEqual([
      "earlier-brick", "latest-earlier-brick",
    ]);
  },
);

it.each(["open", "import"] as const)(
  "keeps the requested project active after %s waits behind a failed new-project save",
  async action => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
    await builderDatabase.open();

    const earlier = createEmptyDocument("Earlier project");
    earlier.bricks.push({
      id: "earlier-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
    });
    const requested = createEmptyDocument(action === "open" ? "Opened project" : "Imported project");
    requested.bricks.push({
      id: "requested-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0,
    });
    if (action === "open") await saveProject(requested);
    await saveProject(earlier);

    let editor!: ReturnType<typeof useBuilder>;
    function Harness() { editor = useBuilder(); return null; }
    root = createRoot(document.createElement("div"));
    await act(async () => { root!.render(<Harness />); });
    await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

    let releaseNewProjectSave!: () => void;
    let markNewProjectSaveStarted!: () => void;
    const newProjectSave = new Promise<void>(resolve => { releaseNewProjectSave = resolve; });
    const newProjectSaveStarted = new Promise<void>(resolve => { markNewProjectSaveStarted = resolve; });
    const saveProjectImplementation = projectStorage.saveProject;
    const newProjectSaveError = new Error("New project save failed");
    let heldNewProjectSave = false;
    vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
      if (!heldNewProjectSave && document.id !== earlier.id) {
        heldNewProjectSave = true;
        markNewProjectSaveStarted();
        await newProjectSave;
        throw newProjectSaveError;
      }
      await saveProjectImplementation(document);
    });

    let startingFinished = false;
    let startError: unknown;
    let startNewProject!: Promise<void>;
    await act(async () => {
      startNewProject = editor.startNewProject().then(
        () => { startingFinished = true; },
        error => { startError = error; },
      );
      await newProjectSaveStarted;
    });
    expect(startingFinished).toBe(false);

    let switchFinished = false;
    let switchProject!: Promise<unknown>;
    await act(async () => {
      switchProject = (action === "open"
        ? editor.openProject(requested.id)
        : editor.importProject(requested)).then(result => {
        switchFinished = true;
        return result;
      });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(switchFinished).toBe(false);

    releaseNewProjectSave();
    await act(async () => {
      await expect(startNewProject).resolves.toBeUndefined();
      await expect(switchProject).resolves.toBe(action === "open" ? true : undefined);
    });

    expect(startError).toBe(newProjectSaveError);
    expect(editor.newProjectError).toBeTruthy();
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadProject(earlier.id))?.bricks.map(brick => brick.id)).toEqual(["earlier-brick"]);
    expect((await loadProject(requested.id))?.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadCurrentProject())?.id).toBe(requested.id);

    await act(async () => { root!.unmount(); });
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(<Harness />);
      await vi.waitFor(() => expect(editor.isReady).toBe(true));
    });
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadProject(earlier.id))?.bricks.map(brick => brick.id)).toEqual(["earlier-brick"]);
  },
);

it.each(["open", "import"] as const)(
  "keeps the new project active when a queued %s write fails, then retries successfully",
  async action => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
    await builderDatabase.open();

    const current = createEmptyDocument("Current project");
    current.bricks.push({
      id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
    });
    const requested = createEmptyDocument(action === "open" ? "Opened project" : "Imported project");
    requested.bricks.push({
      id: "requested-brick", type: "brick-2x4", color: "#FAC80A", x: 4, y: 0, z: 0, rotation: 0,
    });
    if (action === "open") await saveProject(requested);
    await saveProject(current);

    let editor!: ReturnType<typeof useBuilder>;
    function Harness() { editor = useBuilder(); return null; }
    root = createRoot(document.createElement("div"));
    await act(async () => { root!.render(<Harness />); });
    await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

    let releaseNewProjectSave!: () => void;
    let markNewProjectSaveStarted!: () => void;
    const newProjectSave = new Promise<void>(resolve => { releaseNewProjectSave = resolve; });
    const newProjectSaveStarted = new Promise<void>(resolve => { markNewProjectSaveStarted = resolve; });
    const saveProjectImplementation = projectStorage.saveProject;
    const switchWriteError = new Error(`Requested ${action} write failed`);
    let heldNewProjectSave = false;
    let failRequestedWrite = true;
    vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
      if (!heldNewProjectSave && document.id !== current.id && document.name === "Neues Modell") {
        heldNewProjectSave = true;
        markNewProjectSaveStarted();
        await newProjectSave;
      }
      if (action === "open" && document.id === requested.id && failRequestedWrite) {
        failRequestedWrite = false;
        throw switchWriteError;
      }
      await saveProjectImplementation(document);
    });
    const createImportedProjectImplementation = projectStorage.createImportedProject;
    vi.spyOn(projectStorage, "createImportedProject").mockImplementation(async (previous, imported) => {
      if (action === "import" && failRequestedWrite) {
        failRequestedWrite = false;
        throw switchWriteError;
      }
      await createImportedProjectImplementation(previous, imported);
    });

    let startNewProject!: Promise<void>;
    await act(async () => {
      startNewProject = editor.startNewProject();
      await newProjectSaveStarted;
    });

    let switchError: unknown;
    let switchProject!: Promise<void>;
    await act(async () => {
      switchProject = (action === "open"
        ? editor.openProject(requested.id)
        : editor.importProject(requested)).then(
        () => undefined,
        error => { switchError = error; },
      );
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    releaseNewProjectSave();
    await act(async () => {
      await expect(startNewProject).resolves.toBeUndefined();
      await switchProject;
    });

    expect(switchError).toBe(switchWriteError);
    const newProjectId = editor.document.id;
    expect(newProjectId).not.toBe(current.id);
    expect(editor.document).toMatchObject({ id: newProjectId, bricks: [] });
    expect((await loadCurrentProject())?.id).toBe(newProjectId);
    expect(await loadProject(newProjectId)).toMatchObject({ id: newProjectId, bricks: [] });

    await act(async () => {
      editor.updateDocument(document => ({
        ...document,
        name: "Edited after queued switch failed",
        bricks: [...document.bricks, {
          id: "edited-after-failure", type: "brick-1x2", color: "#008C46", x: 2, y: 0, z: 0, rotation: 0,
        }],
      }));
      await editor.save();
    });
    expect(editor.document).toMatchObject({
      id: newProjectId,
      name: "Edited after queued switch failed",
      bricks: [expect.objectContaining({ id: "edited-after-failure" })],
    });
    expect(await loadProject(newProjectId)).toMatchObject({
      id: newProjectId,
      name: "Edited after queued switch failed",
      bricks: [expect.objectContaining({ id: "edited-after-failure" })],
    });
    expect((await loadCurrentProject())?.id).toBe(newProjectId);

    await act(async () => { root!.unmount(); });
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(<Harness />);
      await vi.waitFor(() => expect(editor.isReady).toBe(true));
    });
    expect(editor.document).toMatchObject({
      id: newProjectId,
      name: "Edited after queued switch failed",
      bricks: [expect.objectContaining({ id: "edited-after-failure" })],
    });
    expect((await loadCurrentProject())?.id).toBe(newProjectId);

    failRequestedWrite = false;
    await act(async () => {
      if (action === "open") await editor.openProject(requested.id);
      else await editor.importProject(requested);
    });
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
    expect((await loadCurrentProject())?.id).toBe(requested.id);

    await act(async () => { root!.unmount(); });
    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(<Harness />);
      await vi.waitFor(() => expect(editor.isReady).toBe(true));
    });
    expect(editor.document.id).toBe(requested.id);
    expect(editor.document.bricks.map(brick => brick.id)).toEqual(["requested-brick"]);
  },
);

it("keeps the newest blank project active after overlapping new-project actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({ id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  let hasDelayedSave = false;
  const blankProjectIds: string[] = [];
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (document.id !== current.id && !blankProjectIds.includes(document.id)) blankProjectIds.push(document.id);
    if (!hasDelayedSave && document.id === current.id) {
      hasDelayedSave = true;
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });

  let firstFinished = false;
  let secondFinished = false;
  let firstNewProject!: Promise<void>;
  await act(async () => {
    firstNewProject = editor.startNewProject().then(() => { firstFinished = true; });
    await delayedSaveStarted;
  });

  let secondNewProject!: Promise<void>;
  await act(async () => {
    secondNewProject = editor.startNewProject().then(() => { secondFinished = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(editor.document.id).toBe(current.id);
  expect(firstFinished).toBe(false);
  expect(secondFinished).toBe(false);

  releaseDelayedSave();
  await act(async () => {
    await expect(firstNewProject).resolves.toBeUndefined();
    await expect(secondNewProject).resolves.toBeUndefined();
  });

  expect(blankProjectIds).toHaveLength(2);
  const [firstBlankId, newestBlankId] = blankProjectIds;
  expect(firstBlankId).not.toBe(newestBlankId);
  expect(editor.document).toMatchObject({ id: newestBlankId, bricks: [] });
  expect((await loadProject(current.id))?.bricks.map(brick => brick.id)).toEqual(["current-brick"]);
  // The first one was left untouched and does not stay in the project list.
  expect(await loadProject(firstBlankId)).toBeNull();
  expect((await loadProject(newestBlankId))?.bricks).toEqual([]);
  expect((await loadCurrentProject())?.id).toBe(newestBlankId);

  await act(async () => root!.unmount());
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  expect(editor.document).toMatchObject({ id: newestBlankId, bricks: [] });
});

it("keeps the first blank project active when the next overlapping save fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();

  const current = createEmptyDocument("Current project");
  current.bricks.push({ id: "current-brick", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  await saveProject(current);

  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  let releaseDelayedSave!: () => void;
  let markDelayedSaveStarted!: () => void;
  const delayedSave = new Promise<void>(resolve => { releaseDelayedSave = resolve; });
  const delayedSaveStarted = new Promise<void>(resolve => { markDelayedSaveStarted = resolve; });
  const saveProjectImplementation = projectStorage.saveProject;
  const blankProjectIds: string[] = [];
  vi.spyOn(projectStorage, "saveProject").mockImplementation(async document => {
    if (!blankProjectIds.includes(document.id) && document.id !== current.id) {
      blankProjectIds.push(document.id);
      if (blankProjectIds.length === 2) throw new Error("Second blank save failed");
    }
    if (document.id === current.id && blankProjectIds.length === 0) {
      markDelayedSaveStarted();
      await delayedSave;
    }
    await saveProjectImplementation(document);
  });

  let firstNewProject!: Promise<void>;
  await act(async () => {
    firstNewProject = editor.startNewProject();
    await delayedSaveStarted;
  });

  let secondNewProject!: Promise<void>;
  await act(async () => {
    secondNewProject = editor.startNewProject();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(editor.document.id).toBe(current.id);

  releaseDelayedSave();
  await act(async () => {
    await expect(firstNewProject).resolves.toBeUndefined();
    await expect(secondNewProject).rejects.toThrow("Second blank save failed");
  });

  const [firstBlankId] = blankProjectIds;
  expect(blankProjectIds).toHaveLength(2);
  expect(editor.document).toMatchObject({ id: firstBlankId, bricks: [] });
  expect(editor.newProjectError).toBeTruthy();
  expect((await loadProject(current.id))?.bricks.map(brick => brick.id)).toEqual(["current-brick"]);
  expect((await loadProject(firstBlankId))?.bricks).toEqual([]);
  expect((await loadCurrentProject())?.id).toBe(firstBlankId);

  await act(async () => root!.unmount());
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  expect(editor.document).toMatchObject({ id: firstBlankId, bricks: [] });
  expect((await loadCurrentProject())?.id).toBe(firstBlankId);
});

it("does not play the loading sound before the canvas animation starts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  expect(preloadSoundEffect).toHaveBeenCalledWith("modelLoaded");
  expect(preloadSoundEffect).toHaveBeenCalledWith("brickPlacement");

  const project = createEmptyDocument("Loaded model");
  project.bricks.push({ id: "loaded-part", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 });
  await act(async () => editor.importProject(project));
  expect(playSoundEffect).not.toHaveBeenCalled();

  vi.mocked(playSoundEffect).mockClear();
  await act(async () => { await editor.openProject(project.id); });
  expect(playSoundEffect).not.toHaveBeenCalled();
});

it("creates own submodels in a built project and blocks edits while locked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  const project = createEmptyDocument("Own submodels");
  project.bricks.push({ id: "own", type: "brick-2x4", color: "#b40000", x: 0, y: 0, z: 0, rotation: 0 });
  await act(async () => editor.importProject(project));

  await act(async () => editor.updateDocument(current => createGroup(current, "Cabin", ["own"], "cabin")));
  await act(async () => editor.updateDocument(current => setGroupLocked(current, "cabin", true)));
  await act(async () => editor.deleteSelected(["own"]));
  await act(async () => editor.move("own", { x: 4, y: 0, z: 0 }));
  expect(editor.bricks).toEqual(project.bricks);
  expect(editor.partError).toBeTruthy();

  await act(async () => editor.updateDocument(current => setGroupLocked(current, "cabin", false)));
  await act(async () => editor.deleteSelected(["own"]));
  expect(editor.bricks).toEqual([]);
  await act(async () => editor.undo());
  expect(groupViews(editor.document)).toMatchObject([{ name: "Cabin", partIds: ["own"] }]);
});

it("duplicates selected local and imported parts in one undoable edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = "0 FILE synthetic.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
  const imported: ImportedModel = {
    version: 1, sourceName: "synthetic.ldr", originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  const local = { id: "local-source", type: "brick-2x2" as const, color: "#B40000",
    x: 0, y: 0, z: 0, rotation: 0 };
  const initial = { ...createEmptyDocument("Duplicate test"), bricks: [local], imported };
  await act(async () => editor.importProject(initial));
  const importedOriginal = editor.imported!.instances[0];
  let copiedIds: string[] = [];
  await act(async () => { copiedIds = editor.duplicateSelected([local.id, importedOriginal.id]); });

  expect(copiedIds).toHaveLength(2);
  expect(editor.bricks).toHaveLength(2);
  expect(editor.imported!.instances).toHaveLength(2);
  const copiedLocal = editor.bricks.find(brick => copiedIds.includes(brick.id))!;
  const copiedImported = editor.imported!.instances.find(instance => copiedIds.includes(instance.id))!;
  expect(copiedLocal.id).not.toBe(local.id);
  expect(copiedImported.id).not.toBe(importedOriginal.id);
  expect(editor.bricks[0]).toEqual(local);
  expect(editor.imported!.instances[0]).toEqual(importedOriginal);

  await act(async () => editor.undo());
  expect(editor.bricks).toEqual([local]);
  expect(editor.imported!.instances).toEqual([importedOriginal]);
  await act(async () => editor.redo());
  expect(editor.bricks).toHaveLength(2);
  expect(editor.imported!.instances).toHaveLength(2);
  expect(editor.bricks.find(brick => brick.id === copiedIds[0]) ?? editor.bricks.find(brick => brick.id === copiedIds[1]))
    .toEqual(copiedLocal);
  expect(editor.imported!.instances.find(instance => instance.id === copiedIds[0]) ??
    editor.imported!.instances.find(instance => instance.id === copiedIds[1])).toEqual(copiedImported);
});

it("splits and merges parts as one undoable change and respects locked groups", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  const box = (width: number) => "3 16 -W -4 -20 W -4 -20 W 24 20\n3 16 -W -4 -20 W 24 20 -W 24 20".replaceAll("W", String(width));
  vi.mocked(prepareLibraryPart).mockImplementation(async part => {
    const text = `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${part.ldrawId}.dat`, path = `parts/${part.ldrawId}.dat`;
    const model: ImportedModel = { version: 1, format: "ldr", sourceName: "part.ldr", originalBytes: [], sourceText: text,
      ...parseLDraw(text), legalDocuments: [], resources: { [path]: { path, author: "Synthetic fixture", license: "CC0-1.0",
        sourceUrl: "https://example.invalid", content: box(part.ldrawId === "3001" ? 40 : 20) } } };
    model.instances[0].part.status = "resolved";
    return { part, model, bottom: 0 };
  });
  const bricks = [0, 2].map(x => ({ id: `brick-${x}`, type: "brick-2x2" as const, color: "#B40000", x, y: 0, z: 0, rotation: 0 }));
  await act(async () => editor.importProject({ ...createEmptyDocument("Merge test"), bricks }));
  const ids = bricks.map(brick => brick.id), run = (...args: Parameters<typeof editor.changeSelectedParts>) =>
    act(async () => { result = await editor.changeSelectedParts(...args); });
  let result: string[] = [];

  const stopped = new AbortController();
  stopped.abort();
  await run(ids, { type: "merge" }, stopped.signal);
  expect(result).toEqual([]);
  expect(editor.bricks).toEqual(bricks);

  await run(ids, { type: "merge" }, new AbortController().signal);
  expect(result).toHaveLength(1);
  expect(editor.bricks).toEqual([]);
  expect(editor.imported!.instances.map(part => part.part.ldrawId)).toEqual(["3001"]);
  const merged = result;
  await run(merged, { type: "split", direction: "length" }, new AbortController().signal);
  expect(editor.imported!.instances.map(part => [part.part.ldrawId, part.matrix[3]])).toEqual([["3003", 0], ["3003", 40]]);

  // Both changes are separate steps.
  await act(async () => editor.undo());
  expect(editor.imported!.instances.map(part => part.id)).toEqual(merged);
  await act(async () => editor.undo());
  expect(editor.bricks).toEqual(bricks);
  await act(async () => editor.redo());

  // Parts that no longer exist are reported instead of changed.
  await run(ids, { type: "merge" }, new AbortController().signal);
  expect(result).toEqual([]);
  expect(editor.partError).toBeTruthy();

  const locked = { ...editor.document, id: crypto.randomUUID(), groups: [{ id: "locked", name: "Locked", parentId: null, partIds: merged, locked: true }] };
  await act(async () => editor.importProject(locked));
  await run(merged, { type: "split", direction: "length" }, new AbortController().signal);
  expect(result).toEqual([]);
  expect(editor.imported!.instances.map(part => part.id)).toEqual(merged);
});

it("commits inventory snapping once and preserves exact height through manual edits, undo and local save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(editor.selectedPart?.ldrawId).toBe("3001"));
  });
  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  function model(sourceText: string): ImportedModel {
    const imported: ImportedModel = { version: 1, format: "ldr", sourceName: "fixture.ldr", sourceText,
      originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText), resources, legalDocuments: [] };
    imported.instances.forEach(instance => { instance.part.status = "resolved"; });
    return imported;
  }
  const base = model("1 4 4.6 -24 3.4 1 0 0 0 1 0 0 0 1 3001.dat");
  await act(async () => { await editor.importProject({ ...createEmptyDocument(), imported: base }); });
  expect(editor.toolMode).toBe("view");
  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,1", "self-authored.csv");
  await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
  const prepared: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model: model("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat") };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  const beforePreview = editor.document;
  const canUndoBeforePreview = editor.canUndo;
  await act(async () => { await editor.selectInventoryPart({ listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4" }); });
  expect(editor.toolMode).toBe("build");
  expect(editor.placementPreview).toBe(prepared);
  expect(editor.document).toBe(beforePreview);
  expect(editor.canUndo).toBe(canUndoBeforePreview);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);
  await act(async () => editor.place({ x: 0.28, y: 1.4, z: 0.2 }));
  expect(playSoundEffect).toHaveBeenCalledWith("brickPlacement");
  const placed = editor.imported!.instances[1], id = placed.id;
  expect(editor.toolMode).toBe("select");
  expect(editor.selectedId).toBe(id);
  expect(editor.placementPreview).toBeNull();
  expect(placed.matrix[3]).toBeCloseTo(4.6);
  expect(placed.matrix[7]).toBeCloseTo(-32);
  expect(placed.matrix[11]).toBeCloseTo(3.4);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  await act(async () => editor.undo());
  expect(editor.imported!.instances).toHaveLength(1);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);
  await act(async () => editor.redo());
  expect(editor.imported!.instances[1]).toEqual(placed);
  await act(async () => editor.select(id));
  await act(async () => editor.changeHeight(-0.4));
  expect(editor.imported!.instances[1].matrix[7]).toBeCloseTo(-24);
  expect(editor.imported!.instances[1].matrix[3]).toBeCloseTo(4.6);
  await act(async () => editor.undo());
  await act(async () => editor.place({ x: 0.28, y: 1.4, z: 0.2 }));
  expect(editor.imported!.instances).toHaveLength(2);
  expect(editor.partError).toBeTruthy();
  await act(async () => { await editor.save(); });
  const stored = await loadProject(editor.document.id);
  expect(stored!.imported!.instances.find(instance => instance.id === id)).toEqual(placed);
  expect(editor.imported!.instances[0]).toMatchObject({
    id: base.instances[0].id, reference: base.instances[0].reference,
    matrix: base.instances[0].matrix, colorCode: base.instances[0].colorCode,
  });
  expect(editor.imported!.sourceText).toBe(base.sourceText);
  expect(editor.imported!.originalBytes).toEqual(base.originalBytes);
  for (let i = 0; i < 10; i++) await act(async () => editor.changeHeight(-0.4));
  expect(editor.imported!.instances.find(instance => instance.id === id)!.matrix[7]).toBeCloseTo(-8);
  const floorDocument = editor.document;
  await act(async () => editor.changeHeight(-0.4));
  expect(editor.document).toBe(floorDocument);
  const topViewNudge = cameraAlignedNudge(
    { x: 0.05, y: 0.05, z: -0.05 },
    cameraGroundBasis(0, 0.08),
  );
  await act(async () => editor.nudgeSelected(topViewNudge));
  const fine = editor.imported!.instances.find(instance => instance.id === id)!;
  // Top view from theta 0 has screen-right along negative X.
  expect(fine.matrix[3]).toBeCloseTo(3.6);
  expect(fine.matrix[7]).toBeCloseTo(-9);
  expect(fine.matrix[11]).toBeCloseTo(2.4);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  await act(async () => editor.undo());
  expect(editor.document).toBe(floorDocument);
  await act(async () => editor.redo());
  await act(async () => { await editor.save(); });
  expect((await loadProject(editor.document.id))!.imported!.instances.find(instance => instance.id === id)).toEqual(fine);
});

it("reuses the last placed LDraw part when returning to build mode", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(editor.selectedPart?.ldrawId).toBe("3001"));
  });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat";
  const model: ImportedModel = { version: 1, format: "ldr", sourceName: "placement.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText), resources, legalDocuments: [] };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  const prepared: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model };
  vi.mocked(prepareLibraryPart).mockClear();
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  await act(async () => editor.place({ x: 0, y: 0, z: 0 }));
  expect(editor.toolMode).toBe("select");
  expect(editor.selectedId).not.toBeNull();
  expect(editor.placementPreview).toBeNull();

  act(() => editor.setToolMode("build"));
  expect(editor.toolMode).toBe("build");
  expect(editor.selectedId).toBeNull();
  expect(editor.placementPreview).toBe(prepared);
  expect(editor.selectedPart).toBe(prepared.part);
  expect(prepareLibraryPart).toHaveBeenCalledTimes(1);
});

it("uses the public connection transform when placing a part in the editor", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(editor.selectedPart?.ldrawId).toBe("3001"));
  });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat";
  const model: ImportedModel = {
    version: 1, format: "ldr", sourceName: "placement.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText), resources, legalDocuments: [],
  };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  const prepared: PreparedPart = {
    bottom: -0.4,
    part: {
      id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2",
      category: "", keywords: [], file: "parts/3022.dat",
    },
    model,
  };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  const returnedMatrix: Affine = [1, 0, 0, 64, 0, 1, 0, -40, 0, 0, 1, 30];
  const constructionTransformSpy = vi.spyOn(connectionEngine, "constructionTransform")
    .mockReturnValue({ matrix: returnedMatrix, contacts: [], status: "no-data" });

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  await act(async () => editor.place({ x: 0.28, y: 1.4, z: 0.2 }));

  expect(constructionTransformSpy).toHaveBeenCalledExactlyOnceWith(
    expect.any(Object),
    expect.any(String),
    { x: 0.28, y: 1.8, z: 0.2 },
    undefined,
  );
  expect(editor.imported!.instances.at(-1)!.matrix).toEqual(returnedMatrix);
});

it("uses connection snapping for inventory placement and restores stock through undo and redo", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
  });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat";
  const model: ImportedModel = {
    version: 1, format: "ldr", sourceName: "inventory-placement.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText), resources, legalDocuments: [],
  };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  const prepared: PreparedPart = {
    bottom: -0.4,
    part: {
      id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2",
      category: "", keywords: [], file: "parts/3022.dat",
    },
    model,
  };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,2", "self-authored.csv");
  await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
  const choice = { listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4" };
  await act(async () => { await editor.selectInventoryPart(choice); });

  const returnedMatrix: Affine = [1, 0, 0, 64, 0, 1, 0, -40, 0, 0, 1, 30];
  const constructionTransformSpy = vi.spyOn(connectionEngine, "constructionTransform")
    .mockReturnValue({ matrix: returnedMatrix, contacts: [], status: "no-data" });
  await act(async () => editor.place(
    { x: 0.28, y: 1.4, z: 0.2 },
    undefined,
    { floorSnap: true },
  ));

  expect(constructionTransformSpy).toHaveBeenCalledExactlyOnceWith(
    expect.any(Object),
    expect.any(String),
    { x: 0.28, y: 1.8, z: 0.2 },
    true,
  );
  expect(editor.imported!.instances.at(-1)!.matrix).toEqual(returnedMatrix);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  expect(inventory.rows[0].quantity - (allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0)).toBe(1);

  await act(async () => editor.undo());
  expect(editor.imported?.instances ?? []).toHaveLength(0);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);
  expect(inventory.rows[0].quantity - (allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0)).toBe(2);

  await act(async () => editor.redo());
  expect(editor.imported?.instances).toHaveLength(1);
  expect(editor.imported!.instances[0].matrix).toEqual(returnedMatrix);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  expect(inventory.rows[0].quantity - (allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0)).toBe(1);

  await act(async () => { await editor.save(); });
  await act(async () => { await editor.openProject(editor.document.id); });
  const reopened = editor.document;
  expect(reopened.imported!.instances[0].allocation).toEqual({
    listId: inventory.id,
    rowId: inventory.rows[0].id,
  });
  expect(allocatedCounts(reopened).get(inventory.rows[0].id)).toBe(1);
  expect(inventorySpreadCandidates(reopened, {
    [inventory.rows[0].id]: {
      parts: [{ ldrawId: "3022", name: "Plate 2 x 2" }],
      colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }],
    },
  }, {})).toMatchObject([{ rowId: inventory.rows[0].id, quantity: 1 }]);
});

it("rejects placement when the selected inventory row runs out after preparation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat";
  const model: ImportedModel = {
    version: 1, format: "ldr", sourceName: "stale-inventory-placement.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText), resources, legalDocuments: [],
  };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  await act(async () => { await editor.importProject({ ...createEmptyDocument(), imported: model }); });

  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,1", "self-authored.csv");
  await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
  const choice = { listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4" };
  const prepared: PreparedPart = {
    bottom: -0.4,
    part: {
      id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2",
      category: "", keywords: [], file: "parts/3022.dat",
    },
    model,
  };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  await act(async () => { await editor.selectInventoryPart(choice); });
  expect(editor.placementPreview).toBe(prepared);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);

  // Another valid allocation consumes the last unit while the prepared selection remains active.
  await act(async () => editor.updateDocument(document => ({
    ...document,
    imported: {
      ...document.imported!,
      instances: document.imported!.instances.map(instance => ({
        ...instance,
        allocation: { listId: inventory.id, rowId: inventory.rows[0].id },
      })),
    },
  })));
  const exhaustedDocument = editor.document;
  expect(editor.selectedInventory?.rowId).toBe(inventory.rows[0].id);
  expect(allocatedCounts(exhaustedDocument).get(inventory.rows[0].id)).toBe(1);

  await act(async () => editor.place({ x: 2, y: 0, z: 0 }));

  expect(editor.document).toBe(exhaustedDocument);
  expect(editor.imported!.instances).toHaveLength(1);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  expect(editor.placementPreview).toBe(prepared);
  expect(editor.selectedInventory?.rowId).toBe(inventory.rows[0].id);
  expect(editor.partError).toMatch(/Bestand aufgebraucht/);

  // Returning the existing allocation restores the row without re-preparing the part.
  await act(async () => editor.updateDocument(document => ({
    ...document,
    imported: {
      ...document.imported!,
      instances: document.imported!.instances.map(instance => ({
        ...instance,
        allocation: undefined,
      })),
    },
  })));
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);
  expect(editor.placementPreview).toBe(prepared);
  expect(editor.selectedInventory?.rowId).toBe(inventory.rows[0].id);

  await act(async () => editor.place({ x: 2, y: 0, z: 0 }));

  expect(editor.imported!.instances).toHaveLength(2);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);
  expect(editor.partError).toBeNull();
});

it("stays in build after double-tap placement, respects stock, and selects the next row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat";
  const model: ImportedModel = { version: 1, format: "ldr", sourceName: "placement.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText), resources, legalDocuments: [] };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  const prepared: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,2\n3001,5,1", "self-authored.csv");
  await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
  const firstChoice = { listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4" };
  await act(async () => { await editor.selectInventoryPart(firstChoice); });

  await act(async () => editor.place({ x: 0, y: 0, z: 0 }, undefined, { stayInBuildMode: true }));
  expect(editor.toolMode).toBe("build");
  expect(editor.selectedId).toBeNull();
  expect(editor.placementPreview).toBe(prepared);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(1);

  await act(async () => editor.place({ x: 2, y: 0, z: 0 }));
  expect(editor.toolMode).toBe("select");
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(2);

  await act(async () => {
    editor.setToolMode("build");
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(editor.selectedInventory?.rowId).toBe(inventory.rows[1].id);
  expect(editor.toolMode).toBe("build");
  expect(editor.placementPreview).toBe(prepared);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id)).toBe(2);
  expect(allocatedCounts(editor.document).get(inventory.rows[1].id) ?? 0).toBe(0);
});

it("clears pending placement on mode and project changes without changing the document", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,1", "self-authored.csv");
  await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
  const prepared: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model: { version: 1, format: "ldr", sourceName: "placement.ldr", sourceText: "", originalBytes: [],
    steps: [], instances: [], resources: {}, legalDocuments: [] } };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);

  const beforePlacement = editor.document;
  const canUndoBeforePlacement = editor.canUndo;
  await act(async () => {
    await editor.selectInventoryPart({
      listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4",
    });
  });
  expect(editor.placementPreview).toBe(prepared);
  expect(editor.selectedInventory).not.toBeNull();
  expect(editor.document).toBe(beforePlacement);
  expect(editor.canUndo).toBe(canUndoBeforePlacement);

  act(() => editor.setToolMode("select"));
  expect(editor.placementPreview).toBeNull();
  expect(editor.selectedInventory).toBeNull();
  expect(editor.document).toBe(beforePlacement);
  expect(editor.canUndo).toBe(canUndoBeforePlacement);
  expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  expect(editor.placementPreview).toBe(prepared);
  const nextProject = createEmptyDocument();
  await act(async () => { await editor.importProject(nextProject); });
  expect(editor.document.id).toBe(nextProject.id);
  expect(editor.placementPreview).toBeNull();
  expect(editor.selectedInventory).toBeNull();
});

it("does not restore delayed catalog or inventory previews after cancellation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const inventory = parseInventory("part_id,color_id,quantity\n3022,5,1", "self-authored.csv");
  const choice = { listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "3022", colorCode: "4" };
  const part: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model: { version: 1, format: "ldr", sourceName: "placement.ldr", sourceText: "", originalBytes: [],
    steps: [], instances: [], resources: {}, legalDocuments: [] } };
  const scenarios = [
    { lookup: "catalog", change: "mode" },
    { lookup: "inventory", change: "mode" },
    { lookup: "catalog", change: "project" },
    { lookup: "inventory", change: "project" },
  ] as const;

  for (const { lookup, change } of scenarios) {
    await act(async () => editor.importProject(createEmptyDocument("Previous project")));
    await act(async () => editor.setToolMode("view"));
    if (lookup === "inventory") {
      await act(async () => editor.replacePartsInventory(inventory, editor.document.id));
    }
    const before = editor.document;
    const canUndoBefore = editor.canUndo;
    let resolveGeometry!: (prepared: PreparedPart) => void;
    const delayedGeometry = new Promise<PreparedPart>(resolve => { resolveGeometry = resolve; });
    vi.mocked(prepareLibraryPart).mockImplementationOnce(() => delayedGeometry);

    let pending!: Promise<boolean>;
    await act(async () => {
      pending = lookup === "catalog"
        ? editor.selectLibraryPart(part.part)
        : editor.selectInventoryPart(choice);
    });
    expect(editor.partLoading).toBe(true);

    let nextProject: ReturnType<typeof createEmptyDocument> | undefined;
    if (change === "mode") {
      act(() => editor.setToolMode("select"));
      expect(editor.document).toBe(before);
      expect(editor.canUndo).toBe(canUndoBefore);
    } else {
      nextProject = createEmptyDocument();
      await act(async () => editor.importProject(nextProject!));
      expect(editor.document.id).toBe(nextProject.id);
      expect(editor.canUndo).toBe(false);
    }
    expect(editor.placementPreview).toBeNull();
    expect(editor.selectedInventory).toBeNull();
    expect(editor.partLoading).toBe(false);

    let result: boolean | undefined;
    await act(async () => {
      resolveGeometry(part);
      result = await pending;
    });
    expect(result).toBe(false);
    expect(editor.placementPreview).toBeNull();
    expect(editor.selectedInventory).toBeNull();
    expect(editor.partLoading).toBe(false);
    if (change === "mode") {
      expect(editor.document).toBe(before);
      expect(editor.canUndo).toBe(canUndoBefore);
      expect(allocatedCounts(editor.document).get(inventory.rows[0].id) ?? 0).toBe(0);
    } else {
      expect(editor.document.id).toBe(nextProject!.id);
      expect(editor.canUndo).toBe(false);
      const savedPrevious = await loadProject(before.id);
      expect(savedPrevious?.inventory).toEqual(before.inventory);
      expect(allocatedCounts(savedPrevious!).get(inventory.rows[0].id) ?? 0).toBe(0);
    }
  }
});

it("keeps the newer catalog part selected when an older lookup resolves last", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const older: PreparedPart = {
    bottom: -0.4,
    part: { id: "older", packageId: "test", ldrawId: "3001", name: "Brick 2 x 4", category: "", keywords: [], file: "parts/3001.dat" },
    model: { version: 1, format: "ldr", sourceName: "older.ldr", sourceText: "", originalBytes: [],
      steps: [], instances: [], resources: {}, legalDocuments: [] },
  };
  const newer: PreparedPart = {
    bottom: -0.4,
    part: { id: "newer", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat" },
    model: { version: 1, format: "ldr", sourceName: "newer.ldr", sourceText: "", originalBytes: [],
      steps: [], instances: [], resources: {}, legalDocuments: [] },
  };
  let resolveOlder!: (prepared: PreparedPart) => void;
  let resolveNewer!: (prepared: PreparedPart) => void;
  vi.mocked(prepareLibraryPart)
    .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveNewer = resolve; }));

  let olderPending!: Promise<boolean>;
  let newerPending!: Promise<boolean>;
  await act(async () => { olderPending = editor.selectLibraryPart(older.part); });
  await act(async () => { newerPending = editor.selectLibraryPart(newer.part); });
  expect(editor.partLoading).toBe(true);

  let newerResult: boolean | undefined;
  await act(async () => {
    resolveNewer(newer);
    newerResult = await newerPending;
  });
  expect(newerResult).toBe(true);
  expect(editor.placementPreview).toBe(newer);

  let olderResult: boolean | undefined;
  await act(async () => {
    resolveOlder(older);
    olderResult = await olderPending;
  });
  expect(olderResult).toBe(false);
  expect(editor.placementPreview).toBe(newer);
  expect(editor.placementPreview?.part.id).toBe("newer");
  expect(editor.partLoading).toBe(false);
});

it("places a catalog 1x2 plate onto a 2x6 plate through the editor transaction", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  const support = readFileSync(resolve("src/features/connections/fixtures/3795.dat"), "utf8");
  resources["parts/3795.dat"] = {
    ...resources["parts/3020.dat"], path: "parts/3795.dat", content: support,
  };
  const createModel = (sourceText: string): ImportedModel => {
    const imported: ImportedModel = {
      version: 1, format: "ldr", sourceName: "placement.ldr", sourceText,
      originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText),
      resources, legalDocuments: [],
    };
    imported.instances.forEach(instance => { instance.part.status = "resolved"; });
    return imported;
  };
  const base = createModel("1 16 0 -8 0 1 0 0 0 1 0 0 0 1 3795.dat\n");
  const plateModel = createModel("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3023b.dat\n");
  const source = plateModel.instances[0];
  const prepared: PreparedPart = {
    part: { id: "catalog-3023b", packageId: "test", ldrawId: "3023b", name: "Plate 1 x 2",
      category: "Plates", keywords: [], file: "parts/3023b.dat" },
    model: plateModel,
    bottom: localPartBounds(plateModel, source.reference)
      .clone().applyMatrix4(worldMatrix(source.matrix)).min.y,
  };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);
  await act(async () => editor.importProject({ ...createEmptyDocument(), imported: base }));
  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  expect(editor.placementPreview).toBe(prepared);
  await act(async () => editor.place({ x: 0.03, y: 0.4, z: 0.52 }));
  const placed = editor.imported!.instances[1];
  expect(placed.matrix).toEqual([1, 0, 0, 0, 0, 1, 0, -16, 0, 0, 1, 10]);
  expect(editor.toolMode).toBe("select");
  expect(editor.selectedId).toBe(placed.id);
  expect(activeConnections(editor.imported!, placed.id)).toHaveLength(2);
  await act(async () => editor.undo());
  expect(editor.imported!.instances).toHaveLength(1);
  await act(async () => editor.redo());
  expect(activeConnections(editor.imported!, placed.id)).toHaveLength(2);
  await act(async () => editor.undo());
  // A latched preview is authoritative even if the raw finger left its center.
  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  await act(async () => editor.place({ x: 0.48, y: 0.6, z: 0.9 }, placed.matrix));
  expect(editor.imported!.instances[1].matrix).toEqual(placed.matrix);
  expect(activeConnections(editor.imported!, editor.imported!.instances[1].id)).toHaveLength(2);
});

it("clamps legacy saved bricks and allows fine steps without grid rounding", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  const legacyDocument = createEmptyDocument();
  legacyDocument.bricks = [{ id: "legacy", type: "brick-1x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 }];
  await act(async () => editor.importProject(legacyDocument));
  await act(async () => editor.select("legacy"));
  await act(async () => editor.setSelectedRotation(37.5));
  expect(editor.document.bricks[0].rotation).toBe(38);
  await act(async () => editor.undo());
  expect(editor.document.bricks[0].rotation).toBe(0);
  const before = editor.document;
  await act(async () => editor.changeHeight(-0.4));
  expect(editor.document).toBe(before);
  await act(async () => editor.nudgeSelected({ x: 0.05, y: 0.05, z: -0.05 }));
  expect(editor.document.bricks[0]).toMatchObject({ x: 0.05, y: 0.05, z: -0.05 });
  await act(async () => editor.changeHeight(-0.4));
  expect(editor.document.bricks[0].y).toBe(0);
});

it("plays placement sound only for a grounded or connected part", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => {
    await vi.waitFor(() => expect(editor.isReady).toBe(true));
    await vi.waitFor(() => expect(editor.selectedPart?.ldrawId).toBe("3001"));
  });

  const resources = Object.fromEntries(["bricks", "plates"].flatMap(group =>
    JSON.parse(readFileSync(resolve(`public/parts/ldraw-${group}-2026-10-31.json`), "utf8")).files,
  ).map(file => [file.path, file])) as ImportedModel["resources"];
  function model(sourceText: string): ImportedModel {
    const imported: ImportedModel = { version: 1, format: "ldr", sourceName: "sound-test.ldr", sourceText,
      originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText), resources, legalDocuments: [] };
    imported.instances.forEach(instance => { instance.part.status = "resolved"; });
    return imported;
  }
  const base = model("1 4 4.6 -24 3.4 1 0 0 0 1 0 0 0 1 3001.dat");
  await act(async () => { await editor.importProject({ ...createEmptyDocument(), imported: base }); });
  const prepared: PreparedPart = { bottom: -0.4, part: {
    id: "plate", packageId: "test", ldrawId: "3022", name: "Plate 2 x 2", category: "", keywords: [], file: "parts/3022.dat",
  }, model: model("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat") };
  vi.mocked(prepareLibraryPart).mockResolvedValue(prepared);

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  vi.mocked(playSoundEffect).mockClear();
  await act(async () => editor.place({ x: 20, y: 2, z: 20 }));
  const raisedPart = editor.imported!.instances.at(-1)!;
  expect(activeConnections(editor.imported!, raisedPart.id)).toHaveLength(0);
  expect(stackingBounds(editor.imported!).get(raisedPart.id)!.min.y).toBeGreaterThan(0.01);
  expect(playSoundEffect).not.toHaveBeenCalled();

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  vi.mocked(playSoundEffect).mockClear();
  await act(async () => editor.place({ x: 40, y: 0, z: 40 }));
  const groundedPart = editor.imported!.instances.at(-1)!;
  expect(stackingBounds(editor.imported!).get(groundedPart.id)!.min.y).toBeCloseTo(0);
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("brickPlacement");

  await act(async () => { await editor.selectLibraryPart(prepared.part); });
  vi.mocked(playSoundEffect).mockClear();
  await act(async () => editor.place({ x: 0.28, y: 1.4, z: 0.2 }));
  const connectedPart = editor.imported!.instances.at(-1)!;
  expect(activeConnections(editor.imported!, connectedPart.id).length).toBeGreaterThan(0);
  expect(stackingBounds(editor.imported!).get(connectedPart.id)!.min.y).toBeGreaterThan(0.01);
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("brickPlacement");
});

it("tilts selected local bricks, preserves undo and keeps the real bottom above ground", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });
  const sourceDocument = createEmptyDocument();
  sourceDocument.bricks = [{ id: "tilt-me", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 }];
  await act(async () => editor.importProject(sourceDocument));
  await act(async () => editor.select("tilt-me"));
  await act(async () => editor.setSelectedTilt("x", 35));
  await act(async () => editor.setSelectedTilt("z", -20));

  const tilted = editor.document.bricks[0];
  expect(tilted).toMatchObject({ tiltX: 35, tiltZ: -20 });
  expect(brickBounds(tilted).min.y).toBeCloseTo(0);
  await act(async () => editor.undo());
  expect(editor.document.bricks[0]).toMatchObject({ tiltX: 35 });
  expect(editor.document.bricks[0].tiltZ).toBeUndefined();
  await act(async () => editor.redo());
  await act(async () => editor.changeHeight(-0.4));
  expect(brickBounds(editor.document.bricks[0]).min.y).toBeCloseTo(0);
  await act(async () => editor.save());
  expect((await loadProject(editor.document.id))!.bricks[0]).toEqual(editor.document.bricks[0]);
});

it("sets every preset tilt angle on local and imported parts without changing source rotation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = "0 Tilt preset test\n1 4 0 0 0 0 0 -1 0 1 0 1 0 0 test.dat\n";
  const imported: ImportedModel = {
    version: 1, format: "ldr", sourceName: "tilt-presets.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText),
    resources: { "parts/test.dat": { path: "parts/test.dat", author: "Fixture", license: "CC0-1.0",
      sourceUrl: "https://example.invalid/test.dat", content: "0 Test geometry\n3 16 0 0 0 20 0 0 0 20 0\n" } },
    legalDocuments: [],
  };
  imported.instances.forEach(instance => { instance.part.status = "resolved"; });
  const importedId = imported.instances[0].id;
  const localId = "local-tilt-presets";
  const sourceDocument = createEmptyDocument();
  sourceDocument.bricks = [{ id: localId, type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 }];
  sourceDocument.imported = imported;
  await act(async () => editor.importProject(sourceDocument));

  const presets = [-135, -90, -45, 0, 45, 90, 135];
  await act(async () => editor.select(localId));
  for (const axis of ["x", "z"] as const) {
    for (const angle of presets) {
      await act(async () => editor.setSelectedTilt(axis, angle));
      expect(editor.bricks[0][axis === "x" ? "tiltX" : "tiltZ"] ?? 0).toBe(angle);
    }
  }
  await act(async () => editor.undo());
  expect(editor.bricks[0].tiltZ).toBe(90);
  await act(async () => editor.redo());
  expect(editor.bricks[0].tiltZ).toBe(135);

  await act(async () => editor.select(importedId));
  const originalInstance = editor.imported!.instances[0];
  const baseAngles = importedControlAngles(originalInstance);
  const originalRotation = baseAngles.rotationY;
  const originalBytes = [...editor.imported!.originalBytes];
  let expectedTiltX = baseAngles.tiltX;
  let expectedTiltZ = baseAngles.tiltZ;
  for (const axis of ["x", "z"] as const) {
    for (const angle of presets) {
      await act(async () => editor.setSelectedTilt(axis, angle));
      const instance = editor.imported!.instances[0];
      const actual = importedControlAngles(instance);
      if (axis === "x") expectedTiltX = angle;
      else expectedTiltZ = angle;
      expect(actual[axis === "x" ? "tiltX" : "tiltZ"]).toBeCloseTo(angle);
      expect(actual.rotationY).toBeCloseTo(originalRotation);
      expect(actual.tiltX).toBeCloseTo(expectedTiltX);
      expect(actual.tiltZ).toBeCloseTo(expectedTiltZ);
    }
  }
  await act(async () => editor.undo());
  expect(importedControlAngles(editor.imported!.instances[0]).tiltZ).toBe(90);
  await act(async () => editor.redo());
  expect(importedControlAngles(editor.imported!.instances[0]).tiltZ).toBe(135);
  expect(editor.imported!.sourceText).toBe(sourceText);
  expect(editor.imported!.originalBytes).toEqual(originalBytes);
});

it("rotates local and imported selections with undo, redo, floor clamping, and saved angles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = "0 Rotation test\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 test.dat\n";
  const imported: ImportedModel = {
    version: 1, format: "ldr", sourceName: "rotation.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText),
    resources: { "parts/test.dat": { path: "parts/test.dat", author: "Fixture", license: "CC0-1.0",
      sourceUrl: "https://example.invalid/test.dat", content: "0 Test geometry\n3 16 0 0 0 20 0 0 0 20 0\n" } },
    legalDocuments: [],
  };
  imported.instances.forEach(instance => { instance.part.status = "resolved"; });
  const importedId = imported.instances[0].id;
  const importedFloor = stackingBounds(imported).get(importedId)!.min.y;
  const sourceDocument = createEmptyDocument();
  sourceDocument.bricks = [{ id: "local-rotation", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 }];
  sourceDocument.imported = imported;
  await act(async () => editor.importProject(sourceDocument));

  await act(async () => editor.select("local-rotation"));
  await act(async () => editor.setSelectedRotation(37.5));
  await act(async () => editor.setSelectedTilt("x", 35));
  await act(async () => editor.setSelectedTilt("z", -20));
  expect(editor.bricks[0]).toMatchObject({ rotation: 38, tiltX: 35, tiltZ: -20 });
  expect(brickBounds(editor.bricks[0]).min.y).toBeGreaterThanOrEqual(-1e-9);
  await act(async () => editor.rotateSelected());
  expect(editor.bricks[0].rotation).toBe(128);
  await act(async () => editor.undo());
  expect(editor.bricks[0].rotation).toBe(38);
  await act(async () => editor.redo());
  expect(editor.bricks[0].rotation).toBe(128);

  await act(async () => editor.select(importedId));
  await act(async () => editor.setSelectedRotation(47.25));
  await act(async () => editor.setSelectedTilt("x", 20));
  const edited = editor.imported!.instances.find(instance => instance.id === importedId)!;
  expect(importedControlAngles(edited).rotationY).toBeCloseTo(47);
  expect(importedControlAngles(edited).tiltX).toBeCloseTo(20);
  expect(editor.imported!.sourceText).toBe(sourceText);
  expect(stackingBounds(editor.imported!).get(importedId)!.min.y).toBeGreaterThanOrEqual(importedFloor - 1e-9);
  const savedMatrix = [...edited.matrix];
  await act(async () => editor.undo());
  expect(importedControlAngles(editor.selectedInstance!).rotationY).toBeCloseTo(47);
  expect(importedControlAngles(editor.selectedInstance!).tiltX).toBeCloseTo(0);
  await act(async () => editor.redo());
  expect(editor.selectedInstance?.matrix).toEqual(savedMatrix);
  await act(async () => editor.save());
  expect((await loadProject(editor.document.id))!.imported!.instances.find(instance => instance.id === importedId))
    .toEqual(editor.selectedInstance);
});

it("updates repeated pin ownership and connected selection when the native receiver turns", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat",
  ].join("\n");
  const imported: ImportedModel = {
    version: 1,
    format: "ldr",
    sourceName: "rotating-pin-receiver.ldr",
    sourceText,
    originalBytes: [...new TextEncoder().encode(sourceText)],
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  const firstPose = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(10, 4, 0);
  const turnedPose = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 10);
  imported.instances.forEach((instance, index) => {
    instance.matrix = affine(index === 0 ? firstPose : turnedPose);
    instance.part.status = "missing";
  });
  const [firstPin, turnedPin] = imported.instances;
  const receiver = {
    id: "native-pin-receiver", type: "brick-1x2" as const, color: "#ffffff",
    x: 0, y: 0, z: 0, rotation: 0,
  };
  await act(async () => editor.importProject({
    ...createEmptyDocument("Rotating pin receiver"),
    imported,
    bricks: [receiver],
  }));

  expect(activeNativeBrickConnections(editor.imported!, firstPin.id, editor.bricks))
    .toEqual([receiver.id]);
  expect(activeNativeBrickConnections(editor.imported!, turnedPin.id, editor.bricks)).toEqual([]);
  expect(connectedPartComponent(editor.imported!, editor.bricks, [receiver.id]))
    .toEqual(new Set([receiver.id, firstPin.id]));

  await act(async () => editor.select(receiver.id));
  await act(async () => editor.rotateSelected());

  expect(editor.bricks[0].rotation).toBe(90);
  expect(activeNativeBrickConnections(editor.imported!, firstPin.id, editor.bricks)).toEqual([]);
  expect(activeNativeBrickConnections(editor.imported!, turnedPin.id, editor.bricks))
    .toEqual([receiver.id]);
  expect(connectedPartComponent(editor.imported!, editor.bricks, [receiver.id]))
    .toEqual(new Set([receiver.id, turnedPin.id]));
  expect(connectedPartComponent(editor.imported!, editor.bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
});

it("applies one Y rotation to a selected local and imported group", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = "0 Group rotation test\n1 4 400 0 0 1 0 0 0 1 0 0 0 1 test.dat\n";
  const imported: ImportedModel = {
    version: 1, format: "ldr", sourceName: "group.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText),
    resources: { "parts/test.dat": { path: "parts/test.dat", author: "Fixture", license: "CC0-1.0",
      sourceUrl: "https://example.invalid/test.dat", content: "0 Test geometry\n3 16 0 0 0 20 0 0 0 20 0\n" } },
    legalDocuments: [],
  };
  imported.instances.forEach(instance => { instance.part.status = "resolved"; });
  const first = { id: "group-a", type: "brick-2x2" as const, color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 };
  const second = { id: "group-b", type: "brick-1x2" as const, color: "#B40000", x: 10, y: 0, z: 0, rotation: 0 };
  const sourceDocument = { ...createEmptyDocument(), bricks: [first, second], imported };
  const importedId = imported.instances[0].id;
  await act(async () => editor.importProject(sourceDocument));
  await act(async () => editor.select(first.id));
  await act(async () => {
    editor.beginSelectedRotationEdit();
    editor.setSelectedRotation(45, [first.id, second.id, importedId]);
    editor.setSelectedRotation(90, [first.id, second.id, importedId]);
    expect(editor.canUndo).toBe(false);
    editor.endSelectedRotationEdit();
  });

  expect(editor.bricks.map(brick => [brick.x, brick.z, brick.rotation])).toEqual([
    [10, 10, 90], [10, 0, 90],
  ]);
  const changedInstance = editor.imported!.instances[0];
  expect(changedInstance.rotationY).toBe(90);
  expect(changedInstance.matrix[3] / 20).toBeCloseTo(10);
  expect(changedInstance.matrix[11] / 20).toBeCloseTo(-10);
  expect(editor.canUndo).toBe(true);
  await act(async () => editor.save());
  const saved = await loadProject(editor.document.id);
  expect(saved?.bricks).toEqual(editor.bricks);
  expect(saved?.imported?.instances[0]).toEqual(changedInstance);

  await act(async () => editor.undo());
  expect(editor.bricks).toEqual([first, second]);
  expect(editor.imported!.instances[0].matrix).toEqual(imported.instances[0].matrix);
  await act(async () => editor.redo());
  expect(editor.bricks.map(brick => brick.rotation)).toEqual([90, 90]);
  expect(editor.imported!.instances[0].rotationY).toBe(90);
});

it("records a dragged 3D axis rotation as one undoable group edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceDocument = {
    ...createEmptyDocument(),
    bricks: [
      { id: "gizmo-a", type: "brick-2x2" as const, color: "#B40000", x: 0, y: 1, z: 0, rotation: 0 },
      { id: "gizmo-b", type: "brick-1x2" as const, color: "#0055bb", x: 4, y: 1, z: 0, rotation: 0 },
    ],
  };
  await act(async () => editor.importProject(sourceDocument));
  await act(async () => editor.select("gizmo-a"));
  const pivot: [number, number, number] = [2, 1.4, 0];
  await act(async () => {
    editor.beginSelectedRotationEdit();
    editor.rotateSelectedAroundAxis("x", 12, pivot, ["gizmo-a", "gizmo-b"]);
    editor.rotateSelectedAroundAxis("x", 34, pivot, ["gizmo-a", "gizmo-b"]);
    expect(editor.canUndo).toBe(false);
    editor.endSelectedRotationEdit();
  });
  const rotated = editor.bricks;
  expect(rotated[0].tiltX).toBeCloseTo(34);
  expect(rotated[1].tiltX).toBeCloseTo(34);
  expect(editor.canUndo).toBe(true);

  await act(async () => editor.undo());
  expect(editor.bricks).toEqual(sourceDocument.bricks);
  await act(async () => editor.redo());
  expect(editor.bricks).toEqual(rotated);
});

it("keeps pin ownership correct when a connected group drag starts a new history branch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Harness />));
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 2780.dat",
  ].join("\n");
  const parsed = parseLDraw(sourceText);
  const pinTransform = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
  const imported: ImportedModel = {
    version: 1,
    format: "ldr",
    sourceName: "repeated-pin-drag.ldr",
    sourceText,
    originalBytes: [...new TextEncoder().encode(sourceText)],
    ...parsed,
    resources: {},
    legalDocuments: [],
  };
  imported.instances.forEach((instance, index) => {
    const matrix = pinTransform.clone();
    matrix.elements[12] += index * 400;
    instance.matrix = affine(matrix);
    instance.part.status = "missing";
  });
  const [firstPin, secondPin] = imported.instances;
  const receiver: Brick = {
    id: "native-pin-receiver", type: "brick-1x2", color: "#ffffff",
    x: 0, y: 0, z: 0, rotation: 0,
  };
  await act(async () => editor.importProject({
    ...createEmptyDocument("Pin drag history branch"),
    imported,
    bricks: [receiver],
  }));

  // BuilderCanvas commits the connected selection through this callback on pointer-up.
  const connectedGroup = [receiver.id, firstPin.id];
  await act(async () => editor.moveGroup(connectedGroup, { x: 5, y: 0, z: 0 }));
  expect(editor.bricks[0].x).toBe(5);
  expect(editor.imported!.instances[0].matrix[3]).toBe(100);
  expect(activeNativeBrickConnections(editor.imported!, firstPin.id, editor.bricks))
    .toEqual([receiver.id]);
  expect(activeNativeBrickConnections(editor.imported!, secondPin.id, editor.bricks)).toEqual([]);
  expect(connectedPartComponent(editor.imported!, editor.bricks, [firstPin.id]))
    .toEqual(new Set([firstPin.id, receiver.id]));
  expect(connectedPartComponent(editor.imported!, editor.bricks, [secondPin.id]))
    .toEqual(new Set([secondPin.id]));
  expect(editor.canUndo).toBe(true);

  await act(async () => editor.undo());
  expect(editor.bricks[0].x).toBe(0);
  expect(editor.imported!.instances[0].matrix[3]).toBe(0);
  expect(editor.canRedo).toBe(true);

  await act(async () => editor.moveGroup(connectedGroup, { x: 15, y: 0, z: 0 }));
  expect(editor.bricks[0].x).toBe(15);
  expect(editor.imported!.instances[0].matrix[3]).toBe(300);
  expect(editor.canRedo).toBe(false);
  const currentOwners = [firstPin, secondPin].filter(pin =>
    activeNativeBrickConnections(editor.imported!, pin.id, editor.bricks).includes(receiver.id));
  expect(currentOwners).toHaveLength(1);
  const [currentOwner] = currentOwners;
  const inactivePin = currentOwner.id === firstPin.id ? secondPin : firstPin;
  expect(activeNativeBrickConnections(editor.imported!, currentOwner.id, editor.bricks))
    .toEqual([receiver.id]);
  expect(activeNativeBrickConnections(editor.imported!, inactivePin.id, editor.bricks)).toEqual([]);
  expect(connectedPartComponent(editor.imported!, editor.bricks, [currentOwner.id]))
    .toEqual(new Set([currentOwner.id, receiver.id]));
  expect(connectedPartComponent(editor.imported!, editor.bricks, [firstPin.id]))
    .toEqual(currentOwner.id === firstPin.id
      ? new Set([firstPin.id, receiver.id])
      : new Set([firstPin.id]));
  expect(connectedPartComponent(editor.imported!, editor.bricks, [secondPin.id]))
    .toEqual(currentOwner.id === secondPin.id
      ? new Set([secondPin.id, receiver.id])
      : new Set([secondPin.id]));
  expect(connectedPartComponent(editor.imported!, editor.bricks, [receiver.id]))
    .toEqual(new Set([receiver.id, currentOwner.id]));
});

it("moves a mixed selected group together as one saveable undo step", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await act(async () => { await vi.waitFor(() => expect(editor.isReady).toBe(true)); });

  const sourceText = "0 Group move test\n1 4 400 0 0 0 0 1 0 1 0 -1 0 0 1 test.dat\n";
  const imported: ImportedModel = {
    version: 1, format: "ldr", sourceName: "group-move.ldr", sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)), ...parseLDraw(sourceText),
    resources: { "parts/test.dat": { path: "parts/test.dat", author: "Fixture", license: "CC0-1.0",
      sourceUrl: "https://example.invalid/test.dat", content: "0 Test geometry\n3 16 0 0 0 20 0 0 0 20 0\n" } },
    legalDocuments: [],
  };
  imported.instances.forEach(instance => { instance.part.status = "resolved"; });
  const first = { id: "move-a", type: "brick-2x2" as const, color: "#B40000", x: 0, y: 0, z: 0, rotation: 37 };
  const second = { id: "move-b", type: "brick-1x2" as const, color: "#B40000", x: 10, y: 0, z: 0, rotation: 90 };
  const importedId = imported.instances[0].id;
  const before = { ...createEmptyDocument(), bricks: [first, second], imported };
  await act(async () => { await editor.importProject(before); });

  const originalMatrix = [...editor.imported!.instances[0].matrix];
  vi.mocked(playSoundEffect).mockClear();
  await act(async () => editor.moveGroup([first.id, second.id, importedId], { x: 2.5, y: 0.4, z: -1.5 }));
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("brickPlacement");
  expect(editor.bricks.map(brick => [brick.x, brick.y, brick.z, brick.rotation])).toEqual([
    [2.5, 0.4, -1.5, 37], [12.5, 0.4, -1.5, 90],
  ]);
  const moved = editor.imported!.instances[0];
  expect(moved.matrix[3] - originalMatrix[3]).toBe(50);
  expect(moved.matrix[7] - originalMatrix[7]).toBe(-8);
  expect(moved.matrix[11] - originalMatrix[11]).toBe(-30);
  for (const index of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
    expect(moved.matrix[index]).toBe(originalMatrix[index]);
  }
  expect(editor.canUndo).toBe(true);
  await act(async () => { await editor.save(); });
  expect((await loadProject(editor.document.id))?.bricks).toEqual(editor.bricks);
  expect((await loadProject(editor.document.id))?.imported?.instances[0]).toEqual(moved);

  await act(async () => editor.undo());
  expect(editor.bricks).toEqual([first, second]);
  expect(editor.imported!.instances[0].matrix).toEqual(originalMatrix);
  await act(async () => editor.redo());
  expect(editor.bricks.map(brick => [brick.x, brick.y, brick.z])).toEqual([
    [2.5, 0.4, -1.5], [12.5, 0.4, -1.5],
  ]);
  expect(editor.imported!.instances[0]).toEqual(moved);

  const ids = [first.id, second.id, importedId];
  await act(async () => editor.select(first.id));
  await act(async () => editor.changeHeight(0.4, ids));
  expect(editor.bricks.map(brick => brick.y)).toEqual([0.8, 0.8]);
  expect(editor.imported!.instances[0].matrix[7]).toBeCloseTo(moved.matrix[7] - 8);
  await act(async () => editor.undo());
  expect(editor.imported!.instances[0]).toEqual(moved);

  const angledRightNudge = cameraAlignedNudge(
    { x: 0.05, y: 0, z: 0 },
    cameraGroundBasis(Math.PI / 4, Math.PI / 3),
  );
  await act(async () => editor.nudgeSelected(angledRightNudge, [first.id, second.id, importedId]));
  expect(editor.bricks[0].x).toBeCloseTo(2.5 + angledRightNudge.x);
  expect(editor.bricks[0].z).toBeCloseTo(-1.5 + angledRightNudge.z);
  expect(editor.bricks[1].x).toBeCloseTo(12.5 + angledRightNudge.x);
  expect(editor.bricks[1].z).toBeCloseTo(-1.5 + angledRightNudge.z);
  expect(editor.imported!.instances[0].matrix[3] - moved.matrix[3]).toBeCloseTo(angledRightNudge.x * 20);
  expect(editor.imported!.instances[0].matrix[11] - moved.matrix[11]).toBeCloseTo(angledRightNudge.z * 20);
  await act(async () => editor.undo());
  expect(editor.bricks.map(brick => [brick.x, brick.z])).toEqual([[2.5, -1.5], [12.5, -1.5]]);
  expect(editor.imported!.instances[0]).toEqual(moved);

  await act(async () => editor.setSelectedTilt("x", 25, ids));
  expect(editor.bricks.map(brick => brick.tiltX)).toEqual([25, 25]);
  expect(editor.imported!.instances[0].tiltX).toBe(25);
  await act(async () => editor.undo());
  expect(editor.bricks.map(brick => brick.tiltX ?? 0)).toEqual([0, 0]);
  expect(editor.imported!.instances[0]).toEqual(moved);

  await act(async () => editor.deleteSelected(ids));
  expect(editor.bricks).toHaveLength(0);
  expect(editor.imported!.instances).toHaveLength(0);
  await act(async () => editor.undo());
  expect(editor.bricks).toHaveLength(2);
  expect(editor.imported!.instances[0]).toEqual(moved);
});

it("determines the ground from the parts the 3D view has already compiled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  const sourceText = "0 FILE ground.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 ground.dat\n";
  const imported: ImportedModel = {
    version: 1, sourceName: "ground.ldr", sourceText, originalBytes: new TextEncoder().encode(sourceText),
    ...parseLDraw(sourceText), legalDocuments: [],
    resources: { "parts/ground.dat": {
      path: "parts/ground.dat", sourceUrl: "https://library.ldraw.org/library/official/parts/ground.dat",
      author: "Fixture", license: "CC-BY-4.0", content: "3 16 0 0 0 20 0 0 0 0 20\n",
    } },
  };
  imported.instances.forEach(instance => { instance.part.status = "resolved"; });
  await saveProject({ ...createEmptyDocument(), imported });
  let editor!: ReturnType<typeof useBuilder>;
  function Harness() { editor = useBuilder(); return null; }
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(<Harness />); });
  await untilReady(() => editor);
  const model = editor.imported!;
  // Reaches 40 LDU below the origin, unlike the source: compiling again would show.
  installCompiledPart(model, "ground.dat", [{
    colorCode: "16", positions: new Float32Array([0, 40, 0, 20, 40, 0, 0, 0, 20]),
    normals: new Float32Array(9), edges: new Float32Array(),
  }]);
  expect(editor.getConstructionGround(model)).toBe(-2);
});
