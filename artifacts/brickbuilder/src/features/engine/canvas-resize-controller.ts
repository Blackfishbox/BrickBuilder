import { refreshProjection } from "./instruction-camera";
import type { MutableRefObject, RefObject } from "react";
import { PerspectiveCamera } from "three";
import type { ActiveSelectionGesture } from "./builder-canvas-types";
import { remapSelectionPoint } from "./selection-region";

interface CanvasResizeOptions {
  host: HTMLElement;
  camera: PerspectiveCamera;
  selectionGestureRef: MutableRefObject<ActiveSelectionGesture | null>;
  selectionMarqueeSvgRef: RefObject<SVGSVGElement | null>;
  selectionMarqueePathRef: RefObject<SVGPathElement | null>;
  resizeRenderer(width: number, height: number): void;
  invalidate(): void;
}

export function observeCanvasResize({
  host,
  camera,
  selectionGestureRef,
  selectionMarqueeSvgRef,
  selectionMarqueePathRef,
  resizeRenderer,
  invalidate,
}: CanvasResizeOptions): () => void {
  const resizeObserver = new ResizeObserver(() => {
    const rectangle = host.getBoundingClientRect();
    const { width, height } = rectangle;
    if (width <= 0 || height <= 0) return;
    const selectionGesture = selectionGestureRef.current;
    if (selectionGesture &&
      (selectionGesture.viewportWidth !== width || selectionGesture.viewportHeight !== height)) {
      const previousWidth = selectionGesture.viewportWidth;
      const previousHeight = selectionGesture.viewportHeight;
      selectionGesture.start = remapSelectionPoint(
        selectionGesture.start, previousWidth, previousHeight, width, height,
      );
      selectionGesture.points = selectionGesture.points.map(point =>
        remapSelectionPoint(point, previousWidth, previousHeight, width, height),
      );
      selectionGesture.viewportWidth = width;
      selectionGesture.viewportHeight = height;
      selectionGesture.viewportLeft = rectangle.left;
      selectionGesture.viewportTop = rectangle.top;
      const path = selectionMarqueePathRef.current;
      if (path) {
        selectionMarqueeSvgRef.current?.setAttribute("viewBox", `0 0 ${width} ${height}`);
        const end = selectionGesture.points.at(-1) ?? selectionGesture.start;
        const points = selectionGesture.mode === "rectangle"
          ? [
            selectionGesture.start,
            { x: end.x, y: selectionGesture.start.y },
            end,
            { x: selectionGesture.start.x, y: end.y },
          ]
          : selectionGesture.points;
        const [first, ...rest] = points;
        path.setAttribute("d", `M ${first.x} ${first.y} ${rest.map(point => `L ${point.x} ${point.y}`).join(" ")} Z`);
        path.style.display = "block";
      }
    }
    resizeRenderer(width, height);
    camera.aspect = width / height;
    refreshProjection(camera);
    // Keep the current camera pose when UI changes resize the canvas.
    invalidate();
  });
  resizeObserver.observe(host);
  return () => resizeObserver.disconnect();
}
