import type { Dispatch, SetStateAction } from "react";
import { Color, Group, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { ConnectionOverlay } from "../connections/overlay";
import {
  disposeImported, disposePlacementRoot, disposeSceneObjects, setRendererSize,
} from "./builder-canvas-renderer";
import { type GraphicsProfile, makeCameraPosition } from "./builder-canvas-utils";
import { updateCameraAxisIndicator } from "./camera-views";
import { createCanvasConstructionFloor } from "./canvas-construction-floor";
import { createCanvasFlexController } from "./canvas-flex-controller";
import { createCanvasFrameLoop } from "./canvas-frame";
import type { CanvasRefs } from "./canvas-refs";
import { createCanvasRendererController } from "./canvas-renderer-controller";
import { observeCanvasResize } from "./canvas-resize-controller";
import { FallbackRenderer } from "./fallback-renderer";
import { createBuilderLighting } from "./lighting";
import { SelectionRotationGizmo } from "./selection-rotation-gizmo";
import { useSelectionRotationPreview } from "./selection-rotation-preview";
import type { CameraController } from "./use-canvas-camera-controller";
import { playSoundEffect } from "@/platform/sound-effects";

interface CanvasSceneOptions {
  refs: CanvasRefs;
  host: HTMLDivElement;
  cameraStateRef: CameraController["cameraStateRef"];
  selectionRotationPreview: ReturnType<typeof useSelectionRotationPreview>;
  darkMode: boolean;
  hideConstructionGround: boolean;
  connectionsVisible: boolean;
  setGraphicsProfile: Dispatch<SetStateAction<GraphicsProfile>>;
  setRendererVersion: Dispatch<SetStateAction<number>>;
}

/** Creates scene, renderer, gizmos and render loop once per mounted canvas; returns the cleanup. */
export function mountCanvasScene({
  refs, host, cameraStateRef, selectionRotationPreview, darkMode, hideConstructionGround, connectionsVisible,
  setGraphicsProfile, setRendererVersion,
}: CanvasSceneOptions) {
  const {
    translateRef, cameraAxisIndicatorRef, selectionMarqueeSvgRef, selectionMarqueePathRef, selectionGestureRef,
    rotationGizmoRef, flexGizmoRef, sceneRef, cameraRef, rendererRef, brickRootRef, importedRootRef,
    placementRootRef, placementIndexRef, placementPreviewGeometryRef, placementPreviewBrickRef,
    placementSourceMatrixRef, sceneModelRef, sceneProjectRef, constructionAreaRef, constructionBoundsRef,
    refreshConstructionAreaRef, softwareSceneRef, importedOffsetRef, buildControllerRef, assemblyAnimationRef,
    rendererProfileRef, replaceRendererRef, cancelActiveGestureRef, overlayRef, invalidatorRef, propsRef,
  } = refs;
  const scene = new Scene();
  scene.background = new Color(hideConstructionGround && darkMode ? "#4b5158" : darkMode ? "#111a18" : "#eef1ec");
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  const overlay = new ConnectionOverlay(host);
  overlay.visible = connectionsVisible;
  overlayRef.current = overlay;
  const rotationGizmo = new SelectionRotationGizmo(host, {
    onStart: () => {
      selectionRotationPreview.begin();
      propsRef.current.onStartSelectionRotation?.();
    },
    onChange: (axis, deltaDegrees, pivot) => {
      selectionRotationPreview.rotate(axis, deltaDegrees, pivot, importedOffsetRef.current);
      propsRef.current.onChangeSelectionRotation?.(axis, deltaDegrees, pivot, importedOffsetRef.current);
    },
    onEnd: () => {
      propsRef.current.onEndSelectionRotation?.();
      selectionRotationPreview.end();
    },
    onSetAngle: (axis, degrees, pivot) => {
      propsRef.current.onSetSelectionRotation?.(axis, degrees, pivot);
    },
  });
  rotationGizmoRef.current = rotationGizmo;
  const flexController = createCanvasFlexController({
    host,
    scene,
    propsRef,
    importedRootRef,
    importedOffsetRef,
    isWebGLRenderer: () => rendererRef.current instanceof WebGLRenderer,
    invalidate: () => invalidatorRef.current?.(),
    playPlacementSound: () => playSoundEffect("brickPlacement"),
  });
  const { flexGizmo, flexDragPreview, clearFlexDragPreview } = flexController;
  flexGizmoRef.current = flexGizmo;
  const rendererController = createCanvasRendererController({
    host,
    rendererRef,
    rendererProfileRef,
    replaceRendererRef,
    buildControllerRef,
    cancelActiveGesture: () => cancelActiveGestureRef.current?.(),
    createSoftwareRenderer: () => new FallbackRenderer(),
    fallbackAriaLabel: () => translateRef.current("canvas.fallbackAria"),
    setGraphicsProfile,
    setRendererVersion,
  });
  const { removeRenderer, replaceRenderer } = rendererController;
  replaceRenderer("standard");

  scene.add(createBuilderLighting());

  const { refreshConstructionArea } = createCanvasConstructionFloor({
    scene,
    darkMode,
    propsRef,
    constructionBoundsRef,
    constructionAreaRef,
    importedRootRef,
    softwareSceneRef,
    importedOffsetRef,
    sceneModelRef,
    sceneProjectRef,
    invalidate: () => invalidatorRef.current?.(),
  });
  refreshConstructionAreaRef.current = refreshConstructionArea;
  refreshConstructionArea();

  const brickRoot = new Group();
  scene.add(brickRoot);
  sceneRef.current = scene;
  cameraRef.current = camera;
  brickRootRef.current = brickRoot;

  const cameraState = cameraStateRef.current;
  makeCameraPosition(
    camera,
    cameraState.target,
    cameraState.theta,
    cameraState.phi,
    cameraState.distance,
  );
  updateCameraAxisIndicator(cameraAxisIndicatorRef.current, cameraState.theta, cameraState.phi);

  const { invalidate, dispose: disposeFrameLoop } = createCanvasFrameLoop({
    refs, cameraStateRef, host, scene, camera, overlay, rotationGizmo, flexController, rendererController,
  });
  invalidatorRef.current = invalidate;

  const stopObservingResize = observeCanvasResize({
    host,
    camera,
    selectionGestureRef,
    selectionMarqueeSvgRef,
    selectionMarqueePathRef,
    resizeRenderer: (width, height) => {
      if (rendererRef.current) setRendererSize(rendererRef.current, width, height);
    },
    invalidate,
  });
  invalidate();

  return () => {
    assemblyAnimationRef.current?.();
    assemblyAnimationRef.current = null;
    rotationGizmo.dispose(); if (rotationGizmoRef.current === rotationGizmo) rotationGizmoRef.current = null;
    clearFlexDragPreview();
    flexDragPreview.dispose();
    flexGizmo.dispose(); if (flexGizmoRef.current === flexGizmo) flexGizmoRef.current = null;
    overlay.dispose(); if (overlayRef.current === overlay) overlayRef.current = null;
    stopObservingResize();
    disposeFrameLoop();
    invalidatorRef.current = null;
    if (importedRootRef.current) {
      scene.remove(importedRootRef.current);
      disposeImported(importedRootRef.current);
      importedRootRef.current = null;
    }
    if (placementRootRef.current) {
      scene.remove(placementRootRef.current);
      disposePlacementRoot(placementRootRef.current);
      placementRootRef.current = null;
    }
    placementIndexRef.current = null;
    placementPreviewGeometryRef.current = null;
    placementPreviewBrickRef.current = null;
    placementSourceMatrixRef.current = null;
    disposeSceneObjects(scene);
    removeRenderer();
    replaceRendererRef.current = null;
    sceneRef.current = null;
    cameraRef.current = null;
    brickRootRef.current = null;
    refreshConstructionAreaRef.current = null;
  };
}
