import type { useI18n } from "@/i18n/I18nProvider";

type Translate = ReturnType<typeof useI18n>["t"];

interface CanvasStatusProps {
  sceneStatus: string | null;
  renderWarning: string | null;
  compatibilityHint: string | null;
  edgeDetailHint: string | null;
  t: Translate;
  onCancelBuild(): void;
  onRetryRender(): void;
}

export function CanvasStatus({
  sceneStatus,
  renderWarning,
  compatibilityHint,
  edgeDetailHint,
  t,
  onCancelBuild,
  onRetryRender,
}: CanvasStatusProps) {
  if (!sceneStatus && !renderWarning && !compatibilityHint && !edgeDetailHint) return null;
  return <div
    role="status"
    className="absolute left-2 right-2 top-2 z-10 rounded-lg bg-white/95 p-3 text-xs text-stone-700 shadow"
    style={{ pointerEvents: "none" }}
  >
    <p>{sceneStatus ?? renderWarning ?? compatibilityHint ?? edgeDetailHint}</p>
    {sceneStatus ? <button type="button" className="mt-2 underline"
      style={{ pointerEvents: "auto" }}
      onPointerDown={event => event.stopPropagation()}
      onClick={onCancelBuild}>{t("canvas.cancelBuild")}</button> : (renderWarning || compatibilityHint) && <button type="button" className="mt-2 underline"
        style={{ pointerEvents: "auto" }}
        onPointerDown={event => event.stopPropagation()}
        onClick={onRetryRender}>{t("canvas.retryRender")}</button>}
  </div>;
}
