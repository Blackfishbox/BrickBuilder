import { useCallback, useEffect, useRef, useState } from "react";
import { snapFloorCoordinate } from "../engine/floor-snapping";

import {
  BRICK_DEFINITIONS,
  BRICK_HEIGHT,
  createEmptyDocument,
  clampRotationAngle,
  normalizeDocument,
  rotateQuarterTurn,
  snapPosition,
  type Brick,
  type BrickType,
  type BuilderDocument,
  type Position3,
  type ToolMode,
} from "./model";
import { brickBounds, clampBrickToGround, normalizeTiltAngle } from "./brick-transform";
import { keepsLockedParts, lockedPartIds } from "./groups";
import { commit, createHistory, redo, undo, type HistoryState } from "./history";
import type { LibraryPart } from "../parts/types";
import { installPackage, searchLocalParts } from "../parts/library";
import { ensureCatalog, resolveStoredInventory, useCatalog } from "../catalog/client";
import { refreshedCatalogModel } from "../catalog/refresh-model";
import { resolveColor } from "../formats/colors";
import { selectionColorEvidence } from "../catalog/color-evidence";
import { getColorEvidenceState } from "../catalog/color-evidence-state";
import { updateInstructions } from "../instructions/model";
import { instructionPlanSchema, type InstructionPlan } from "../instructions/types";
import { playSoundEffect, preloadSoundEffect } from "@/platform/sound-effects";
import { createFlexPart, editImported, moveImported, placePreparedPart, placePreparedPartBatch, placeInventoryPart, placeInventoryBatch, prepareLibraryPart, recolorImported, rotateImported, rotateSelection, rotateSelectionAroundAxis, setImportedControlAngle, setImportedRotation, setSelectionTilt, tiltImported, updateFlexPart, type PreparedPart } from "./ldraw-editing";
import { FLEX_PRESETS } from "../flex/presets";
import type { FlexProfileId, FlexSpec } from "../flex/types";
import { inheritStackingBounds, localPartBounds, stackingBounds } from "../engine/stacking";
import { worldMatrix } from "../engine/ldraw-geometry";
import { activeConnections, constructionTransform } from "../connections/engine";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import { groundedTransform, modelGround } from "./positioning";
import type { Inventory, InventoryChoice } from "../inventory/types";
import {
  allocatedCounts, inventorySpreadCandidates, MAX_INVENTORY_SPREAD_UNITS,
  replaceInventory, requireAvailable, type InventorySpreadRequest, type InventorySpreadResult,
} from "../inventory/accounting";
import {
  listProjectSummaries,
  type ProjectSummary,
  loadCurrentProject,
  loadProject,
  requestPersistentStorage,
  saveProject,
  createImportedProject,
} from "@/storage/database";
import { useI18n } from "@/i18n/I18nProvider";
import { duplicateSelectionDocument, findFreeFloorOffset } from "./duplicate-selection";

export interface ModelAnalysis {
  count: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  overlapCount: number;
}

export function recolorSelectionDocument(
  document: BuilderDocument, selectedIds: readonly string[], color: string, code?: string,
): BuilderDocument {
  const ids = new Set(selectedIds);
  const recoloredImported = document.imported?.instances.reduce((next, instance) =>
    ids.has(instance.id) ? recolorImported(next, instance.id, color, code) : next, document) ?? document;
  return {
    ...recoloredImported,
    updatedAt: new Date().toISOString(),
    bricks: recoloredImported.bricks.map(brick => ids.has(brick.id) ? { ...brick, color } : brick),
  };
}

export function deleteSelectionDocument(
  document: BuilderDocument,
  selectedIds: readonly string[],
): BuilderDocument {
  const ids = new Set(selectedIds);
  if (!ids.size) return document;
  const bricks = document.bricks.filter(brick => !ids.has(brick.id));
  const importedInstances = document.imported?.instances.filter(instance => !ids.has(instance.id));
  const importedChanged = importedInstances !== undefined &&
    importedInstances.length !== document.imported!.instances.length;
  if (bricks.length === document.bricks.length && !importedChanged) return document;

  return {
    ...document,
    updatedAt: new Date().toISOString(),
    bricks,
    ...(document.imported && importedChanged
      ? { imported: { ...document.imported, edited: true, instances: importedInstances! } }
      : {}),
  };
}

interface AnalysisResponse extends ModelAnalysis {
  requestId: number;
}

interface LastPlacedPart {
  prepared: PreparedPart;
  inventory?: InventoryChoice;
  color: string;
  colorCode?: string;
  projectId: string;
}

function shouldPlayPlacementSound(model: ImportedModel, id: string, ground: number): boolean {
  if (activeConnections(model, id).length > 0) return true;
  const bounds = stackingBounds(model).get(id);
  return !!bounds && bounds.min.y <= ground + 0.01;
}

