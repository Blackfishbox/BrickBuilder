import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { useAndroidBackLayer } from "@/platform/android-back";
import type { MessageId } from "@/i18n/messages";
import type { useI18n } from "@/i18n/I18nProvider";
import { CONTROL_SYMBOLS, type ControlSymbol } from "./control-symbols";
import { EDGE_MODES, type EdgeMode } from "./edge-mode";

type Translate = ReturnType<typeof useI18n>["t"];

export interface DisplayOption {
  icon: ControlSymbol;
  label: MessageId;
  ariaLabel: MessageId;
  on: MessageId;
  off: MessageId;
  active: boolean;
  onChange(active: boolean): void;
}

/** What the 3D view marks besides the parts, as one menu with readable entries. */
export function CanvasDisplayMenu({ edgeMode, onEdgeModeChange, options, setToggleToast, t }: {
  edgeMode: EdgeMode;
  onEdgeModeChange?: (mode: EdgeMode) => void;
  options: readonly DisplayOption[];
  setToggleToast(value: string): void;
  t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useAndroidBackLayer(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && host.current?.contains(event.target)) return;
      setOpen(false);
      // As with the other menus, the tap that closes it does nothing else in the 3D view.
      event.stopPropagation();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);
  return <div ref={host} className="canvas-display-menu pointer-events-auto" data-canvas-overlay
    onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}>
    <button type="button" className={`canvas-control-toggle canvas-display-toggle rounded-xl border bg-white/95 shadow-sm${open ? " is-open" : ""}`}
      aria-expanded={open} aria-controls="canvas-display-options" title={t("canvas.display.title")}
      data-testid="button-canvas-display" onClick={() => setOpen(value => !value)}>
      <CONTROL_SYMBOLS.display size={18} aria-hidden="true" />
      <span>{t("canvas.display")}</span>
    </button>
    <div id="canvas-display-options" className="canvas-display-options" role="group"
      aria-label={t("canvas.display.title")} hidden={!open}>
      {onEdgeModeChange && <div className="canvas-display-edges" role="group" aria-label={t("canvas.thickEdges")}>
        <span className="canvas-display-edges-icon"><CONTROL_SYMBOLS.edges /></span>
        <span>{t("canvas.thickEdges")}</span>
        <div>{EDGE_MODES.map(mode => <button key={mode} type="button" aria-pressed={edgeMode === mode}
          aria-label={t(`canvas.edges.${mode}`)} title={t(`canvas.edges.${mode}`)} data-testid={`button-edges-${mode}`}
          onClick={() => onEdgeModeChange(mode)}>
          {t(`canvas.edges.${mode}.short`)}</button>)}</div>
      </div>}
      {options.map(({ icon: Icon, label, ariaLabel, on, off, active, onChange }) => <button key={label} type="button"
        aria-pressed={active} aria-label={t(ariaLabel)} title={t(active ? on : off)}
        onClick={() => { onChange(!active); setToggleToast(t(active ? off : on)); }}>
        <Icon size={20} aria-hidden="true" />
        <span>{t(label)}</span>
        <i aria-hidden="true">{active && <Check size={14} />}</i>
      </button>)}
    </div>
  </div>;
}
