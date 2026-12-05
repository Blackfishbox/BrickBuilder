import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import TourLanguageChoice from "./TourLanguageChoice";

const STEPS = [
  ["gettingStarted.step.part.title", "gettingStarted.step.part.description"],
  ["gettingStarted.step.mode.title", "gettingStarted.step.mode.description"],
  ["gettingStarted.step.place.title", "gettingStarted.step.place.description"],
  ["gettingStarted.step.select.title", "gettingStarted.step.select.description"],
  ["gettingStarted.step.move.title", "gettingStarted.step.move.description"],
  ["gettingStarted.step.save.title", "gettingStarted.step.save.description"],
  ["gettingStarted.step.instructions.title", "gettingStarted.step.instructions.description"],
] as const;

export default function GettingStartedTour({
  step,
  onPause,
  onSkip,
}: {
  step: number;
  onPause(): void;
  onSkip(): void;
}) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [title, description] = STEPS[step] ?? STEPS[0];

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  return (
    <aside className="getting-started-tour" aria-label={t("gettingStarted.title")} data-testid="getting-started-tour">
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
      <button type="button" className="getting-started-tour-skip" onClick={onSkip} data-testid="button-tour-skip">
        {t("gettingStarted.skip")}
      </button>
    </aside>
  );
}
