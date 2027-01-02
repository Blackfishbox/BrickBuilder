import { useCallback, useEffect, useRef, useState } from "react";
import type { BuilderDocument } from "./model";
import { createEmptyDocument, documentPartCount } from "./model";
import type { BuilderCore } from "./useBuilderCore";
import type { HistoryState } from "./history";
import { readProjectView, saveProjectView } from "./project-view";
import {
  createImportedProject,
  listProjectSummaries,
  loadCurrentProject,
  loadProject,
  loadProjectHistory,
  requestPersistentStorage,
  refreshProjectSummary,
  saveProject,
  saveProjectHistory,
  type ProjectSummary,
} from "@/storage/database";
import type { ProjectHistory } from "@/storage/project-history";
import { ensureCatalog } from "../catalog/client";
import { refreshedCatalogModel } from "../catalog/refresh-model";
import { withStudioFrames } from "../engine/studio-frames";
import { preloadSoundEffect } from "@/platform/sound-effects";

/** Projects saved before part origins were compared catch up when opened. */
async function alignedProject(
  project: BuilderDocument, { past, future }: ProjectHistory,
): Promise<[BuilderDocument, ProjectHistory]> {
  const [document, ...steps] = await withStudioFrames(project, ...past, ...future);
  return [document, { past: steps.slice(0, past.length), future: steps.slice(past.length) }];
}

/** The mode the project was left in, otherwise looking at the model or starting to build. */
const openingMode = (project: BuilderDocument) =>
  readProjectView(project.id).mode ?? (documentPartCount(project) ? "view" : "build");

