import { rememberExistingConnection } from "../connections/engine";
import type { Affine } from "../formats/types";
import type { ActiveSelectionGesture, DragMember } from "./builder-canvas-types";
import type { PointerContext } from "./canvas-pointer-context";
import { SELECT_LONG_PRESS_DELAY_MS } from "./gesture-guide";

/** Starts a tap, drag, region selection, long press or two-finger gesture. */
export function createPointerDownHandler(context: PointerContext) {
  const { refs, host, rollback, startGesture, refreshConnections, clearLongPressTimer } = context;
  const { cameraStateRef } = context.camera;
  const { findBrick, hideSelectionMarquee, drawSelectionMarquee, projectToPlane } = context.picking;
  const { placementTarget, updatePlacementPreview, resetPlacementLatch } = context.placement;
  const {
    selectionGestureRef, rotationGizmoRef, flexGizmoRef, cameraRef, importedOffsetRef, assemblyAnimationRef,
    selectionGestureModeRef, selectionOperationRef, propsRef, pointersRef, pointerLastRef, gesturePairRef,
    cameraInteractionStartRef, dragRef, clickRef, previousPartTapRef, previousEmptyTapRef, pendingTapActionRef,
    longPressTimerRef, longPressPointerRef,
  } = refs;
  return (event: PointerEvent) => {
    if (rotationGizmoRef.current?.isDragging || flexGizmoRef.current?.dragging) return;
    // Overlay form controls (especially the range slider) must keep their
    // pointer gestures instead of starting a camera drag on the canvas host.
    if (event.target instanceof Element && event.target.closest("button, input, select, textarea, .canvas-collision-status, [data-canvas-overlay]")) return;
    assemblyAnimationRef.current?.();
    assemblyAnimationRef.current = null;
    event.preventDefault();
    host.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    pointersRef.current.set(event.pointerId, point);
    pointerLastRef.current.set(event.pointerId, point);
    if (pointersRef.current.size > 1) {
      if (!gesturePairRef.current) startGesture();
      return;
    }

    const cameraState = cameraStateRef.current;
    cameraInteractionStartRef.current = { theta: cameraState.theta, phi: cameraState.phi };
    clickRef.current = { id: event.pointerId, start: point, moved: false, startedAt: performance.now() };
    const current = propsRef.current;
    if (current.colorToolMode) {
      dragRef.current = null;
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      clearLongPressTimer();
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      if (pendingTapActionRef.current) {
        window.clearTimeout(pendingTapActionRef.current.timer);
        pendingTapActionRef.current = null;
      }
      return;
    }
    const hit = current.toolMode === "view" ? null : findBrick(point);
    if (current.toolMode === "build") {
      resetPlacementLatch();
      updatePlacementPreview(placementTarget(point));
    }
    if (current.toolMode === "select" && selectionGestureModeRef.current !== "off" && !hit) {
      const rectangle = host.getBoundingClientRect();
      const camera = cameraRef.current;
      if (!camera) return;
      camera.updateWorldMatrix(true, false);
      const start = { x: point.x - rectangle.left, y: point.y - rectangle.top };
      const operation = event.altKey ? "subtract"
        : event.shiftKey || event.ctrlKey || event.metaKey ? "add"
          : selectionOperationRef.current;
      const gesture: ActiveSelectionGesture = {
        pointerId: event.pointerId,
        mode: selectionGestureModeRef.current,
        operation,
        start,
        points: [start],
        camera: camera.clone(),
        viewportWidth: rectangle.width,
        viewportHeight: rectangle.height,
        viewportLeft: rectangle.left,
        viewportTop: rectangle.top,
      };
      selectionGestureRef.current = gesture;
      clickRef.current.moved = true;
      cameraInteractionStartRef.current = null;
      clearLongPressTimer();
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      if (pendingTapActionRef.current) {
        window.clearTimeout(pendingTapActionRef.current.timer);
        pendingTapActionRef.current = null;
      }
      drawSelectionMarquee(gesture, start);
      return;
    }
    if (current.toolMode === "select") {
      if (hit) {
        const alreadySelected = current.selectedIds?.includes(hit.id) ?? false;
        const selectionMember = alreadySelected || current.selectedId === hit.id;
        if (!alreadySelected && !current.multiSelectOnTap) current.onSelect(hit.id);
        const brick = current.bricks.find((item) => item.id === hit.id);
        const instance = current.imported?.instances.find(item => item.id === hit.id);
        const origin = brick ? { x: brick.x, y: brick.y, z: brick.z } :
          instance ? { x: instance.matrix[3] / 20, y: -instance.matrix[7] / 20 + importedOffsetRef.current, z: instance.matrix[11] / 20 } : null;
        if (origin) {
          const requestedIds = current.selectedIds?.includes(hit.id) ? current.selectedIds : [hit.id];
          const moveIds = new Set(requestedIds);
          const members: DragMember[] = [
            ...current.bricks.filter(item => moveIds.has(item.id)).map(item => ({ id: item.id, brick: item })),
            ...(current.imported?.instances ?? []).filter(item => moveIds.has(item.id))
              .map(item => ({ id: item.id, matrix: [...item.matrix] as Affine })),
          ];
          if (!members.some(member => member.id === hit.id)) {
            members.push(brick
              ? { id: brick.id, brick }
              : { id: instance!.id, matrix: [...instance!.matrix] as Affine });
          }
          if (instance && current.imported) rememberExistingConnection(current.imported, instance.id);
          dragRef.current = {
            id: hit.id,
            pointerId: event.pointerId,
            start: point,
            origin,
            moved: false,
            destination: null,
            matrix: instance?.matrix,
            importedAtStart: instance ? current.imported : undefined,
            planeStart: projectToPlane(point, origin.y),
            grabOffset: { x: origin.x - hit.point.x, z: origin.z - hit.point.z },
            members,
            startingSelection: [...requestedIds],
          };
          if (!current.multiSelectOnTap) refreshConnections(hit.id);
        }
        if (selectionMember || !current.multiSelectOnTap) {
          const pointerId = event.pointerId;
          const partId = hit.id;
          const projectAtPress = current.projectId;
          clearLongPressTimer();
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            const latest = propsRef.current;
            const click = clickRef.current;
            if (!pointersRef.current.has(pointerId) || latest.projectId !== projectAtPress ||
                latest.toolMode !== "select" || click?.id !== pointerId || click.moved) return;
            const ids = latest.selectedIds?.length
              ? latest.selectedIds
              : latest.selectedId ? [latest.selectedId] : [];
            if (!ids.includes(partId)) return;
            longPressPointerRef.current = pointerId;
            click.moved = true;
            rollback();
            dragRef.current = null;
            previousPartTapRef.current = null;
            previousEmptyTapRef.current = null;
            if (pendingTapActionRef.current) {
              window.clearTimeout(pendingTapActionRef.current.timer);
              pendingTapActionRef.current = null;
            }
            latest.onLongPressSelected?.(ids, point);
          }, SELECT_LONG_PRESS_DELAY_MS);
        }
      } else {
        dragRef.current = null;
      }
    }
  };
}
