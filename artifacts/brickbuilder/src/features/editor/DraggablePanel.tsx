import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Grip, X } from "lucide-react";
import { useDraggablePanel } from "./useDraggablePanel";
import { isCompactLandscape, useCompactLandscape } from "./use-compact-landscape";
import { useI18n } from "@/i18n/I18nProvider";

const usesMobileLayout = () => {
  if (typeof window === "undefined") return false;
  const isPwa = document.querySelector(".editor-shell.pwa-editor") !== null;
  const pwaPortrait = isPwa && window.innerWidth > 760 && window.innerHeight > window.innerWidth;
  return window.innerWidth <= 760 || pwaPortrait || isPwa && isCompactLandscape();
};

export default function DraggablePanel({
  className,
  title,
  panelId,
  headingClassName,
  onClose,
  closeLabel,
  closeTestId,
  handleTestId,
  testId,
  hidden = false,
  portalOnMobile = false,
  portalToBody = false,
  children,
}: {
  className: string;
  title: string;
  panelId?: string;
  headingClassName: string;
  onClose?(): void;
  closeLabel?: string;
  closeTestId?: string;
  handleTestId: string;
  testId?: string;
  hidden?: boolean;
  portalOnMobile?: boolean;
  portalToBody?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [mobileViewport, setMobileViewport] = useState(usesMobileLayout);
  const compactLandscape = useCompactLandscape();
  useEffect(() => {
    const updateViewport = () => setMobileViewport(usesMobileLayout());
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);
  const { panelRef, position, onPointerDown } = useDraggablePanel<HTMLDivElement>();
  // While a slider is dragged, styles fade the rest of the panel to reveal the model.
  const stopAdjusting = useRef<(() => void) | null>(null);
  useEffect(() => () => stopAdjusting.current?.(), []);
  useEffect(() => { if (hidden) stopAdjusting.current?.(); }, [hidden]);
  const startAdjusting = (event: ReactPointerEvent<HTMLDivElement>) => {
    const slider = event.target;
    if (!(slider instanceof HTMLInputElement) || slider.type !== "range" || slider.disabled) return;
    stopAdjusting.current?.();
    const host = event.currentTarget, row = slider.parentElement;
    host.setAttribute("data-adjusting", "");
    row?.setAttribute("data-adjusting-row", "");
    const stop = () => {
      host.removeAttribute("data-adjusting");
      row?.removeAttribute("data-adjusting-row");
      for (const type of ["pointerup", "pointercancel"]) window.removeEventListener(type, stop, true);
      window.removeEventListener("blur", stop);
      stopAdjusting.current = null;
    };
    // The release may happen outside the panel.
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, stop, true);
    window.addEventListener("blur", stop);
    stopAdjusting.current = stop;
  };
  const usePortal = portalToBody || portalOnMobile && mobileViewport;
  // In the tool rail the panel opens below the buttons, on low screens outside the visible part.
  useEffect(() => {
    if (!hidden && !usePortal && panelRef.current?.closest(".tool-rail")) {
      panelRef.current.scrollIntoView?.({ block: "nearest" });
    }
  }, [hidden, usePortal]);
  const panel = <div ref={panelRef} id={panelId} data-testid={testId}
    onPointerDownCapture={startAdjusting}
    onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
    className={`${className}${position ? " is-positioned" : ""}${usePortal ? " draggable-panel-portal" : ""}${usePortal && mobileViewport ? " panel-docked" : ""}${(usePortal ? mobileViewport : compactLandscape) ? " panel-flat" : ""}`}
    style={position ? { left: position.left, top: position.top } : undefined}
    hidden={hidden} role="group" aria-label={title}>
    <div className={`draggable-panel-heading ${headingClassName}`}>
      <strong>{title}</strong>
      <div className="panel-drag-handle" aria-hidden="true" onPointerDown={onPointerDown}
        data-testid={handleTestId}>
        <Grip size={17} />
      </div>
      {onClose && <button type="button" className="panel-close-button" onClick={onClose}
        aria-label={closeLabel ?? t("common.close")} title={closeLabel ?? t("common.close")} data-testid={closeTestId}>
        <X size={18} aria-hidden="true" />
      </button>}
    </div>
    {children}
  </div>;
  return usePortal ? createPortal(panel, document.body) : panel;
}
