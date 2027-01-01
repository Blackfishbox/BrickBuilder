import { InstancedMesh, Object3D } from "three";
import type { PointerPoint } from "./camera-gesture";
import { createCanvasDragPreviewController } from "./canvas-drag-preview";
import { createCanvasEscapeHandler } from "./canvas-keyboard-controller";
import { createCanvasPickingController } from "./canvas-picking";
import { createCanvasPlacementPreview } from "./canvas-placement-preview";
import type { PointerContext, PointerEnvironment } from "./canvas-pointer-context";
import { createPointerDownHandler } from "./canvas-pointer-down";
import { createPointerMoveHandler } from "./canvas-pointer-move";
import { createPointerUpHandler } from "./canvas-pointer-up";
import { createCanvasWheelHandler } from "./canvas-wheel-controller";
import { instanceIndex } from "./instance-index";
import { restoreSoftware } from "./software-scene";
import type { Brick, Position3 } from "@/features/editor/model";

/** Connects all pointer, wheel and keyboard input of the canvas; returns the cleanup. */
export function attachCanvasPointerController(host: HTMLDivElement, environment: PointerEnvironment) {
  const { refs, setConnectionStatus, updateImportedSelection, clearLongPressTimer } = environment;
  const { cameraStateRef, cameraReferenceRef, updateCamera } = environment.camera;
  const {
    selectionMarqueeSvgRef, selectionMarqueePathRef, selectionGestureRef, cameraRef, brickRootRef,
    importedRootRef, placementRootRef, placementIndexRef, placementPreviewGeometryRef,
    placementPreviewBrickRef, placementTargetRef, placementMatrixRef, placementBottomRef,
    placementSourceMatrixRef, sceneModelRef, sceneProjectRef, refreshConstructionAreaRef, softwareSceneRef,
    importedOffsetRef, interactionTimeRef, assemblyAnimationRef, pendingPreviewRef, rollbackRef,
    cancelActiveGestureRef, previewBrickRef, overlayRef, autoSelectAfterPlacementRef, invalidatorRef,
    raycasterRef, propsRef, pointersRef, pointerLastRef, gestureStartRef, gesturePairRef, cameraOnlyRef,
    cameraInteractionStartRef, dragRef, clickRef, previousPartTapRef, previousEmptyTapRef, lastRotationOpenRef,
    pendingTapActionRef, longPressPointerRef,
  } = refs;
  const picking = createCanvasPickingController({
    host,
    propsRef,
    cameraRef,
    raycasterRef,
    brickRootRef,
    importedRootRef,
    softwareSceneRef,
    importedOffsetRef,
    sceneModelRef,
    sceneProjectRef,
    selectionMarqueeSvgRef,
    selectionMarqueePathRef,
  });
  const { makeRay, findBrick, hideSelectionMarquee, projectToPlane } = picking;
  const placement = createCanvasPlacementPreview({
    propsRef,
    importedOffsetRef,
    placementTargetRef,
    placementPreviewBrickRef,
    placementRootRef,
    placementPreviewGeometryRef,
    placementSourceMatrixRef,
    placementBottomRef,
    placementMatrixRef,
    placementIndexRef,
    overlayRef,
    findBrick,
    projectToPlane,
    setConnectionStatus,
    invalidate: () => invalidatorRef.current?.(),
  });
  const { updatePlacementPreview, resetPlacementLatch } = placement;

  const onWheel = createCanvasWheelHandler({
    host,
    cameraRef,
    propsRef,
    getCameraState: () => cameraStateRef.current,
    getCameraReference: () => cameraReferenceRef.current,
    makeRay,
    updateCamera,
  });
  const rollback = (committed = false) => {
    pendingPreviewRef.current = null;
    const drag = dragRef.current;
    if (drag) {
      if (!committed && drag.selectionPreviewed) {
        propsRef.current.onSelectParts?.(drag.startingSelection ?? [], "replace");
      }
      for (const member of drag.members) {
        if (member.matrix) {
          if (importedRootRef.current) instanceIndex(importedRootRef.current)?.restore(member.id);
          if (softwareSceneRef.current) restoreSoftware(softwareSceneRef.current, member.id);
        }
        if (member.brick) applyBrickPreview(member.brick);
      }
    }
    previewBrickRef.current = null;
    dragRef.current = null; clickRef.current = null;
    refreshConstructionAreaRef.current?.();
    if (overlayRef.current) {
      overlayRef.current.contacts = [];
      overlayRef.current.previews = [];
    }
    setConnectionStatus(null);
    updateImportedSelection();
  };
  rollbackRef.current = rollback;
  const applyBrickPreview = (brick: Brick) => {
    const dummy = new Object3D();
    dummy.position.set(brick.x, brick.y, brick.z);
    dummy.rotation.set((brick.tiltX ?? 0) * Math.PI / 180, brick.rotation * Math.PI / 180, (brick.tiltZ ?? 0) * Math.PI / 180, "XYZ");
    dummy.updateMatrix();
    for (const child of brickRootRef.current?.children ?? []) {
      if (child instanceof InstancedMesh) {
        const index = (child.userData.brickIds as string[]).indexOf(brick.id);
        if (index >= 0) { child.setMatrixAt(index, dummy.matrix); child.instanceMatrix.needsUpdate = true; child.boundingSphere = null; }
      }
    }
  };
  const drag = createCanvasDragPreviewController({
    propsRef,
    importedOffsetRef,
    importedRootRef,
    softwareSceneRef,
    dragRef,
    pendingPreviewRef,
    previewBrickRef,
    interactionTimeRef,
    overlayRef,
    findBrick,
    applyBrickPreview,
    refreshConstructionArea: candidate => refreshConstructionAreaRef.current?.(candidate),
    updateImportedSelection,
    setConnectionStatus,
    invalidate: () => invalidatorRef.current?.(),
  });
  const flushPendingTap = () => {
    const pending = pendingTapActionRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingTapActionRef.current = null;
    if (propsRef.current.projectId === pending.projectId) pending.action();
  };
  const placementOptions = (destination: Position3 | null) => {
    const options = {
      ...(!autoSelectAfterPlacementRef.current ? { stayInBuildMode: true } : {}),
      ...(destination && Math.abs(destination.y) < 0.01 ? { floorSnap: true } : {}),
    };
    return Object.keys(options).length ? options : undefined;
  };
  const placeAtCanvasPoint = (point: PointerPoint) => {
    if (propsRef.current.toolMode !== "build" || propsRef.current.emptyDoubleTapZoomEnabled === false) return false;
    const destination = projectToPlane(point, 0);
    if (!destination) return false;
    const transform = updatePlacementPreview(destination);
    propsRef.current.onPlace(
      { ...destination, y: destination.y - importedOffsetRef.current },
      transform,
      placementOptions(destination),
    );
    resetPlacementLatch();
    return true;
  };
  const openRotationControls = (id: string) => {
    const now = performance.now();
    const previous = lastRotationOpenRef.current;
    if (previous?.id === id && now - previous.at < 800) return;
    lastRotationOpenRef.current = { id, at: now };
    if (propsRef.current.onOpenRotationControls) propsRef.current.onOpenRotationControls(id);
    else propsRef.current.onSelect(id);
  };
  const startGesture = () => {
    clearLongPressTimer();
    longPressPointerRef.current = null;
    selectionGestureRef.current = null;
    hideSelectionMarquee();
    const ids = [...pointersRef.current.keys()];
    if (ids.length < 2) {
      gestureStartRef.current = null;
      gesturePairRef.current = null;
      return;
    }
    gesturePairRef.current = [ids[0], ids[1]];
    cameraOnlyRef.current = true;
    const cameraState = cameraStateRef.current;
    cameraInteractionStartRef.current = { theta: cameraState.theta, phi: cameraState.phi };
    gestureStartRef.current = {
      points: [pointersRef.current.get(ids[0])!, pointersRef.current.get(ids[1])!],
      camera: { ...cameraState, target: cameraState.target.clone() },
    };
    rollback();
    clickRef.current = null;
    previousPartTapRef.current = null;
    previousEmptyTapRef.current = null;
    flushPendingTap();
  };

  const openSelectionMenu = (partId: string, point: PointerPoint) => {
    const current = propsRef.current;
    const ids = current.selectedIds?.length ? current.selectedIds : current.selectedId ? [current.selectedId] : [];
    if (!ids.includes(partId)) return false;
    clearLongPressTimer();
    if (clickRef.current) {
      // Releasing the pointer must not count as a tap any more.
      longPressPointerRef.current = clickRef.current.id;
      clickRef.current.moved = true;
    }
    rollback();
    dragRef.current = null;
    previousPartTapRef.current = null;
    previousEmptyTapRef.current = null;
    if (pendingTapActionRef.current) {
      window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
    }
    current.onLongPressSelected?.(ids, point);
    return true;
  };

  const context: PointerContext = {
    ...environment, host, picking, placement, drag,
    rollback, startGesture, flushPendingTap, placementOptions, placeAtCanvasPoint, openRotationControls,
    openSelectionMenu,
  };
  const startPress = createPointerDownHandler(context);
  let mousePress: PointerPoint | null = null;
  const onPointerDown = (event: PointerEvent) => {
    mousePress = event.pointerType === "mouse" ? { x: event.clientX, y: event.clientY } : null;
    startPress(event);
  };
  /** Right click; on Windows it is reported after the button is released, elsewhere before. */
  const onContextMenu = (event: MouseEvent) => {
    const press = mousePress, current = propsRef.current;
    mousePress = null;
    if (!press || current.toolMode !== "select" || current.colorToolMode ||
      event.target instanceof Element && event.target.closest("button, input, select, textarea, [data-canvas-overlay]") ||
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) return;
    const hit = findBrick(press);
    if (hit && openSelectionMenu(hit.id, press)) event.preventDefault();
  };
  const onPointerMove = createPointerMoveHandler(context);
  const onPointerUp = createPointerUpHandler(context);

  const onPointerCancel = (event: PointerEvent) => {
    // Releasing capture after a completed pointerup emits this too. That is
    // not a cancellation and must not clear newly verified committed ports.
    if (!pointersRef.current.has(event.pointerId) && dragRef.current?.pointerId !== event.pointerId) return;
    if (selectionGestureRef.current?.pointerId === event.pointerId) {
      selectionGestureRef.current = null;
      hideSelectionMarquee();
    }
    clearLongPressTimer();
    if (longPressPointerRef.current === event.pointerId) longPressPointerRef.current = null;
    pointersRef.current.delete(event.pointerId);
    pointerLastRef.current.delete(event.pointerId);
    cameraInteractionStartRef.current = null;
    rollback();
    previousPartTapRef.current = null;
    previousEmptyTapRef.current = null;
    if (pendingTapActionRef.current) {
      window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
    }
    if (gesturePairRef.current?.includes(event.pointerId)) startGesture();
    if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
    clickRef.current = null;
  };
  const cancelActiveGesture = () => {
    const pointerIds = [...pointersRef.current.keys()];
    clearLongPressTimer();
    longPressPointerRef.current = null;
    if (pendingTapActionRef.current) {
      window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
    }
    selectionGestureRef.current = null;
    hideSelectionMarquee();
    rollback();
    pointersRef.current.clear();
    pointerLastRef.current.clear();
    gestureStartRef.current = null;
    gesturePairRef.current = null;
    cameraOnlyRef.current = false;
    cameraInteractionStartRef.current = null;
    clickRef.current = null;
    previousPartTapRef.current = null;
    previousEmptyTapRef.current = null;
    for (const pointerId of pointerIds) {
      if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
    }
  };
  cancelActiveGestureRef.current = cancelActiveGesture;
  const onKeyDown = createCanvasEscapeHandler({
    host,
    selectionGestureRef,
    pointersRef,
    pointerLastRef,
    clickRef,
    cameraInteractionStartRef,
    cameraOnlyRef,
    hideSelectionMarquee,
  });

  host.addEventListener("pointerdown", onPointerDown, { passive: false });
  host.addEventListener("pointermove", onPointerMove, { passive: false });
  host.addEventListener("pointerup", onPointerUp, { passive: false });
  host.addEventListener("pointercancel", onPointerCancel, { passive: false });
  host.addEventListener("lostpointercapture", onPointerCancel);
  host.addEventListener("wheel", onWheel, { passive: false });
  host.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("keydown", onKeyDown);
  const onBlur = () => {
    assemblyAnimationRef.current?.();
    assemblyAnimationRef.current = null;
    cancelActiveGesture();
  };
  window.addEventListener("blur", onBlur);
  return () => {
    host.removeEventListener("pointerdown", onPointerDown);
    host.removeEventListener("pointermove", onPointerMove);
    host.removeEventListener("pointerup", onPointerUp);
    host.removeEventListener("pointercancel", onPointerCancel);
    host.removeEventListener("lostpointercapture", onPointerCancel);
    host.removeEventListener("wheel", onWheel);
    host.removeEventListener("contextmenu", onContextMenu);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", onBlur);
    if (cancelActiveGestureRef.current === cancelActiveGesture) cancelActiveGestureRef.current = null;
    if (pendingTapActionRef.current) window.clearTimeout(pendingTapActionRef.current.timer);
    pendingTapActionRef.current = null;
    clearLongPressTimer();
    longPressPointerRef.current = null;
    previousPartTapRef.current = null;
    selectionGestureRef.current = null;
    hideSelectionMarquee();
    rollback(); rollbackRef.current = null;
  };
}
