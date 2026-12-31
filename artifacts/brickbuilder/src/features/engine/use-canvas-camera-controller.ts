import { refreshProjection } from "./instruction-camera";
import { useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import { Box3, Group, PerspectiveCamera, Vector3 } from "three";
import type { Brick } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import type { CameraGroundBasis, StandardCameraView } from "./camera-views";
import { brickConstructionBounds } from "./construction-floor";
import { cameraGroundBasis, initialViewTheta, standardCameraAngles, updateCameraAxisIndicator } from "./camera-views";
import { importedSelectionBounds } from "./imported-selection";
import { fitBoundsToView, makeCameraPosition } from "./builder-canvas-utils";
import { stackingBounds } from "./stacking";
import type { SoftwareScene } from "./software-scene";
import type { ConnectionOverlay } from "../connections/overlay";
import type { InstructionCamera } from "../instructions/types";
import { DEFAULT_INSTRUCTION_PHI } from "./instruction-camera";

interface CameraProps {
  finePositionBasisRef?: MutableRefObject<CameraGroundBasis>;
  imported?: ImportedModel;
  selectedIds?: readonly string[];
  selectedId: string | null;
  bricks: Brick[];
  projectId?: string;
  onViewCameraChange?: (camera: InstructionCamera, rotation?: [number, number, number]) => void;
  viewCamera?: InstructionCamera;
  viewStepId?: string;
  viewStudioCameraScale?: number;
  viewStudioCameraTarget?: readonly [number, number, number];
}

export interface CameraState {
  theta: number;
  phi: number;
  distance: number;
  target: Vector3;
}

export interface CameraReference {
  distance: number;
  target: Vector3;
  theta: number;
  phi: number;
}

interface CanvasCameraControllerOptions {
  propsRef: MutableRefObject<CameraProps>;
  cameraRef: MutableRefObject<PerspectiveCamera | null>;
  hostRef: RefObject<HTMLDivElement | null>;
  axisIndicatorRef: RefObject<SVGSVGElement | null>;
  importedRootRef: MutableRefObject<Group | null>;
  softwareSceneRef: MutableRefObject<SoftwareScene | undefined>;
  importedOffsetRef: MutableRefObject<number>;
  importedBoundsRef: MutableRefObject<Box3 | null>;
  sceneModelRef: MutableRefObject<ImportedModel | undefined>;
  sceneProjectRef: MutableRefObject<string | undefined>;
  overlayRef: MutableRefObject<ConnectionOverlay | null>;
  finePositionBasisRef?: MutableRefObject<CameraGroundBasis>;
  interactionTimeRef: MutableRefObject<number>;
  invalidate(): void;
}

export function useCanvasCameraController({
  propsRef,
  cameraRef,
  hostRef,
  axisIndicatorRef,
  importedRootRef,
  softwareSceneRef,
  importedOffsetRef,
  importedBoundsRef,
  sceneModelRef,
  sceneProjectRef,
  overlayRef,
  finePositionBasisRef,
  interactionTimeRef,
  invalidate,
}: CanvasCameraControllerOptions) {
  const cameraStateRef = useRef<CameraState>({
    theta: initialViewTheta(propsRef.current.viewStepId),
    phi: DEFAULT_INSTRUCTION_PHI,
    distance: 17,
    target: new Vector3(0, 0, 0),
  });
  const cameraReferenceRef = useRef<CameraReference>({
    distance: 17,
    target: new Vector3(),
    theta: initialViewTheta(propsRef.current.viewStepId),
    phi: DEFAULT_INSTRUCTION_PHI,
  });

  useEffect(() => {
    if (finePositionBasisRef) finePositionBasisRef.current =
      cameraGroundBasis(cameraStateRef.current.theta, cameraStateRef.current.phi);
  }, [finePositionBasisRef]);

  const alignCameraToView = (view: StandardCameraView) => {
    const camera = cameraRef.current;
    if (!camera) return;
    const state = cameraStateRef.current;
    const angles = standardCameraAngles(view);
    state.theta = angles.theta;
    state.phi = angles.phi;
    if (finePositionBasisRef) finePositionBasisRef.current = cameraGroundBasis(state.theta, state.phi);
    makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
    updateCameraAxisIndicator(axisIndicatorRef.current, state.theta, state.phi);
    invalidate();
  };

  const restoreStepCamera = () => {
    const stored = propsRef.current.viewCamera;
    const state = cameraStateRef.current;
    const reference = cameraReferenceRef.current;
    state.theta = stored?.theta ?? reference.theta;
    state.phi = stored?.phi ?? reference.phi;
    const scale = propsRef.current.viewStudioCameraScale;
    const fov = cameraRef.current?.fov ?? 42;
    const studioDistance = scale ? Math.max(0.1, (scale / 20) / Math.tan(fov * Math.PI / 360)) : undefined;
    state.distance = stored?.distance ?? studioDistance ?? reference.distance;
    state.target.copy(stored
      ? new Vector3(...stored.target)
      : propsRef.current.viewStudioCameraTarget
        ? new Vector3(...propsRef.current.viewStudioCameraTarget)
        : reference.target);
    if (finePositionBasisRef) finePositionBasisRef.current = cameraGroundBasis(state.theta, state.phi);
    invalidate();
  };

  const updateCamera = (
    theta: number,
    phi: number,
    distance: number,
    target = cameraStateRef.current.target,
  ) => {
    const state = cameraStateRef.current;
    const camera = cameraRef.current;
    if (!camera) return;
    state.theta = theta;
    // Zoom and two-finger pan pass the current angle through unchanged.
    // Preserve a deliberate near-top preset unless the user orbits vertically.
    if (Math.abs(phi - state.phi) >= 1e-9) {
      const minPhi = state.phi < 0.25 ? 0.08 : 0.25;
      state.phi = Math.max(minPhi, Math.min(propsRef.current.viewStepId ? Math.PI - 0.08 : 1.42, phi));
    }
    const maxDistance = Math.max(1500, camera.far / 2);
    state.distance = Math.max(3, Math.min(maxDistance, distance));
    state.target.copy(target);
    if (finePositionBasisRef) finePositionBasisRef.current = cameraGroundBasis(state.theta, state.phi);
    interactionTimeRef.current = performance.now();
    makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
    updateCameraAxisIndicator(axisIndicatorRef.current, state.theta, state.phi);
    invalidate();
  };

  const fitCurrentModel = () => {
    const camera = cameraRef.current;
    if (!camera) return;
    const current = propsRef.current;
    const bounds = new Box3();
    const selectedIds = new Set(current.selectedIds?.length
      ? current.selectedIds
      : current.selectedId ? [current.selectedId] : []);
    if (selectedIds.size) {
      for (const brick of current.bricks) {
        if (selectedIds.has(brick.id)) bounds.union(brickConstructionBounds(brick));
      }
      const selectedImported = current.imported &&
        sceneModelRef.current === current.imported &&
        sceneProjectRef.current === current.projectId;
      if (selectedImported && current.imported) {
        for (const id of selectedIds) {
          if (!current.imported.instances.some(instance => instance.id === id)) continue;
          const webglBounds = importedRootRef.current ? importedSelectionBounds(importedRootRef.current, id) : null;
          const softwareBounds = !webglBounds ? softwareSceneRef.current?.instanceBounds.get(id)?.clone() : null;
          if (webglBounds) bounds.union(webglBounds);
          else if (softwareBounds) bounds.union(softwareBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
          else {
            const sourceBounds = stackingBounds(current.imported).get(id)?.clone();
            if (sourceBounds) bounds.union(sourceBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
          }
        }
      }
    }
    if (bounds.isEmpty()) {
      for (const brick of current.bricks) bounds.union(brickConstructionBounds(brick));
    }
    const currentImported = current.imported;
    if (currentImported && sceneModelRef.current === currentImported &&
      sceneProjectRef.current === current.projectId && importedBoundsRef.current) {
      if (!selectedIds.size || bounds.isEmpty()) bounds.union(importedBoundsRef.current);
    }
    if (bounds.isEmpty()) return;

    const rectangle = hostRef.current?.getBoundingClientRect();
    if (rectangle && rectangle.width > 0 && rectangle.height > 0) {
      camera.aspect = rectangle.width / rectangle.height;
      refreshProjection(camera);
    }
    fitBoundsToView(camera, bounds, cameraStateRef.current);
    const state = cameraStateRef.current;
    cameraReferenceRef.current = {
      distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi,
    };
    invalidate();
    propsRef.current.onViewCameraChange?.({
      theta: state.theta, phi: state.phi, distance: state.distance, target: state.target.toArray(),
      referenceDistance: state.distance, referenceTarget: state.target.toArray(),
    });
  };

  const focusPartIds = (ids: readonly string[]) => {
    const camera = cameraRef.current;
    if (!camera || !ids.length) return;
    const current = propsRef.current;
    const idSet = new Set(ids);
    const bounds = new Box3();
    for (const brick of current.bricks) {
      if (idSet.has(brick.id)) bounds.union(brickConstructionBounds(brick));
    }
    const selectedImported = current.imported &&
      sceneModelRef.current === current.imported &&
      sceneProjectRef.current === current.projectId;
    if (selectedImported && current.imported) {
      for (const id of idSet) {
        if (!current.imported.instances.some(instance => instance.id === id)) continue;
        const webglBounds = importedRootRef.current ? importedSelectionBounds(importedRootRef.current, id) : null;
        const softwareBounds = !webglBounds ? softwareSceneRef.current?.instanceBounds.get(id)?.clone() : null;
        if (webglBounds) bounds.union(webglBounds);
        else if (softwareBounds) bounds.union(softwareBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
        else {
          const sourceBounds = stackingBounds(current.imported).get(id)?.clone();
          if (sourceBounds) bounds.union(sourceBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
        }
      }
    }
    if (bounds.isEmpty() && overlayRef.current) {
      for (const id of idSet) {
        const collisionBox = overlayRef.current.collisions.get(id);
        if (collisionBox) bounds.union(collisionBox.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
      }
    }
    if (bounds.isEmpty()) return;
    const rectangle = hostRef.current?.getBoundingClientRect();
    if (rectangle && rectangle.width > 0 && rectangle.height > 0) {
      camera.aspect = rectangle.width / rectangle.height;
      refreshProjection(camera);
    }
    fitBoundsToView(camera, bounds, cameraStateRef.current);
    const state = cameraStateRef.current;
    cameraReferenceRef.current = {
      distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi,
    };
    invalidate();
    propsRef.current.onViewCameraChange?.({
      theta: state.theta, phi: state.phi, distance: state.distance, target: state.target.toArray(),
      referenceDistance: state.distance, referenceTarget: state.target.toArray(),
    });
  };

  return {
    cameraStateRef, cameraReferenceRef, alignCameraToView, restoreStepCamera,
    fitCurrentModel, focusPartIds, updateCamera,
  };
}

export type CameraController = ReturnType<typeof useCanvasCameraController>;
