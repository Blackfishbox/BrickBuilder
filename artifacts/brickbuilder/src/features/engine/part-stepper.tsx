import { useI18n } from "@/i18n/I18nProvider";

interface PartStepperProps {
  count: number;
  /** Position of the part shown last; -1 before the first one. */
  active: number;
  onStep(delta: -1 | 1): void;
  testId: string;
}

/** Leads from a notice to the parts it is about, one after the other. */
export function PartStepper({ count, active, onStep, testId }: PartStepperProps) {
  const { t } = useI18n();
  if (active < 0 || count < 2) {
    return <button type="button" className="notice-show" data-testid={`button-${testId}-show`}
      onClick={() => onStep(1)}>{t("notice.show")}</button>;
  }
  return <span className="notice-stepper">
    <button type="button" aria-label={t("notice.previousPart")} data-testid={`button-${testId}-previous`}
      onClick={() => onStep(-1)}>‹</button>
    <span data-testid={`text-${testId}-position`}>{active + 1} / {count}</span>
    <button type="button" aria-label={t("notice.nextPart")} data-testid={`button-${testId}-next`}
      onClick={() => onStep(1)}>›</button>
  </span>;
}

/** The part reached from `active` by one step, starting over at both ends. */
export const steppedIndex = (count: number, active: number, delta: -1 | 1) =>
  active < 0 ? 0 : (active + delta + count) % count;
