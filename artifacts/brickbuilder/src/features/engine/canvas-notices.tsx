import type { Translate } from "@/i18n/I18nProvider";

interface NoticeProps {
  t: Translate;
}

/** Shown when the 3D view had to fall back to software drawing. */
export function WebglRestartNotice({ darkMode, t }: NoticeProps & { darkMode: boolean }) {
  return <div
    className={`webgl-restart-notice${darkMode ? " is-dark" : ""}`}
    role="alert"
    aria-live="assertive"
    data-testid="webgl-restart-notice"
    data-canvas-overlay
    onPointerDown={event => event.stopPropagation()}
    onPointerMove={event => event.stopPropagation()}
    onPointerUp={event => event.stopPropagation()}
    onPointerCancel={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onWheel={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()}
  >
    <div className="webgl-restart-notice-card">
      <strong>{t("canvas.webglUnavailableTitle")}</strong>
      <p>{t("canvas.webglUnavailableRestart")}</p>
    </div>
  </div>;
}

/** Offers the start-up sound that the browser blocked. */
export function ModelSoundPrompt({ onDismiss, t }: NoticeProps & { onDismiss(): void }) {
  return <div className="model-sound-prompt" role="status" aria-live="polite" data-testid="model-sound-prompt">
    <span>{t("sound.startupBlocked")}</span>
    <button type="button" onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
      onClick={onDismiss} data-testid="button-enable-startup-sound">
      {t("sound.enable")}
    </button>
  </div>;
}

export function FloatingNotice({ count, belowStatus, t }: NoticeProps & { count: number; belowStatus: boolean }) {
  return <div role="status" aria-live="polite" data-testid="floating-warning"
    className="absolute left-2 right-2 top-2 z-10 rounded-lg border border-red-300 bg-red-50/95 p-3 text-xs text-red-900 shadow"
    style={{ pointerEvents: "none", top: belowStatus ? 100 : 8 }}>
    <strong>{t(count === 1 ? "canvas.floatingOne" : "canvas.floatingMany", { count })}</strong>
    <p>{t("canvas.floatingInfo")}</p>
  </div>;
}
