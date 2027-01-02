import { AlertTriangle, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ImportedModel } from './types';
import { BRICK_DEFINITIONS, type Brick } from '@/features/editor/model';
import CatalogPanel from '../catalog/CatalogPanel';
import ImportPartNotification from './ImportPartNotification';
import { importDiagnostics } from './import-diagnostics';
import { getImportPartFailures } from './import-failures';
import { localizedImportIssue } from './issue-message';
import { formatPreflightBytes, type ModelImportPreflight } from './preflight';
import { useI18n } from '@/i18n/I18nProvider';
import './format-dialog.css';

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

const PART_FAILURE_CODES = new Set(['missing-part', 'geometry-invalid']);

export function partsSummary(t: ReturnType<typeof useI18n>['t'], count: number, parts: number): string {
  if (count === 1) return t('format.summaryParts.one');
  return t(parts === 1 ? 'format.summaryParts.same' : 'format.summaryParts', { count, parts });
}

interface ReportProps {
  model?: ImportedModel;
  /** Parts of the project besides the imported ones. */
  bricks: readonly Brick[];
  /** How much space the saved project takes up. */
  storage?: string;
  /** Opens the warnings at once, when they are the reason for showing the report. */
  showWarnings?: boolean;
  /** Further details, shown below the mapped parts and colors. */
  children?: ReactNode;
}

/** What is known about an imported model: parts, warnings, mapped parts and colors, licenses. */
export function Report({ model, bricks, storage, showWarnings = false, children }: ReportProps) {
  const { t } = useI18n();
  if (!model) return <p className="fmt-muted">{t('format.projectNoImport')}</p>;
  const parts = new Set([
    ...model.instances.map((i) => i.part.ldrawId.toLowerCase().replace(/\.dat$/, '')),
    ...bricks.map(brick => BRICK_DEFINITIONS[brick.type].ldrawId),
  ]).size;
  const importedColors = new Set(model.instances.map((i) => i.color?.hex.toLowerCase()));
  const colors = new Set([
    ...model.instances.map((i) => i.colorCode),
    ...bricks.map(brick => brick.color.toLowerCase()).filter(color => !importedColors.has(color)),
  ]).size;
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
        <strong>{partsSummary(t, bricks.length + model.instances.length, parts)}</strong>
        <span>{t(colors === 1 ? 'format.summaryColors.one' : 'format.summaryColors', { count: colors })}{unsupported ? '' : ` · ${t('format.summaryComplete')}`}</span>
        {storage && <span data-testid="project-storage">{storage}</span>}
      </p>
      <ImportPartNotification model={model} dismissible={false} />
      {warnings.length > 0 && (
        <div className="fmt-warn" role="status">
          <AlertTriangle size={15} />
          <span>{warnings.length === 1 ? t('format.warningCount.one') : t('format.warningCount', { count: warnings.length })}{'. '}{t('format.detailsPreserved')}</span>
        </div>
      )}
      {warnings.length > 0 && (
        <details className="fmt-details" open={showWarnings} data-testid="import-warnings">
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
      {children}
      <CatalogPanel />
      <p className="fmt-muted">{t('format.sourcePreserved', { count: Object.keys(model.resources ?? {}).length })}</p>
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
          <details key={`${doc.name}-${index}`}><summary>{doc.name}</summary><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{doc.content}</pre></details>
        ))}
      </details>
    </div>
  );
}

/** Size and content of an imported file. */
export function ImportFileDetails({ fileSizeBytes, submodelCount, archive, onOpen }:
  Pick<ModelImportPreflight, 'fileSizeBytes' | 'submodelCount' | 'archive'> & { onOpen?(): void }) {
  const { locale, t } = useI18n();
  return (
    <details className="fmt-details" data-testid="import-file-details"
      onToggle={event => { if (event.currentTarget.open) onOpen?.(); }}>
      <summary>{t('format.fileDetails')} <ChevronDown size={14} /></summary>
      <ul>
        <li>{t('format.preflightFileSize')}: {formatPreflightBytes(fileSizeBytes, locale)}</li>
        <li>{t('format.preflightSubmodels')}: {submodelCount}</li>
      </ul>
      {archive && (
        <div className="fmt-preflight-archive" data-testid="import-preflight-archive">
          <strong>{t('format.preflightArchiveHeading')}</strong>
          <ul>
            <li>{t('format.preflightArchiveEntries', { count: archive.entryCount })}</li>
            <li>
              {archive.hasInstructions
                ? t(
                    archive.instructionsSkipped
                      ? 'format.preflightArchiveInstructionsSkipped'
                      : 'format.preflightArchiveInstructions',
                    { size: formatPreflightBytes(archive.instructionsBytes, locale) },
                  )
                : t('format.preflightArchiveNoInstructions')}
            </li>
            {archive.customPartCount > 0 && (
              <li>{t('format.preflightArchiveCustomParts', {
                count: archive.customPartCount,
                size: formatPreflightBytes(archive.customPartBytes, locale),
              })}</li>
            )}
            {archive.embeddedAssemblyCount > 0 && (
              <li>{t('format.preflightArchiveAssemblies', { count: archive.embeddedAssemblyCount })}</li>
            )}
            {archive.skippedCustomPartCount > 0 && (
              <li>{t('format.preflightArchiveSkippedParts', { count: archive.skippedCustomPartCount })}</li>
            )}
            {archive.otherEntryCount > 0 && (
              <li>{t('format.preflightArchiveOther', { count: archive.otherEntryCount })}</li>
            )}
          </ul>
        </div>
      )}
    </details>
  );
}
