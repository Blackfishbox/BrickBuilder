import { disposePlacementRoot } from "./builder-canvas-renderer";
import { makeCameraPosition } from "./builder-canvas-utils";
import { cameraGroundBasis, initialViewTheta } from "./camera-views";
import type { CanvasRefs } from "./canvas-refs";
import { DEFAULT_INSTRUCTION_PHI } from "./instruction-camera";
import type { CameraController } from "./use-canvas-camera-controller";

interface ProjectResetOptions {
  refs: CanvasRefs;
  camera: Pick<CameraController, "cameraStateRef" | "cameraReferenceRef">;
  setConnectionStatus(status: null): void;
  setFloatingCount(count: number): void;
}

/** Hides everything of the previous project at once, before the next one is built. */
export function resetCanvasForProject({
  refs, camera: { cameraStateRef, cameraReferenceRef }, setConnectionStatus, setFloatingCount,
}: ProjectResetOptions) {
  const {
    rotationAnchorMarkerRef, sceneRef, cameraRef, brickRootRef, importedRootRef, placementRootRef,
    placementIndexRef, placementPreviewGeometryRef, placementPreviewBrickRef, placementTargetRef,
    placementMatrixRef, placementSourceMatrixRef, importedBoundsRef, constructionBoundsRef,
    refreshConstructionAreaRef, softwareSceneRef, importedOffsetRef, buildControllerRef, rollbackRef,
    overlayRef, invalidatorRef, propsRef,
  } = refs;
  buildControllerRef.current?.abort();
  rollbackRef.current?.();

  if (importedRootRef.current) importedRootRef.current.visible = false;
  if (brickRootRef.current) brickRootRef.current.visible = false;
  softwareSceneRef.current = undefined;
  importedBoundsRef.current = null;
  importedOffsetRef.current = 0;
  constructionBoundsRef.current.makeEmpty();
  if (placementRootRef.current) {
    sceneRef.current?.remove(placementRootRef.current);
    disposePlacementRoot(placementRootRef.current);
    placementRootRef.current = null;
  }
  placementIndexRef.current = null;
  placementPreviewGeometryRef.current = null;
  placementPreviewBrickRef.current = null;
  placementSourceMatrixRef.current = null;
  placementTargetRef.current = null;
  placementMatrixRef.current = null;

  if (overlayRef.current) {
    overlayRef.current.contacts = [];
    overlayRef.current.previews = [];
    overlayRef.current.floating = new Map();
  }
  setConnectionStatus(null);
  setFloatingCount(0);
  rotationAnchorMarkerRef.current?.style.setProperty("display", "none");

  const cameraState = cameraStateRef.current;
  cameraState.theta = initialViewTheta(propsRef.current.viewStepId);
  cameraState.phi = DEFAULT_INSTRUCTION_PHI;
  const basisRef = propsRef.current.finePositionBasisRef;
  if (basisRef) basisRef.current = cameraGroundBasis(cameraState.theta, cameraState.phi);
  cameraState.distance = 17;
  cameraState.target.set(0, 0, 0);
  cameraReferenceRef.current = {
    theta: cameraState.theta, phi: cameraState.phi, distance: cameraState.distance,
    target: cameraState.target.clone(),
  };
  const camera = cameraRef.current;
  if (camera) makeCameraPosition(camera, cameraState.target, cameraState.theta, cameraState.phi, cameraState.distance);
  refreshConstructionAreaRef.current?.();
  invalidatorRef.current?.();
}
