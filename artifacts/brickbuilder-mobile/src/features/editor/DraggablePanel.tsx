import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Grip } from "lucide-react";
import { useDraggablePanel } from "./useDraggablePanel";

const usesMobileLayout = () => {
  if (typeof window === "undefined") return false;
  const isPwa = document.querySelector(".editor-shell.pwa-editor") !== null;
  const pwaPortrait = isPwa && window.innerWidth > 760 && window.innerHeight > window.innerWidth;
  const compactPwaLandscape = isPwa &&
    window.innerWidth > window.innerHeight && window.innerHeight <= 560;
  return window.innerWidth <= 760 || pwaPortrait || compactPwaLandscape;
};

export default function DraggablePanel({
  className,
  title,
  panelId,
  headingClassName,
  headingActions,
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
  headingActions?: ReactNode;
  handleTestId: string;
  testId?: string;
  hidden?: boolean;
  portalOnMobile?: boolean;
  portalToBody?: boolean;
  children: ReactNode;
}) {
  const [mobileViewport, setMobileViewport] = useState(usesMobileLayout);
  useEffect(() => {
    const updateViewport = () => setMobileViewport(usesMobileLayout());
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);
  const { panelRef, position, onPointerDown } = useDraggablePanel<HTMLDivElement>();
  const usePortal = portalToBody || portalOnMobile && mobileViewport;
  const panel = <div ref={panelRef} id={panelId} data-testid={testId}
    onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
    className={`${className}${position ? " is-positioned" : ""}${usePortal ? " draggable-panel-portal" : ""}`}
    style={position ? { left: position.left, top: position.top } : undefined}
    hidden={hidden} role="group" aria-label={title}>
    <div className={`draggable-panel-heading ${headingClassName}`}>
      <strong>{title}</strong>
      {headingActions}
      <div className="panel-drag-handle" aria-hidden="true" onPointerDown={onPointerDown}
        data-testid={handleTestId}>
        <Grip size={17} />
      </div>
    </div>
    {children}
  </div>;
  return usePortal ? createPortal(panel, document.body) : panel;
}
