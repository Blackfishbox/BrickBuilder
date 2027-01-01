import { useState } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { Download, LoaderCircle, Trash2 } from 'lucide-react';
import { exportModel } from '@/features/formats/adapters';
import { useI18n } from '@/i18n/I18nProvider';
import { errorText } from '@/i18n/error-text';
import { isGeneratedProjectName } from '@/i18n/project-name';
import { exportFile } from '@/platform/export-file';
import { type ProjectSummary, loadProject } from '@/storage/database';
import { ProjectDeletedCacheCleanupError, removeStoredProject } from '@/storage/management';
import '@/features/storage/storage-manager.css';

interface DeleteProjectDialogProps {
  project: ProjectSummary;
  currentProjectId: string;
  onClose(): void;
  onDeleted(): Promise<unknown>;
}

/** Asks before a project of the project menu is deleted and offers a backup first. */
export default function DeleteProjectDialog({ project, currentProjectId, onClose, onDeleted }: DeleteProjectDialogProps) {
  const { locale, t } = useI18n();
  const [busy, setBusy] = useState<'export' | 'delete' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const name = isGeneratedProjectName(project.name) ? t('project.new') : project.name;
  const run = async (action: 'export' | 'delete', task: () => Promise<void>, fallback: string) => {
    setBusy(action); setMessage(''); setError('');
    try { await task(); }
    catch (reason) { setError(errorText(reason, locale, fallback)); }
    finally { setBusy(null); }
  };
  const backup = () => run('export', async () => {
    const document = await loadProject(project.id);
    if (!document) throw new Error(t('storage.notFound'));
    const { bytes, filename, mime } = await exportModel(document, 'json');
    await exportFile(bytes, filename, mime);
    setMessage(t('storage.backupReady', { file: filename }));
  }, t('storage.exportError'));
  const remove = () => run('delete', async () => {
    try { await removeStoredProject(project.id, currentProjectId); }
    // The project is gone; its leftover PDF progress can be cleared in the storage overview.
    catch (reason) { if (!(reason instanceof ProjectDeletedCacheCleanupError)) throw reason; }
    await onDeleted().catch(() => undefined);
    onClose();
  }, t('storage.actionError'));
  return (
    <AlertDialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="sm-overlay" />
        <AlertDialog.Content className="confirm-card app-dialog-surface sm-confirm" data-testid="dialog-delete-project"
          onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}>
          <div className="confirm-icon"><Trash2 size={20} /></div>
          <AlertDialog.Title asChild><h2>{t('storage.deleteProjectTitle')}</h2></AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="sm-confirm-copy"><p>{t('project.deleteWarning', { name })}</p></div>
          </AlertDialog.Description>
          <button type="button" className="sm-btn sm-ghost sm-wide" onClick={() => void backup()} disabled={busy !== null}
            data-testid="button-delete-project-backup">
            {busy === 'export' ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />} {t('project.deleteBackup')}
          </button>
          {message && <p className="sm-note" role="status">{message}</p>}
          {error && <div className="fmt-error sm-error" role="alert">{error}</div>}
          <div className="confirm-actions">
            <AlertDialog.Cancel asChild>
              <button type="button" className="cancel-button" disabled={busy !== null}>{t('storage.cancel')}</button>
            </AlertDialog.Cancel>
            <button type="button" className="confirm-button sm-confirm-go" onClick={() => void remove()} disabled={busy !== null}
              data-testid="button-confirm-delete-project">
              {busy === 'delete' ? <><LoaderCircle className="spin" size={14} /> {t('storage.running')}</> : t('storage.deleteForever')}
            </button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
