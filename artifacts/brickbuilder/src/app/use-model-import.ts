import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ProjectActions } from './use-project-actions';
import { useI18n } from '@/i18n/I18nProvider';
import { watchForOpenedIOFiles } from '@/platform/io-file-open';

interface UseModelImportOptions {
  projects: ProjectActions;
  /** False while the loading screen replaces the editor and its file input. */
  editorReady: boolean;
}

/** Import and export dialog, native file picker and files opened from outside. */
export function useModelImport({ projects, editorReady }: UseModelImportOptions) {
  const { setProjectMenu, setRestoreMessage } = projects;
  const { t } = useI18n();
  const menuImportInputRef = useRef<HTMLInputElement | null>(null);
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [externalImportFile, setExternalImportFile] = useState<File | null>(null);
  const [menuImportFile, setMenuImportFile] = useState<File | null>(null);
  const [canvasSuspendedForImport, setCanvasSuspendedForImport] = useState(false);
  const importPickerActiveRef = useRef(false);
  const importPickerRestorePendingRef = useRef(false);
  const importPickerRestoreGenerationRef = useRef(0);
  const scheduleImportCanvasRestore = () => {
    if (!importPickerRestorePendingRef.current || document.visibilityState !== "visible") return;
    const generation = ++importPickerRestoreGenerationRef.current;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (generation !== importPickerRestoreGenerationRef.current ||
          !importPickerRestorePendingRef.current || document.visibilityState !== "visible") return;
        importPickerRestorePendingRef.current = false;
        setCanvasSuspendedForImport(false);
      });
    });
  };
  const restoreImportCanvasAfterPicker = () => {
    importPickerActiveRef.current = false;
    importPickerRestorePendingRef.current = true;
    scheduleImportCanvasRestore();
  };
  const [formatsMode, setFormatsMode] = useState<'import' | 'export'>('import');
  useEffect(() => {
    let active = true;
    let listener: { remove(): Promise<void> } | null = null;
    void watchForOpenedIOFiles(
      file => {
        if (!active) return;
        setMenuImportFile(null);
        setExternalImportFile(file);
        setFormatsMode('import');
        setFormatsOpen(true);
        setProjectMenu(false);
      },
      () => {
        if (!active) return;
        setRestoreMessage(t('format.readFailure'));
        window.setTimeout(() => setRestoreMessage(''), 3000);
      },
    ).then(handle => {
      if (!active) { void handle?.remove(); return; }
      listener = handle;
    }).catch(() => {
      if (active) {
        setRestoreMessage(t('format.readFailure'));
        window.setTimeout(() => setRestoreMessage(''), 3000);
      }
    });
    return () => {
      active = false;
      void listener?.remove();
    };
  }, [t]);
  useEffect(() => {
    const restoreAfterPickerDismissal = () => {
      if (!importPickerActiveRef.current) return;
      restoreImportCanvasAfterPicker();
    };
    const restoreWhenVisible = () => {
      if (document.visibilityState === "visible") scheduleImportCanvasRestore();
    };
    window.addEventListener('focus', restoreAfterPickerDismissal);
    document.addEventListener('visibilitychange', restoreWhenVisible);
    return () => {
      window.removeEventListener('focus', restoreAfterPickerDismissal);
      document.removeEventListener('visibilitychange', restoreWhenVisible);
      importPickerRestoreGenerationRef.current++;
      importPickerRestorePendingRef.current = false;
    };
  }, []);
  useEffect(() => {
    const picker = menuImportInputRef.current;
    if (!picker) return;
    const restoreAfterCancel = () => restoreImportCanvasAfterPicker();
    picker.addEventListener('cancel', restoreAfterCancel);
    return () => picker.removeEventListener('cancel', restoreAfterCancel);
  }, [editorReady]);
  const openMenuImportPicker = () => {
    const picker = menuImportInputRef.current;
    if (!picker) return;
    importPickerRestoreGenerationRef.current++;
    importPickerRestorePendingRef.current = false;
    importPickerActiveRef.current = true;
    // Free the 3D renderer before the native file picker backgrounds the preview.
    flushSync(() => {
      setFormatsMode('import');
      setMenuImportFile(null);
      setProjectMenu(false);
      setCanvasSuspendedForImport(true);
    });
    try {
      picker.click();
    } catch {
      restoreImportCanvasAfterPicker();
    }
  };
  const handleMenuImportChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) {
      restoreImportCanvasAfterPicker();
      return;
    }
    importPickerActiveRef.current = false;
    importPickerRestorePendingRef.current = false;
    importPickerRestoreGenerationRef.current++;
    setExternalImportFile(null);
    setMenuImportFile(file);
    setFormatsMode('import');
    setFormatsOpen(true);
  };
  const closeFormats = () => {
    setFormatsOpen(false);
    setExternalImportFile(null);
    setMenuImportFile(null);
    importPickerActiveRef.current = false;
    importPickerRestorePendingRef.current = false;
    importPickerRestoreGenerationRef.current++;
    setCanvasSuspendedForImport(false);
  };
  return {
    menuImportInputRef, formatsOpen, setFormatsOpen, formatsMode, setFormatsMode, menuImportFile,
    externalImportFile, canvasSuspendedForImport, openMenuImportPicker, handleMenuImportChange, closeFormats,
  };
}

export type ModelImport = ReturnType<typeof useModelImport>;
