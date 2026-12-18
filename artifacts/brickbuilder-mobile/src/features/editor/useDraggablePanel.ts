import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

interface Position { left: number; top: number }
interface DragState extends Position { pointerId: number; x: number; y: number; moved: boolean }

const DRAG_THRESHOLD = 18;

function clampPosition(panel: HTMLElement, left: number, top: number): Position {
  const viewport = window.visualViewport;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const offsetLeft = viewport?.offsetLeft ?? 0;
  const offsetTop = viewport?.offsetTop ?? 0;
  const margin = 8;
  const rect = panel.getBoundingClientRect();
  const minLeft = offsetLeft + margin;
  const minTop = offsetTop + margin;
  return {
    left: Math.min(Math.max(minLeft, left), Math.max(minLeft, offsetLeft + width - rect.width - margin)),
    top: Math.min(Math.max(minTop, top), Math.max(minTop, offsetTop + height - rect.height - margin)),
  };
}

/** Pointer-safe panel dragging: a tap never moves the panel or activates its parent. */
export function useDraggablePanel<T extends HTMLElement>() {
  const panelRef = useRef<T>(null);
  const dragRef = useRef<DragState | null>(null);
  const listenersRef = useRef<{ move: (event: PointerEvent) => void; end: (event: PointerEvent) => void } | null>(null);
  const clickSuppressionRef = useRef<{ handler: (event: MouseEvent) => void; timeout: number } | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const positionRef = useRef<Position | null>(null);
  const updatePosition = (next: Position) => {
    positionRef.current = next;
    setPosition(next);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const panel = panelRef.current;
    if (!panel || (event.pointerType === "mouse" && event.button !== 0)) return;
    const dragHandle = event.currentTarget;
    const toggleSelector = panel.classList.contains("tilt-panel") ? ".tilt-controls-toggle"
      : panel.classList.contains("submodel-panel") ? ".submodel-toggle"
        : panel.classList.contains("fine-position-panel") ? ".fine-position-toggle"
          : panel.classList.contains("rotation-selection-panel") ? '[data-testid="button-group-selection"]'
            : panel.classList.contains("camera-view-panel") ? ".camera-view-toggle" : null;
    event.preventDefault();
    event.stopPropagation();
    if (listenersRef.current) {
      window.removeEventListener("pointermove", listenersRef.current.move, true);
      window.removeEventListener("pointerup", listenersRef.current.end, true);
      window.removeEventListener("pointercancel", listenersRef.current.end, true);
    }
    const rect = panel.getBoundingClientRect();
    const start = clampPosition(panel, rect.left, rect.top);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, ...start, moved: false };

    const move = (pointerEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== pointerEvent.pointerId) return;
      if (!drag.moved && Math.hypot(pointerEvent.clientX - drag.x, pointerEvent.clientY - drag.y) < DRAG_THRESHOLD) return;
      drag.moved = true;
      pointerEvent.preventDefault();
      pointerEvent.stopPropagation();
      updatePosition(clampPosition(panel, drag.left + pointerEvent.clientX - drag.x, drag.top + pointerEvent.clientY - drag.y));
    };
    const end = (pointerEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (drag?.pointerId !== pointerEvent.pointerId) return;
      dragRef.current = null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      listenersRef.current = null;
      if (drag.moved) {
        const suppressClick = (clickEvent: MouseEvent) => {
          const target = clickEvent.target;
          const isDragHandleClick = target instanceof Node && dragHandle.contains(target);
          const isPanelToggleClick = target instanceof Element && toggleSelector !== null
            && Boolean(target.closest(toggleSelector));
          if (isDragHandleClick || isPanelToggleClick) {
            clickEvent.preventDefault();
            clickEvent.stopPropagation();
          }
          if (clickSuppressionRef.current) window.clearTimeout(clickSuppressionRef.current.timeout);
          clickSuppressionRef.current = null;
          window.removeEventListener("click", suppressClick, true);
        };
        const timeout = window.setTimeout(() => {
          window.removeEventListener("click", suppressClick, true);
          clickSuppressionRef.current = null;
        }, 180);
        clickSuppressionRef.current = { handler: suppressClick, timeout };
        window.addEventListener("click", suppressClick, true);
      }
    };
    listenersRef.current = { move, end };
    window.addEventListener("pointermove", move, { capture: true, passive: false });
    window.addEventListener("pointerup", end, { capture: true, passive: false });
    window.addEventListener("pointercancel", end, { capture: true, passive: false });
  };

  useEffect(() => {
    const reclampPosition = () => {
      const panel = panelRef.current;
      const current = positionRef.current;
      if (!panel || !current) return;
      const next = clampPosition(panel, current.left, current.top);
      if (next.left !== current.left || next.top !== current.top) updatePosition(next);
    };
    const viewport = window.visualViewport;
    window.addEventListener("resize", reclampPosition);
    window.addEventListener("orientationchange", reclampPosition);
    viewport?.addEventListener("resize", reclampPosition);
    viewport?.addEventListener("scroll", reclampPosition);
    const panel = panelRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (panel && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(reclampPosition);
      resizeObserver.observe(panel);
    }
    return () => {
      window.removeEventListener("resize", reclampPosition);
      window.removeEventListener("orientationchange", reclampPosition);
      viewport?.removeEventListener("resize", reclampPosition);
      viewport?.removeEventListener("scroll", reclampPosition);
      resizeObserver?.disconnect();
    };
  }, []);

  useEffect(() => () => {
    const listeners = listenersRef.current;
    if (!listeners) return;
    window.removeEventListener("pointermove", listeners.move, true);
    window.removeEventListener("pointerup", listeners.end, true);
    window.removeEventListener("pointercancel", listeners.end, true);
    const clickSuppression = clickSuppressionRef.current;
    if (clickSuppression) {
      window.clearTimeout(clickSuppression.timeout);
      window.removeEventListener("click", clickSuppression.handler, true);
      clickSuppressionRef.current = null;
    }
  }, []);

  return { panelRef, position, onPointerDown };
}
