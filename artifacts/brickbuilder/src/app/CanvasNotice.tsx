import { AlertTriangle, Download, RotateCcw } from 'lucide-react';
import type { Editor } from './editor-types';
import type { ProjectActions } from './use-project-actions';
import { errorText } from '@/i18n/error-text';
import { useI18n } from '@/i18n/I18nProvider';

export const isFullStorage = (error: string) => /quota|QUOTA_EXCEEDED|disk is full/i.test(error);

/**
 * Failed saving above the model. The save status of the side column is out of sight on phones,
 * where nobody would notice that the work is about to be lost.
 */
export default function CanvasNotice({ editor, projects }: { editor: Editor; projects: ProjectActions }) {
  const { locale, t } = useI18n();
  const { restoreMessage, backupExporting, backupExportMessage, backupExportFailed, exportStorageFailureBackup } = projects;
  const { saveError, saveRetryAvailable, isSaving } = editor;
  if (!saveError) {
    return restoreMessage
      ? <p role="status" className="canvas-notice" data-testid="status-canvas-restore">{restoreMessage}</p>
      : null;
  }
  const full = isFullStorage(saveError);
  return (
    <div role="alert" className="canvas-notice canvas-notice-error" data-testid="status-canvas-save-error">
      <AlertTriangle size={20} aria-hidden="true" />
      <div>
        <strong>{saveRetryAvailable ? t("save.failedTitle") : errorText(saveError, locale)}</strong>
        {saveRetryAvailable && <p>{full ? t("save.storageFull") : errorText(saveError, locale)}</p>}
        {backupExportMessage && <p role={backupExportFailed ? "alert" : "status"}>{backupExportMessage}</p>}
        {saveRetryAvailable && <div className="canvas-notice-actions">
          <button type="button" onClick={() => void editor.save().catch(() => undefined)} disabled={isSaving}
            data-testid="button-canvas-retry-save">
            <RotateCcw size={15} aria-hidden="true" />{t(isSaving ? "save.retrying" : "save.retry")}
          </button>
          <button type="button" onClick={() => void exportStorageFailureBackup()} disabled={backupExporting}
            data-testid="button-canvas-save-backup">
            <Download size={15} aria-hidden="true" />{t(backupExporting ? "storage.running" : "storage.backupJson")}
          </button>
        </div>}
      </div>
    </div>
  );
}
