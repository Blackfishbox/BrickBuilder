import { errorText } from "@/i18n/error-text";
import { useCallback, useEffect, useRef, useState } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Archive, Database, Download, HardDrive, Image, LoaderCircle, Lock, Package, Shapes, Trash2 } from 'lucide-react';
import { DialogCloseButton } from '@/components/ui/dialog';
import {
  getStorageOverview,
  clearProjectPdfResumeData,
  clearRemovableStorage,
  ProjectDeletedCacheCleanupError,
  removeGeometrySnapshot,
  removeInstalledPackage,
  removeStoredProject,
  retryProjectPdfCacheCleanup,
  type StorageEntry,
  type StorageOverview,
} from '@/storage/management';
import { loadProject } from '@/storage/database';
import { clearPartImages, MAX_PART_IMAGE_BYTES } from '@/storage/part-images';
import { exportModel } from '@/features/formats/adapters';
import './storage-manager.css';
import { exportFile } from '@/platform/export-file';
import { useI18n } from '@/i18n/I18nProvider';
import { isGeneratedProjectName } from '@/i18n/project-name';
import { translate, translatePlural, type Locale } from '@/i18n/messages';

interface Props {
  currentProjectId: string;
  onClose: () => void;
  onProjectsChanged: () => Promise<unknown>;
}

type Pending = { kind: 'project' | 'package' | 'pdf-progress'; entry: StorageEntry } | { kind: 'all' } | null;

