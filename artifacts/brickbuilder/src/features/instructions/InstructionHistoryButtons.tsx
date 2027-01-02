import { useEffect, useRef } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";

const TEXT_FIELD = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"])';

/** Undo and redo for changes to the instructions, also with the usual keys. */
export default function InstructionHistoryButtons({ onUndo, onRedo }: { onUndo?: () => void; onRedo?: () => void }) {
  const { t } = useI18n();
  const current = useRef({ onUndo, onRedo });
  current.current = { onUndo, onRedo };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || (key !== "z" && key !== "y")) return;
      // Text fields undo their own text, and a dialog on top hides the steps.
      if (event.target instanceof Element && event.target.closest(TEXT_FIELD)) return;
      if (document.querySelector(':is([role="dialog"], [role="alertdialog"]):not(.ins-shell)')) return;
      event.preventDefault();
      (key === "y" || event.shiftKey ? current.current.onRedo : current.current.onUndo)?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return <>
    <button type="button" className="ins-icon" onClick={onUndo} disabled={!onUndo} aria-label={t("history.undo")}
      title={t("history.undo")} data-testid="button-instructions-undo"><Undo2 size={18} aria-hidden="true" /></button>
    <button type="button" className="ins-icon" onClick={onRedo} disabled={!onRedo} aria-label={t("history.redo")}
      title={t("history.redo")} data-testid="button-instructions-redo"><Redo2 size={18} aria-hidden="true" /></button>
  </>;
}
