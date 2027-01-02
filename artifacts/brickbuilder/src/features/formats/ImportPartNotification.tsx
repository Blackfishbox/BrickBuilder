import { useId, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, X } from 'lucide-react';
import type { ImportedModel } from './types';
import { getImportPartFailures } from './import-failures';
import './import-part-notification.css';
import { PartStepper, steppedIndex } from '@/features/engine/part-stepper';
import { useI18n } from '@/i18n/I18nProvider';
import { localizedImportFailureDetail, localizedImportIssue } from './issue-message';

interface Props {
  model?: ImportedModel;
  dismissible?: boolean;
  floating?: boolean;
  selectedId?: string | null;
  /** Selects one of the placeholders and moves the view to it. */
  onShowPart?(id: string): void;
}

export default function ImportPartNotification({ model, dismissible = true, floating = false, selectedId, onShowPart }: Props) {
  const { t } = useI18n();
  const detailsId = useId();
  const failures = useMemo(() => getImportPartFailures(model), [model]);
  const signature = JSON.stringify(failures);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  if (!failures.length || (dismissible && dismissed === signature)) return null;
  const count = failures.reduce((sum, part) => sum + part.count, 0);
  const ids = failures.flatMap(part => part.instanceIds);
  const active = selectedId ? ids.indexOf(selectedId) : -1;
  const rows = failures.map(part => ({
    part,
    reason: localizedImportFailureDetail(part.reasons, t)
      ?? part.reasonCodes.map(code => localizedImportIssue({ code, reference: part.reference }, t)).join(' '),
  }));
  // Usually every part is missing for the same reason; say it once.
  const sharedReason = rows.length > 1 && rows.every(row => row.reason === rows[0].reason) ? rows[0].reason : undefined;

  return (
    <aside
      className={`import-part-notification${floating ? ' import-part-notification-floating' : ''}`}
      role="status"
      data-testid="notification-import-parts"
    >
      <div className="import-part-notification-heading">
        <button type="button" className="import-part-notification-toggle" aria-expanded={open} aria-controls={open ? detailsId : undefined}
          onClick={() => setOpen(value => !value)} data-testid="button-import-details">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>{t(count === 1 ? 'import.placeholders.one' : 'import.placeholders', { count })}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        {onShowPart && <PartStepper count={count} active={active} testId="placeholder"
          onStep={delta => onShowPart(ids[steppedIndex(count, active, delta)])} />}
        {dismissible && (
          <button type="button" onClick={() => setDismissed(signature)} aria-label={t('common.close')} data-testid="button-dismiss-import-notification">
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {open && <div id={detailsId}>
        <p>{t('import.placeholderNote')}{sharedReason && ` ${sharedReason}`}</p>
        <ul aria-label={t('import.nonImportable')} tabIndex={0}>
          {rows.map(({ part, reason }) => (
            <li key={part.reference.toLowerCase()}>
              <strong>{part.count}× {part.name ?? `LDraw ${part.ldrawId}`}</strong>
              {(part.name || part.brickLinkIds.length > 0) && <span>{[
                part.name && `LDraw ${part.ldrawId}`, part.brickLinkIds.length > 0 && `BrickLink ${part.brickLinkIds.join(', ')}`,
              ].filter(Boolean).join(' · ')}</span>}
              {!sharedReason && <small data-testid={`import-part-diagnostic-${part.ldrawId}`}>{reason}</small>}
            </li>
          ))}
        </ul>
      </div>}
    </aside>
  );
}
