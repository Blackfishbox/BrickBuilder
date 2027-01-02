import { INSTRUCTION_ACTIVE_COLOR } from "../instructions/highlight-color";
import { Box3, LineSegments, Mesh, PerspectiveCamera, Scene, ShaderMaterial, Vector3, WebGLRenderer } from "three";
import {
  ConnectionOverlay, INSTRUCTION_CHECKBOX_COLOR,
  OVERLAPPING_INSTRUCTION_STROKE_WIDTH,
} from "../connections/overlay";
import { resolveFlexSpecForInstance } from "../flex/detect";
import type { Affine, ImportedModel } from "../formats/types";
import { automaticStepCamera } from "./automatic-step-camera";
import { makeCameraPosition } from "./builder-canvas-utils";
import { updateCameraAxisIndicator } from "./camera-views";
import { createCanvasFlexController } from "./canvas-flex-controller";
import type { CanvasRefs } from "./canvas-refs";
import { createCanvasRendererController } from "./canvas-renderer-controller";
import { brickConstructionBounds } from "./construction-floor";
import { importedSelectionBounds } from "./imported-selection";
import { instanceIndex } from "./instance-index";
import { applyInstructionCameraRotation, refreshProjection, setInstructionCameraMirrorX } from "./instruction-camera";
import { worldMatrix } from "./ldraw-geometry";
import { partOutlineGeometry } from "./part-outline-geometry";
import { type RotationAngles, SelectionRotationGizmo } from "./selection-rotation-gizmo";
import type { CameraController } from "./use-canvas-camera-controller";
import { NORMAL_EDGE_CONTRAST, NORMAL_EDGE_WIDTH_PX, setWideLineResolution } from "./wide-lines";
import { importedControlAngles } from "@/features/editor/imported-control-angles";
import type { Brick } from "@/features/editor/model";

const EMPTY_HIDDEN: ReadonlySet<string> = new Set();

interface CanvasFrameOptions {
  refs: CanvasRefs;
  cameraStateRef: CameraController["cameraStateRef"];
  host: HTMLDivElement;
  scene: Scene;
  camera: PerspectiveCamera;
  overlay: ConnectionOverlay;
  rotationGizmo: SelectionRotationGizmo;
  flexController: ReturnType<typeof createCanvasFlexController>;
  rendererController: Pick<ReturnType<typeof createCanvasRendererController>, "recover" | "isFailedRenderer">;
}

