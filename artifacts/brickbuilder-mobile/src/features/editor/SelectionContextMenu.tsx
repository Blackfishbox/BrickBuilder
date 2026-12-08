import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Copy } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import "./selection-context-menu.css";

export default function SelectionContextMenu({
  point,
  count,
  onDuplicate,
  onClose,
}: {
  point: { x: number; y: number };
  count: number;
  onDuplicate(): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const duplicateButtonRef = useRef<HTMLButtonElement>(null);
  const left = Math.max(8, Math.min(point.x, window.innerWidth - 208));
  const top = Math.max(8, Math.min(point.y, window.innerHeight - 64));

  useLayoutEffect(() => { duplicateButtonRef.current?.focus(); }, []);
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

  return createPortal(
    <div ref={menuRef} className="selection-context-menu" role="menu"
      aria-label={t("selection.contextMenu")} data-testid="selection-context-menu"
      style={{ left, top }}>
      <button ref={duplicateButtonRef} type="button" role="menuitem"
        aria-label={t("selection.duplicate", { count })} data-testid="button-duplicate-selected"
        onClick={onDuplicate}>
        <Copy size={17} aria-hidden="true" />
        <span>{t("selection.duplicate", { count })}</span>
      </button>
    </div>,
    document.body,
  );
}
