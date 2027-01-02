import { errorText } from "@/i18n/error-text";
import { Fragment, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useAndroidBackLayer } from "@/platform/android-back";
import { ViewExportError, type ViewExporter, type ViewFormat, type ViewExportProgress } from '../engine/view-export';
import { AlertTriangle, ChevronDown, Download, FileUp, LoaderCircle, Star } from 'lucide-react';
import { DialogCloseButton } from '@/components/ui/dialog';
import type { BuilderDocument } from '@/features/editor/model';
import type { ImportedModel } from './types';
import { exportModel, importModelFile, preflightModelFile, validateImportFile } from './adapters';
import { ImportFileDetails, partsSummary, Report } from './ImportReport';
import { importNeedsReview } from './import-diagnostics';
import type { GeometryProgress } from './online-geometry';
import type { ModelImportPreflight } from './preflight';
import { BrickLinkExportError, type PartsListIssue } from './bricklink/export';
import './format-dialog.css';
import { exportFile } from '@/platform/export-file';
import { importFileAccept } from '@/platform/import-file';
import { isAndroidBuild, storedGeometryConsent } from '@/features/privacy/geometry-consent';
import { displayColorName } from '@/features/catalog/color-evidence';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageId } from '@/i18n/messages';
import { localizedImportError, localizedImportIssue } from './issue-message';
import { usePremium } from '../premium/usePremium';
import { canExportPhoto, requirePhotoExportAccess } from '../premium/photo-export-access';

type ExportFormat = 'json' | 'ldr' | 'mpd' | 'io' | 'bricklink';
type WithImported = BuilderDocument & { imported?: ImportedModel };

interface FileExport { format: ExportFormat; label: MessageId; note: MessageId }
const BACKUP_EXPORTS: FileExport[] = [
  { format: 'json', label: 'format.jsonLabel', note: 'format.jsonNote' },
];
const PROGRAM_EXPORTS: FileExport[] = [
  { format: 'io', label: 'format.ioLabel', note: 'format.ioNote' },
  { format: 'bricklink', label: 'format.bricklinkLabel', note: 'format.bricklinkNote' },
  { format: 'mpd', label: 'format.mpdLabel', note: 'format.mpdNote' },
  { format: 'ldr', label: 'format.ldrLabel', note: 'format.ldrNote' },
];

interface Props {
  viewExporterRef?: MutableRefObject<ViewExporter | null>;
  document: BuilderDocument;
  initialMode?: 'import' | 'export';
  initialFile?: File | null;
  autoImportInitialFile?: boolean;
  onClose(): void;
  onUnlockPremium?(): void;
  onImport(document: BuilderDocument): Promise<void>;
}

