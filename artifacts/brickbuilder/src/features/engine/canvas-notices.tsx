import type { Translate } from "@/i18n/I18nProvider";
import { PartStepper } from "./part-stepper";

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

interface PartsNoticeProps extends NoticeProps {
  count: number;
  active: number;
  onStep(delta: -1 | 1): void;
}

/** One line about parts that are marked in the view. */
function PartsNotice({ tone, text, testId, ...step }: Omit<PartsNoticeProps, "t"> & {
  tone: "floating" | "colliding"; text: string; testId: string;
}) {
  return <div role="status" aria-live="polite" data-testid={testId} data-canvas-overlay
    className={`canvas-parts-notice is-${tone}`}>
    <strong>{text}</strong>
    <PartStepper {...step} testId={testId} />
  </div>;
}

export function FloatingNotice({ t, ...step }: PartsNoticeProps) {
  return <PartsNotice {...step} tone="floating" testId="floating-warning"
    text={t(step.count === 1 ? "canvas.floatingOne" : "canvas.floatingMany", { count: step.count })} />;
}

/** What the orange outlines mean while the panel with the colliding pairs is not shown. */
export function CollidingNotice({ count, onShow, t }: NoticeProps & { count: number; onShow(): void }) {
  return <PartsNotice count={1} active={-1} onStep={onShow} tone="colliding" testId="colliding-notice"
    text={t("canvas.colliding", { count })} />;
}
