import type { Dispatch, RefObject, SetStateAction } from "react";
import type { StandardCameraView } from "./camera-views";
import { CONTROL_SYMBOLS } from "./control-symbols";
import DraggablePanel from "../editor/DraggablePanel";
import { useI18n } from "@/i18n/I18nProvider";

type Translate = ReturnType<typeof useI18n>["t"];

interface CanvasCameraControlsProps {
  darkMode: boolean;
  toolMode: string;
  cameraControlsOffset?: number;
  statusVisible: boolean;
  panelId: string;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  axisIndicatorRef: RefObject<SVGSVGElement | null>;
  alignCamera(view: StandardCameraView): void;
  t: Translate;
}

export function CanvasCameraControls({
  darkMode,
  toolMode,
  cameraControlsOffset,
  statusVisible,
  panelId,
  open,
  setOpen,
  axisIndicatorRef,
  alignCamera,
  t,
}: CanvasCameraControlsProps) {
  if (toolMode !== "view") return null;
  return <div className={`camera-view-controls${darkMode ? " is-dark" : ""}`}
    style={{ top: cameraControlsOffset ?? (statusVisible ? 72 : undefined) }}
    data-testid="camera-view-controls">
    <button type="button" className={`camera-view-toggle${open ? " is-open" : ""}`}
      aria-expanded={open} aria-controls={panelId}
      aria-label={t("canvas.cameraViews")} title={t("canvas.cameraViews")}
      data-testid="button-camera-views-toggle"
      onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
      onClick={() => setOpen(value => !value)}>
      <CONTROL_SYMBOLS.cameraViews size={19} aria-hidden="true" />
    </button>
    <DraggablePanel className={`camera-view-panel${darkMode ? " is-dark" : ""}`} panelId={panelId}
      title={t("canvas.cameraViews")} headingClassName="camera-view-heading"
      handleTestId="button-move-camera-view-panel" portalOnMobile hidden={!open}
      onClose={() => setOpen(false)} closeTestId="button-close-camera-view-panel">
      <div className="camera-view-content">
        <svg ref={axisIndicatorRef} className="camera-axis-indicator" viewBox="0 0 80 80"
          role="img" aria-label={t("canvas.cameraViews")} data-testid="camera-axis-indicator">
          <circle cx="40" cy="40" r="3" className="camera-axis-origin" />
          {(["x", "y", "z"] as const).map(axis => <g key={axis} className={`camera-axis-marker axis-${axis}`}
            role="button" tabIndex={0} data-camera-axis-control={axis}
            aria-label={t(axis === "x" ? "canvas.viewSide" : axis === "y" ? "canvas.viewTop" : "canvas.viewFront")}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => alignCamera(axis === "x" ? "side" : axis === "y" ? "top" : "front")}
            onKeyDown={event => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              alignCamera(axis === "x" ? "side" : axis === "y" ? "top" : "front");
            }}>
            <line data-axis-line={axis} x1="40" y1="40" x2="40" y2="40" className={`camera-axis-line axis-${axis}`} />
            <circle data-axis-marker={axis} cx="40" cy="40" r="5" />
            <text data-axis-label={axis} x="40" y="40" dy="0.35em">{axis.toUpperCase()}</text>
          </g>)}
        </svg>
        <div className="camera-view-buttons" role="group" aria-label={t("canvas.cameraViews")}>
          {([
            ["top", "canvas.viewTop", "canvas.viewTopShort"],
            ["front", "canvas.viewFront", "canvas.viewFrontShort"],
            ["side", "canvas.viewSide", "canvas.viewSideShort"],
            ["isometric", "canvas.viewIsometric", "canvas.viewIsometricShort"],
          ] as const).map(([view, label, shortLabel]) => <button key={view} type="button"
            className="camera-view-button" aria-label={t(label)} title={t(label)}
            data-testid={`button-camera-view-${view}`}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => alignCamera(view)}>
            {t(shortLabel)}
          </button>)}
        </div>
      </div>
    </DraggablePanel>
  </div>;
}