export function formatBytes(bytes: number, locale: Locale = 'en'): string {
  if (!Number.isFinite(bytes) || bytes < 0) return translate(locale, 'storage.unknown');
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

const sum = (list: StorageEntry[]) => list.reduce((total, item) => total + item.bytes, 0);

export default function StorageManager({ currentProjectId, onClose, onProjectsChanged }: Props) {
  const { locale, t } = useI18n();
  const displayEntryName = (name: string) => isGeneratedProjectName(name) ? t('project.new') : name;
  const localizeBulkCounts = (counts: { projects: number; packages: number; snapshots: number; catalogSnapshots: number }) => ({
    projects: translatePlural(locale, 'storage.clearCount.projects', counts.projects),
    packages: translatePlural(locale, 'storage.clearCount.packages', counts.packages),
    snapshots: translatePlural(locale, 'storage.clearCount.snapshots', counts.snapshots),
    catalogSnapshots: translatePlural(locale, 'storage.clearCount.catalogs', counts.catalogSnapshots),
  });
  const [overview, setOverview] = useState<StorageOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<Pending>(null);
  const [confirmError, setConfirmError] = useState('');
  const alive = useRef(true);
  const lock = useRef(false);
  const loadToken = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    const token = ++loadToken.current;
    setLoading(true); setLoadError('');
    try {
      const next = await getStorageOverview(locale);
      if (alive.current && token === loadToken.current) setOverview(next);
    } catch (error) {
      if (alive.current && token === loadToken.current) setLoadError(errorText(error, locale, t('storage.loadError')));
    } finally {
      if (alive.current && token === loadToken.current) setLoading(false);
    }
  }, [locale, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  const exportProject = async (entry: StorageEntry) => {
    if (exportingId) return;
    setExportingId(entry.id); setActionError(''); setConfirmError('');
    try {
      const document = await loadProject(entry.id);
      if (!document) throw new Error(t('storage.notFound'));
      const { bytes, filename, mime } = await exportModel(document, 'json');
      await exportFile(bytes, filename, mime);
      if (alive.current) setNotice(t('storage.backupReady', { file: filename }));
    } catch (error) {
      const text = errorText(error, locale, t('storage.exportError'));
      if (alive.current) { if (pending) setConfirmError(text); else setActionError(text); }
    } finally {
      if (alive.current) setExportingId(null);
    }
  };

  const run = async (
    id: string,
    task: () => Promise<unknown>,
    done: string | ((result: unknown) => string),
    inDialog: boolean,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusyId(id); setActionError(''); setConfirmError(''); setNotice('');
    try {
      const result = await task();
      if (!alive.current) return;
      setPending(null);
      setNotice(typeof done === 'function' ? done(result) : done);
      await refresh();
    } catch (error) {
      if (error instanceof ProjectDeletedCacheCleanupError) {
        if (alive.current) {
          const projectName = pending?.kind === 'project' && pending.entry.id === error.projectId
            ? displayEntryName(pending.entry.name) : t('project.new');
          setPending(null);
          setActionError('');
          setNotice(t('storage.projectDeletedCacheCleanupFailed', { name: projectName }));
          await Promise.all([
            onProjectsChanged().catch(() => undefined),
            refresh(),
          ]);
        }
        return;
      }
      const text = errorText(error, locale, t('storage.actionError'));
      if (alive.current) { if (inDialog) setConfirmError(text); else setActionError(text); }
    } finally {
      lock.current = false;
      if (alive.current) setBusyId(null);
    }
  };

  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === 'all') {
      void run('all', async () => {
        const removed = await clearRemovableStorage(currentProjectId);
        if (removed.projects > 0) await onProjectsChanged().catch(() => undefined);
        return removed;
      }, (result) => {
        const removed = result as { projects: number; packages: number; snapshots: number; catalogSnapshots: number };
        return t('storage.allRemoved', localizeBulkCounts(removed));
      }, true);
      return;
    }
    const { kind, entry } = pending;
    if (kind === 'project') {
      void run(entry.id, async () => {
        await removeStoredProject(entry.id, currentProjectId);
        await onProjectsChanged().catch(() => undefined);
      }, t('storage.projectDeleted', { name: displayEntryName(entry.name) }), true);
    } else if (kind === 'pdf-progress') {
      void run(entry.id, () => clearProjectPdfResumeData(entry.id, locale),
        t('storage.pdfProgressCleared', { name: displayEntryName(entry.name) }), true);
    } else {
      void run(entry.id, () => removeInstalledPackage(entry.id), t('storage.packageRemoved', { name: entry.name }), true);
    }
  };

  const removeSnapshot = (entry: StorageEntry) =>
    void run(entry.id, () => removeGeometrySnapshot(entry.id), t('storage.snapshotRemoved', { name: entry.name }), false);

  const retryPdfCleanup = async (cleanupRetry: { projectId: string; projectName: string }) => {
    if (lock.current) return;
    lock.current = true;
    setBusyId(cleanupRetry.projectId);
    setActionError('');
    setNotice('');
    try {
      await retryProjectPdfCacheCleanup(cleanupRetry.projectId);
      if (alive.current) {
        setNotice(t('storage.pdfProgressCleanupRetried', { name: cleanupRetry.projectName }));
        await refresh();
      }
    } catch {
      if (alive.current) {
        setNotice(t('storage.pdfProgressCleanupRetryFailed', { name: cleanupRetry.projectName }));
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusyId(null);
    }
  };

  const busy = busyId !== null || exportingId !== null;
  const browser = overview?.browser;
  const removableProjects = overview?.projects.filter(entry => entry.id !== currentProjectId) ?? [];
  const removablePackages = overview?.packages ?? [];
  const removableSnapshots = overview?.snapshots ?? [];
  const removableCatalogSnapshots = overview?.catalogSnapshots ?? [];
  const removableCount = removableProjects.length + removablePackages.length + removableSnapshots.length + removableCatalogSnapshots.length;
  const removableBytes = sum(removableProjects) + sum(removablePackages) + sum(removableSnapshots) + sum(removableCatalogSnapshots);
  const hasUsage = typeof browser?.usage === 'number' && Number.isFinite(browser.usage);
  const hasQuota = typeof browser?.quota === 'number' && Number.isFinite(browser.quota) && browser.quota > 0;
  const ratio = hasUsage && hasQuota ? Math.min(1, browser!.usage! / browser!.quota!) : null;

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
    <div className="drawer-scrim sm-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget && !pending) onClose(); }}>
      <Dialog.Content asChild aria-describedby={undefined} onInteractOutside={(event) => event.preventDefault()} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }}>
      <section className="parts-drawer sm-drawer app-dialog-surface rise-in" role="dialog" aria-modal="true" aria-labelledby="sm-title" data-testid="dialog-storage">
        <div className="drawer-handle" />
        <div className="drawer-heading">
          <Dialog.Title asChild><h2 id="sm-title">{t('storage.title')}</h2></Dialog.Title>
          <div className="sm-head-actions">
            <DialogCloseButton onClick={onClose} label={t('storage.close')} data-testid="button-close-storage" />
          </div>
        </div>

        <div className="dialog-scroll-content sm-scroll-content" data-testid="storage-scroll-content">
        <div className="sm-gauge" data-testid="status-browser-storage">
          <div className="sm-gauge-top">
            <HardDrive size={17} />
            <div>
              <strong>{t('storage.browserTitle')}</strong>
              {loading && !overview ? <span className="sm-skel sm-skel-line" /> : hasUsage ? (
                <span data-testid="text-browser-usage">{t('storage.used', { used: formatBytes(browser!.usage!, locale) })}{hasQuota ? t('storage.ofApprox', { size: formatBytes(browser!.quota!, locale) }) : ''}</span>
              ) : (
                <span data-testid="text-browser-usage-unavailable">{t('storage.unavailable')}{browser?.error ? ` (${browser.error})` : ''}</span>
              )}
            </div>
          </div>
          {ratio !== null && <div className="sm-bar" role="progressbar" aria-label={t('storage.usedAria')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}><i style={{ transform: `scaleX(${Math.max(ratio, 0.01)})` }} /></div>}
          <p>{t('storage.browserInfo')}</p>
        </div>

        <div className="sm-warning" role="note">
          <AlertTriangle size={16} />
          <p>{t('storage.backupWarning')}</p>
        </div>

        {overview && removableCount > 0 && (
          <div className="sm-clear-all">
            <div>
              <strong>{t('storage.clearAllTitle')}</strong>
              <span>{t('storage.clearAllInfo', { count: removableCount, size: formatBytes(removableBytes, locale) })}</span>
            </div>
            <button type="button" className="sm-btn sm-danger" onClick={() => { setConfirmError(''); setPending({ kind: 'all' }); }} disabled={busy} data-testid="button-clear-removable-storage">
              <Trash2 size={14} /> {t('storage.clearAll')}
            </button>
          </div>
        )}

        {notice && <div className="sm-notice" role="status" data-testid="status-storage-notice">
          {notice}
        </div>}
        {actionError && <div className="fmt-error sm-error" role="alert" data-testid="status-storage-error">{actionError}</div>}
        {overview?.pendingPdfCacheCleanups.map((cleanup) => {
          const name = displayEntryName(cleanup.projectName) || t('project.new');
          return (
            <div className="sm-notice sm-cleanup-retry" role="alert" key={cleanup.projectId}>
              <span>{t('storage.projectDeletedCacheCleanupFailed', { name })}</span>
              <button type="button" className="sm-btn sm-ghost" onClick={() => void retryPdfCleanup(cleanup)}
                disabled={busy} data-testid={`button-retry-pdf-cleanup-${cleanup.projectId}`}>
                {busyId === cleanup.projectId ? <LoaderCircle className="spin" size={14} /> : null}
                {t('storage.retry')}
              </button>
            </div>
          );
        })}

        {loadError && !loading ? (
          <div className="sm-state" role="alert" data-testid="status-storage-load-error">
            <AlertTriangle size={20} /><strong>{t('storage.overviewUnavailable')}</strong><span>{loadError}</span>
            <button type="button" className="cancel-button sm-btn" onClick={() => void refresh()} data-testid="button-retry-storage">{t('storage.retry')}</button>
          </div>
        ) : loading && !overview ? (
          <div className="sm-loading" aria-busy="true" data-testid="status-storage-loading">
            {[0, 1, 2].map((n) => <div key={n} className="sm-skel sm-skel-row" />)}
            <span className="sr-only">{t('storage.loading')}</span>
          </div>
        ) : overview && (
          <>
            <Group index="01" icon={<Database size={15} />} title={t('storage.projects')} entries={overview.projects} empty={t('storage.noProjects')} locale={locale}>
              {(entry) => {
                const active = entry.id === currentProjectId;
                return (
                  <>
                    <button type="button" className="sm-btn sm-ghost" onClick={() => void exportProject(entry)} disabled={exportingId !== null} data-testid={`button-export-project-${entry.id}`}>
                      {exportingId === entry.id ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />} {t('storage.backupJson')}
                    </button>
                    {active ? (
                      <span className="sm-active" data-testid={`status-active-project-${entry.id}`}><Lock size={13} /> {t('storage.openDelete')}</span>
                    ) : (
                      <button type="button" className="sm-btn sm-danger" onClick={() => { setConfirmError(''); setPending({ kind: 'project', entry }); }} disabled={busy} data-testid={`button-delete-project-${entry.id}`}>
                        <Trash2 size={14} /> {t('storage.delete')}
                      </button>
                    )}
                    {overview.projects.find(project => project.id === entry.id)?.pdfResumeCache !== false && (
                      <button type="button" className="sm-btn sm-ghost" onClick={() => {
                        setConfirmError('');
                        setPending({ kind: 'pdf-progress', entry });
                      }} disabled={busy} data-testid={`button-clear-pdf-progress-${entry.id}`}>
                        {busyId === entry.id ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}
                        {t('storage.clearPdfProgressAction')}
                      </button>
                    )}
                  </>
                );
              }}
            </Group>
            <Group index="02" icon={<Package size={15} />} title={t('storage.packages')} entries={overview.packages} empty={t('storage.noPackages')} locale={locale}>
              {(entry) => (
                <button type="button" className="sm-btn sm-danger" onClick={() => { setConfirmError(''); setPending({ kind: 'package', entry }); }} disabled={busy} data-testid={`button-remove-package-${entry.id}`}>
                  <Trash2 size={14} /> {t('storage.remove')}
                </button>
              )}
            </Group>
            <Group index="03" icon={<Shapes size={15} />} title={t('storage.snapshots')} entries={overview.snapshots} empty={t('storage.noSnapshots')} note={t('storage.snapshotInfo')} locale={locale}>
              {(entry) => (
                <button type="button" className="sm-btn sm-ghost" onClick={() => removeSnapshot(entry)} disabled={busy} data-testid={`button-remove-snapshot-${entry.id}`}>
                  {busyId === entry.id ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />} {t('storage.remove')}
                </button>
              )}
            </Group>
            <Group index="04" icon={<Archive size={15} />} title={t('storage.catalogSnapshots')} entries={overview.catalogSnapshots} empty={t('storage.noCatalogSnapshots')} note={t('storage.catalogCacheInfo')} locale={locale}>
              {() => <span className="sm-cached-note">{t('storage.clearAllOnly')}</span>}
            </Group>
            <section className="sm-group" aria-labelledby="sm-group-05" data-testid="status-part-image-storage">
              <h3 id="sm-group-05">
                <span>05</span><Image size={15} />{t('storage.partImagesTitle')}
                <em>{t('storage.approx', { size: formatBytes(overview.partImages.bytes, locale) })}</em>
              </h3>
              <p className="sm-note">{t('storage.partImagesInfo', { size: formatBytes(MAX_PART_IMAGE_BYTES, locale) })}</p>
              {overview.partImages.count > 0 && <button type="button" className="sm-btn sm-ghost" disabled={busy}
                onClick={() => void run('part-images', clearPartImages, t('storage.partImagesRemoved'), false)}
                data-testid="button-remove-part-images">
                {busyId === 'part-images' ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />} {t('storage.remove')}
              </button>}
            </section>
            <section className="sm-group" aria-labelledby="sm-group-06" data-testid="status-pdf-resume-storage">
              <h3 id="sm-group-06">
                <span>06</span><Database size={15} />{t('storage.pdfResumeDataTitle')}
                <em data-testid="text-pdf-resume-storage-total">
                  {overview.pdfResumeData.bytes !== undefined
                    ? t('storage.approx', { size: formatBytes(overview.pdfResumeData.bytes, locale) })
                    : t('storage.unavailable')}
                </em>
              </h3>
              <p className="sm-note">
                {overview.pdfResumeData.error ?? t('storage.pdfResumeDataInfo')}
              </p>
            </section>
          </>
        )}
        </div>
      </section>
      </Dialog.Content>

      <AlertDialog.Root open={pending !== null} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="sm-overlay" />
          <AlertDialog.Content className="confirm-card app-dialog-surface sm-confirm" onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} data-testid="dialog-confirm-storage">
            <div className="confirm-icon"><Trash2 size={20} /></div>
            <AlertDialog.Title asChild>
              <h2>
                {pending?.kind === 'all' ? t('storage.clearAllConfirmTitle')
                  : pending?.kind === 'project' ? t('storage.deleteProjectTitle')
                    : pending?.kind === 'pdf-progress' ? t('storage.clearPdfProgressTitle') : t('storage.removePackageTitle')}
              </h2>
            </AlertDialog.Title>
            <AlertDialog.Description asChild>
              {pending?.kind === 'all' ? (
                <div className="sm-confirm-copy">
                  <p>{t('storage.clearAllWarning', {
                    ...localizeBulkCounts({
                      projects: removableProjects.length,
                      packages: removablePackages.length,
                      snapshots: removableSnapshots.length,
                      catalogSnapshots: removableCatalogSnapshots.length,
                    }),
                    size: formatBytes(removableBytes, locale),
                  })}</p>
                  <p>{t('storage.clearAllProtected')}</p>
                </div>
              ) : pending?.kind === 'project' ? (
                <div className="sm-confirm-copy">
                  <p>{t('storage.deleteProjectWarning', { name: displayEntryName(pending.entry.name), size: formatBytes(pending.entry.bytes, locale) })}</p>
                  <p>{t('storage.backupFirst')}</p>
                </div>
              ) : pending?.kind === 'pdf-progress' ? (
                <div className="sm-confirm-copy">
                  <p>{t('storage.clearPdfProgressWarning', { name: displayEntryName(pending.entry.name) })}</p>
                </div>
              ) : (
                <div className="sm-confirm-copy">
                  <p>{t('storage.packageWarning', { name: pending?.entry.name ?? '' })}</p>
                  <p>{t('storage.savedResources')}</p>
                </div>
              )}
            </AlertDialog.Description>
            {pending?.kind === 'project' && (
              <button type="button" className="sm-btn sm-ghost sm-wide" onClick={() => void exportProject(pending.entry)} disabled={exportingId !== null || busy} data-testid="button-confirm-export-project">
                {exportingId ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />} {t('storage.downloadJson')}
              </button>
            )}
            {confirmError && <div className="fmt-error sm-error" role="alert" data-testid="status-confirm-error">{confirmError}</div>}
            <div className="confirm-actions">
              <AlertDialog.Cancel asChild>
                <button type="button" className="cancel-button" disabled={busy} data-testid="button-cancel-storage-action">{t('storage.cancel')}</button>
              </AlertDialog.Cancel>
              <button type="button" className="confirm-button sm-confirm-go" onClick={confirmPending} disabled={busy} data-testid="button-confirm-storage-action">
                {busy ? <><LoaderCircle className="spin" size={14} /> {t('storage.running')}</> : pending?.kind === 'all' ? t('storage.clearAll') : pending?.kind === 'project' ? t('storage.deleteForever') : pending?.kind === 'pdf-progress' ? t('storage.clearPdfProgressAction') : t('storage.remove')}
              </button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
    </Dialog.Root>
  );
}

