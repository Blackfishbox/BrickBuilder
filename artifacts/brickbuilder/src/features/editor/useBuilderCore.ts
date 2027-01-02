import { useCallback, useEffect, useRef, useState } from "react";
import {
  BRICK_DEFINITIONS,
  createEmptyDocument,
  normalizeDocument,
  type BrickType,
  type BuilderDocument,
  type ToolMode,
} from "./model";
import { keepsLockedParts, lockedPartIds } from "./groups";
import { amend, commit, createHistory, redo, undo, type HistoryState } from "./history";
import type { PreparedPart } from "./ldraw-editing";
import type { ImportedModel } from "../formats/types";
import type { InventoryChoice } from "../inventory/types";
import { modelGround } from "./positioning";
import { reuseGeometryCache } from "../engine/ldraw-geometry";
import { refreshedCatalogModel } from "../catalog/refresh-model";
import type { ImportedInstance } from "../formats/types";
import { selectionColorEvidence } from "../catalog/color-evidence";
import { getColorEvidenceState } from "../catalog/color-evidence-state";
import { updateInstructions } from "../instructions/model";
import { instructionPlanSchema, type InstructionPlan } from "../instructions/types";
import { useCatalog } from "../catalog/client";
import { useI18n } from "@/i18n/I18nProvider";
import { recolorSelectionDocument } from "./builder-document";

interface LastPlacedPart {
  prepared: PreparedPart;
  inventory?: InventoryChoice;
  color: string;
  colorCode?: string;
  projectId: string;
}

