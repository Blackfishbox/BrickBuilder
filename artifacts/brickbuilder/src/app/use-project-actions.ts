import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import type { BuilderDocument } from '@/features/editor/model';
import type { ModelPreviewer } from '@/features/engine/model-preview';
import { exportModel } from '@/features/formats/adapters';
import { useI18n } from '@/i18n/I18nProvider';
import { isGeneratedProjectName } from '@/i18n/project-name';
import { exportFile } from '@/platform/export-file';
import { loadProjectPreviews, type ProjectSummary, saveProjectPreview } from '@/storage/database';

const NO_PREVIEWS: ReadonlyMap<string, string> = new Map();

interface UseProjectActionsOptions {
  editor: Editor;
  modelPreviewerRef: MutableRefObject<ModelPreviewer | null>;
}

/** Project menu, new and saved projects, and the backup after a failed save. */
export function useProjectActions({ editor, modelPreviewerRef }: UseProjectActionsOptions) {
  const { t } = useI18n();
  const displayedProjectName = isGeneratedProjectName(editor.projectName) ? t("project.new") : editor.projectName;
  const [projectNameDraft, setProjectNameDraft] = useState(editor.projectName);
  const [projectNameEditing, setProjectNameEditing] = useState(false);
  const [warningRefreshRevision, setWarningRefreshRevision] = useState(0);
  const [projectMenu, setProjectMenu] = useState(false);
  const projectMenuOpenerRef = useRef<HTMLButtonElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const [projectPreviews, setProjectPreviews] = useState(NO_PREVIEWS);
  const previewedDocumentRef = useRef<BuilderDocument | null>(null);
  const [deletingProject, setDeletingProject] = useState<ProjectSummary | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [backupExporting, setBackupExporting] = useState(false);
  const [backupExportMessage, setBackupExportMessage] = useState<string | null>(null);
  const [backupExportFailed, setBackupExportFailed] = useState(false);
  const exportStorageFailureBackup = async () => {
    if (backupExporting) return;
    setBackupExporting(true);
    setBackupExportMessage(null);
    setBackupExportFailed(false);
    try {
      const { bytes, filename, mime } = await exportModel(editor.document, "json");
      await exportFile(bytes, filename, mime);
      setBackupExportMessage(t("storage.backupReady", { file: filename }));
    } catch {
      setBackupExportFailed(true);
      setBackupExportMessage(t("storage.exportError"));
    } finally {
      setBackupExporting(false);
    }
  };
  useEffect(() => {
    if (projectMenu) void editor.refreshProjects().catch(() => undefined);
  }, [editor.refreshProjects, projectMenu]);
  // Previews are only in memory while the menu is open. The picture of the open
  // project is renewed here as well, so that building never has to wait for it.
  const currentDocumentRef = useRef(editor.document);
  currentDocumentRef.current = editor.document;
  useEffect(() => {
    if (!projectMenu) { setProjectPreviews(NO_PREVIEWS); return; }
    let active = true;
    const refresh = async () => {
      const previews = await loadProjectPreviews(editor.projects.map(project => project.id));
      if (active) setProjectPreviews(previews);
    };
    void refresh().catch(() => undefined);
    let timer = 0;
    const renew = (attempts: number) => {
      const document = currentDocumentRef.current;
      if (previewedDocumentRef.current === document) return;
      const image = modelPreviewerRef.current?.();
      if (image === undefined) {
        // The model may still be loading.
        if (attempts > 1) timer = window.setTimeout(renew, 600, attempts - 1);
        return;
      }
      previewedDocumentRef.current = document;
      void saveProjectPreview(document.id, image).then(refresh).catch(() => undefined);
    };
    // Let the menu appear first.
    timer = window.setTimeout(renew, 120, 20);
    return () => { active = false; window.clearTimeout(timer); };
  }, [editor.projects, modelPreviewerRef, projectMenu]);
  useEffect(() => {
    if (!projectMenu) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!deletingProject && event.target instanceof Node && !projectMenuRef.current?.contains(event.target)) {
        setProjectMenu(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [deletingProject, projectMenu]);

  const closeProjectMenu = (restoreFocus = false) => {
    setProjectMenu(false);
    if (restoreFocus) projectMenuOpenerRef.current?.focus();
  };

  const startProject = async () => {
    try {
      await editor.startNewProject();
      setConfirmNew(false);
      setProjectMenu(false);
    } catch { /* The project hook reports the failure and keeps this dialog open for retry. */ }
  };

  const openProject = async (id: string) => {
    try {
      const opened = await editor.openProject(id);
      if (opened) setWarningRefreshRevision(revision => revision + 1);
      setProjectMenu(false);
      if (!opened) setRestoreMessage(t("project.notFound"));
    } catch {
      setRestoreMessage(t("project.openFailed"));
    }
    window.setTimeout(() => setRestoreMessage(''), 3000);
  };
  return {
    displayedProjectName, projectNameDraft, setProjectNameDraft, projectNameEditing, setProjectNameEditing,
    warningRefreshRevision, projectMenu, setProjectMenu, projectMenuOpenerRef, projectMenuRef,
    closeProjectMenu, projectPreviews, deletingProject, setDeletingProject, confirmNew, setConfirmNew, restoreMessage, setRestoreMessage, backupExporting,
    backupExportMessage, backupExportFailed, exportStorageFailureBackup, startProject, openProject,
  };
}

export type ProjectActions = ReturnType<typeof useProjectActions>;