/** Draws at most one frame per animation frame, on request only. */
export function createCanvasFrameLoop(options: CanvasFrameOptions) {
  const { refs, cameraStateRef, host, scene, camera, overlay, rotationGizmo, flexController } = options;
  const { recover, isFailedRenderer } = options.rendererController;
  const { flexGizmo } = flexController;
  const {
    rotationHandleLabelsRef, translateRef, cameraAxisIndicatorRef, rotationAnchorMarkerRef, jointMarkerRef,
    rendererRef, brickRootRef, importedRootRef, placementPreviewGeometryRef, placementPreviewBrickRef,
    sceneModelRef, sceneProjectRef, constructionAreaRef, softwareSceneRef, importedOffsetRef,
    interactionTimeRef, hiddenAppliedRef, rendererProfileRef, pendingPreviewRef, previewBrickRef,
    showCollisionsRef, activeCollisionPairRef, propsRef, dragRef,
  } = refs;
  let animationFrame: number | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastPixelRatio = -1;
  let lastWebGLRenderer: WebGLRenderer | null = null;
  const syncHiddenImported = () => {
    const root = importedRootRef.current;
    const index = root ? instanceIndex(root) : undefined;
    const hidden = propsRef.current.hiddenIds ?? EMPTY_HIDDEN;
    const applied = hiddenAppliedRef.current;
    if (!index || !root) { hiddenAppliedRef.current = null; return; }
    if (applied && applied.root === root && applied.model === index.model && applied.ids === hidden) return;
    if (applied && applied.root === root) {
      for (const id of applied.ids) if (!hidden.has(id)) index.show(id);
    }
    for (const id of hidden) index.hide(id);
    hiddenAppliedRef.current = { root, model: index.model, ids: hidden };
  };
  let framed: { ids: readonly string[]; aspect: number; bricks: Brick[]; model?: ImportedModel; offset: number } | undefined;
  /** Frames the parts of an automatic step from the untouched touch-camera state. */
  const frameAutomaticStep = () => {
    const state = cameraStateRef.current;
    const { automaticStepIds: ids, bricks, imported } = propsRef.current;
    const offset = importedOffsetRef.current;
    if (!ids) framed = undefined;
    else if (sceneModelRef.current === imported && (framed?.ids !== ids || framed.aspect !== camera.aspect ||
      framed.bricks !== bricks || framed.model !== imported || framed.offset !== offset)) {
      const boxes = new Map<string, Box3>();
      for (const brick of bricks) {
        const box = brickConstructionBounds(brick);
        box.max.y += 0.24;
        boxes.set(brick.id, box);
      }
      const index = importedRootRef.current && instanceIndex(importedRootRef.current);
      const lift = new Vector3(0, offset, 0);
      for (const part of imported?.instances ?? []) {
        const box = index?.bounds(part.id) ?? softwareSceneRef.current?.instanceBounds.get(part.id)?.clone().translate(lift);
        if (box) boxes.set(part.id, box);
      }
      const pose = automaticStepCamera(boxes, ids, camera.aspect, camera.fov);
      if (pose) {
        state.target.copy(pose.target);
        state.theta = pose.theta; state.phi = pose.phi; state.distance = pose.distance;
        if (camera.far < pose.distance * 3) { camera.far = pose.distance * 4; refreshProjection(camera); }
      }
      framed = { ids, aspect: camera.aspect, bricks, model: imported, offset };
    }
    return state;
  };
  const syncEdges = (activeRenderer: WebGLRenderer, interactive: boolean) => {
    const profile = rendererProfileRef.current;
    const ratio = interactive || profile !== "standard" ? 0.85 : Math.min(window.devicePixelRatio || 1, 1.25);
    if (ratio !== lastPixelRatio || lastWebGLRenderer !== activeRenderer) {
      activeRenderer.setPixelRatio(ratio); lastPixelRatio = ratio; lastWebGLRenderer = activeRenderer;
    }
    scene.traverse(object => {
      // Large imports use compact LineSegments rather than wide-edge
      // meshes. Keep these optional edges under the same mode control.
      if (object instanceof LineSegments && object.name === "ldraw:instanced-edges") {
        object.visible = propsRef.current.edgeMode !== "off";
        if (object.material instanceof ShaderMaterial && object.material.uniforms.whiteEdges) {
          object.material.uniforms.whiteEdges.value = propsRef.current.edgeMode === "thin-white";
        }
        return;
      }
      if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh ||
        !(object.material instanceof ShaderMaterial)) return;
      const mode = propsRef.current.edgeMode;
      if (object.userData.legacyEdges && profile === "legacy") {
        object.material.uniforms.lineWidth.value = NORMAL_EDGE_WIDTH_PX;
        object.material.uniforms.edgeOpacity.value = 1;
        object.material.uniforms.edgeColor.value.set(mode === "thin-white" ? "#ffffff" : "#000000");
        object.visible = mode !== "off" && !interactive;
      } else if (!object.userData.legacyEdges && profile === "standard") {
        object.material.uniforms.lineWidth.value = NORMAL_EDGE_WIDTH_PX * ratio;
        object.material.uniforms.edgeContrast.value = NORMAL_EDGE_CONTRAST;
        object.material.uniforms.whiteEdges.value = mode === "thin-white";
        object.visible = mode !== "off";
      } else {
        object.visible = false; // A renderer swap can precede rebuilding local draw batches.
      }
      setWideLineResolution(object.material, activeRenderer.domElement.width, activeRenderer.domElement.height);
    });
  };
  /** Returns false when no usable renderer is available. */
  const drawScene = (interactive: boolean) => {
    const ids = propsRef.current.automaticStepIds;
    const activeRenderer = rendererRef.current;
    if (!activeRenderer || (activeRenderer instanceof WebGLRenderer && isFailedRenderer(activeRenderer))) return false;
    if (activeRenderer instanceof WebGLRenderer) {
      syncEdges(activeRenderer, interactive);
      syncHiddenImported();
      // The model may be lifted above the floor for display.
      if (jointMarkerRef.current) jointMarkerRef.current.position.y = importedOffsetRef.current;
      try { activeRenderer.render(scene, camera); }
      catch { recover(activeRenderer); }
    } else {
      activeRenderer.render(
        camera,
        cameraStateRef.current.target,
        previewBrickRef.current ? propsRef.current.bricks.map(brick => brick.id === previewBrickRef.current!.id ? previewBrickRef.current! : brick) : propsRef.current.bricks,
        propsRef.current.selectedId,
        softwareSceneRef.current,
        importedOffsetRef.current,
        interactive,
        propsRef.current.instructionFocusIds,
        constructionAreaRef.current,
        propsRef.current.darkMode,
        placementPreviewGeometryRef.current,
        placementPreviewBrickRef.current,
        propsRef.current.edgeMode,
        propsRef.current.selectedIds,
        propsRef.current.instructionFadePreviousParts,
        propsRef.current.hiddenIds,
        propsRef.current.hideConstructionGround,
        ids,
      );
    }
    return true;
  };
  /** Moves the rotation anchor marker; returns the pivot in display coordinates. */
  const updateRotationAnchor = () => {
    let rotationGizmoPivot: Vector3 | null = null;
    const marker = rotationAnchorMarkerRef.current;
    const selectedAnchor = propsRef.current.selectedRotationAnchor;
    const selectedInstance = selectedAnchor && propsRef.current.selectedId
      ? propsRef.current.imported?.instances.find(instance => instance.id === propsRef.current.selectedId)
      : undefined;
    if (marker && selectedAnchor && selectedInstance && sceneModelRef.current === propsRef.current.imported) {
      camera.updateMatrixWorld(true);
      let displayMatrix = selectedInstance.matrix;
      const drag = dragRef.current;
      const draggedMember = drag?.members.find(member => member.id === selectedInstance.id);
      if (drag && draggedMember?.matrix && drag.destination) {
        if (drag.members.length > 1) {
          displayMatrix = [...draggedMember.matrix] as Affine;
          displayMatrix[3] += (drag.destination.x - drag.origin.x) * 20;
          displayMatrix[7] -= (drag.destination.y - drag.origin.y) * 20;
          displayMatrix[11] += (drag.destination.z - drag.origin.z) * 20;
        } else if (drag.connection) {
          displayMatrix = drag.connection.matrix;
        } else if (drag.id === selectedInstance.id) {
          displayMatrix = [...draggedMember.matrix] as Affine;
          displayMatrix[3] = drag.destination.x * 20;
          displayMatrix[7] = -(drag.destination.y - importedOffsetRef.current) * 20;
          displayMatrix[11] = drag.destination.z * 20;
        }
      }
      rotationGizmoPivot = new Vector3(...selectedAnchor)
        .applyMatrix4(worldMatrix(displayMatrix));
      rotationGizmoPivot.y += importedOffsetRef.current;
      const screenPoint = rotationGizmoPivot.clone();
      screenPoint.project(camera);
      if (screenPoint.x >= -1 && screenPoint.x <= 1 &&
        screenPoint.y >= -1 && screenPoint.y <= 1 &&
        screenPoint.z >= -1 && screenPoint.z <= 1) {
        const rectangle = host.getBoundingClientRect();
        marker.style.display = "grid";
        marker.style.left = `${(screenPoint.x + 1) * rectangle.width / 2}px`;
        marker.style.top = `${(1 - screenPoint.y) * rectangle.height / 2}px`;
      } else {
        marker.style.display = "none";
      }
    } else if (marker) {
      marker.style.display = "none";
    }
    return rotationGizmoPivot;
  };
  const outlineSceneMatches = () => {
    const current = propsRef.current;
    return sceneProjectRef.current === current.projectId && sceneModelRef.current === current.imported;
  };
  const outlineBounds = (id: string) => {
    if (propsRef.current.hiddenIds?.has(id)) return null;
    const box = !outlineSceneMatches() ? null : importedRootRef.current
      ? instanceIndex(importedRootRef.current)?.records.get(id)?.bounds : softwareSceneRef.current?.instanceBounds.get(id);
    if (box) return box;
    const local = brickRootRef.current ? importedSelectionBounds(brickRootRef.current, id) : null;
    return local?.translate(new Vector3(0, -importedOffsetRef.current, 0)) ?? null;
  };
  const drawOverlay = () => {
    const current = propsRef.current;
    const matches = outlineSceneMatches();
    const instructionHighlights = current.instructionFocusIds && current.instructionHighlightEnabled
      ? current.instructionFocusIds
      : undefined;
    overlay.selection = new Set([
      ...(current.selectedIds?.length ? current.selectedIds : current.selectedId ? [current.selectedId] : []),
      ...(instructionHighlights ?? []),
      ...(current.instructionSelectionIds ?? []),
    ]);
    const instructionSelection = current.instructionSelectionIds ?? new Set<string>();
    overlay.selectionColors = new Map([...instructionSelection].map(id => [id, INSTRUCTION_CHECKBOX_COLOR]));
    overlay.selectionAccents = new Map([...instructionSelection]
      .filter(id => instructionHighlights?.has(id))
      .map(id => [id, { color: INSTRUCTION_ACTIVE_COLOR, strokeWidth: OVERLAPPING_INSTRUCTION_STROKE_WIDTH }]));
    overlay.focusedCollisions = showCollisionsRef.current && activeCollisionPairRef.current
      ? new Set(activeCollisionPairRef.current)
      : new Set();
    overlay.selectionColor = instructionHighlights?.size
      ? INSTRUCTION_ACTIVE_COLOR
      : showCollisionsRef.current ? "#00b8d9" : "#e45e32";
    const overlayHidden = current.hiddenIds;
    overlay.draw(camera, importedOffsetRef.current, outlineBounds,
      (id, boundsOnly) => overlayHidden?.has(id) ? null : partOutlineGeometry(id, matches ? importedRootRef.current : null, brickRootRef.current,
        matches ? softwareSceneRef.current : undefined, importedOffsetRef.current, boundsOnly));
  };
  const updateGizmos = (rotationGizmoPivot: Vector3 | null) => {
    const current = propsRef.current;
    const selectedBounds = new Box3();
    const selectionIds = current.selectedIds?.length
      ? current.selectedIds
      : current.selectedId ? [current.selectedId] : [];
    for (const id of selectionIds) {
      const bounds = outlineBounds(id);
      if (bounds) selectedBounds.union(bounds.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
    }
    const primarySelectionId = current.selectedId && selectionIds.includes(current.selectedId)
      ? current.selectedId : selectionIds[0];
    const primaryBrick = current.bricks.find(brick => brick.id === primarySelectionId);
    const primaryImported = current.imported?.instances.find(instance => instance.id === primarySelectionId);
    const initialRotationAngles: Partial<RotationAngles> | undefined = primaryBrick
      ? { x: primaryBrick.tiltX ?? 0, y: primaryBrick.rotation, z: primaryBrick.tiltZ ?? 0 }
      : primaryImported ? (() => {
        const angles = importedControlAngles(primaryImported);
        return { x: angles.tiltX, y: angles.rotationY, z: angles.tiltZ };
      })() : undefined;
    rotationGizmo.update(
      camera,
      selectedBounds,
      !!current.showRotationHandles && current.toolMode === "select" && selectionIds.length > 0 && !dragRef.current &&
        !!current.onChangeSelectionRotation && !current.flexEditingActive,
      rotationHandleLabelsRef.current,
      rotationGizmoPivot,
      `${current.projectId}\u001e${[...selectionIds].sort().join("\u001f")}`,
      initialRotationAngles,
    );
    const flexTarget = current.flexEditingActive && !dragRef.current && primaryImported
      ? primaryImported
      : null;
    const activeFlexPreview = flexController.getActiveFlexPreview();
    const flexTargetSpec = activeFlexPreview && flexTarget && activeFlexPreview.id === flexTarget.id
      ? activeFlexPreview.spec
      : (flexTarget ? resolveFlexSpecForInstance(current.imported, flexTarget) : null);
    const hostRect = flexTargetSpec ? host.getBoundingClientRect() : null;
    flexGizmo.update(
      camera,
      hostRect?.width ?? host.clientWidth,
      hostRect?.height ?? host.clientHeight,
      flexTargetSpec ? flexTarget!.matrix : null,
      flexTargetSpec?.anchors ?? null,
      current.selectedFlexAnchorIndex ?? 0,
      importedOffsetRef.current,
      translateRef.current("flex.anchorsLabel"),
      translateRef.current("flex.anchorPoint"),
    );
  };
  const invalidate = () => {
    if (animationFrame !== null) return;
    animationFrame = window.requestAnimationFrame(() => {
      animationFrame = null;
      const preview = pendingPreviewRef.current;
      pendingPreviewRef.current = null;
      preview?.();
      const interactive = performance.now() - interactionTimeRef.current < 180;
      const state = frameAutomaticStep();
      setInstructionCameraMirrorX(camera, false);
      makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
      updateCameraAxisIndicator(cameraAxisIndicatorRef.current, state.theta, state.phi);
      applyInstructionCameraRotation(camera, state.target, propsRef.current.viewRotation);
      if (!drawScene(interactive)) return;
      // Everything below (and pointer picking) works in screen coordinates.
      setInstructionCameraMirrorX(camera, true);
      const rotationGizmoPivot = updateRotationAnchor();
      drawOverlay();
      updateGizmos(rotationGizmoPivot);
      if (interactive) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(invalidate, 190);
      }
    });
  };
  const dispose = () => {
    if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
    clearTimeout(settleTimer);
  };
  return { invalidate, dispose };
}
