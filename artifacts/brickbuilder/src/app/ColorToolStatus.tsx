import type { ColorTool } from './use-color-tool';
import { useI18n } from '@/i18n/I18nProvider';

interface ColorToolStatusProps {
  colors: ColorTool;
}

/** Hint and buttons shown while sampling or painting colors. */
export default function ColorToolStatus({ colors }: ColorToolStatusProps) {
  const { colorToolMode, setColorToolMode, sampledColor, setSampledColor } = colors;
  const { t } = useI18n();
  return <div
    className="canvas-color-tool-controls"
    data-canvas-overlay
    data-testid="color-tool-status"
  >
    {colorToolMode === "paint" && sampledColor &&
      <span className="canvas-color-tool-swatch" style={{ background: sampledColor.value }} aria-hidden="true" />}
    <span className="canvas-color-tool-copy" role="status" aria-live="polite">
      <strong>{t(colorToolMode === "sample" ? "color.toolPickPrompt" : "color.toolPaintPrompt")}</strong>
      <small>{t("color.toolEvidenceNote")}</small>
    </span>
    {colorToolMode === "paint" && <button type="button" onClick={() => {
      setSampledColor(null);
      setColorToolMode("sample");
    }}>
      {t("color.toolResample")}
    </button>}
    <button type="button" onClick={() => setColorToolMode(null)}>{t("color.toolStop")}</button>
  </div>;
}