function Group({ index, icon, title, entries, empty, note, children, locale }: {
  index: string; icon: React.ReactNode; title: string; entries: StorageEntry[]; empty: string; note?: string;
  locale: 'en' | 'de';
  children: (entry: StorageEntry) => React.ReactNode;
}) {
  const { t } = useI18n();
  const displayEntryName = (name: string) => isGeneratedProjectName(name) ? t('project.new') : name;
  return (
    <section className="sm-group" aria-labelledby={`sm-group-${index}`}>
      <h3 id={`sm-group-${index}`}><span>{index}</span>{icon}{title}<em data-testid={`text-storage-total-${index}`}>{t('storage.approx', { size: formatBytes(sum(entries), locale) })}</em></h3>
      {note && <p className="sm-note">{note}</p>}
      {entries.length ? (
        <ul>
          {entries.map((entry) => (
            <li key={entry.id} className="sm-row" data-testid={`row-storage-${entry.id}`}>
              <div className="sm-row-copy"><strong>{displayEntryName(entry.name) || t('storage.noName')}</strong><small>{entry.detail}</small></div>
              <span className="sm-size">{t('storage.approx', { size: formatBytes(entry.bytes, locale) })}</span>
              <div className="sm-row-actions">{children(entry)}</div>
            </li>
          ))}
        </ul>
      ) : <div className="sm-empty">{empty}</div>}
    </section>
  );
}