export function useBuilderProjects(core: BuilderCore) {
  const { history, historyRef, isReady, setIsReady, replaceDocument, toolMode, setToolMode, setSelectedId, t } = core;
  const [hasSavedProjectsAtStartup, setHasSavedProjectsAtStartup] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveRetryAvailable, setSaveRetryAvailable] = useState(false);
  const [newProjectError, setNewProjectError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const lastSavedDocumentRef = useRef<BuilderDocument | null>(null);
  const lastSavedPastRef = useRef<BuilderDocument[] | null>(null);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activePersistCountRef = useRef(0);
  const projectOpenRequestRef = useRef(0);
  const latestLoadedProjectOpenRef = useRef(0);

  const openProjectId = history.document.id;
  useEffect(() => {
    if (isReady) saveProjectView(openProjectId, { mode: toolMode });
  }, [isReady, openProjectId, toolMode]);

  const refreshProjects = useCallback(async () => {
    const savedProjects = await listProjectSummaries();
    setProjects(savedProjects);
    return savedProjects;
  }, []);

  const markSaved = useCallback((document: BuilderDocument | null, past: BuilderDocument[] | null) => {
    lastSavedDocumentRef.current = document;
    lastSavedPastRef.current = past;
  }, []);

  const enqueueSave = useCallback((state: HistoryState | (() => HistoryState)) => {
    const saveOperation = persistQueueRef.current.then(() => {
      const current = typeof state === "function" ? state() : state;
      return saveProject(current.document, current);
    });
    persistQueueRef.current = saveOperation.catch(() => undefined);
    return saveOperation;
  }, []);

  /** Nothing to keep of a project that was left without being named or built on. */
  const dropUntouched = useCallback(async (left: HistoryState, openedId: string) => {
    if (left.document.id === openedId || documentPartCount(left.document) || left.past.length || left.future.length) return;
    // Queued, so that a save still under way cannot bring it back.
    const removal = persistQueueRef.current.then(async () => {
      const { removeUntouchedProject } = await import("@/storage/management");
      await removeUntouchedProject(left.document.id, openedId);
    });
    persistQueueRef.current = removal.catch(() => undefined);
    await persistQueueRef.current;
  }, []);

  const restoreLastProject = useCallback(async (): Promise<boolean> => {
    let restored = false;
    let restoredDocument: BuilderDocument | null = null;
    try {
      const catalogReady = ensureCatalog().catch(() => undefined);
      const stored = await loadCurrentProject();
      setHasSavedProjectsAtStartup(!!stored);
      if (stored?.imported) await catalogReady;
      if (stored) {
        const [aligned, projectHistory] = await alignedProject(stored, await loadProjectHistory(stored));
        const opened = aligned.imported ? { ...aligned, imported: refreshedCatalogModel(aligned.imported) } : aligned;
        restoredDocument = opened;
        const replaced = replaceDocument(opened, true, projectHistory);
        // Newly compared part origins are kept by the next automatic save.
        if (aligned === stored) markSaved(replaced.opened, replaced.past);
        else markSaved(null, null);
        setToolMode(openingMode(opened));
        setSavedAt(stored.updatedAt);
        restored = true;
      } else {
        replaceDocument(createEmptyDocument());
        markSaved(null, null);
        setToolMode("build");
      }
      await requestPersistentStorage();
      setSaveError(null);
      setSaveRetryAvailable(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Projekt konnte nicht geladen werden.");
      setSaveRetryAvailable(false);
      replaceDocument(createEmptyDocument());
      markSaved(null, null);
      setToolMode("build");
    } finally {
      setIsReady(true);
    }
    if (restoredDocument) {
      try {
        await refreshProjectSummary(restoredDocument);
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : "Projektübersicht konnte nicht aktualisiert werden.");
      }
    }
    await refreshProjects().catch(() => undefined);
    return restored;
  }, [historyRef, markSaved, refreshProjects, replaceDocument, setIsReady, setToolMode]);

  useEffect(() => {
    preloadSoundEffect("brickPlacement");
    preloadSoundEffect("modelLoaded");
    void restoreLastProject();
  }, [restoreLastProject]);

  const persist = useCallback(async () => {
    if (!isReady) return;
    activePersistCountRef.current += 1;
    setIsSaving(true);
    const snapshot = historyRef.current;
    const saveOperation = enqueueSave(snapshot);
    try {
      await saveOperation;
      markSaved(snapshot.document, snapshot.past);
      setSavedAt(new Date().toISOString());
      setSaveError(null);
      setSaveRetryAvailable(false);
      await refreshProjects().catch(() => undefined);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Speichern fehlgeschlagen.");
      setSaveRetryAvailable(true);
      throw error;
    } finally {
      activePersistCountRef.current -= 1;
      if (activePersistCountRef.current === 0) setIsSaving(false);
    }
  }, [enqueueSave, historyRef, isReady, markSaved, refreshProjects]);

  useEffect(() => {
    // A finished drag adds an undo step without changing the document.
    if (!isReady || (history.document === lastSavedDocumentRef.current &&
      history.past === lastSavedPastRef.current)) return;
    const timeout = window.setTimeout(() => void persist().catch(() => undefined), 450);
    return () => window.clearTimeout(timeout);
  }, [history.document, history.past, isReady, persist]);

  const openProject = useCallback(async (id: string) => {
    const requestId = ++projectOpenRequestRef.current;
    const project = await loadProject(id);
    if (!project) return false;
    const [aligned, projectHistory] = await alignedProject(project, await loadProjectHistory(project));
    if (requestId < latestLoadedProjectOpenRef.current) return false;
    latestLoadedProjectOpenRef.current = requestId;
    await enqueueSave(() => historyRef.current);
    if (requestId !== latestLoadedProjectOpenRef.current) return false;
    const refreshed = aligned.imported ? { ...aligned, imported: refreshedCatalogModel(aligned.imported) } : aligned;
    await enqueueSave({ document: refreshed, ...projectHistory });
    if (requestId !== latestLoadedProjectOpenRef.current) return false;
    const left = historyRef.current;
    const replaced = replaceDocument(refreshed, true, projectHistory);
    markSaved(replaced.opened, replaced.past);
    setSavedAt(project.updatedAt);
    setSaveError(null);
    setSaveRetryAvailable(false);
    setSelectedId(null);
    setToolMode(openingMode(refreshed));
    await dropUntouched(left, refreshed.id);
    await refreshProjects();
    return true;
  }, [dropUntouched, enqueueSave, historyRef, markSaved, refreshProjects, replaceDocument, setSelectedId, setToolMode]);

  const startNewProject = useCallback(async () => {
    const document = createEmptyDocument();
    const saveOperation = persistQueueRef.current.then(async () => {
      if (isReady) await saveProject(historyRef.current.document, historyRef.current);
      await saveProject(document);
    });
    persistQueueRef.current = saveOperation.catch(() => undefined);
    setNewProjectError(null);
    activePersistCountRef.current += 1;
    setIsSaving(true);
    try {
      await saveOperation;
    } catch (error) {
      setNewProjectError(t("project.newSaveFailed"));
      await refreshProjects().catch(() => undefined);
      throw error;
    } finally {
      activePersistCountRef.current -= 1;
      if (activePersistCountRef.current === 0) setIsSaving(false);
    }
    const left = historyRef.current;
    const replaced = replaceDocument(document);
    markSaved(document, replaced.past);
    setSelectedId(null);
    setToolMode("build");
    setSavedAt(document.updatedAt);
    setSaveError(null);
    setSaveRetryAvailable(false);
    await dropUntouched(left, document.id);
    await refreshProjects().catch(() => undefined);
  }, [dropUntouched, historyRef, isReady, markSaved, refreshProjects, replaceDocument, setSelectedId, setToolMode, t]);

  const importProject = useCallback(async (source: BuilderDocument) => {
    const [imported] = await withStudioFrames(source);
    const previous = historyRef.current;
    const importOperation = persistQueueRef.current.then(async () => {
      await createImportedProject(previous.document, imported);
      await saveProjectHistory(previous.document, previous.document.updatedAt, previous);
    });
    persistQueueRef.current = importOperation.catch(() => undefined);
    await importOperation;
    const left = historyRef.current;
    const replaced = replaceDocument(imported, true);
    markSaved(replaced.opened, replaced.past);
    setSelectedId(null);
    setToolMode("view");
    setSavedAt(imported.updatedAt);
    setSaveError(null);
    setSaveRetryAvailable(false);
    await dropUntouched(left, imported.id);
    await refreshProjects().catch(() => undefined);
  }, [dropUntouched, historyRef, markSaved, refreshProjects, replaceDocument, setSelectedId, setToolMode]);

  return {
    hasSavedProjectsAtStartup, isSaving, savedAt, saveError, saveRetryAvailable, newProjectError, setSaveError, projects,
    refreshProjects, restoreLastProject, persist, openProject, startNewProject, importProject,
  };
}
