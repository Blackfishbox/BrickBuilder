import { useEffect, useId, useRef, useState } from "react";
import type { Position3 } from "./model";
import {
  ArrowDown,
  ArrowDownFromLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpFromLine,
  type LucideIcon,
} from "lucide-react";
import "./fine-position.css";
import { useI18n } from "@/i18n/I18nProvider";
import type { MessageId } from "@/i18n/messages";
import DraggablePanel from "./DraggablePanel";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";

const directions: { label: MessageId; axis: keyof Position3; sign: number; Icon: LucideIcon }[] = [
  { label: "fine.left", axis: "x", sign: -1, Icon: ArrowLeft },
  { label: "fine.right", axis: "x", sign: 1, Icon: ArrowRight },
  { label: "fine.forward", axis: "z", sign: -1, Icon: ArrowUp },
  { label: "fine.back", axis: "z", sign: 1, Icon: ArrowDown },
  { label: "fine.up", axis: "y", sign: 1, Icon: ArrowUpFromLine },
  { label: "fine.down", axis: "y", sign: -1, Icon: ArrowDownFromLine },
];

/** Distance per tap in studs; up and down follow the height of plates and bricks. */
const STEPS = {
  fine: { side: 0.05, height: 0.05 },
  half: { side: 0.5, height: 0.4 },
  stud: { side: 1, height: 1.2 },
} as const;
type Step = keyof typeof STEPS;
const STEP_STORAGE_KEY = "brickbuilder:fine-step";
const HOLD_DELAY_MS = 450;
const HOLD_INTERVAL_MS = 120;

function readStep(): Step {
  try {
    const stored = window.localStorage.getItem(STEP_STORAGE_KEY);
    return stored && stored in STEPS ? stored as Step : "fine";
  } catch { return "fine"; }
}

/** Repeats while a button is held; the click after the release does not count as another step. */
function useHoldToRepeat(onHoldChange?: (holding: boolean) => void) {
  const timer = useRef<number | undefined>(undefined);
  const holding = useRef(false);
  const holdChange = useRef(onHoldChange);
  holdChange.current = onHoldChange;
  const stop = () => {
    window.clearTimeout(timer.current);
    // A finger leaving the button after its release would otherwise end the change twice.
    if (timer.current === undefined) return;
    timer.current = undefined;
    if (!holding.current) return;
    holdChange.current?.(false);
    // The click comes right after the release.
    window.setTimeout(() => { holding.current = false; });
  };
  useEffect(() => stop, []);
  return (run: () => void) => ({
    onPointerDown: () => {
      stop();
      holding.current = false;
      const repeat = () => {
        if (!holding.current) { holding.current = true; holdChange.current?.(true); }
        run();
        timer.current = window.setTimeout(repeat, HOLD_INTERVAL_MS);
      };
      timer.current = window.setTimeout(repeat, HOLD_DELAY_MS);
    },
    onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    onContextMenu: (event: { preventDefault(): void }) => event.preventDefault(),
    onClick: () => { if (!holding.current) run(); },
  });
}

export default function FinePositionControls({ onNudge, onHoldChange, onOpenChange, portalOnMobile = false, label, open }: {
  /** @param onGrid along the studs instead of exactly along the screen */
  onNudge(delta: Position3, onGrid: boolean): void;
  /** A button is held down; all its steps together are one change to undo. */
  onHoldChange?(holding: boolean): void;
  onOpenChange?(open: boolean): void;
  portalOnMobile?: boolean;
  /** Short word below the symbol, where there is no other text for it. */
  label?: string;
  open?: boolean;
}) {
  const { t } = useI18n();
  const panelId = `fine-position-panel-${useId().replace(/:/g, "")}`;
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const [step, setStep] = useState(readStep);
  const chooseStep = (next: Step) => {
    setStep(next);
    try { window.localStorage.setItem(STEP_STORAGE_KEY, next); } catch { /* Keep the choice for now if storage is unavailable. */ }
  };
  const nudge = useRef(onNudge);
  nudge.current = onNudge;
  const hold = useHoldToRepeat(onHoldChange);
  const move = (axis: keyof Position3, sign: number) => nudge.current({
    x: 0, y: 0, z: 0, [axis]: sign * STEPS[step][axis === "y" ? "height" : "side"],
  }, step !== "fine");
  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  return <div className="fine-position" data-open={isOpen} data-testid="fine-position-menu">
    <button type="button" className={`fine-position-toggle${isOpen ? " is-open" : ""}`} aria-expanded={isOpen}
      aria-controls={panelId} aria-label={t("fine.open")} title={t("fine.title")}
      data-testid="button-fine-adjustment" onClick={toggle}>
      <CONTROL_SYMBOLS.finePosition size={18} aria-hidden="true" />
      {label && <span className="mobile-action-label">{label}</span>}
    </button>
    <DraggablePanel className="fine-position-panel" panelId={panelId} title={t("fine.axes")}
      headingClassName="fine-position-heading" handleTestId="button-move-fine-panel"
      onClose={() => { if (isOpen) toggle(); }} closeTestId="button-close-fine-panel"
      portalOnMobile={portalOnMobile} hidden={!isOpen}>
      <div className="fine-position-steps" role="group" aria-label={t("fine.stepSize")}>
        {(["fine", "half", "stud"] as const).map(size => <button key={size} type="button" aria-pressed={step === size}
          data-testid={`button-fine-step-${size}`} onClick={() => chooseStep(size)}>{t(`fine.step.${size}`)}</button>)}
      </div>
      <small>{t(`fine.hint.${step}`)}</small>
      <div className="fine-position-grid">
        {directions.map(({ label, axis, sign, Icon }) => <button key={label} type="button"
          aria-label={`${t("fine.title")}: ${t(label)}`} title={t(label)}
          data-testid={`button-nudge-${axis}-${sign < 0 ? "negative" : "positive"}`}
          {...hold(() => move(axis, sign))}>
          <Icon size={18} aria-hidden="true" />
        </button>)}
      </div>
    </DraggablePanel>
  </div>;
}
