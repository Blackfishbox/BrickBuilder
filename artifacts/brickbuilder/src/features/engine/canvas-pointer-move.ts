import { cameraGesture } from "./camera-gesture";
import { MAX_LASSO_POINTS, type PointerContext } from "./canvas-pointer-context";
import { brickConstructionBounds } from "./construction-floor";
import { stackingBounds } from "./stacking";

/** Continues the active gesture: camera, region selection, placement preview or part drag. */
export function createPointerMoveHandler(context: PointerContext) {
  const { refs, host, startGesture, clearLongPressTimer } = context;
  const { cameraStateRef, updateCamera } = context.camera;
  const { rebaseSelectionGesture, drawSelectionMarquee, projectToPlane } = context.picking;
  const { placementTarget, updatePlacementPreview } = context.placement;
  const { queuePreview } = context.drag;
  const {
    selectionGestureRef, cameraRef, importedOffsetRef, propsRef, pointersRef, pointerLastRef, gestureStartRef,
    gesturePairRef, cameraOnlyRef, dragRef, clickRef, longPressPointerRef,
  } = refs;
  return (event: PointerEvent) => {
    if (!pointersRef.current.has(event.pointerId)) {
      if (propsRef.current.toolMode === "build" && !propsRef.current.colorToolMode) {
        updatePlacementPreview(placementTarget({ x: event.clientX, y: event.clientY }));
      }
      return;
    }
    event.preventDefault();
    const previous = pointerLastRef.current.get(event.pointerId);
    const currentPoint = { x: event.clientX, y: event.clientY };
    pointerLastRef.current.set(event.pointerId, currentPoint);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size >= 2) {
      const start = gestureStartRef.current;
      const pair = gesturePairRef.current;
      if (!start || !pair) {
        startGesture();
        return;
      }
      if (!pair.includes(event.pointerId)) return;
      const rect = host.getBoundingClientRect();
      const next = cameraGesture(start, [pointersRef.current.get(pair[0])!, pointersRef.current.get(pair[1])!],
        { width: rect.width, height: rect.height, fov: cameraRef.current!.fov,
          rotation: propsRef.current.viewRotation });
      updateCamera(next.theta, next.phi, next.distance, next.target);
      return;
    }
    const selectionGesture = selectionGestureRef.current;
    if (selectionGesture?.pointerId === event.pointerId) {
      const rectangle = host.getBoundingClientRect();
      rebaseSelectionGesture(selectionGesture, rectangle);
      const point = { x: currentPoint.x - rectangle.left, y: currentPoint.y - rectangle.top };
      const click = clickRef.current;
      if (click && Math.hypot(event.clientX - click.start.x, event.clientY - click.start.y) > 5) click.moved = true;
      if (selectionGesture.mode === "rectangle") {
        selectionGesture.points = [selectionGesture.start, point];
      } else {
        const previous = selectionGesture.points.at(-1) ?? selectionGesture.start;
        if (Math.hypot(point.x - previous.x, point.y - previous.y) >= 3) {
          if (selectionGesture.points.length >= MAX_LASSO_POINTS) {
            const points = selectionGesture.points;
            selectionGesture.points = points.filter((_, index) =>
              index === 0 || index % 2 === 0 || index === points.length - 1);
          }
          selectionGesture.points.push(point);
        }
      }
      drawSelectionMarquee(selectionGesture, point);
      return;
    }
    if (longPressPointerRef.current === event.pointerId) return;
    // A remaining finger must not resume the part action or orbit after takeover.
    if (cameraOnlyRef.current) return;
    const click = clickRef.current;
    if (
      click?.id === event.pointerId &&
      Math.hypot(event.clientX - click.start.x, event.clientY - click.start.y) > 5
    ) {
      click.moved = true;
      clearLongPressTimer();
    }
    // A single finger belongs exclusively to the part in build mode.
    // Camera navigation remains available through two-finger gestures.
    if (propsRef.current.toolMode === "build" && !propsRef.current.colorToolMode) {
      updatePlacementPreview(placementTarget(currentPoint));
      return;
    }

    const start = dragRef.current;
    if (
      start &&
      start.pointerId === event.pointerId &&
      propsRef.current.toolMode === "select"
    ) {
      const dx = event.clientX - start.start.x;
      const dy = event.clientY - start.start.y;
      if (Math.hypot(dx, dy) > 5) start.moved = true;
      if (start.moved) {
        const destination = projectToPlane(
          { x: event.clientX, y: event.clientY },
          start.origin.y,
        );
        if (destination) {
          start.pointer = currentPoint;
          start.destination = {
            x: start.origin.x + destination.x - (start.planeStart?.x ?? start.origin.x),
            y: start.origin.y,
            z: start.origin.z + destination.z - (start.planeStart?.z ?? start.origin.z),
          };
          if (start.members.length > 1) {
            const current = propsRef.current;
            const importedBounds = current.imported ? stackingBounds(current.imported) : undefined;
            const touchesFloor = start.members.some(member => {
              if (member.brick) return Math.abs(brickConstructionBounds(member.brick).min.y) < 0.05;
              const bounds = importedBounds?.get(member.id);
              return !!bounds && Math.abs(bounds.min.y + importedOffsetRef.current) < 0.05;
            });
            const step = touchesFloor ? 1 : 0.5;
            start.destination.x = start.origin.x + Math.round((start.destination.x - start.origin.x) / step) * step;
            start.destination.z = start.origin.z + Math.round((start.destination.z - start.origin.z) / step) * step;
            start.needsSnap = false;
          } else {
            start.needsSnap = true;
          }
          queuePreview(start);
        }
        return;
      }
    }

    if (!start) {
      const deltaX = previous ? currentPoint.x - previous.x : 0;
      const deltaY = previous ? currentPoint.y - previous.y : 0;
      const cameraState = cameraStateRef.current;
      updateCamera(
        cameraState.theta + deltaX * 0.008,
        cameraState.phi - deltaY * 0.006,
        cameraState.distance,
      );
    }
  };
}