export function useBuilder() {
  const { t } = useI18n();
  const catalog = useCatalog();
  const [history, setHistory] = useState<HistoryState>(() =>
    createHistory(createEmptyDocument()),
  );
  const groundRef = useRef<{ initial?: ImportedModel; floor?: number }>({});
  useEffect(() => {
    groundRef.current = { initial: history.document.imported };
  }, [history.document.id, history.document.imported?.originalBytes]);
  const constructionGround = useCallback((model: ImportedModel) => {
    const state = groundRef.current;
    // Evaluate lazily, but retain the initial scene floor through edits and undo.
    state.floor ??= modelGround(state.initial ? { ...state.initial, resources: model.resources } : model);
    return state.floor;
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<BrickType>("brick-2x4");
  const [selectedColor, setSelectedColorValue] = useState("#B40000");
  const [selectedColorCode, setSelectedColorCode] = useState<string | undefined>("4");
  const [preparedPart, setPreparedPart] = useState<PreparedPart | null>(null);
  const [selectedInventory, setSelectedInventory] = useState<InventoryChoice | null>(null);
  const placementRef = useRef<{ prepared: PreparedPart; inventory?: InventoryChoice } | null>(null);
  const defaultBuildPartRef = useRef<PreparedPart | null>(null);
  const defaultBuildPartLoadRef = useRef<AbortController | null>(null);
  const lastPlacedPartRef = useRef<LastPlacedPart | null>(null);
  const resumeBuildRef = useRef<(() => boolean) | null>(null);
  const resumeBuildRequestRef = useRef(0);
  const [partLoading, setPartLoading] = useState(false);
  const [partError, setPartError] = useState<string | null>(null);
  const [defaultBuildPartRequest, setDefaultBuildPartRequest] = useState(0);
  const partControllerRef = useRef<AbortController | null>(null);
  const spreadControllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    partControllerRef.current?.abort();
    spreadControllerRef.current?.abort();
  }, []);
  const [toolMode, setToolModeState] = useState<ToolMode>("view");
  const setToolMode = useCallback((mode: ToolMode) => {
    if (mode === "build" && resumeBuildRef.current?.()) return;
    if (mode === "build" && !placementRef.current && defaultBuildPartRef.current) {
      placementRef.current = { prepared: defaultBuildPartRef.current };
      setPreparedPart(defaultBuildPartRef.current);
      setSelectedInventory(null);
      setSelectedType("brick-2x4");
    }
    if (mode === "build" && !placementRef.current && !defaultBuildPartRef.current &&
        !defaultBuildPartLoadRef.current) {
      setDefaultBuildPartRequest(value => value + 1);
    }
    resumeBuildRequestRef.current++;
    if (mode === "view") setSelectedId(null);
    if (mode !== "build") {
      partControllerRef.current?.abort();
      placementRef.current = null;
      setPreparedPart(null);
      setSelectedInventory(null);
      setPartLoading(false);
    }
    setToolModeState(mode);
  }, []);
  const [isReady, setIsReady] = useState(false);
  const [hasSavedProjectsAtStartup, setHasSavedProjectsAtStartup] = useState(false);
  useEffect(() => {
    if (!isReady || catalog.status !== "ready" || !historyRef.current.document.imported) return;
    const cache = new WeakMap<ImportedInstance, ImportedInstance>();
    const apply = (document: BuilderDocument) => document.imported
      ? { ...document, imported: refreshedCatalogModel(document.imported, cache) } : document;
    const current = historyRef.current;
    const next = { document: apply(current.document), past: current.past.map(apply), future: current.future.map(apply) };
    historyRef.current = next; documentRef.current = next.document; setHistory(next);
  }, [isReady, catalog.status]);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [modelAnalysis, setModelAnalysis] = useState<ModelAnalysis>({
    count: 0,
    bounds: null,
    overlapCount: 0,
  });
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const historyRef = useRef(history);
  const documentRef = useRef(history.document);
  const rotationEditRef = useRef<HistoryState | null>(null);
  const lastSavedDocumentRef = useRef<BuilderDocument | null>(null);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activePersistCountRef = useRef(0);
  const analysisIdRef = useRef(0);
  const analysisWorkerRef = useRef<Worker | null>(null);

  useEffect(() => {
    historyRef.current = history;
    documentRef.current = history.document;
  }, [history]);

  const replaceDocument = useCallback((document: BuilderDocument, alreadySaved = false) => {
    const opened = normalizeDocument(document);
    resumeBuildRequestRef.current++;
    lastPlacedPartRef.current = null;
    partControllerRef.current?.abort();
    spreadControllerRef.current?.abort();
    rotationEditRef.current = null;
    placementRef.current = null;
    setPreparedPart(null); setSelectedInventory(null); setPartLoading(false); setPartError(null);
    const next = createHistory(opened);
    historyRef.current = next;
    documentRef.current = opened;
    lastSavedDocumentRef.current = alreadySaved ? opened : null;
    setHistory(next);
  }, []);

  const refreshProjects = useCallback(async () => {
    const savedProjects = await listProjectSummaries();
    setProjects(savedProjects);
    return savedProjects;
  }, []);

  const restoreLastProject = useCallback(async (): Promise<boolean> => {
    let restored = false;
    try {
      const catalogReady = ensureCatalog().catch(() => undefined);
      const stored = await loadCurrentProject();
      setHasSavedProjectsAtStartup(!!stored);
      if (stored?.imported) await catalogReady;
      if (stored) {
        replaceDocument(stored.imported ? { ...stored, imported: refreshedCatalogModel(stored.imported) } : stored, true);
        setToolMode(stored.imported || stored.bricks.length ? "view" : "build");
        setSavedAt(stored.updatedAt);
        restored = true;
      } else {
        replaceDocument(createEmptyDocument());
        setToolMode("build");
      }
      await requestPersistentStorage();
      setSaveError(null);
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Projekt konnte nicht geladen werden.",
      );
      replaceDocument(createEmptyDocument());
      setToolMode("build");
    } finally {
      setIsReady(true);
    }
    await refreshProjects().catch(() => undefined);
    return restored;
  }, [refreshProjects, replaceDocument, setToolMode]);

  useEffect(() => {
    preloadSoundEffect("brickPlacement");
    preloadSoundEffect("modelLoaded");
    void restoreLastProject();
  }, [restoreLastProject]);

  const persist = useCallback(async () => {
    if (!isReady) return;
    activePersistCountRef.current += 1;
    setIsSaving(true);
    const snapshot = documentRef.current;
    const saveOperation = persistQueueRef.current.then(() => saveProject(snapshot));
    persistQueueRef.current = saveOperation.catch(() => undefined);
    try {
      await saveOperation;
      lastSavedDocumentRef.current = snapshot;
      setSavedAt(new Date().toISOString());
      setSaveError(null);
      await refreshProjects().catch(() => undefined);
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Speichern fehlgeschlagen.",
      );
      throw error;
    } finally {
      activePersistCountRef.current -= 1;
      if (activePersistCountRef.current === 0) setIsSaving(false);
    }
  }, [isReady, refreshProjects]);

  useEffect(() => {
    if (!isReady || history.document === lastSavedDocumentRef.current) return;
    const timeout = window.setTimeout(
      () => void persist().catch(() => undefined),
      450,
    );
    return () => window.clearTimeout(timeout);
  }, [history.document, isReady, persist]);

  useEffect(() => {
    const worker = new Worker(
      new URL("../engine/model-analysis.worker.ts", import.meta.url),
      { type: "module" },
    );
    analysisWorkerRef.current = worker;
    worker.addEventListener("message", (event: MessageEvent<AnalysisResponse>) => {
      if (event.data.requestId !== analysisIdRef.current) return;
      setModelAnalysis({
        count: event.data.count,
        bounds: event.data.bounds,
        overlapCount: event.data.overlapCount,
      });
    });
    return () => {
      worker.terminate();
      analysisWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const requestId = ++analysisIdRef.current;
    analysisWorkerRef.current?.postMessage({
      requestId,
      bricks: history.document.bricks,
    });
  }, [history.document.bricks]);

  // Locks only apply while the group controls that can remove them are available.
  const locksEnabledRef = useRef(true);
  const setLocksEnabled = useCallback((enabled: boolean) => { locksEnabledRef.current = enabled; }, []);
  const rejectLocked = useCallback((before: BuilderDocument, after: BuilderDocument) => {
    if (!locksEnabledRef.current || keepsLockedParts(before, after)) return false;
    setPartError(t("submodels.lockedError"));
    return true;
  }, [t]);
  const isLocked = useCallback((ids: readonly string[]) => {
    if (!locksEnabledRef.current) return false;
    const locked = lockedPartIds(historyRef.current.document);
    if (!ids.some(id => locked.has(id))) return false;
    setPartError(t("submodels.lockedError"));
    return true;
  }, [t]);

  const updateDocument = useCallback((updater: (document: BuilderDocument) => BuilderDocument) => {
    const current = historyRef.current;
    const nextDocument = updater(current.document);
    if (rejectLocked(current.document, nextDocument)) return;
    const next = commit(current, nextDocument);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, [rejectLocked]);

  const setInstructionPlan = useCallback((plan: InstructionPlan) => {
    const checked = instructionPlanSchema.parse(plan);
    updateDocument(document => updateInstructions(document, checked));
  }, [updateDocument]);

  const setSelectedColor = useCallback(
    (color: string, code?: string, selectedIds?: string[], bypassEvidence = false) => {
      const document = historyRef.current.document;
      const ids = new Set(selectedIds?.length ? selectedIds : selectedId ? [selectedId] : []);
      const instances = document.imported?.instances.filter(instance => ids.has(instance.id)) ?? [];
      const bricks = document.bricks.filter(brick => ids.has(brick.id));
      const references = [
        ...instances.map(instance => instance.part.ldrawId),
        ...bricks.map(brick => BRICK_DEFINITIONS[brick.type].ldrawId),
      ];
      if (!references.length && placementRef.current) references.push(placementRef.current.prepared.part.ldrawId);
      const constraint = selectionColorEvidence(references, getColorEvidenceState().index);
      if (!bypassEvidence && constraint.codes && (!code || !constraint.codes.includes(code))) return;
      setSelectedColorValue(color);
      setSelectedColorCode(code);
      if (!ids.size) return;
      updateDocument(document => recolorSelectionDocument(document, [...ids], color, code));
    },
    [selectedId, updateDocument],
  );

  const selectLibraryPart = useCallback(async (part: LibraryPart) => {
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    placementRef.current = null; setPreparedPart(null); setSelectedInventory(null);
    const controller = new AbortController();
    partControllerRef.current = controller;
    setPartLoading(true); setPartError(null);
    try {
      const prepared = await prepareLibraryPart(part, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      setPreparedPart(prepared);
      placementRef.current = { prepared };
      setSelectedId(null); setToolMode("build");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, []);
  const placeLibraryQuantity = useCallback(async (part: LibraryPart, quantity: number) => {
    if (partLoading) return false;
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    const controller = new AbortController();
    partControllerRef.current = controller;
    const projectId = documentRef.current.id;
    setPartLoading(true);
    setPartError(null);
    try {
      const prepared = await prepareLibraryPart(part, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      if (documentRef.current.id !== projectId) throw new Error(t("project.changed"));
      playSoundEffect("brickPlacement");
      let lastId = "";
      updateDocument(document => {
        if (document.id !== projectId) throw new Error(t("project.changed"));
        const next = placePreparedPartBatch(document, prepared, quantity, selectedColor, selectedColorCode);
        inheritStackingBounds(document.imported, next.imported!);
        lastId = next.imported!.instances.at(-1)!.id;
        return next;
      });
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      placementRef.current = { prepared };
      lastPlacedPartRef.current = {
        prepared,
        color: selectedColor,
        colorCode: selectedColorCode,
        projectId,
      };
      setPreparedPart(prepared);
      setSelectedInventory(null);
      setSelectedId(lastId);
      setToolMode("select");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, [partLoading, selectedColor, selectedColorCode, setToolMode, t, updateDocument]);
  const selectInventoryPart = useCallback(async (
    choice: InventoryChoice,
    colorOverride?: { hex: string; code?: string },
  ) => {
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    const controller = new AbortController();
    partControllerRef.current = controller;
    placementRef.current = null; setPreparedPart(null); setSelectedInventory(null);
    setPartLoading(true); setPartError(null);
    const projectId = documentRef.current.id;
    try {
      const row = requireAvailable(documentRef.current, choice);
      const preview = await resolveStoredInventory(documentRef.current.inventory!);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      const resolution = preview.resolutions[row.id];
      const candidate = resolution?.parts.find(part => part.ldrawId === choice.ldrawId);
      if (!candidate || !resolution.colors.some(color => color.ldrawCode === choice.colorCode)) {
        throw new Error(t("inventory.selectionChanged", { part: row.partId, color: row.colorId }));
      }
      const prepared = await prepareLibraryPart({
        id: `inventory:${choice.listId}:${choice.rowId}`, packageId: "catalog",
        ldrawId: candidate.ldrawId, brickLinkId: row.partId, name: candidate.name,
        category: "Teileliste", keywords: [], file: `parts/${candidate.ldrawId}.dat`,
      }, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      if (documentRef.current.id !== projectId) return false;
      requireAvailable(documentRef.current, choice);
      const color = resolveColor(choice.colorCode);
      if (!color) throw new Error(t("inventory.colorUnavailable", { color: row.colorId }));
      placementRef.current = { prepared, inventory: { ...choice } };
      setPreparedPart(prepared); setSelectedInventory({ ...choice });
      setSelectedColorValue(colorOverride?.hex ?? color.hex);
      setSelectedColorCode(colorOverride?.code ?? choice.colorCode);
      setSelectedId(null); setToolMode("build");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, [t]);
  const replacePartsInventory = useCallback((inventory: Inventory, expectedProjectId: string) => {
    resumeBuildRequestRef.current++;
    updateDocument(document => {
      if (document.id !== expectedProjectId) throw new Error(t("project.changed"));
      return replaceInventory(document, inventory);
    });
    lastPlacedPartRef.current = null;
    partControllerRef.current?.abort();
    placementRef.current = null; setPreparedPart(null); setSelectedInventory(null); setPartLoading(false);
  }, [t, updateDocument]);
  resumeBuildRef.current = () => {
    const last = lastPlacedPartRef.current;
    if (!last || placementRef.current) return false;
    if (documentRef.current.id !== last.projectId) {
      lastPlacedPartRef.current = null;
      return false;
    }

    if (!last.inventory) {
      placementRef.current = { prepared: last.prepared };
      setPreparedPart(last.prepared);
      setSelectedInventory(null);
      setSelectedColorValue(last.color);
      setSelectedColorCode(last.colorCode);
      setSelectedId(null);
      setPartError(null);
      setToolModeState("build");
      return true;
    }

    const document = documentRef.current;
    const inventory = document.inventory;
    if (!inventory || inventory.id !== last.inventory.listId) {
      lastPlacedPartRef.current = null;
      return false;
    }
    const row = inventory.rows.find(value => value.id === last.inventory!.rowId);
    const used = allocatedCounts(document).get(last.inventory.rowId) ?? 0;
    if (row?.itemType === "P" && used < row.quantity) {
      void selectInventoryPart(last.inventory, { hex: last.color, code: last.colorCode });
      return true;
    }

    const request = ++resumeBuildRequestRef.current;
    const controller = new AbortController();
    partControllerRef.current?.abort();
    partControllerRef.current = controller;
    setPartLoading(true);
    setPartError(null);
    const projectId = document.id;
    void (async () => {
      try {
        const resolved = await resolveStoredInventory(inventory);
        const current = documentRef.current;
        if (
          partControllerRef.current !== controller ||
          controller.signal.aborted ||
          request !== resumeBuildRequestRef.current ||
          current.id !== projectId ||
          current.inventory?.id !== inventory.id
        ) return;

        const candidates = inventorySpreadCandidates(current, resolved.resolutions, {});
        const rows = inventory.rows;
        const previousIndex = rows.findIndex(value => value.id === last.inventory!.rowId);
        const mapped = candidates.filter(candidate => candidate.choice);
        const next = mapped.find(candidate =>
          rows.findIndex(value => value.id === candidate.rowId) > previousIndex,
        ) ?? mapped[0];
        if (!next?.choice) {
          setPartError(candidates.length ? t("inventory.noMappedAvailable") : t("inventory.noAvailableParts"));
          partControllerRef.current = null;
          setPartLoading(false);
          return;
        }

        controller.abort();
        partControllerRef.current = null;
        await selectInventoryPart(next.choice);
      } catch (error) {
        if (partControllerRef.current === controller && !controller.signal.aborted) {
          setPartError(error instanceof Error ? error.message : String(error));
          partControllerRef.current = null;
          setPartLoading(false);
        }
      }
    })();
    return true;
  };
  useEffect(() => {
    if (!isReady || toolMode !== "build" || placementRef.current ||
        defaultBuildPartRef.current || defaultBuildPartLoadRef.current) return;
    const controller = new AbortController();
    defaultBuildPartLoadRef.current = controller;
    partControllerRef.current?.abort();
    partControllerRef.current = controller;
    setPartLoading(true);
    setPartError(null);
    void (async () => {
      try {
        let part = (await searchLocalParts("3001")).find(candidate => candidate.ldrawId === "3001");
        if (!part) {
          await installPackage("ldraw-bricks", controller.signal);
          part = (await searchLocalParts("3001")).find(candidate => candidate.ldrawId === "3001");
        }
        controller.signal.throwIfAborted();
        if (!part) throw new Error(t("parts.defaultUnavailable"));
        const prepared = await prepareLibraryPart(part, controller.signal);
        if (controller.signal.aborted || partControllerRef.current !== controller) return;
        defaultBuildPartRef.current = prepared;
        placementRef.current = { prepared };
        setPreparedPart(prepared);
        setSelectedInventory(null);
        setSelectedType("brick-2x4");
        setPartError(null);
      } catch (error) {
        if (!controller.signal.aborted && partControllerRef.current === controller) {
          setPartError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (defaultBuildPartLoadRef.current === controller) defaultBuildPartLoadRef.current = null;
        if (partControllerRef.current === controller) {
          partControllerRef.current = null;
          setPartLoading(false);
        }
      }
    })();
    return () => {
      if (defaultBuildPartLoadRef.current === controller) {
        controller.abort();
        defaultBuildPartLoadRef.current = null;
      }
    };
  }, [defaultBuildPartRequest, isReady, t, toolMode]);
  const cancelPartPreparation = useCallback(() => {
    partControllerRef.current?.abort();
    setPartLoading(false);
  }, []);

  const spreadInventoryParts = useCallback(async (
    requests: InventorySpreadRequest[],
    onProgress: (progress: { stage: "mapping" | "geometry" | "placing"; completed: number; total: number }) => void,
    signal?: AbortSignal,
  ): Promise<InventorySpreadResult> => {
    if (requests.some(request => !Number.isSafeInteger(request.quantity) || request.quantity < 1)) {
      throw new Error(t("inventory.quantityInvalid"));
    }
    const initial = documentRef.current;
    const projectId = initial.id;
    const initialInventory = initial.inventory;
    const inventoryId = initialInventory?.id;
    if (!initialInventory || !inventoryId) throw new Error(t("inventory.listUnavailable"));
    const assertCurrentProjectAndInventory = () => {
      const current = documentRef.current;
      if (current.id !== projectId || current.inventory !== initialInventory || current.inventory?.id !== inventoryId) {
        throw new Error(t("inventory.listChanged"));
      }
    };
    if (!requests.length) throw new Error(t("inventory.noMappedAvailable"));
    const controller = new AbortController();
    spreadControllerRef.current?.abort();
    spreadControllerRef.current = controller;
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      controller.signal.throwIfAborted();
      onProgress({ stage: "mapping", completed: 0, total: requests.length });
      const preview = await resolveStoredInventory(initial.inventory!);
      controller.signal.throwIfAborted();
      assertCurrentProjectAndInventory();
      const totalRequested = requests.reduce((sum, request) => sum + request.quantity, 0);
      const limit = Math.min(totalRequested, MAX_INVENTORY_SPREAD_UNITS);
      let remainingLimit = limit;
      const accepted: InventorySpreadRequest[] = [];
      for (const request of requests) {
        if (!Number.isSafeInteger(request.quantity) || request.quantity < 1) continue;
        const quantity = Math.min(request.quantity, remainingLimit);
        if (quantity > 0) accepted.push({ choice: { ...request.choice }, quantity });
        remainingLimit -= quantity;
        if (!remainingLimit) break;
      }
      if (!accepted.length) throw new Error(t("inventory.noAvailableParts"));
      for (const { choice } of accepted) {
        const row = initial.inventory!.rows.find(value => value.id === choice.rowId);
        const resolution = preview.resolutions[choice.rowId];
        if (choice.listId !== inventoryId || !row || row.itemType !== "P" ||
          !resolution?.parts.some(part => part.ldrawId === choice.ldrawId) ||
          !resolution.colors.some(color => color.ldrawCode === choice.colorCode)) {
          throw new Error(t("inventory.mappingNoLongerConfirmed", { part: row?.partId ?? choice.rowId }));
        }
      }
      onProgress({ stage: "mapping", completed: accepted.length, total: accepted.length });
      const partIds = [...new Set(accepted.map(request => request.choice.ldrawId))];
      const preparedByPart = new Map<string, PreparedPart>();
      const failedByPart = new Map<string, string>();
      onProgress({ stage: "geometry", completed: 0, total: partIds.length });
      for (const [index, ldrawId] of partIds.entries()) {
        controller.signal.throwIfAborted();
        assertCurrentProjectAndInventory();
        const mapped = accepted.find(request => request.choice.ldrawId === ldrawId)!;
        const row = initial.inventory!.rows.find(value => value.id === mapped.choice.rowId)!;
        const part = preview.resolutions[row.id].parts.find(value => value.ldrawId === ldrawId)!;
        try {
          const prepared = await prepareLibraryPart({
            id: `inventory:${inventoryId}:${row.id}`, packageId: "catalog", ldrawId,
            brickLinkId: row.partId, name: part.name, category: "Teileliste", keywords: [],
            file: `parts/${ldrawId}.dat`,
          }, controller.signal);
          controller.signal.throwIfAborted();
          assertCurrentProjectAndInventory();
          preparedByPart.set(ldrawId, prepared);
        } catch (error) {
          controller.signal.throwIfAborted();
          assertCurrentProjectAndInventory();
          if (error && typeof error === "object" && "name" in error && error.name === "AbortError") throw error;
          failedByPart.set(ldrawId, error instanceof Error ? error.message : String(error));
        }
        onProgress({ stage: "geometry", completed: index + 1, total: partIds.length });
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      controller.signal.throwIfAborted();
      assertCurrentProjectAndInventory();
      const placeable = accepted.filter(request => !failedByPart.has(request.choice.ldrawId));
      const placed = placeable.reduce((sum, request) => sum + request.quantity, 0);
      const skipped = accepted.reduce((sum, request) =>
        sum + (failedByPart.has(request.choice.ldrawId) ? request.quantity : 0), 0);
      const failures = [...failedByPart].map(([ldrawId, reason]) => ({
        ldrawId,
        quantity: accepted.reduce((sum, request) =>
          sum + (request.choice.ldrawId === ldrawId ? request.quantity : 0), 0),
        reason,
      }));
      if (placeable.length) {
        onProgress({ stage: "placing", completed: 0, total: placed });
        updateDocument(document => {
          if (document.id !== projectId || document.inventory !== initialInventory) {
            throw new Error(t("inventory.listChanged"));
          }
          return placeInventoryBatch(document, placeable, preparedByPart);
        });
        playSoundEffect("inventorySpread");
        onProgress({ stage: "placing", completed: placed, total: placed });
      }
      return { placed, skipped, deferred: totalRequested - limit, failures };
    } finally {
      signal?.removeEventListener("abort", abort);
      if (spreadControllerRef.current === controller) spreadControllerRef.current = null;
    }
  }, [t, updateDocument]);

  const place = useCallback(
    (position: Position3, previewTransform?: Affine, options?: { stayInBuildMode?: boolean; floorSnap?: boolean }) => {
      if (toolMode === "delete" || partLoading) return;
      const selection = placementRef.current;
      if (!selection) { setPartError(t("inventory.chooseFirst")); return; }
      try {
        let playPlacementSound = false;
        let id: string | null = null;
        updateDocument(document => {
          let next = selection.inventory
            ? placeInventoryPart(document, selection.prepared, position, selection.inventory, { hex: selectedColor, code: selectedColorCode })
            : placePreparedPart(document, selection.prepared, position, selectedColor, selectedColorCode);
          id = next.imported!.instances.at(-1)!.id;
          inheritStackingBounds(document.imported, next.imported!);
          const instance = next.imported!.instances.at(-1)!;
          const origin = { x: position.x, y: -instance.matrix[7] / 20, z: position.z };
           const matrix = previewTransform ?? constructionTransform(next.imported!, id, origin, options?.floorSnap).matrix;
          next = moveImported(next, id, { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, false, matrix);
          playPlacementSound = shouldPlayPlacementSound(next.imported!, id!, constructionGround(next.imported!));
          return next;
        });
        if (playPlacementSound) playSoundEffect("brickPlacement");
        lastPlacedPartRef.current = {
          prepared: selection.prepared,
          inventory: selection.inventory ? { ...selection.inventory } : undefined,
          color: selectedColor,
          colorCode: selectedColorCode,
          projectId: documentRef.current.id,
        };
        setPartError(null);
        if (options?.stayInBuildMode) {
          setSelectedId(null);
        } else {
          setSelectedId(id);
          setToolMode("select");
        }
      } catch (error) { setPartError(error instanceof Error ? error.message : String(error)); }
    },
    [selectedColor, selectedColorCode, partLoading, toolMode, updateDocument, setToolMode, constructionGround, t],
  );

  const move = useCallback(
    (id: string, position: Position3, transform?: Affine) => {
      if (isLocked([id])) return;
      const currentDocument = historyRef.current.document;
      const importedPart = currentDocument.imported?.instances.find(instance => instance.id === id);
      if (importedPart) {
        const changed = transform
          ? transform.some((value, index) => Math.abs(value - importedPart.matrix[index]) > 1e-10)
          : Math.abs(importedPart.matrix[3] / 20 - position.x) > 1e-10 ||
            Math.abs(-importedPart.matrix[7] / 20 - position.y) > 1e-10 ||
            Math.abs(importedPart.matrix[11] / 20 - position.z) > 1e-10;
        if (changed) playSoundEffect("brickPlacement");
        try { updateDocument(document => {
          const model = document.imported!;
          const matrix = groundedTransform(model, id, position, constructionGround(model), transform);
          const original = model.instances.find(instance => instance.id === id)!;
          if (matrix.every((value, index) => Math.abs(value - original.matrix[index]) < 1e-10)) return document;
          return moveImported(document, id, position, false, matrix);
        }); } catch (error) { setPartError(error instanceof Error ? error.message : String(error)); }
        return;
      }
      const existing = currentDocument.bricks.find(brick => brick.id === id);
      if (!existing) return;
      if (Math.abs(existing.x - position.x) > 1e-10 ||
        Math.abs(existing.y - position.y) > 1e-10 ||
        Math.abs(existing.z - position.z) > 1e-10) playSoundEffect("brickPlacement");
      updateDocument(document => {
        const current = document.bricks.find(brick => brick.id === id);
        if (!current) return document;
        const snapped = snapPosition(position);
        const bounds = brickBounds(current);
        if (Math.abs(bounds.min.y + position.y - current.y) < 0.05 && !current.tiltX && !current.tiltZ) {
          snapped.x = snapFloorCoordinate(position.x, bounds.min.x, current.x);
          snapped.z = snapFloorCoordinate(position.z, bounds.min.z, current.z);
        }
        const next = clampBrickToGround({ ...current, ...snapped });
        if (next.x === current.x && next.y === current.y && next.z === current.z) return document;
        return {
          ...document, updatedAt: new Date().toISOString(),
          bricks: document.bricks.map(brick => brick.id === id ? next : brick),
        };
      });
    },
    [updateDocument, constructionGround, isLocked],
  );

  const moveGroup = useCallback((ids: readonly string[], delta: Position3) => {
    if (![delta.x, delta.y, delta.z].every(Number.isFinite) ||
      Math.abs(delta.x) + Math.abs(delta.y) + Math.abs(delta.z) < 1e-10) return;
    const requested = new Set(ids);
    if (requested.size < 2 || isLocked([...requested])) return;
    playSoundEffect("brickPlacement");
    updateDocument(document => {
      const bricks = document.bricks.filter(brick => requested.has(brick.id));
      const instances = document.imported?.instances.filter(instance => requested.has(instance.id)) ?? [];
      if (bricks.length + instances.length < 2) return document;

      let next = document;
      const brickIds = new Set(bricks.map(brick => brick.id));
      next = {
        ...next,
        bricks: next.bricks.map(brick => brickIds.has(brick.id)
          ? { ...brick, x: brick.x + delta.x, y: brick.y + delta.y, z: brick.z + delta.z }
          : brick),
      };
      for (const instance of instances) {
        const matrix = [...instance.matrix] as Affine;
        matrix[3] += delta.x * 20;
        matrix[7] -= delta.y * 20;
        matrix[11] += delta.z * 20;
        next = moveImported(next, instance.id, {
          x: instance.matrix[3] / 20 + delta.x,
          y: -instance.matrix[7] / 20 + delta.y,
          z: instance.matrix[11] / 20 + delta.z,
        }, false, matrix);
      }

      // Keep the translation shared if a downward move reaches the construction floor.
      let lift = 0;
      for (const brick of next.bricks) {
        if (brickIds.has(brick.id)) lift = Math.max(lift, -brickBounds(brick).min.y);
      }
      const importedIds = new Set(instances.map(instance => instance.id));
      if (next.imported) {
        const floor = constructionGround(document.imported!);
        for (const instance of next.imported.instances) {
          if (!importedIds.has(instance.id)) continue;
          try {
            const bounds = localPartBounds(next.imported, instance.reference)
              .clone().applyMatrix4(worldMatrix(instance.matrix));
            if (!bounds.isEmpty()) lift = Math.max(lift, floor - bounds.min.y);
          } catch {
            // Keep unresolved parts movable without inventing geometry for their floor bounds.
          }
        }
      }
      lift = Math.max(0, lift);
      if (lift > 1e-9) {
        next = {
          ...next,
          bricks: next.bricks.map(brick => brickIds.has(brick.id)
            ? { ...brick, y: brick.y + lift } : brick),
        };
        for (const id of importedIds) {
          const instance = next.imported?.instances.find(value => value.id === id);
          if (instance) {
            const matrix = [...instance.matrix] as Affine;
            matrix[7] -= lift * 20;
            next = moveImported(next, id, {
              x: instance.matrix[3] / 20,
              y: -instance.matrix[7] / 20 + lift,
              z: instance.matrix[11] / 20,
            }, false, matrix);
          }
        }
      }
      return next === document ? document : { ...next, updatedAt: new Date().toISOString() };
    });
  }, [constructionGround, updateDocument, isLocked]);

  const remove = useCallback(
    (id: string) => {
      if (isLocked([id])) return;
      if (historyRef.current.document.imported?.instances.some(instance => instance.id === id)) {
        updateDocument(document => editImported(document, id, () => null));
        setSelectedId(current => current === id ? null : current);
        return;
      }
      updateDocument((document) => ({
        ...document,
        updatedAt: new Date().toISOString(),
        bricks: document.bricks.filter((brick) => brick.id !== id),
      }));
      setSelectedId((current) => (current === id ? null : current));
    },
    [updateDocument, isLocked],
  );

  // Explicit adjustments bypass snapping/stacking, but never the construction floor.
  const nudgeSelected = useCallback((delta: Position3, ids: readonly string[] = selectedId ? [selectedId] : []) => {
    if (!selectedId || ![delta.x, delta.y, delta.z].every(Number.isFinite)) return;
    if (ids.length > 1) { moveGroup(ids, delta); return; }
    const document = historyRef.current.document;
    const instance = document.imported?.instances.find(value => value.id === selectedId);
    const brick = document.bricks.find(value => value.id === selectedId);
    if (instance) {
      const matrix = [...instance.matrix] as Affine;
      for (const [index, amount] of [[3, delta.x * 20], [7, -delta.y * 20], [11, delta.z * 20]]) {
        if (amount) matrix[index] = Number((matrix[index] + amount).toFixed(10));
      }
      move(selectedId, { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, matrix);
    } else if (brick) {
      const next = {
        ...brick, x: Number((brick.x + delta.x).toFixed(10)), y: Math.max(0, Number((brick.y + delta.y).toFixed(10))),
        z: Number((brick.z + delta.z).toFixed(10)),
      };
      const grounded = clampBrickToGround(next);
      if (grounded.x === brick.x && grounded.y === brick.y && grounded.z === brick.z) return;
      updateDocument(current => ({
        ...current, updatedAt: new Date().toISOString(),
        bricks: current.bricks.map(value => value.id === selectedId ? grounded : value),
      }));
    }
  }, [selectedId, move, moveGroup, updateDocument]);
  const changeHeight = useCallback((delta: number, ids?: readonly string[]) => nudgeSelected({ x: 0, y: delta, z: 0 }, ids), [nudgeSelected]);

  const select = useCallback(
    (id: string | null, inspect = false) => {
      if (toolMode === "delete" && id && !inspect) {
        remove(id);
        return;
      }
      if (inspect) setToolMode("select");
      setSelectedId(id);
      setPartError(null);
      const instance = historyRef.current.document.imported?.instances.find(item => item.id === id);
      if (instance) {
        const color = resolveColor(instance.colorCode);
        if (color) { setSelectedColorValue(color.hex); setSelectedColorCode(instance.colorCode); }
      } else {
        const brick = historyRef.current.document.bricks.find(item => item.id === id);
        if (brick) { setSelectedColorValue(brick.color); setSelectedColorCode(`0x2${brick.color.replace("#", "").toUpperCase()}`); }
      }
    },
    [remove, toolMode, setToolMode],
  );

  useEffect(() => {
    const instance = history.document.imported?.instances.find(item => item.id === selectedId);
    if (!instance) return;
    setSelectedColorValue(resolveColor(instance.colorCode)?.hex ?? "#ff00ff");
    setSelectedColorCode(instance.colorCode);
  }, [history.document.imported, selectedId]);

  const rotateSelected = useCallback(() => {
    if (!selectedId) return;
    if (historyRef.current.document.imported?.instances.some(instance => instance.id === selectedId)) {
      updateDocument(document => {
        const rotated = rotateImported(document, selectedId);
        const model = rotated.imported!;
        const instance = model.instances.find(value => value.id === selectedId)!;
        try {
          const matrix = groundedTransform(model, selectedId,
            { x: instance.matrix[3] / 20, y: -instance.matrix[7] / 20, z: instance.matrix[11] / 20 },
            constructionGround(document.imported!), instance.matrix);
          return moveImported(rotated, selectedId,
            { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, false, matrix);
        } catch { return rotated; }
      });
      return;
    }
    updateDocument((document) => ({
      ...document,
      updatedAt: new Date().toISOString(),
      bricks: document.bricks.map((brick) =>
        brick.id === selectedId
          ? clampBrickToGround({ ...brick, rotation: rotateQuarterTurn(brick.rotation) })
          : brick,
      ),
    }));
  }, [selectedId, updateDocument]);

  const setSelectedTilt = useCallback((axis: "x" | "z", angle: number, ids: readonly string[] = selectedId ? [selectedId] : []) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const transaction = rotationEditRef.current;
    const document = transaction?.document ?? historyRef.current.document;
    const targetIds = new Set(ids);
    const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
      document.imported?.instances.some(instance => instance.id === selectedId);
    const nextDocument = singleImported
      ? setImportedControlAngle(document, selectedId, axis, angle, undefined,
        document.imported ? constructionGround(document.imported) : 0)
      : setSelectionTilt(
        document, selectedId, axis, angle, ids,
        document.imported ? constructionGround(document.imported) : 0,
      );
    if (nextDocument === document || rejectLocked(document, nextDocument)) return;
    if (transaction) {
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, selectedId, updateDocument]);

  const beginSelectedRotationEdit = useCallback(() => {
    rotationEditRef.current ??= historyRef.current;
  }, []);

  const endSelectedRotationEdit = useCallback(() => {
    const initial = rotationEditRef.current;
    if (!initial) return;
    rotationEditRef.current = null;
    const next = commit(initial, historyRef.current.document);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, []);

  const setSelectedRotation = useCallback((
    angle: number,
    selectedIds: string[] = selectedId ? [selectedId] : [],
    rotationPivot?: [number, number, number] | null,
  ) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const rotationY = clampRotationAngle(Math.round(angle));
    const transaction = rotationEditRef.current;
    const targetIds = new Set(selectedIds);
    if (transaction) {
      const document = transaction.document;
      const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
        document.imported?.instances.some(instance => instance.id === selectedId);
      const nextDocument = singleImported
        ? setImportedControlAngle(document, selectedId, "y", rotationY, rotationPivot,
          document.imported ? constructionGround(document.imported) : 0)
        : rotateSelection(document, selectedIds, selectedId, rotationY,
          document.imported ? constructionGround(document.imported) : 0, rotationPivot);
      if (rejectLocked(document, nextDocument)) return;
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(document => {
      const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
        document.imported?.instances.some(instance => instance.id === selectedId);
      return singleImported
        ? setImportedControlAngle(document, selectedId, "y", rotationY, rotationPivot,
          document.imported ? constructionGround(document.imported) : 0)
        : rotateSelection(
          document, selectedIds, selectedId, rotationY,
          document.imported ? constructionGround(document.imported) : 0,
          rotationPivot,
        );
    });
  }, [constructionGround, selectedId, updateDocument]);

  const setSelectedImportedControlAngle = useCallback((
    axis: "x" | "y" | "z",
    angle: number,
    ids: readonly string[] = selectedId ? [selectedId] : [],
    rotationPivot?: [number, number, number] | null,
  ) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const targets = new Set(ids);
    if (targets.size !== 1 || !targets.has(selectedId)) return;
    const transaction = rotationEditRef.current;
    const document = transaction?.document ?? historyRef.current.document;
    if (!document.imported?.instances.some(instance => instance.id === selectedId)) return;
    const nextDocument = setImportedControlAngle(
      document,
      selectedId,
      axis,
      angle,
      rotationPivot,
      document.imported ? constructionGround(document.imported) : 0,
    );
    if (nextDocument === document || rejectLocked(document, nextDocument)) return;
    if (transaction) {
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, selectedId, updateDocument]);

  const rotateSelectedAroundAxis = useCallback((
    axis: "x" | "y" | "z",
    deltaDegrees: number,
    pivot: [number, number, number],
    selectedIds: readonly string[],
    importedOffset = 0,
  ) => {
    const initialDocument = rotationEditRef.current?.document ?? historyRef.current.document;
    const nextDocument = rotateSelectionAroundAxis(
      initialDocument,
      selectedIds,
      axis,
      deltaDegrees,
      pivot,
      importedOffset,
      initialDocument.imported ? constructionGround(initialDocument.imported) : 0,
    );
    if (rejectLocked(initialDocument, nextDocument)) return;
    if (rotationEditRef.current) {
      const next = { ...rotationEditRef.current, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, updateDocument]);

  const deleteSelected = useCallback((ids: readonly string[] = selectedId ? [selectedId] : []) => {
    const requested = new Set(ids);
    if (!requested.size || isLocked([...requested])) return;
    updateDocument(document => deleteSelectionDocument(document, [...requested]));
    setSelectedId(current => current && requested.has(current) ? null : current);
  }, [selectedId, updateDocument, isLocked]);
  const duplicateSelected = useCallback((ids: readonly string[]) => {
    let copiedIds: string[] = [];
    updateDocument(document => {
      const duplicated = duplicateSelectionDocument(document, ids);
      copiedIds = duplicated.ids;
      return duplicated.document;
    });
    return copiedIds;
  }, [updateDocument]);

  const flexEditRef = useRef<HistoryState | null>(null);
  const beginFlexEdit = useCallback(() => {
    flexEditRef.current ??= historyRef.current;
  }, []);
  const endFlexEdit = useCallback(() => {
    const initial = flexEditRef.current;
    if (!initial) return;
    flexEditRef.current = null;
    if (historyRef.current.document === initial.document) return;
    const next = commit(initial, historyRef.current.document);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, []);
  const addFlexPart = useCallback(async (profile: FlexProfileId): Promise<string | null> => {
    const preset = FLEX_PRESETS[profile];
    const projectId = documentRef.current.id;
    let prepared: PreparedPart | null = null;
    try {
      prepared = await prepareLibraryPart({
        id: `flex:${profile}:${preset.ldrawFallbackId}`,
        packageId: "catalog",
        ldrawId: preset.ldrawFallbackId,
        brickLinkId: preset.brickLinkId,
        name: preset.ldrawPartName,
        category: "Hose",
        keywords: [],
        file: `parts/${preset.ldrawFallbackId}.dat`,
      });
    } catch {
      prepared = null;
    }
    if (documentRef.current.id !== projectId) return null;

    let createdId: string | null = null;
    updateDocument(document => {
      if (document.id !== projectId) return document;
      if (prepared) {
        const placed = placePreparedPart(document, prepared, { x: 0, y: 0, z: 0 }, selectedColor, selectedColorCode);
        const imported = placed.imported;
        const inserted = imported?.instances.at(-1);
        if (!imported || !inserted) return placed;
        createdId = inserted.id;
        inheritStackingBounds(document.imported, imported);
        const bounds = stackingBounds(imported).get(inserted.id);
        if (!bounds) return placed;
        const offset = findFreeFloorOffset(document, bounds);
        if (offset.x === 0 && offset.z === 0) return placed;
        return {
          ...placed,
          imported: {
            ...imported,
            instances: imported.instances.map(instance => instance.id === inserted.id
              ? {
                ...instance,
                matrix: [
                  instance.matrix[0], instance.matrix[1], instance.matrix[2], instance.matrix[3] + offset.x * 20,
                  instance.matrix[4], instance.matrix[5], instance.matrix[6], instance.matrix[7],
                  instance.matrix[8], instance.matrix[9], instance.matrix[10], instance.matrix[11] + offset.z * 20,
                ],
              }
              : instance),
          },
        };
      }

      const created = createFlexPart(document, profile, selectedColor, selectedColorCode);
      createdId = created.id;
      const imported = created.document.imported;
      const bounds = imported ? stackingBounds(imported).get(created.id) : undefined;
      if (!imported || !bounds) return created.document;
      const offset = findFreeFloorOffset(document, bounds);
      if (offset.x === 0 && offset.z === 0) return created.document;
      return {
        ...created.document,
        imported: {
          ...imported,
          instances: imported.instances.map(instance => instance.id === created.id
            ? {
              ...instance,
              matrix: [
                instance.matrix[0], instance.matrix[1], instance.matrix[2], instance.matrix[3] + offset.x * 20,
                instance.matrix[4], instance.matrix[5], instance.matrix[6], instance.matrix[7],
                instance.matrix[8], instance.matrix[9], instance.matrix[10], instance.matrix[11] + offset.z * 20,
              ],
            }
            : instance),
        },
      };
    });
    if (createdId) {
      setSelectedId(createdId);
      setToolMode("select");
    }
    return createdId;
  }, [selectedColor, selectedColorCode, setToolMode, updateDocument]);
  const updateFlex = useCallback((id: string, updater: (spec: FlexSpec) => FlexSpec) => {
    const transaction = flexEditRef.current;
    if (transaction) {
      const nextDocument = updateFlexPart(historyRef.current.document, id, updater);
      if (nextDocument === historyRef.current.document || rejectLocked(historyRef.current.document, nextDocument)) return;
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(document => updateFlexPart(document, id, updater));
  }, [updateDocument]);

  const undoChange = useCallback(() => {
    const next = undo(historyRef.current);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
    setSelectedId((current) =>
      current && (next.document.bricks.some((brick) => brick.id === current) || next.document.imported?.instances.some(instance => instance.id === current))
        ? current
        : null,
    );
  }, []);

  const redoChange = useCallback(() => {
    const next = redo(historyRef.current);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
    setSelectedId((current) =>
      current && (next.document.bricks.some((brick) => brick.id === current) || next.document.imported?.instances.some(instance => instance.id === current))
        ? current
        : null,
    );
  }, []);

  const updateProjectName = useCallback(
    (name: string) => {
      const current = historyRef.current;
      const document = {
        ...current.document,
        name: name || "Neues Modell",
        updatedAt: new Date().toISOString(),
      };
      const next = { ...current, document };
      historyRef.current = next;
      documentRef.current = document;
      setHistory(next);
    },
    [],
  );

  const openProject = useCallback(
    async (id: string) => {
      const project = await loadProject(id);
      if (!project) return false;
      await saveProject(historyRef.current.document);
      const refreshed = project.imported ? { ...project, imported: refreshedCatalogModel(project.imported) } : project;
      await saveProject(refreshed);
      replaceDocument(refreshed, true);
      setSavedAt(project.updatedAt);
      setSelectedId(null);
      setToolMode("view");
      await refreshProjects();
      return true;
    },
    [refreshProjects, replaceDocument, setToolMode],
  );

  const startNewProject = useCallback(async () => {
    if (isReady) await saveProject(historyRef.current.document);
    const document = createEmptyDocument();
    replaceDocument(document);
    setSelectedId(null);
    setToolMode("build");
    await saveProject(document);
    setSavedAt(document.updatedAt);
    await refreshProjects();
  }, [isReady, refreshProjects, replaceDocument, setToolMode]);

  const importProject = useCallback(async (imported: BuilderDocument) => {
    await createImportedProject(historyRef.current.document, imported);
    replaceDocument(imported, true);
    setSelectedId(null);
    setToolMode("view");
    setSavedAt(imported.updatedAt);
    setSaveError(null);
    // The import is committed even if refreshing the project list subsequently fails.
    await refreshProjects().catch(() => undefined);
  }, [refreshProjects, replaceDocument, setToolMode]);

  const document = history.document;
  return {
    document,
    setInstructionPlan,
    updateDocument,
    setLocksEnabled,
    imported: document.imported,
    importProject,
    bricks: document.bricks,
    selectedId,
    selectedType,
    selectedColor,
    selectedColorCode,
    getConstructionGround: constructionGround,
    selectedPart: preparedPart?.part ?? null,
    placementPreview: preparedPart,
    selectedInstance: document.imported?.instances.find(instance => instance.id === selectedId) ?? null,
    selectLibraryPart, placeLibraryQuantity, selectInventoryPart, replacePartsInventory, selectedInventory, cancelPartPreparation, partLoading, partError,
    spreadInventoryParts,
    toolMode,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    savedAt,
    isSaving,
    saveError,
    isReady,
    modelAnalysis,
    hasSavedProjectsAtStartup,
    setSelectedType,
    setSelectedColor,
    setToolMode,
    select,
    place,
    move,
    moveGroup,
    changeHeight,
    nudgeSelected,
    rotateSelected,
    setSelectedRotation,
    setSelectedImportedControlAngle,
    rotateSelectedAroundAxis,
    beginSelectedRotationEdit,
    endSelectedRotationEdit,
    setSelectedTilt,
    deleteSelected,
    duplicateSelected,
    addFlexPart,
    updateFlex,
    beginFlexEdit,
    endFlexEdit,
    undo: undoChange,
    redo: redoChange,
    save: persist,
    projects,
    refreshProjects,
    openProject,
    projectName: document.name,
    setProjectName: updateProjectName,
    brickCount: document.bricks.length + (document.imported?.instances.length ?? 0),
    startNewProject,
    restoreLastProject,
  };
}