export function useBuilderCore() {
  const { t } = useI18n();
  const catalog = useCatalog();
  const [history, setHistory] = useState<HistoryState>(() => createHistory(createEmptyDocument()));
  const historyRef = useRef(history);
  const documentRef = useRef(history.document);
  const groundRef = useRef<{ initial?: ImportedModel; floor?: number }>({});
  useEffect(() => {
    groundRef.current = { initial: history.document.imported };
  }, [history.document.id, history.document.imported?.originalBytes]);
  const constructionGround = useCallback((model: ImportedModel) => {
    const state = groundRef.current;
    if (state.floor === undefined) {
      const initial = state.initial ? { ...state.initial, resources: model.resources } : model;
      // The copy has no compiled parts yet; the 3D view already prepared them.
      reuseGeometryCache(model, initial);
      state.floor = modelGround(initial);
    }
    return state.floor;
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<BrickType>("brick-2x4");
  const [selectedColor, setSelectedColorValue] = useState("#B40000");
  const [selectedColorCode, setSelectedColorCode] = useState<string | undefined>("4");
  const [preparedPart, setPreparedPart] = useState<PreparedPart | null>(null);
  /** Quarter turns of the part to be placed; they stay for the next parts. */
  const [placementTurns, setPlacementTurns] = useState(0);
  const turnPlacement = useCallback(() => setPlacementTurns(turns => (turns + 1) % 4), []);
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
  const rotationEditRef = useRef<HistoryState | null>(null);
  const [toolMode, setToolModeState] = useState<ToolMode>("view");
  const [isReady, setIsReady] = useState(false);

  useEffect(() => () => {
    partControllerRef.current?.abort();
    spreadControllerRef.current?.abort();
  }, []);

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

  useEffect(() => {
    if (!isReady || catalog.status !== "ready" || !historyRef.current.document.imported) return;
    const cache = new WeakMap<ImportedInstance, ImportedInstance>();
    const apply = (document: BuilderDocument) => document.imported
      ? { ...document, imported: refreshedCatalogModel(document.imported, cache) } : document;
    const current = historyRef.current;
    const next = { document: apply(current.document), past: current.past.map(apply), future: current.future.map(apply) };
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, [isReady, catalog.status]);

  useEffect(() => {
    historyRef.current = history;
    documentRef.current = history.document;
  }, [history]);

  const replaceDocument = useCallback((
    document: BuilderDocument, alreadySaved = false,
    restored?: Pick<HistoryState, "past" | "future">,
  ) => {
    const opened = normalizeDocument(document);
    resumeBuildRequestRef.current++;
    lastPlacedPartRef.current = null;
    partControllerRef.current?.abort();
    spreadControllerRef.current?.abort();
    rotationEditRef.current = null;
    placementRef.current = null;
    setPreparedPart(null);
    setPlacementTurns(0);
    setSelectedInventory(null);
    setPartLoading(false);
    setPartError(null);
    // One cache keeps instances that undo steps have in common shared.
    const cache = new WeakMap<ImportedInstance, ImportedInstance>();
    const refresh = (snapshot: BuilderDocument) => snapshot.imported
      ? { ...snapshot, imported: refreshedCatalogModel(snapshot.imported, cache) } : snapshot;
    const next: HistoryState = restored
      ? { document: opened, past: restored.past.map(refresh), future: restored.future.map(refresh) }
      : createHistory(opened);
    historyRef.current = next;
    documentRef.current = opened;
    setHistory(next);
    return { opened, past: next.past, alreadySaved };
  }, []);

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
  const lastViewEditRef = useRef<{ document: BuilderDocument; stepId: string } | null>(null);
  /** @param viewStepId set when only the view of this step was turned, moved or zoomed */
  const setInstructionPlan = useCallback((plan: InstructionPlan, viewStepId?: string) => {
    const checked = instructionPlanSchema.parse(plan);
    const last = lastViewEditRef.current, current = historyRef.current;
    if (viewStepId && last?.stepId === viewStepId && last.document === current.document) {
      // Turning and zooming the same step for a while is one change to undo.
      const next = amend(current, updateInstructions(current.document, checked));
      historyRef.current = next;
      documentRef.current = next.document;
      setHistory(next);
    } else updateDocument(document => updateInstructions(document, checked));
    lastViewEditRef.current = viewStepId ? { document: historyRef.current.document, stepId: viewStepId } : null;
  }, [updateDocument]);
  const setColorDraft = useCallback((color: string, code?: string) => {
    setSelectedColorValue(color);
    setSelectedColorCode(code);
  }, []);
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
  const undoChange = useCallback(() => {
    const next = undo(historyRef.current);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
    setSelectedId(current =>
      current && (next.document.bricks.some(brick => brick.id === current) ||
        next.document.imported?.instances.some(instance => instance.id === current)) ? current : null,
    );
  }, []);
  const redoChange = useCallback(() => {
    const next = redo(historyRef.current);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
    setSelectedId(current =>
      current && (next.document.bricks.some(brick => brick.id === current) ||
        next.document.imported?.instances.some(instance => instance.id === current)) ? current : null,
    );
  }, []);
  const updateProjectName = useCallback((name: string) => {
    const current = historyRef.current;
    const document = { ...current.document, name: name || "Neues Modell", updatedAt: new Date().toISOString() };
    const next = { ...current, document };
    historyRef.current = next;
    documentRef.current = document;
    setHistory(next);
  }, []);

  return {
    t, history, setHistory, historyRef, documentRef, constructionGround,
    selectedId, setSelectedId, selectedType, setSelectedType,
    selectedColor, setSelectedColorValue, selectedColorCode, setSelectedColorCode,
    preparedPart, setPreparedPart, placementTurns, turnPlacement, selectedInventory, setSelectedInventory,
    placementRef, defaultBuildPartRef, defaultBuildPartLoadRef, lastPlacedPartRef,
    resumeBuildRef, resumeBuildRequestRef, partLoading, setPartLoading, partError, setPartError,
    defaultBuildPartRequest, setDefaultBuildPartRequest, partControllerRef, spreadControllerRef,
    rotationEditRef, toolMode, setToolMode, setToolModeState, isReady, setIsReady,
    replaceDocument, setLocksEnabled, rejectLocked, isLocked, updateDocument, setInstructionPlan,
    setColorDraft, setSelectedColor, undoChange, redoChange, updateProjectName,
  };
}

export type BuilderCore = ReturnType<typeof useBuilderCore>;
