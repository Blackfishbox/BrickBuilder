import { type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import { type BuilderDocument, documentPartCount } from '@/features/editor/model';
import type { ModelPreviewer } from '@/features/engine/model-preview';
import { runWhenIdle } from '@/lib/idle';
import { listProjectPreviewIds, listProjectSummaries, loadProject, loadProjectPreviews, saveProjectPreview } from '@/storage/database';

const NO_PREVIEWS: ReadonlyMap<string, string> = new Map();
/** Input-free time before background work; shorter while the pictures are being looked at. */
const QUIET_MS = 4000;
const QUIET_WHILE_SHOWN_MS = 1000;
const PAUSE_MS = 250;
const MAX_WAITS = 20;

/** Most parts of the open project and the drawn one together, so that weak devices keep memory to spare. */
function partLimit(): number {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  return memory <= 2 ? 1000 : 3000;
}

interface UseProjectPreviewsOptions {
  editor: Editor;
  modelPreviewerRef: MutableRefObject<ModelPreviewer | null>;
  projectMenu: boolean;
  partsOpen: boolean;
  /** Something else is open that may need the memory or the time. */
  paused: boolean;
}

/**
 * Pictures of the saved projects for the project menu. Missing ones, and missing
 * previews of recently used parts, are made while nobody is using the app.
 */
export function useProjectPreviews({ editor, modelPreviewerRef, projectMenu, partsOpen, paused }: UseProjectPreviewsOptions) {
  const [projectPreviews, setProjectPreviews] = useState(NO_PREVIEWS);
  const previewedDocumentRef = useRef<BuilderDocument | null>(null);
  const currentDocumentRef = useRef(editor.document);
  currentDocumentRef.current = editor.document;
  /** Too large or not drawable: not tried again before the next start. */
  const skippedRef = useRef(new Set<string>());
  const menuOpenRef = useRef(projectMenu);
  menuOpenRef.current = projectMenu;
  const projectsRef = useRef(editor.projects);
  projectsRef.current = editor.projects;

  // Pictures are only in memory while the menu is open.
  const refresh = useCallback(async () => {
    if (!menuOpenRef.current) return;
    const previews = await loadProjectPreviews(projectsRef.current.map(project => project.id));
    if (menuOpenRef.current) setProjectPreviews(previews);
  }, []);
  /** False while the open project cannot be drawn. */
  const renewOpenProject = useCallback(async (onlyWhole = false): Promise<boolean> => {
    const document = currentDocumentRef.current;
    if (previewedDocumentRef.current === document) return true;
    const image = modelPreviewerRef.current?.drawOpen(onlyWhole);
    if (image === undefined) return false;
    previewedDocumentRef.current = document;
    await saveProjectPreview(document.id, image);
    await refresh();
    return true;
  }, [modelPreviewerRef, refresh]);

  useEffect(() => {
    if (!projectMenu) { setProjectPreviews(NO_PREVIEWS); return; }
    void refresh().catch(() => undefined);
    let timer = 0;
    const renew = (attempts: number) => {
      void renewOpenProject().then(done => {
        // The model may still be loading.
        if (!done && attempts > 1 && menuOpenRef.current) timer = window.setTimeout(renew, 600, attempts - 1);
      }).catch(() => undefined);
    };
    // Let the menu appear first.
    timer = window.setTimeout(renew, 120, MAX_WAITS);
    return () => window.clearTimeout(timer);
  }, [editor.projects, projectMenu, refresh, renewOpenProject]);

  useEffect(() => {
    if (!editor.isReady || paused) return;
    let waits = 0, partsDone = false;
    const unmounted = new AbortController();
    const drawNext = async (signal: AbortSignal): Promise<number | null> => {
      if (!partsDone) {
        partsDone = true;
        const { restoreSavedPartGeometry } = await import('@/features/parts/saved-part-geometry');
        // Not aborted by input: that would only waste what has been loaded.
        await restoreSavedPartGeometry(unmounted.signal).catch(() => undefined);
        return PAUSE_MS;
      }
      const previewer = modelPreviewerRef.current;
      if (!previewer?.available()) return ++waits < MAX_WAITS ? QUIET_MS : null;
      await renewOpenProject(true);
      const open = currentDocumentRef.current;
      const limit = partLimit() - documentPartCount(open);
      const present = new Set(await listProjectPreviewIds());
      const next = (await listProjectSummaries()).find(project => project.id !== open.id && !present.has(project.id) &&
        project.brickCount > 0 && project.brickCount <= limit && !skippedRef.current.has(project.id));
      if (!next) return null;
      signal.throwIfAborted();
      try {
        const [{ drawProjectPreview }, document] =
          await Promise.all([import('@/features/engine/project-preview'), loadProject(next.id)]);
        signal.throwIfAborted();
        const image = document && await drawProjectPreview(previewer, document, signal);
        if (!image) skippedRef.current.add(next.id);
        else await saveProjectPreview(next.id, image);
      } catch (error) {
        if (signal.aborted) throw error;
        skippedRef.current.add(next.id);
      }
      await refresh();
      return PAUSE_MS;
    };
    const stop = runWhenIdle(drawNext, projectMenu || partsOpen ? QUIET_WHILE_SHOWN_MS : QUIET_MS);
    return () => { stop(); unmounted.abort(); };
  }, [editor.document, editor.isReady, modelPreviewerRef, partsOpen, paused, projectMenu, refresh, renewOpenProject]);

  return projectPreviews;
}
