import type { MutableRefObject } from "react";
import type { ActiveSelectionGesture } from "./builder-canvas-types";
import type { PointerPoint } from "./camera-gesture";

interface CanvasKeyboardOptions {
  host: HTMLElement;
  selectionGestureRef: MutableRefObject<ActiveSelectionGesture | null>;
  pointersRef: MutableRefObject<Map<number, PointerPoint>>;
  pointerLastRef: MutableRefObject<Map<number, PointerPoint>>;
  clickRef: MutableRefObject<{ id: number; start: PointerPoint; moved: boolean; startedAt: number } | null>;
  cameraInteractionStartRef: MutableRefObject<{ theta: number; phi: number } | null>;
  cameraOnlyRef: MutableRefObject<boolean>;
  hideSelectionMarquee(): void;
}

export function createCanvasEscapeHandler({
  host,
  selectionGestureRef,
  pointersRef,
  pointerLastRef,
  clickRef,
  cameraInteractionStartRef,
  cameraOnlyRef,
  hideSelectionMarquee,
}: CanvasKeyboardOptions) {
  return (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const gesture = selectionGestureRef.current;
    if (!gesture) return;
    event.preventDefault();
    selectionGestureRef.current = null;
    hideSelectionMarquee();
    pointersRef.current.delete(gesture.pointerId);
    pointerLastRef.current.delete(gesture.pointerId);
    if (clickRef.current?.id === gesture.pointerId) clickRef.current = null;
    cameraInteractionStartRef.current = null;
    if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
    if (host.hasPointerCapture(gesture.pointerId)) host.releasePointerCapture(gesture.pointerId);
  };
}
