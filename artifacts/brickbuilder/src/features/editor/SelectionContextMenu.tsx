import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Combine, Copy, Layers, SquareSplitHorizontal, SquareSplitVertical } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import type { PartChange, SplitMergeOptions } from "./split-merge";
import "./selection-context-menu.css";

const MARGIN = 8;
const SPLIT_ICONS = { length: SquareSplitHorizontal, width: SquareSplitVertical, height: Layers };

export default function SelectionContextMenu({
  point,
  count,
  changes,
  busy = false,
  onDuplicate,
  onChange,
  onClose,
}: {
  point: { x: number; y: number };
  count: number;
  /** What the selection can be merged into or split into. */
  changes: SplitMergeOptions | null;
  /** The parts for a change are being loaded. */
  busy?: boolean;
  onDuplicate(): void;
  onChange(change: PartChange): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const duplicateButtonRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: point.x, top: point.y });

  useLayoutEffect(() => {
    const { width, height } = menuRef.current!.getBoundingClientRect();
    setPosition({
      left: Math.max(MARGIN, Math.min(point.x, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(point.y, window.innerHeight - height - MARGIN)),
    });
  }, [point.x, point.y, changes]);
  useLayoutEffect(() => { duplicateButtonRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape);
    };
  }, [onClose]);
  const moveFocus = (event: ReactKeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...menuRef.current!.querySelectorAll<HTMLButtonElement>("button")];
    const index = items.findIndex(item => item === document.activeElement);
    items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };

  const merge = changes?.merge;
  const mergeReason = merge && "reason" in merge ? merge.reason : null;
  /** Blocked entries stay focusable, so that the reason is read out as well. */
  const blocked = (title: string, reason: string, testId: string, Icon: typeof Copy) =>
    <button type="button" role="menuitem" aria-disabled="true" data-testid={testId}>
      <Icon size={17} aria-hidden="true" />
      <span>{title}<small>{reason}</small></span>
    </button>;

  return createPortal(
    <div ref={menuRef} className="selection-context-menu" role="menu"
      aria-label={t("selection.contextMenu")} data-testid="selection-context-menu" aria-busy={busy}
      style={position} onKeyDown={moveFocus} onContextMenu={event => event.preventDefault()}>
      <button ref={duplicateButtonRef} type="button" role="menuitem"
        aria-label={t("selection.duplicate", { count })} data-testid="button-duplicate-selected"
        aria-disabled={busy} onClick={() => { if (!busy) onDuplicate(); }}>
        <Copy size={17} aria-hidden="true" />
        <span>{t("selection.duplicate", { count })}</span>
      </button>
      {merge && "part" in merge && <button type="button" role="menuitem" data-testid="button-merge-selected"
        aria-disabled={busy} onClick={() => { if (!busy) onChange({ type: "merge" }); }}>
        <Combine size={17} aria-hidden="true" />
        <span>{t("selection.mergeInto", { part: merge.part.name })}</span>
      </button>}
      {(mergeReason === "colors" || mergeReason === "shape") && blocked(t("selection.merge"),
        t(mergeReason === "colors" ? "selection.merge.colors" : "selection.merge.shape"), "button-merge-selected", Combine)}
      {changes?.splits.map(({ direction, results }) => {
        const Icon = SPLIT_ICONS[direction];
        return <button key={direction} type="button" role="menuitem" data-testid={`button-split-${direction}`}
          aria-disabled={busy} onClick={() => { if (!busy) onChange({ type: "split", direction }); }}>
          <Icon size={17} aria-hidden="true" />
          <span>{t("selection.splitInto", {
            parts: results.map(result => `${result.count} × ${result.part.name}`).join(" + "),
          })}</span>
        </button>;
      })}
      {mergeReason === "single" && !changes?.splits.length &&
        blocked(t("selection.split"), t("selection.split.none"), "button-split-selected", SquareSplitHorizontal)}
      {busy && <p role="status">{t("selection.changeLoading")}</p>}
    </div>,
    document.body,
  );
}
