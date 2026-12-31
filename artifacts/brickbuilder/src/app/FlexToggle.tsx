import { Star } from 'lucide-react';
import type { EditorPanels } from './use-editor-panels';
import type { PremiumAccess } from './use-premium-access';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { useI18n } from '@/i18n/I18nProvider';

interface FlexToggleProps {
  premiumAccess: PremiumAccess;
  panels: EditorPanels;
}

/** Opens the tool for flexible parts, or the purchase dialog. */
export default function FlexToggle({ premiumAccess, panels }: FlexToggleProps) {
  const { flexAccess, requestPremium } = premiumAccess;
  const { flexOpen, setFlexOpen } = panels;
  const { t } = useI18n();
  return (
    !flexAccess ? (
      <button
        type="button"
        className="thick-edges-toggle flex-topline-toggle"
        data-testid="button-flex-tool"
        data-premium-locked="true"
        aria-label={t("flex.premiumRequired")}
        title={t("flex.premiumRequired")}
        onClick={() => requestPremium("flex")}
      >
        <CONTROL_SYMBOLS.flexTool size={16} aria-hidden="true" />
        <span className="thick-edges-label">{t("flex.panelTitle")}</span>
        <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
      </button>
    ) : (
      <button
        type="button"
        className="thick-edges-toggle flex-topline-toggle"
        data-testid="button-flex-tool"
        aria-label={t("flex.panelTitle")}
        title={t("flex.panelTitle")}
        aria-pressed={flexOpen}
        aria-expanded={flexOpen}
        onClick={() => setFlexOpen(open => !open)}
      >
        <CONTROL_SYMBOLS.flexTool size={16} aria-hidden="true" />
        <span className="thick-edges-label">{t("flex.panelTitle")}</span>
      </button>
    )
  );
}
