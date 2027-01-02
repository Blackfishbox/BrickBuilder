import { MAX_LASSO_POINTS, type PointerContext } from "./canvas-pointer-context";
import {
  BUILD_SINGLE_TAP_DELAY_MS, DOUBLE_TAP_INTERVAL_MS, EMPTY_DOUBLE_TAP_ZOOM_FACTOR, EMPTY_DOUBLE_TAP_ZOOM_MODES,
} from "./gesture-guide";
import { instructionRotationFromCameraPose } from "./instruction-camera";
import { BRICK_HEIGHT, type Position3 } from "@/features/editor/model";

const VIEW_TAP_MAX_DURATION_MS = 400;
const PART_TAP_ACTION_DELAY_MS = 520;

/** Completes taps, double taps, region selections and drags. */
export function createPointerUpHandler(context: PointerContext) {
  const {
    refs, host, rollback, startGesture, flushPendingTap, placementOptions, placeAtCanvasPoint,
    openRotationControls, clearLongPressTimer, discardSelectionGesture,
  } = context;
  const { cameraStateRef, cameraReferenceRef, updateCamera } = context.camera;
  const {
    findBrick, findTappedBrick, selectionIdsInRegion, rebaseSelectionGesture, hideSelectionMarquee, projectToPlane,
  } = context.picking;
  const { updatePlacementPreview, resetPlacementLatch } = context.placement;
  const { resolveDrag, updateNativeDragSelection } = context.drag;
  const {
    selectionGestureRef, importedOffsetRef, autoSelectOnTapRef, selectionGestureModeRef, propsRef, pointersRef,
    pointerLastRef, gesturePairRef, cameraOnlyRef, cameraInteractionStartRef, dragRef, clickRef,
    previousPartTapRef, previousEmptyTapRef, pendingTapActionRef, longPressPointerRef, invalidatorRef,
  } = refs;
  return (event: PointerEvent) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    const point = { x: event.clientX, y: event.clientY };
    const current = propsRef.current;
    const click = clickRef.current;
    // A right click opens the part actions instead of counting as a tap.
    const rightClick = current.toolMode === "select" && event.pointerType === "mouse" && event.button === 2 && !click?.moved;
    const longPressHandled = longPressPointerRef.current === event.pointerId || rightClick;
    const activeSelectionGesture = selectionGestureRef.current;
    const selectionModeChanged = activeSelectionGesture &&
      (current.toolMode !== "select" || selectionGestureModeRef.current !== activeSelectionGesture.mode);
    if (selectionModeChanged) discardSelectionGesture();
    const isSelectionGesture = !cameraOnlyRef.current &&
      !selectionModeChanged && activeSelectionGesture?.pointerId === event.pointerId;
    clearLongPressTimer();
    if (isSelectionGesture && activeSelectionGesture) {
      const rectangle = host.getBoundingClientRect();
      rebaseSelectionGesture(activeSelectionGesture, rectangle);
      const end = { x: point.x - rectangle.left, y: point.y - rectangle.top };
      if (activeSelectionGesture.mode === "lasso") {
        const previous = activeSelectionGesture.points.at(-1) ?? activeSelectionGesture.start;
        if (Math.hypot(end.x - previous.x, end.y - previous.y) > 1) {
          if (activeSelectionGesture.points.length >= MAX_LASSO_POINTS) {
            const points = activeSelectionGesture.points;
            activeSelectionGesture.points = points.filter((_, index) =>
              index === 0 || index % 2 === 0 || index === points.length - 1);
          }
          activeSelectionGesture.points.push(end);
        }
      } else {
        activeSelectionGesture.points = [activeSelectionGesture.start, end];
      }
      const moved = activeSelectionGesture.mode === "lasso"
        ? activeSelectionGesture.points.some(point =>
          Math.hypot(point.x - activeSelectionGesture.start.x, point.y - activeSelectionGesture.start.y) > 5)
        : Math.hypot(end.x - activeSelectionGesture.start.x, end.y - activeSelectionGesture.start.y) > 5;
      if (moved) current.onSelectParts?.(selectionIdsInRegion(activeSelectionGesture), activeSelectionGesture.operation);
      else current.onSelect(null);
      selectionGestureRef.current = null;
      hideSelectionMarquee();
    }
    const stationaryTap = !isSelectionGesture && pointersRef.current.size === 1 && !cameraOnlyRef.current &&
      !longPressHandled && !!click && !click.moved &&
      performance.now() - click.startedAt < VIEW_TAP_MAX_DURATION_MS;
    // Building goes by the exact place. In View mode only taps that select need help; others zoom.
    const fingerTap = (event.pointerType === "touch" || event.pointerType === "pen") && current.toolMode !== "build" &&
      (current.toolMode !== "view" || !!current.colorToolMode || autoSelectOnTapRef.current);
    let tapped: ReturnType<typeof findTappedBrick> | undefined;
    const tappedBrick = () => tapped === undefined ? tapped = findTappedBrick(point, fingerTap) : tapped;
    const physicalTapHit = stationaryTap ? tappedBrick() : null;
    const tapHit = !current.colorToolMode && stationaryTap &&
      (current.toolMode !== "view" || autoSelectOnTapRef.current)
      ? physicalTapHit : null;
    let suppressTapAction = longPressHandled || Boolean(isSelectionGesture);
    const emptyTapActionsEnabled = current.emptyDoubleTapZoomEnabled !== false;
    const emptyZoomMode = EMPTY_DOUBLE_TAP_ZOOM_MODES.has(current.toolMode);
    const buildEmptyTap = current.toolMode === "build" && emptyTapActionsEnabled;
    if (current.colorToolMode) {
      if (stationaryTap && physicalTapHit) current.onColorToolTap?.(physicalTapHit.id);
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      suppressTapAction = true;
    } else if (
      stationaryTap &&
      !physicalTapHit &&
      emptyTapActionsEnabled &&
      (emptyZoomMode || buildEmptyTap)
    ) {
      const now = performance.now();
      const previousTap = previousEmptyTapRef.current;
      const sameProject = !!previousTap && previousTap.projectId === current.projectId;
      const isDoubleTap = sameProject && now - previousTap.at <= DOUBLE_TAP_INTERVAL_MS &&
        Math.hypot(point.x - previousTap.x, point.y - previousTap.y) <= 48;
      previousPartTapRef.current = null;
      if (isDoubleTap) {
        previousEmptyTapRef.current = null;
        if (pendingTapActionRef.current) {
          window.clearTimeout(pendingTapActionRef.current.timer);
          pendingTapActionRef.current = null;
        }
        if (current.toolMode === "build") {
          placeAtCanvasPoint(point);
        } else {
          const state = cameraStateRef.current;
          updateCamera(state.theta, state.phi, state.distance / EMPTY_DOUBLE_TAP_ZOOM_FACTOR);
          current.onViewCameraChange?.({
            theta: state.theta, phi: state.phi, distance: state.distance, target: state.target.toArray(),
            referenceDistance: cameraReferenceRef.current.distance,
            referenceTarget: cameraReferenceRef.current.target.toArray(),
          });
        }
        suppressTapAction = true;
      } else {
        previousEmptyTapRef.current = { x: point.x, y: point.y, at: now, projectId: current.projectId };
        if (current.toolMode === "build") {
          const projectAtTap = current.projectId;
          const timer = window.setTimeout(() => {
            if (pendingTapActionRef.current?.timer !== timer) return;
            pendingTapActionRef.current = null;
            previousEmptyTapRef.current = null;
            if (propsRef.current.projectId !== projectAtTap) return;
            placeAtCanvasPoint(point);
          }, BUILD_SINGLE_TAP_DELAY_MS);
          pendingTapActionRef.current = {
            timer,
            projectId: projectAtTap,
            action: () => { placeAtCanvasPoint(point); },
          };
          suppressTapAction = true;
        }
      }
    } else if (tapHit && stationaryTap) {
      previousEmptyTapRef.current = null;
      const previousTap = previousPartTapRef.current;
      const now = performance.now();
      const isDoubleTap = previousTap?.id === tapHit.id &&
        now - previousTap.at <= DOUBLE_TAP_INTERVAL_MS &&
        Math.hypot(point.x - previousTap.x, point.y - previousTap.y) <= 48;
      if (isDoubleTap && current.toolMode === "select" && !current.multiSelectOnTap && previousTap?.toolMode === "select") {
        if (pendingTapActionRef.current) {
          window.clearTimeout(pendingTapActionRef.current.timer);
          pendingTapActionRef.current = null;
        }
        previousPartTapRef.current = null;
        rollback();
        dragRef.current = null;
        openRotationControls(tapHit.id);
        suppressTapAction = true;
      } else if (isDoubleTap) {
        // In View/Build/Delete, a double tap has no second action. A pending
        // Build tap is completed once, then the second tap is discarded.
        if (current.toolMode === "build") flushPendingTap();
        previousPartTapRef.current = null;
        suppressTapAction = true;
      } else {
        flushPendingTap();
        previousPartTapRef.current = { id: tapHit.id, x: point.x, y: point.y, at: now, toolMode: current.toolMode };
        if (current.toolMode === "build") {
          const brick = current.bricks.find(item => item.id === tapHit.id);
          const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, tapHit.point.y);
          const destination = projectToPlane(point, y);
          if (destination) {
            const adjusted = { ...destination, y: destination.y - importedOffsetRef.current };
            const projectAtTap = current.projectId;
            const timer = window.setTimeout(() => {
              if (pendingTapActionRef.current?.timer !== timer) return;
              pendingTapActionRef.current = null;
              previousPartTapRef.current = null;
              if (propsRef.current.projectId !== projectAtTap) return;
              updatePlacementPreview(destination);
              propsRef.current.onPlace(adjusted, undefined, placementOptions(destination));
            }, PART_TAP_ACTION_DELAY_MS);
            pendingTapActionRef.current = {
              timer, projectId: projectAtTap,
              action: () => {
                updatePlacementPreview(destination);
                propsRef.current.onPlace(adjusted, undefined, placementOptions(destination));
              },
            };
            suppressTapAction = true;
          }
        }
      }
    } else {
      previousEmptyTapRef.current = null;
      if (previousPartTapRef.current) {
        previousPartTapRef.current = null;
        flushPendingTap();
      }
    }
    if (current.onViewCameraChange && cameraInteractionStartRef.current && (click?.moved || cameraOnlyRef.current)) {
      const state = cameraStateRef.current, reference = cameraReferenceRef.current;
      const start = cameraInteractionStartRef.current;
      const rotated = !!start && (Math.abs(state.theta - start.theta) > 0.000001 || Math.abs(state.phi - start.phi) > 0.000001);
      const rotation = rotated
        ? instructionRotationFromCameraPose(state.theta, state.phi, current.viewRotation, reference.theta, reference.phi)
        : undefined;
      current.onViewCameraChange({
        theta: rotated ? reference.theta : state.theta,
        phi: rotated ? reference.phi : state.phi,
        distance: state.distance, target: state.target.toArray(),
        referenceDistance: reference.distance, referenceTarget: reference.target.toArray(),
      }, rotation);
      cameraInteractionStartRef.current = null;
    }
    if (!suppressTapAction && pointersRef.current.size === 1 && !cameraOnlyRef.current) {
      const drag = dragRef.current;
      if (drag?.pointerId === event.pointerId && drag.moved) {
        resolveDrag(drag);
        if (drag.destination) {
          updateNativeDragSelection(drag);
          const delta = {
            x: drag.destination.x - drag.origin.x,
            y: drag.destination.y - drag.origin.y,
            z: drag.destination.z - drag.origin.z,
          };
          const destination = { ...drag.destination, y: drag.destination.y - (drag.matrix ? importedOffsetRef.current : 0) };
          const changed = drag.members.length > 1
            ? Math.abs(delta.x) > 1e-10 || Math.abs(delta.y) > 1e-10 || Math.abs(delta.z) > 1e-10
            : drag.destination.x !== drag.origin.x || drag.destination.y !== drag.origin.y || drag.destination.z !== drag.origin.z ||
              !!drag.connection?.matrix.some((value, i) => value !== drag.matrix?.[i]);
          const transform = drag.connection?.matrix;
          const groupIds = drag.members.map(member => member.id);
          rollback(true);
          if (changed) {
            if (groupIds.length > 1 && current.onMoveGroup) current.onMoveGroup(groupIds, delta);
            else current.onMove(drag.id, destination, transform);
          }
        }
      } else if (current.toolMode === "build" && click) {
        const hit = findBrick(point);
        let destination: Position3 | null = null;
        if (hit) {
          const brick = current.bricks.find((item) => item.id === hit.id);
          const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, hit.point.y);
          destination = projectToPlane(point, y);
        } else {
          destination = projectToPlane(point, 0);
        }
        if (destination) {
          const transform = updatePlacementPreview(destination);
          current.onPlace({ ...destination, y: destination.y - importedOffsetRef.current }, transform, placementOptions(destination));
          resetPlacementLatch();
        }
      } else if (current.toolMode === "delete" && click && !click.moved) {
        const hit = tappedBrick();
        if (hit) current.onSelect(hit.id);
      } else if (current.toolMode === "select" && click && !click.moved &&
        (!drag || (current.multiSelectOnTap && !drag.moved))) {
        const hit = tappedBrick();
        if (current.multiSelectOnTap) current.onToggleSelection?.(hit?.id ?? null);
        else current.onSelect(hit?.id ?? null);
      } else if (
        current.toolMode === "view" &&
        current.viewPartSelectionEnabled &&
        autoSelectOnTapRef.current &&
        click &&
        !click.moved &&
        performance.now() - click.startedAt < VIEW_TAP_MAX_DURATION_MS
      ) {
        const hit = tappedBrick();
        if (hit) current.onViewPartTap?.(hit.id);
      }
    }

    pointersRef.current.delete(event.pointerId);
    pointerLastRef.current.delete(event.pointerId);
    clickRef.current = null;
    if (longPressHandled) longPressPointerRef.current = null;
    cameraInteractionStartRef.current = null;
    if (gesturePairRef.current?.includes(event.pointerId)) startGesture();
    if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
    if (pointersRef.current.size === 0) {
      // The rotation handles are hidden while a part is held, so draw them again.
      if (dragRef.current) invalidatorRef.current?.();
      dragRef.current = null;
    }
    if (host.hasPointerCapture(event.pointerId)) {
      host.releasePointerCapture(event.pointerId);
    }
  };
}
