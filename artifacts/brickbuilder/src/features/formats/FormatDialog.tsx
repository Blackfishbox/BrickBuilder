import { errorText } from "@/i18n/error-text";
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useAndroidBackLayer } from "@/platform/android-back";
import { ViewExportError, type ViewExporter, type ViewFormat, type ViewExportProgress } from '../engine/view-export';
import { AlertTriangle, ChevronDown, Download, FileUp, LoaderCircle, Star } from 'lucide-react';
import { DialogCloseButton } from '@/components/ui/dialog';
import type { BuilderDocument } from '@/features/editor/model';
import type { ImportedModel } from './types';
import { exportModel, importModelFile, preflightModelFile, validateImportFile } from './adapters';
import ImportPartNotification from './ImportPartNotification';
import { getImportPartFailures } from './import-failures';
import { importDiagnostics } from './import-diagnostics';
import CatalogPanel from '../catalog/CatalogPanel';
import type { GeometryProgress } from './online-geometry';
import { formatPreflightBytes, type ModelImportPreflight } from './preflight';
import { BrickLinkExportError, type PartsListIssue } from './bricklink/export';
import './format-dialog.css';
import { exportFile } from '@/platform/export-file';
import { importFileAccept } from '@/platform/import-file';
import { isAndroidBuild, storedGeometryConsent } from '@/features/privacy/geometry-consent';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageId } from '@/i18n/messages';
import { localizedImportError, localizedImportIssue } from './issue-message';
import { usePremium } from '../premium/usePremium';
import { canExportPhoto, requirePhotoExportAccess } from '../premium/photo-export-access';

type ExportFormat = 'json' | 'ldr' | 'mpd' | 'io' | 'bricklink';
type WithImported = BuilderDocument & { imported?: ImportedModel };

const EXPORTS: { format: ExportFormat; label: MessageId; note: MessageId }[] = [
  { format: 'bricklink', label: 'format.bricklinkLabel', note: 'format.bricklinkNote' },
  { format: 'json', label: 'format.jsonLabel', note: 'format.jsonNote' },
  { format: 'ldr', label: 'format.ldrLabel', note: 'format.ldrNote' },
  { format: 'mpd', label: 'format.mpdLabel', note: 'format.mpdNote' },
  { format: 'io', label: 'format.ioLabel', note: 'format.ioNote' },
];

function affectedPartLabels(issue: ImportedModel['issues'][number], model: ImportedModel): string[] {
  const colorIssue = ['geometry-color', 'missing-color', 'missing-bl-color', 'ambiguous-bl-color'].includes(issue.code);
  const references = issue.partReferences?.length
    ? issue.partReferences
    : colorIssue && issue.reference
      ? model.instances.filter(instance => instance.colorCode === issue.reference).map(instance => instance.reference)
      : [];
  return [...new Set(references)].map(reference => {
    const instance = model.instances.find(candidate =>
      candidate.reference.toLowerCase() === reference.toLowerCase());
    return instance?.part.name
      ? `${instance.part.name} (${instance.part.ldrawId})`
      : reference;
  });
}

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

const PART_FAILURE_CODES = new Set(['missing-part', 'geometry-invalid']);

function partsSummary(t: ReturnType<typeof useI18n>['t'], count: number, parts: number): string {
  if (count === 1) return t('format.summaryParts.one');
  return t(parts === 1 ? 'format.summaryParts.same' : 'format.summaryParts', { count, parts });
}