export default function FormatDialog({ document, viewExporterRef, initialMode = 'import', initialFile = null,
  autoImportInitialFile = false, onClose, onImport, onUnlockPremium }: Props) {
  const { t, locale } = useI18n();
  const premium = usePremium();
  const photoLocked = isAndroidBuild() && !premium.active;
  const [preview, setPreview] = useState<BuilderDocument | null>(null);
  const [preflight, setPreflight] = useState<ModelImportPreflight | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState<ExportFormat | ViewFormat | null>(null);
  const [rendered, setRendered] = useState(false);
  const [viewProgress, setViewProgress] = useState<ViewExportProgress | null>(null);
  const [viewCancelled, setViewCancelled] = useState(false);
  const viewController = useRef<AbortController | null>(null);
  const [exportError, setExportError] = useState('');
  /** The format whose progress, result or problem is shown below its button. */
  const [feedbackFor, setFeedbackFor] = useState<ExportFormat | ViewFormat | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [exportableParts, setExportableParts] = useState(0);
  const [partsListIssues, setPartsListIssues] = useState<PartsListIssue[]>([]);
  const [partsListExported, setPartsListExported] = useState(false);
  const token = useRef(0);
  const handledInitialFile = useRef<File | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<GeometryProgress | null>(null);
  const mode = initialMode;
  /** Parts of the chosen file that are not on this device. */
  const [onlinePartCount, setOnlinePartCount] = useState(0);
  // The purchase may be confirmed only while a file is already loading.
  const premiumActive = useRef(premium.active);
  premiumActive.current = premium.active;
  // Only worth a warning if this file really needs such parts.
  const loadsIncompletely = (partCount: number) => partCount > 0 &&
    isAndroidBuild() && !(premiumActive.current && storedGeometryConsent());
  const showOfflineImportWarning = loadsIncompletely(onlinePartCount);
  useEffect(() => () => {
    controller.current?.abort(); viewController.current?.abort(); viewController.current = null; token.current++;
  }, []);

  const close = () => { viewController.current?.abort(); onClose(); };
  useAndroidBackLayer(true, () => { if (!creating) close(); }, 20);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !creating) { viewController.current?.abort(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creating, onClose]);

  const create = async (imported: BuilderDocument) => {
    setCreating(true); setError('');
    try { await onImport(imported); onClose(); }
    catch (e) { setPreview(imported); setError(errorText(e, locale, t('format.projectFailure'))); }
    finally { setCreating(false); }
  };

  const runImport = async (file: File, id: number, operation: AbortController, partsToLoad: number) => {
    setPreflight(null);
    setPendingFile(null);
    setProgress(null);
    setPreview(null);
    setError('');
    setBusy(true);
    let imported: BuilderDocument | undefined;
    try {
      const doc = await importModelFile(file, { signal: operation.signal, retry: true, online: true,
        onProgress: value => { if (id === token.current) setProgress(value); } });
      if (id === token.current) {
        // A backup opens as it was saved. A model stops here only if something is wrong with it.
        const isBackup = file.name.toLowerCase().endsWith('.json');
        if (!isBackup && (loadsIncompletely(partsToLoad) || importNeedsReview(doc.imported))) setPreview(doc);
        else imported = doc;
      }
    } catch (e) {
      if (id === token.current) setError(errorText(localizedImportError(e, t), locale));
    } finally { if (id === token.current) setBusy(false); }
    if (imported) await create(imported);
  };

  const pick = async (file: File | undefined) => {
    const id = ++token.current;
    controller.current?.abort();
    const operation = new AbortController(); controller.current = operation;
    setProgress(null);
    setPreflight(null);
    setPendingFile(null);
    setPreflightBusy(false);
    setOnlinePartCount(0);
    setPreview(null); setError(''); setBusy(false);
    if (!file) return;
    setFileName(file.name);
    try { validateImportFile(file); }
    catch (e) { setError(errorText(localizedImportError(e, t), locale)); return; }
    setPreflightBusy(true);
    try {
      const checked = await preflightModelFile(file, { signal: operation.signal });
      if (id !== token.current) return;
      setPreflightBusy(false);
      const partsToLoad = checked?.requiresOnlineLookupPartCount ?? 0;
      setOnlinePartCount(partsToLoad);
      // Opening the file in another app was already the decision to load it.
      if (!checked || autoImportInitialFile && file === initialFile) {
        await runImport(file, id, operation, partsToLoad);
        return;
      }
      setPreflight(checked);
      setPendingFile(file);
    } catch (e) {
      if (id === token.current) {
        setPreflightBusy(false);
        setError(errorText(localizedImportError(e, t), locale));
      }
    }
  };

  const continueFromPreflight = async () => {
    if (!pendingFile || busy || creating) return;
    const file = pendingFile;
    const id = ++token.current;
    controller.current?.abort();
    const operation = new AbortController(); controller.current = operation;
    await runImport(file, id, operation, onlinePartCount);
  };

  const cancelPreflight = () => {
    ++token.current;
    controller.current?.abort();
    setPreflight(null);
    setPendingFile(null);
    setPreflightBusy(false);
    setOnlinePartCount(0);
    setFileName('');
    setError('');
    setProgress(null);
  };

  useEffect(() => {
    if (!initialFile || handledInitialFile.current === initialFile) return;
    handledInitialFile.current = initialFile;
    void pick(initialFile);
  }, [initialFile]);

  const doExport = async (format: ExportFormat, skipUnknownParts = false) => {
    setFeedbackFor(format);
    setRendered(false);
    setViewCancelled(false);
    setExporting(format); setExportError(''); setPartsListExported(false);
    // The list without some parts keeps naming them, so that they can be ordered by hand.
    if (!skipUnknownParts) setPartsListIssues([]);
    try {
      const { bytes, filename, mime } = await (skipUnknownParts
        ? exportModel(document, format, { skipUnknownParts }) : exportModel(document, format));
      await exportFile(bytes, filename, mime);
      setPartsListExported(format === 'bricklink');
    } catch (e) {
      if (e instanceof BrickLinkExportError) {
        setPartsListIssues(e.issues);
        setExportableParts(e.exportable);
      } else setExportError(errorText(e, locale, t('format.exportError')));
    }
    finally { setExporting(null); }
  };

  const doRender = async (format: ViewFormat) => {
    if (viewController.current) return;
    if (format === 'photo' && !canExportPhoto()) {
      setFeedbackFor(format);
      if (onUnlockPremium) onUnlockPremium();
      else setExportError(t('render.premium'));
      return;
    }
    const operation = new AbortController();
    viewController.current = operation;
    setFeedbackFor(format);
    setExporting(format); setExportError(''); setRendered(false);
    setViewCancelled(false);
    setViewProgress(format === 'svg' ? { phase: 'project', completed: 0 } : null);
    setPartsListIssues([]); setPartsListExported(false);
    try {
      // Let the busy state paint before geometry traversal and GPU rendering.
      await new Promise(resolve => setTimeout(resolve, 40));
      if (operation.signal.aborted) throw new ViewExportError('cancelled');
      const exporter = viewExporterRef?.current;
      if (!exporter) throw new ViewExportError('unavailable');
      const bytes = await exporter(format, {
        signal: operation.signal,
        onProgress: value => { if (!operation.signal.aborted) setViewProgress(value); },
      });
      if (operation.signal.aborted) throw new ViewExportError('cancelled');
      if (format === 'photo') requirePhotoExportAccess();
      setViewProgress(null);
      const filename = `${document.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100) || 'model'}${format === 'photo' ? '-photo' : ''}-4k.${format === 'svg' ? 'svg' : 'png'}`;
      await exportFile(bytes, filename, format === 'svg' ? 'image/svg+xml' : 'image/png');
      if (!operation.signal.aborted) setRendered(true);
    } catch (error) {
      if (viewController.current !== operation) return;
      if (error instanceof ViewExportError && error.reason === 'premium' && onUnlockPremium) {
        onUnlockPremium();
        return;
      }
      if (operation.signal.aborted || (error instanceof ViewExportError && error.reason === 'cancelled')) {
        if (viewController.current === operation) setViewCancelled(true);
        return;
      }
      setExportError(error instanceof ViewExportError
        ? t(`render.${error.reason}`)
        : t('render.failed'));
    } finally {
      if (viewController.current === operation) {
        viewController.current = null;
        setViewProgress(null); setExporting(null);
      }
    }
  };

  const unknownParts = partsListIssues.reduce((sum, issue) => sum + issue.quantity, 0);
  const hasFeedback = Boolean(viewProgress || viewCancelled || rendered || exportError || partsListIssues.length || partsListExported);
  // Progress, results and problems appear right below the format that was tapped, never out of sight.
  const feedback = hasFeedback && <div className="fmt-feedback" ref={feedbackRef} data-testid="export-feedback">
      {viewProgress && <div className="fmt-loading" role="status" style={{ flexWrap: 'wrap' }} data-testid="status-svg-progress">
        <LoaderCircle className="spin" size={15} />
        <span>{t(`render.progress.${viewProgress.phase}`, { count: viewProgress.completed })}
          <progress aria-label={t(exporting === 'photo' ? 'render.photo' : 'render.svg')} max={viewProgress.total || 1}
            value={viewProgress.total ? viewProgress.completed : undefined} style={{ display: 'block', width: '100%' }} />
        </span>
        <button type="button" onClick={() => viewController.current?.abort()} data-testid="button-cancel-view-export">{t('render.cancel')}</button>
      </div>}
      {viewCancelled && <p className="fmt-muted" role="status">{t('render.cancelled')}</p>}
      {rendered && <p className="fmt-muted" role="status">{t('render.ready')}</p>}
      {exportError && <div className="fmt-error" role="alert" data-testid="status-export-error">{exportError}</div>}
      {partsListIssues.length > 0 && <div className="fmt-warn" role="alert" data-testid="bricklink-export-issues">
        <b>{t(partsListExported ? (unknownParts === 1 ? 'format.leftOut.one' : 'format.leftOut')
          : unknownParts === 1 ? 'format.unmappedCount.one' : 'format.unmappedCount', { count: unknownParts })}</b>
        <ul>{partsListIssues.slice(0, 50).map((issue, index) => <li key={index}>
          {issue.quantity}× {issue.name ?? issue.reference.replace(/\.dat$/i, '')} · {displayColorName(issue.color)}
          {' '}({issue.name && `${issue.reference.replace(/\.dat$/i, '')}, `}{t(issue.missing === 'part' ? 'format.unmappedPart' : 'format.unmappedColor')})
        </li>)}</ul>
        {partsListIssues.length > 50 && <p>{t('format.moreRows', { count: partsListIssues.length - 50 })}</p>}
        {!partsListExported && exportableParts > 0 && <button type="button" className="confirm-button" disabled={exporting !== null}
          onClick={() => void doExport('bricklink', true)} data-testid="button-export-bricklink-partial">
          {t(unknownParts === 1 ? 'format.exportWithout.one' : 'format.exportWithout', { count: unknownParts })}
        </button>}
      </div>}
      {partsListExported && <p role="status" className="fmt-muted">{t('format.bricklinkReady')}</p>}
  </div>;
  useEffect(() => {
    if (hasFeedback && !viewProgress) feedbackRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [hasFeedback, Boolean(viewProgress), feedbackFor]);

  const exportButton = ({ format, label, note }: FileExport) => <Fragment key={format}>
    <button type="button" className="fmt-export" onClick={() => void doExport(format)} disabled={exporting !== null} data-testid={`button-export-${format}`}>
      {exporting === format ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
      <span><b>{t(label)}</b><small>{t(note)}</small></span>
    </button>
    {feedbackFor === format && feedback}
  </Fragment>;
  return (
    <div className="drawer-scrim fmt-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !creating) close(); }}>
      <section className="parts-drawer fmt-drawer app-dialog-surface rise-in" role="dialog" aria-modal="true" aria-labelledby="fmt-title" data-testid="dialog-formats">
        <div className="drawer-handle" />
        <div className="drawer-heading">
          <div><h2 id="fmt-title">{mode === 'import' ? t('format.import') : t('format.export')}</h2></div>
          <DialogCloseButton onClick={close} disabled={creating} label={t('format.close')} data-testid="button-close-formats" />
        </div>

        <div className="dialog-scroll-content fmt-scroll-content" data-testid="format-scroll-content">
        {mode === 'import' && <div className="fmt-section">
          {showOfflineImportWarning && <div className="fmt-offline-warning" role="alert" data-testid="warning-offline-import-incomplete">
            <AlertTriangle size={20} aria-hidden="true" />
            <div>
              <strong>{t('format.offlineImportWarningTitle')}</strong>
              <p>{t('format.offlineImportWarning')}</p>
            </div>
          </div>}
          <label className={`fmt-drop${preflight || preview ? ' is-compact' : ''}`}>
            <FileUp size={20} />
            {preflight || preview
              ? <span><b>{t('format.chooseOther')}</b></span>
              : <span><b>{fileName || t('format.chooseFile')}</b><small>{t('format.fileSupport')}</small></span>}
            <input type="file" accept={importFileAccept('model')} disabled={creating} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} data-testid="input-import-file" />
          </label>
          {preflightBusy && <div className="fmt-loading" role="status" data-testid="status-preflight-loading">
            <LoaderCircle className="spin" size={15} />
            <span>{t('format.preflightChecking')}</span>
          </div>}
          {busy && <div className="fmt-loading" role="status" style={{ flexWrap: 'wrap' }}>
            <LoaderCircle className="spin" size={15} />
            <span>{progress ? t('format.checkParts', { roots: progress.roots, total: progress.total, files: progress.files, size: (progress.bytes / 1024 / 1024).toFixed(1) }) : t('format.fileLoading')}
              {progress?.reference && <small style={{ display: 'block', overflowWrap: 'anywhere' }}>LDraw {progress.reference}</small>}</span>
            <button type="button" onClick={() => controller.current?.abort()} data-testid="button-cancel-geometry">{t('format.cancelDownload')}</button>
          </div>}
          {creating && !preview && <div className="fmt-loading" role="status" data-testid="status-creating-project">
            <LoaderCircle className="spin" size={15} />
            <span>{t('format.creating')}</span>
          </div>}
          {error && <div className="fmt-error" role="alert" data-testid="status-import-error">{error}</div>}
          {preflight && !busy && !preview && (
            <div className="fmt-preflight" role="region" aria-label={t('format.preflightTitle')} data-testid="import-preflight">
              <div className="fmt-source">
                <strong>{preflight.fileName}</strong>
                <span>{preflight.format.toUpperCase()}</span>
              </div>
              <p className="fmt-summary">
                <strong>{partsSummary(t, preflight.instanceCount, preflight.uniquePartCount)}</strong>
                {preflight.requiresOnlineLookupPartCount === 0
                  ? <span data-testid="import-preflight-local-parts">{t('format.preflightAllOffline')}</span>
                  : <>
                    <span data-testid="import-preflight-local-parts">{t(preflight.locallyAvailablePartCount === 1 ? 'format.preflightPartsOffline.one' : 'format.preflightPartsOffline', { count: preflight.locallyAvailablePartCount })}</span>
                    <span data-testid="import-preflight-online-parts">{t(preflight.requiresOnlineLookupPartCount === 1 ? 'format.preflightPartsOnline.one' : 'format.preflightPartsOnline', { count: preflight.requiresOnlineLookupPartCount })}</span>
                  </>}
              </p>
              {preflight.issues.length > 0 && (
                  <details className="fmt-details fmt-warnings" data-testid="import-preflight-warnings">
                    <summary><AlertTriangle size={15} aria-hidden="true" />
                      <span>{preflight.issues.length === 1 ? t('format.preflightRisks.one') : t('format.preflightRisks', { count: preflight.issues.length })}</span>
                      <ChevronDown size={14} /></summary>
                    <ul>{preflight.issues.map((issue, index) => (
                      <li key={index}>
                        <span>{localizedImportIssue(issue, t, issue.message)}</span>
                        {issue.reference && <small>{issue.reference}</small>}
                      </li>
                    ))}</ul>
                  </details>
              )}
              <div className="fmt-preflight-actions">
                <button type="button" className="cancel-button fmt-preflight-cancel" onClick={cancelPreflight} data-testid="button-cancel-preflight">
                  {t('format.preflightCancel')}
                </button>
                <button type="button" className="confirm-button fmt-preflight-continue" onClick={() => void continueFromPreflight()} data-testid="button-continue-import">
                  {t('format.preflightContinue')}
                </button>
              </div>
              <ImportFileDetails fileSizeBytes={preflight.fileSizeBytes} submodelCount={preflight.submodelCount} archive={preflight.archive} />
            </div>
          )}
          {preview && !error && <p className="fmt-muted" role="status" data-testid="status-import-review">{t('format.reviewNeeded')}</p>}
          {preview && (
            <button type="button" className="confirm-button fmt-create" onClick={() => void create(preview)} disabled={creating || busy} data-testid="button-create-imported">
              {creating ? <><LoaderCircle className="spin" size={15} /> {t('format.creating')}</> : t('format.createProject')}
            </button>
          )}
          {preview && (
            <>
              <Report model={preview.imported} bricks={preview.bricks} />
              {!preview.imported && <p className="fmt-muted">{t('format.checkedJson', { count: preview.bricks.length })}</p>}
            </>
          )}
        </div>}

        {mode === 'export' && <div className="fmt-section">
          <h3>{t('render.title')}</h3>
          <p className="fmt-muted">{t('render.note')}</p>
          <div className="fmt-exports">
            {(['png', 'photo', 'svg'] as const).map(format => <Fragment key={format}><button type="button"
              className="fmt-export" disabled={exporting !== null}
              onClick={() => void doRender(format)} data-testid={`button-export-${format}`}>
              {exporting === format ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
              {format === 'photo' && photoLocked && <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />}
              <span><b>{t(`render.${format}`)}</b>
                <small>{t(format === 'photo' && photoLocked ? 'render.photoLocked' : `render.${format}Note`)}</small></span>
            </button>{feedbackFor === format && feedback}</Fragment>)}
          </div>
          <details className="fmt-details fmt-formats" data-testid="export-image-details">
            <summary>{t('render.detailsTitle')} <ChevronDown size={14} /></summary>
            <ul>{(['detailsSize', 'detailsPhoto', 'detailsSvg'] as const).map(line =>
              <li key={line}>{t(`render.${line}`)}</li>)}</ul>
          </details>
          <h3>{t('format.backupTitle')}</h3>
          <div className="fmt-exports">{BACKUP_EXPORTS.map(exportButton)}</div>
          <h3>{t('format.programsTitle')}</h3>
          <div className="fmt-exports">{PROGRAM_EXPORTS.map(exportButton)}</div>
          <details className="fmt-details fmt-formats" data-testid="export-format-details">
            <summary>{t('format.formatsTitle')} <ChevronDown size={14} /></summary>
            <ul>{(['formatsJson', 'formatsIo', 'formatsMpd', 'formatsLdr', 'formatsLimits'] as const).map(line =>
              <li key={line}>{t(`format.${line}`)}</li>)}</ul>
          </details>
          <p className="fmt-muted">{t('format.bricklinkCoverage')}</p>
          <p className="fmt-muted" data-testid="text-inventory-backup-notice">{t('format.inventoryBackup')}</p>
        </div>}
        </div>
      </section>
    </div>
  );
}
