import { useRef, type MouseEvent, type PointerEvent } from "react";

const MIN_DISTANCE = 40;

/**
 * Page through the steps by swiping over the step bar. On the model itself the
 * same gesture turns the view, so it cannot be used there.
 */
export function useStepSwipe(onSwipe: (direction: -1 | 1) => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  return {
    onPointerDown(event: PointerEvent) {
      swiped.current = false;
      start.current = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    },
    onPointerUp(event: PointerEvent) {
      const from = start.current;
      start.current = null;
      if (!from || from.id !== event.pointerId) return;
      const x = event.clientX - from.x, y = event.clientY - from.y;
      if (Math.abs(x) < MIN_DISTANCE || Math.abs(x) < 2 * Math.abs(y)) return;
      swiped.current = true;
      onSwipe(x < 0 ? 1 : -1);
    },
    onPointerCancel() { start.current = null; },
    /** A swipe that starts and ends on the same button must not press it as well. */
    onClickCapture(event: MouseEvent) {
      if (!swiped.current) return;
      swiped.current = false;
      event.preventDefault(); event.stopPropagation();
    },
  };
}
