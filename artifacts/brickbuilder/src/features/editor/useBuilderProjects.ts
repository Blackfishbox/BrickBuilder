import { useCallback, useEffect, useRef, useState } from "react";
import type { BuilderDocument } from "./model";
import { createEmptyDocument } from "./model";
import type { BuilderCore } from "./useBuilderCore";
import {
  createImportedProject,
  listProjectSummaries,
  loadCurrentProject,
  loadProject,
  requestPersistentStorage,
  saveProject,
  type ProjectSummary,
} from "@/storage/database";
import { ensureCatalog } from "../catalog/client";
import { refreshedCatalogModel } from "../catalog/refresh-model";
import { preloadSoundEffect } from "@/platform/sound-effects";

export function useBuilderProjects(core: BuilderCore) {
  const { history, historyRef, isReady, setIsReady, replaceDocument, setToolMode, setSelectedId, t } = core;
  const [hasSavedProjectsAtStartup, setHasSavedProjectsAtStartup] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const lastSavedDocumentRef = useRef<BuilderDocument | null>(null);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activePersistCountRef = useRef(0);

  const refreshProjects = useCallback(async () => {
    const savedProjects = await listProjectSummaries();
    setProjects(savedProjects);
    return savedProjects;
  }, []);

  const enqueueSave = useCallback((document: BuilderDocument) => {
    const saveOperation = persistQueueRef.current.then(() => saveProject(document));
    persistQueueRef.current = saveOperation.catch(() => undefined);
    return saveOperation;
  }, []);

  const restoreLastProject = useCallback(async (): Promise<boolean> => {
    let restored = false;
    try {
      const catalogReady = ensureCatalog().catch(() => undefined);
      const stored = await loadCurrentProject();
      setHasSavedProjectsAtStartup(!!stored);
      if (stored?.imported) await catalogReady;
      if (stored) {
        const opened = stored.imported ? { ...stored, imported: refreshedCatalogModel(stored.imported) } : stored;
        const replaced = replaceDocument(opened, true);
        lastSavedDocumentRef.current = replaced.opened;
        setToolMode(stored.imported || stored.bricks.length ? "view" : "build");
        setSavedAt(stored.updatedAt);
        restored = true;
      } else {
        replaceDocument(createEmptyDocument());
        lastSavedDocumentRef.current = null;
        setToolMode("build");
      }
      await requestPersistentStorage();
      setSaveError(null);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Projekt konnte nicht geladen werden.");
      replaceDocument(createEmptyDocument());
      lastSavedDocumentRef.current = null;
      setToolMode("build");
    } finally {
      setIsReady(true);
    }
    await refreshProjects().catch(() => undefined);
    return restored;
  }, [historyRef, refreshProjects, replaceDocument, setIsReady, setToolMode]);

  useEffect(() => {
    preloadSoundEffect("brickPlacement");
    preloadSoundEffect("modelLoaded");
    void restoreLastProject();
  }, [restoreLastProject]);

  const persist = useCallback(async () => {
    if (!isReady) return;
    activePersistCountRef.current += 1;
    setIsSaving(true);
    const snapshot = core.documentRef.current;
    const saveOperation = enqueueSave(snapshot);
    try {
      await saveOperation;
      lastSavedDocumentRef.current = snapshot;
      setSavedAt(new Date().toISOString());
      setSaveError(null);
      await refreshProjects().catch(() => undefined);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Speichern fehlgeschlagen.");
      throw error;
    } finally {
      activePersistCountRef.current -= 1;
      if (activePersistCountRef.current === 0) setIsSaving(false);
    }
  }, [core.documentRef, enqueueSave, isReady, refreshProjects]);

  useEffect(() => {
    if (!isReady || history.document === lastSavedDocumentRef.current) return;
    const timeout = window.setTimeout(() => void persist().catch(() => undefined), 450);
    return () => window.clearTimeout(timeout);
  }, [history.document, isReady, persist]);

  const openProject = useCallback(async (id: string) => {
    const project = await loadProject(id);
    if (!project) return false;
    await enqueueSave(historyRef.current.document);
    const refreshed = project.imported ? { ...project, imported: refreshedCatalogModel(project.imported) } : project;
    await enqueueSave(refreshed);
    const replaced = replaceDocument(refreshed, true);
    lastSavedDocumentRef.current = replaced.opened;
    setSavedAt(project.updatedAt);
    setSelectedId(null);
    setToolMode("view");
    await refreshProjects();
    return true;
  }, [enqueueSave, historyRef, refreshProjects, replaceDocument, setSelectedId, setToolMode]);

  const startNewProject = useCallback(async () => {
    if (isReady) await saveProject(historyRef.current.document);
    const document = createEmptyDocument();
    replaceDocument(document);
    lastSavedDocumentRef.current = null;
    setSelectedId(null);
    setToolMode("build");
    await saveProject(document);
    lastSavedDocumentRef.current = document;
    setSavedAt(document.updatedAt);
    await refreshProjects();
  }, [historyRef, isReady, refreshProjects, replaceDocument, setSelectedId, setToolMode]);

  const importProject = useCallback(async (imported: BuilderDocument) => {
    await createImportedProject(historyRef.current.document, imported);
    const replaced = replaceDocument(imported, true);
    lastSavedDocumentRef.current = replaced.opened;
    setSelectedId(null);
    setToolMode("view");
    setSavedAt(imported.updatedAt);
    setSaveError(null);
    await refreshProjects().catch(() => undefined);
  }, [historyRef, refreshProjects, replaceDocument, setSelectedId, setToolMode]);

  return {
    hasSavedProjectsAtStartup, isSaving, savedAt, saveError, setSaveError, projects,
    refreshProjects, restoreLastProject, persist, openProject, startNewProject, importProject,
  };
}
