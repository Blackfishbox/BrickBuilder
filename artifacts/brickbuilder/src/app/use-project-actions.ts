import { useEffect, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import { exportModel } from '@/features/formats/adapters';
import { useI18n } from '@/i18n/I18nProvider';
import { isGeneratedProjectName } from '@/i18n/project-name';
import { exportFile } from '@/platform/export-file';
import type { ProjectSummary } from '@/storage/database';

interface UseProjectActionsOptions {
  editor: Editor;
}

/** Project menu, new and saved projects, and the backup after a failed save. */
export function useProjectActions({ editor }: UseProjectActionsOptions) {
  const { t } = useI18n();
  const displayedProjectName = isGeneratedProjectName(editor.projectName) ? t("project.new") : editor.projectName;
  const [projectNameDraft, setProjectNameDraft] = useState(editor.projectName);
  const [projectNameEditing, setProjectNameEditing] = useState(false);
  const [warningRefreshRevision, setWarningRefreshRevision] = useState(0);
  const [projectMenu, setProjectMenu] = useState(false);
  const projectMenuOpenerRef = useRef<HTMLButtonElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const [deletingProject, setDeletingProject] = useState<ProjectSummary | null>(null);
  const [newProjectFailed, setNewProjectFailed] = useState(false);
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
    // The current model stays saved, so there is nothing to confirm.
    setProjectMenu(false);
    try {
      await editor.startNewProject();
      setNewProjectFailed(false);
    } catch { setNewProjectFailed(true); }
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
    closeProjectMenu, deletingProject, setDeletingProject, newProjectFailed, setNewProjectFailed, restoreMessage, setRestoreMessage, backupExporting,
    backupExportMessage, backupExportFailed, exportStorageFailureBackup, startProject, openProject,
  };
}

export type ProjectActions = ReturnType<typeof useProjectActions>;
