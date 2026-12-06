import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import TourLanguageChoice from "./TourLanguageChoice";

const STEPS = [
  ["gettingStarted.step.part.title", "gettingStarted.step.part.description"],
  ["gettingStarted.step.placeFirst.title", "gettingStarted.step.placeFirst.description"],
  ["gettingStarted.step.placeConnected.title", "gettingStarted.step.placeConnected.description"],
  ["gettingStarted.step.selectMode.title", "gettingStarted.step.selectMode.description"],
  ["gettingStarted.step.select.title", "gettingStarted.step.select.description"],
  ["gettingStarted.step.move.title", "gettingStarted.step.move.description"],
  ["gettingStarted.step.selectOther.title", "gettingStarted.step.selectOther.description"],
  ["gettingStarted.step.changeColor.title", "gettingStarted.step.changeColor.description"],
  ["gettingStarted.step.instructions.title", "gettingStarted.step.instructions.description"],
  ["gettingStarted.step.autoGenerate.title", "gettingStarted.step.autoGenerate.description"],
  ["gettingStarted.step.pdf.title", "gettingStarted.step.pdf.description"],
] as const;

export default function GettingStartedTour({
  step,
  onPause,
  onSkip,
  onFinish,
  placement = "overlay",
}: {
  step: number;
  onPause(): void;
  onSkip(): void;
  onFinish(): void;
  placement?: "overlay" | "inline";
}) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [title, description] = STEPS[step] ?? STEPS[0];

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  return (
    <aside className={`getting-started-tour${placement === "inline" ? " is-inline" : ""}${placement === "overlay" && step === 8 ? " is-main-menu-step" : ""}`}
      aria-label={t("gettingStarted.title")} data-testid="getting-started-tour">
      <div className="getting-started-tour-topline">
        <span>{t("gettingStarted.progress", { current: step + 1, total: STEPS.length })}</span>
        <div className="getting-started-tour-controls">
          <TourLanguageChoice />
          <button type="button" onClick={onPause} aria-label={t("gettingStarted.pause")} data-testid="button-tour-pause">
            {t("gettingStarted.pause")}
          </button>
        </div>
      </div>
      <h2 ref={headingRef} tabIndex={-1} aria-live="polite">{t(title)}</h2>
      <p>{t(description)}</p>
      <div className="getting-started-tour-actions">
        {step === STEPS.length - 1 && (
          <button type="button" className="getting-started-tour-finish" onClick={onFinish} data-testid="button-tour-finish">
            {t("gettingStarted.finish")}
          </button>
        )}
        <button type="button" className="getting-started-tour-skip" onClick={onSkip} data-testid="button-tour-skip">
          {t("gettingStarted.skip")}
        </button>
      </div>
    </aside>
  );
}
