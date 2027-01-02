import { useMemo, useState } from 'react';
import { Palette, X } from 'lucide-react';
import { PartStepper, steppedIndex } from '@/features/engine/part-stepper';
import { resolveColor } from '@/features/formats/colors';
import type { ImportedModel } from '@/features/formats/types';
import '@/features/formats/import-part-notification.css';
import { useI18n } from '@/i18n/I18nProvider';

/** Parts of the first color code the palette does not know, in the order of the model. */
export function partsOfUnknownColor(model: ImportedModel | undefined): { code: string; ids: string[] } | null {
  const known = new Map<string, boolean>();
  let code: string | undefined;
  const ids: string[] = [];
  for (const instance of model?.instances ?? []) {
    let resolved = known.get(instance.colorCode);
    if (resolved === undefined) known.set(instance.colorCode, resolved = !!resolveColor(instance.colorCode));
    if (resolved) continue;
    code ??= instance.colorCode;
    if (instance.colorCode === code) ids.push(instance.id);
  }
  return code === undefined ? null : { code, ids };
}

interface UnknownColorNoticeProps {
  model?: ImportedModel;
  selectedId: string | null;
  /** Selects one of the parts and moves the view to it. */
  onShowPart(id: string): void;
  /** Lets the user choose another color for all of these parts. */
  onReplace(ids: readonly string[], opener: HTMLElement): void;
}

/** Shown above the model while parts have a color that is drawn in the warning color. */
export default function UnknownColorNotice({ model, selectedId, onShowPart, onReplace }: UnknownColorNoticeProps) {
  const { t } = useI18n();
  const unknown = useMemo(() => partsOfUnknownColor(model), [model]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!unknown || dismissed === unknown.code) return null;
  const { code, ids } = unknown;
  const active = selectedId ? ids.indexOf(selectedId) : -1;
  return (
    <aside className="import-part-notification import-part-notification-floating unknown-color-notice" role="status"
      data-testid="notification-unknown-color">
      <div className="import-part-notification-heading">
        <Palette size={18} aria-hidden="true" />
        <span className="unknown-color-text">{t(ids.length === 1 ? 'unknownColor.parts.one' : 'unknownColor.parts', { count: ids.length, code })}</span>
        <button type="button" onClick={() => setDismissed(code)} aria-label={t('common.close')}
          data-testid="button-dismiss-unknown-color"><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="unknown-color-actions">
        <PartStepper count={ids.length} active={active} testId="unknown-color"
          onStep={delta => onShowPart(ids[steppedIndex(ids.length, active, delta)])} />
        <button type="button" className="notice-show" data-testid="button-replace-unknown-color"
          onClick={event => onReplace(ids, event.currentTarget)}>{t('unknownColor.replace')}</button>
      </div>
    </aside>
  );
}