export function Report({ model, bricks }: { model?: ImportedModel; bricks: number }) {
  const { t } = useI18n();
  if (!model) return <p className="fmt-muted">{t('format.projectNoImport')}</p>;
  const parts = new Set(model.instances.map((i) => i.part.ldrawId)).size;
  const colors = new Set(model.instances.map((i) => i.colorCode)).size;
  const unsupported = model.instances.filter((i) => i.part.status !== 'resolved').length;
  const failed = new Set(getImportPartFailures(model).map(part => part.reference.toLowerCase()));
  const { warnings: allWarnings, information } = importDiagnostics(model);
  // Missing parts have their own notice with the same details.
  const warnings = allWarnings.filter(issue => !(PART_FAILURE_CODES.has(issue.code) && failed.has((issue.reference ?? '').toLowerCase())));
  const groups = new Map<string, { instance: ImportedModel['instances'][number]; count: number }>();
  for (const instance of model.instances) {
    const key = JSON.stringify([instance.reference, instance.colorCode]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { instance, count: 1 });
  }
  return (
    <div className="fmt-report" data-testid="format-report">
      <div className="fmt-source"><strong>{model.sourceName}</strong><span>{String(model.format).toUpperCase()}</span></div>
      <p className="fmt-summary" data-testid="import-summary">
        <strong>{partsSummary(t, bricks + model.instances.length, parts)}</strong>
        <span>{t(colors === 1 ? 'format.summaryColors.one' : 'format.summaryColors', { count: colors })}{unsupported ? '' : ` · ${t('format.summaryComplete')}`}</span>
      </p>
      <ImportPartNotification model={model} dismissible={false} />
      {warnings.length > 0 && (
        <div className="fmt-warn" role="status">
          <AlertTriangle size={15} />
          <span>{warnings.length === 1 ? t('format.warningCount.one') : t('format.warningCount', { count: warnings.length })}{'. '}{t('format.detailsPreserved')}</span>
        </div>
      )}
      {warnings.length > 0 && (
        <details className="fmt-details">
          <summary>{t('format.warningsTitle', { count: warnings.length })} <ChevronDown size={14} /></summary>
          <ul>{warnings.map((issue, n) => (
            <li key={n}><code>{issue.code}</code><span>{localizedImportIssue(issue, t, issue.message)}</span>
              {affectedPartLabels(issue, model).length > 0 && <small className="fmt-issue-parts">
                {t('format.affectedParts', { references: affectedPartLabels(issue, model).join(', ') })}
              </small>}
              {(issue.reference || issue.count) && <small>{issue.reference ? `LDraw ${issue.reference}` : ''}{issue.count ? ` · ${issue.count}×` : ''}</small>}
            </li>
          ))}</ul>
        </details>
      )}
      {information.length > 0 && (
        <details className="fmt-details" data-testid="import-catalog-information">
          <summary>{t('format.catalogInfo', { count: information.length })} <ChevronDown size={14} /></summary>
          <p className="fmt-muted">{t('format.catalogInfoDisclaimer')}</p>
          <ul>{information.map((issue, index) => (
            <li key={index}><span>{localizedImportIssue(issue, t, issue.message)}</span>
              {affectedPartLabels(issue, model).length > 0 && <small className="fmt-issue-parts">
                {t('format.affectedParts', { references: affectedPartLabels(issue, model).join(', ') })}
              </small>}
              {issue.code === 'missing-bl-part' && <small>{t('format.ldrawUnmapped', { ids: [...new Set(model.instances.filter(instance => !instance.part.brickLinkId).map(instance => instance.part.ldrawId))].join(', ') })}</small>}
              {issue.reference && <small>{issue.code.startsWith('io-geometry-') ? issue.reference : `LDraw ${issue.reference}`}</small>}
            </li>
          ))}</ul>
        </details>
      )}
      <details className="fmt-details">
        <summary>{t('format.mappingDetails', { count: groups.size })} <ChevronDown size={14} /></summary>
        <p className="fmt-muted">{t('format.mappingEvidence')}</p>
        <ul>{[...groups.values()].map(({ instance: i, count }) => (
          <li key={i.id} className="fmt-map">
            <i style={{ background: i.color?.hex ?? '#ccc' }} />
            <span><b>{i.part.name ?? i.reference} · {count}×</b>
              <small>LDraw {i.part.ldrawId} · BrickLink {i.part.brickLinkId ?? '—'} · Studio {i.part.studioId ?? '—'}</small>
              <small>{t('format.rebrickable')} {i.part.mapping?.rebrickableIds?.join(', ') || t('format.idMissing')} · {t('format.catalogVersion')} {i.part.mapping?.catalogVersion ?? t('format.storedEvidence')}</small>
              <small>{i.part.mapping?.status === 'confirmed' ? t('format.mappingStatus') : i.part.mapping?.status === 'ambiguous' ? t('format.mappingAmbiguous') : t('format.mappingUnknown')}</small>
              {i.part.mapping?.candidates.map((e, n) => (
                <small key={n}>
                  BrickLink {e.brickLinkId} · {e.name} · Variante: {e.variant}<br />
                  <a href={e.sourceUrl} target="_blank" rel="noreferrer">{t('format.downloadSource', { id: e.ldrawId })}</a>
                  {' · '}{e.author} · {e.license} · {e.mappingSet} / {e.version}<br />
                  {t('format.evidence', { line: e.sourceLine })}<br />
                  <span style={{ overflowWrap: 'anywhere' }}>{t('format.sourceHash', { hash: e.sourceSha256 })}</span>
                </small>
              ))}
              <small>{t('format.color')} {i.color?.name ?? `Code ${i.colorCode}`} · LDraw {i.color?.ldrawCode ?? i.colorCode} · BrickLink {i.color?.brickLinkName ?? '—'} {i.color?.brickLinkId ?? '—'} · Studio {i.color?.studioId ?? '—'}</small>
              {i.color && <small>{t('format.colorMapping', { source: i.color.source })}</small>}
              {i.color?.catalog && <small>{t('format.rebrickable')} {t('format.colors')} {i.color.catalog.rebrickableIds.join(', ')} · {i.color.catalog.status === 'ambiguous' ? t('format.colorAmbiguous', { ids: i.color.catalog.brickLinkIds.join(', ') }) : i.color.catalog.status === 'confirmed' ? t('format.colorConfirmed') : t('format.colorNoTarget')}</small>}
            </span>
            <em className={`fmt-status s-${i.part.status}`}>{i.part.status === 'resolved' ? t('format.geometryLoaded') : t('format.missing')}</em>
          </li>
        ))}</ul>
      </details>
      <CatalogPanel />
      <p className="fmt-muted">{t('format.sourcePreserved', { count: Object.keys(model.resources ?? {}).length })}</p>
      <p className="fmt-muted">{t('format.exportDetails')}</p>
      <details className="fmt-details">
        <summary>{t('format.geometryLicenses')} <ChevronDown size={14} /></summary>
        <p className="fmt-muted">{t('format.ldrawLicense')}</p>
        <ul>{Object.values(model.resources).map(file => (
          <li key={file.path}>{file.license === "Project-source" ? <code>{file.sourceArchivePath}</code> : <a href={file.sourceUrl} target="_blank" rel="noreferrer">{file.path}</a>}
            <span>{file.author} · {file.license === "Project-source" ? t('format.projectFile') : file.license}</span>
            {file.sha256 && <small style={{ overflowWrap: 'anywhere' }}>{t('format.sourceHash', { hash: file.sha256 })}<br />{file.retrievalSource}</small>}
          </li>
        ))}</ul>
        {model.legalDocuments.map((doc, index) => (
          <details key={`${doc.name}-${index}`}><summary>{doc.name}</summary><pre style={{ whiteSpace: 'pre-wrap', fontSize: 10 }}>{doc.content}</pre></details>
        ))}
      </details>
    </div>
  );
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
  const [partsListIssues, setPartsListIssues] = useState<PartsListIssue[]>([]);
  const [partsListExported, setPartsListExported] = useState(false);
  const token = useRef(0);
  const handledInitialFile = useRef<File | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<GeometryProgress | null>(null);
  const mode = initialMode;
  // Only worth a warning if this file really needs parts that are not on the device.
  const showOfflineImportWarning = !!preflight?.requiresOnlineLookupPartCount &&
    isAndroidBuild() && !(premium.active && storedGeometryConsent());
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

  const runImport = async (file: File, id: number, operation: AbortController) => {
    setPreflight(null);
    setPendingFile(null);
    setProgress(null);
    setPreview(null);
    setError('');
    setBusy(true);
    try {
      const doc = await importModelFile(file, { signal: operation.signal, retry: true, online: true,
        onProgress: value => { if (id === token.current) setProgress(value); } });
      if (id === token.current) {
        setPreview(doc);
        if (autoImportInitialFile && file === initialFile) {
          setCreating(true);
          try { await onImport(doc); onClose(); }
          catch (e) { setError(errorText(e, locale, t('format.projectFailure'))); }
          finally { setCreating(false); }
        }
      }
    } catch (e) {
      if (id === token.current) setError(errorText(localizedImportError(e, t), locale));
    } finally { if (id === token.current) setBusy(false); }
  };

  const pick = async (file: File | undefined) => {
    const id = ++token.current;
    controller.current?.abort();
    const operation = new AbortController(); controller.current = operation;
    setProgress(null);
    setPreflight(null);
    setPendingFile(null);
    setPreflightBusy(false);
    setPreview(null); setError(''); setBusy(false);
    if (!file) return;
    setFileName(file.name);
    try { validateImportFile(file); }
    catch (e) { setError(errorText(localizedImportError(e, t), locale)); return; }
    if (autoImportInitialFile && file === initialFile) {
      await runImport(file, id, operation);
      return;
    }
    setPreflightBusy(true);
    try {
      const checked = await preflightModelFile(file, { signal: operation.signal });
      if (id !== token.current) return;
      setPreflightBusy(false);
      if (!checked) {
        await runImport(file, id, operation);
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
    await runImport(file, id, operation);
  };

  const cancelPreflight = () => {
    ++token.current;
    controller.current?.abort();
    setPreflight(null);
    setPendingFile(null);
    setPreflightBusy(false);
    setFileName('');
    setError('');
    setProgress(null);
  };

  useEffect(() => {
    if (!initialFile || handledInitialFile.current === initialFile) return;
    handledInitialFile.current = initialFile;
    void pick(initialFile);
  }, [initialFile]);

  const create = async () => {
    if (!preview) return;
    setCreating(true); setError('');
    try { await onImport(preview); onClose(); }
    catch (e) { setError(errorText(e, locale, t('format.projectFailure'))); }
    finally { setCreating(false); }
  };

  const doExport = async (format: ExportFormat) => {
    setRendered(false);
    setViewCancelled(false);
    setExporting(format); setExportError(''); setPartsListIssues([]); setPartsListExported(false);
    try {
      const { bytes, filename, mime } = await exportModel(document, format);
      await exportFile(bytes, filename, mime);
      setPartsListExported(format === 'bricklink');
    } catch (e) {
      setExportError(errorText(e, locale, t('format.exportError')));
      if (e instanceof BrickLinkExportError) setPartsListIssues(e.issues);
    }
    finally { setExporting(null); }
  };

  const doRender = async (format: ViewFormat) => {
    if (viewController.current) return;
    if (format === 'photo' && !canExportPhoto()) {
      if (onUnlockPremium) onUnlockPremium();
      else setExportError(t('render.premium'));
      return;
    }
    const operation = new AbortController();
    viewController.current = operation;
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
          <label className="fmt-drop">
            <FileUp size={20} />
            <span><b>{fileName || t('format.chooseFile')}</b><small>{t('format.fileSupport')}</small></span>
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
          {error && <div className="fmt-error" role="alert" data-testid="status-import-error">{error}</div>}
          {preflight && !busy && !preview && (
            <div className="fmt-preflight" role="region" aria-label={t('format.preflightTitle')} data-testid="import-preflight">
              <p className="fmt-label" style={{ margin: 0 }}>{t('format.preflightTitle')}</p>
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
                <>
                  <div className="fmt-warn" role="status" data-testid="import-preflight-warnings">
                    <AlertTriangle size={15} />
                    <span>{preflight.issues.length === 1 ? t('format.preflightRisks.one') : t('format.preflightRisks', { count: preflight.issues.length })}</span>
                  </div>
                  <details className="fmt-details">
                    <summary>{t('format.warningsTitle', { count: preflight.issues.length })} <ChevronDown size={14} /></summary>
                    <ul>{preflight.issues.map((issue, index) => (
                      <li key={index}>
                        <code>{issue.code}</code>
                        <span>{localizedImportIssue(issue, t, issue.message)}</span>
                        {issue.reference && <small>{issue.reference}</small>}
                      </li>
                    ))}</ul>
                  </details>
                </>
              )}
              <div className="fmt-preflight-actions">
                <button type="button" className="cancel-button fmt-preflight-cancel" onClick={cancelPreflight} data-testid="button-cancel-preflight">
                  {t('format.preflightCancel')}
                </button>
                <button type="button" className="confirm-button fmt-preflight-continue" onClick={() => void continueFromPreflight()} data-testid="button-continue-import">
                  {t('format.preflightContinue')}
                </button>
              </div>
              <details className="fmt-details">
                <summary>{t('format.fileDetails')} <ChevronDown size={14} /></summary>
                <ul>
                  <li>{t('format.preflightFileSize')}: {formatPreflightBytes(preflight.fileSizeBytes, locale)}</li>
                  <li>{t('format.preflightSubmodels')}: {preflight.submodelCount}</li>
                </ul>
                {preflight.archive && (
                  <div className="fmt-preflight-archive" data-testid="import-preflight-archive">
                    <strong>{t('format.preflightArchiveHeading')}</strong>
                    <ul>
                      <li>{t('format.preflightArchiveEntries', { count: preflight.archive.entryCount })}</li>
                      <li>
                        {preflight.archive.hasInstructions
                          ? t(
                              preflight.archive.instructionsSkipped
                                ? 'format.preflightArchiveInstructionsSkipped'
                                : 'format.preflightArchiveInstructions',
                              { size: formatPreflightBytes(preflight.archive.instructionsBytes, locale) },
                            )
                          : t('format.preflightArchiveNoInstructions')}
                      </li>
                      {preflight.archive.customPartCount > 0 && (
                        <li>{t('format.preflightArchiveCustomParts', {
                          count: preflight.archive.customPartCount,
                          size: formatPreflightBytes(preflight.archive.customPartBytes, locale),
                        })}</li>
                      )}
                      {preflight.archive.embeddedAssemblyCount > 0 && (
                        <li>{t('format.preflightArchiveAssemblies', { count: preflight.archive.embeddedAssemblyCount })}</li>
                      )}
                      {preflight.archive.skippedCustomPartCount > 0 && (
                        <li>{t('format.preflightArchiveSkippedParts', { count: preflight.archive.skippedCustomPartCount })}</li>
                      )}
                      {preflight.archive.otherEntryCount > 0 && (
                        <li>{t('format.preflightArchiveOther', { count: preflight.archive.otherEntryCount })}</li>
                      )}
                    </ul>
                  </div>
                )}
              </details>
            </div>
          )}
          {preview && (
            <button type="button" className="confirm-button fmt-create" onClick={() => void create()} disabled={creating || busy} data-testid="button-create-imported">
              {creating ? <><LoaderCircle className="spin" size={15} /> {t('format.creating')}</> : t('format.createProject')}
            </button>
          )}
          {preview && (
            <>
              <p className="fmt-label">{t('format.preview')}</p>
              <Report model={preview.imported} bricks={preview.bricks.length} />
              {!preview.imported && <p className="fmt-muted">{t('format.checkedJson', { count: preview.bricks.length })}</p>}
            </>
          )}
        </div>}

        {mode === 'export' && <div className="fmt-section">
          <div className="fmt-exports">
            {EXPORTS.map((x) => (
              <button key={x.format} type="button" className="fmt-export" onClick={() => void doExport(x.format)} disabled={exporting !== null} data-testid={`button-export-${x.format}`}>
                {exporting === x.format ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
                <span><b>{t(x.label)}</b><small>{t(x.note)}</small></span>
              </button>
            ))}
          </div>
          <h3>{t('render.title')}</h3>
          <p className="fmt-muted">{t('render.note')}</p>
          <div className="fmt-exports">
            {(['png', 'photo', 'svg'] as const).map(format => <button key={format} type="button"
              className="fmt-export" disabled={exporting !== null}
              onClick={() => void doRender(format)} data-testid={`button-export-${format}`}>
              {exporting === format ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
              {format === 'photo' && photoLocked && <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />}
              <span><b>{t(`render.${format}`)}</b>
                <small>{t(format === 'photo' && photoLocked ? 'render.photoLocked' : `render.${format}Note`)}</small></span>
            </button>)}
          </div>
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
          {partsListIssues.length > 0 && <div className="fmt-error" data-testid="bricklink-export-issues">
            <b>{t('format.unmappedCount', { count: partsListIssues.reduce((sum, issue) => sum + issue.quantity, 0) })}</b>
            <ul>{partsListIssues.slice(0, 50).map((issue, index) => <li key={index}>
              {issue.quantity}× {issue.reference} · {issue.color}: {issue.reason}
            </li>)}</ul>
            {partsListIssues.length > 50 && <p>{t('format.moreRows', { count: partsListIssues.length - 50 })}</p>}
          </div>}
          {partsListExported && <p role="status" className="fmt-muted">{t('format.bricklinkReady')}</p>}
          <p className="fmt-muted">{t('format.bricklinkCoverage')}</p>
          <p className="fmt-muted" data-testid="text-inventory-backup-notice">{t('format.inventoryBackup')}</p>
        </div>}
        </div>
      </section>
    </div>
  );
}
