import type { MutableRefObject } from "react";
import { PerspectiveCamera, Plane, Raycaster, Vector3 } from "three";
import type { BuilderCanvasProps } from "./builder-canvas-types";
import type { PointerPoint } from "./camera-gesture";

interface CameraState {
  theta: number;
  phi: number;
  distance: number;
  target: Vector3;
}

interface CameraReference {
  theta: number;
  phi: number;
  distance: number;
  target: Vector3;
}

interface WheelControllerOptions {
  host: HTMLElement;
  cameraRef: MutableRefObject<PerspectiveCamera | null>;
  propsRef: MutableRefObject<BuilderCanvasProps>;
  getCameraState(): CameraState;
  getCameraReference(): CameraReference;
  makeRay(point: PointerPoint): Raycaster | null;
  updateCamera(theta: number, phi: number, distance: number, target: Vector3): void;
}

export function createCanvasWheelHandler({
  host,
  cameraRef,
  propsRef,
  getCameraState,
  getCameraReference,
  makeRay,
  updateCamera,
}: WheelControllerOptions) {
  return (event: WheelEvent) => {
    if (event.target instanceof Element &&
      event.target.closest("button, input, select, textarea, .canvas-collision-status, [data-canvas-overlay], [data-camera-axis-control]")) return;
    event.preventDefault();
    if (!event.deltaY) return;

    const rect = host.getBoundingClientRect();
    const delta = event.deltaY * (
      event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? Math.max(1, rect.height)
          : 1
    );
    const state = getCameraState();
    const camera = cameraRef.current;
    if (!camera) return;

    const raycaster = makeRay({ x: event.clientX, y: event.clientY });
    const cameraDirection = camera.getWorldDirection(new Vector3());
    const zoomPlane = new Plane().setFromNormalAndCoplanarPoint(cameraDirection, state.target);
    const anchor = raycaster?.ray.intersectPlane(zoomPlane, new Vector3());
    const requestedDistance = state.distance * Math.exp(Math.max(-1200, Math.min(1200, delta)) * 0.001);
    const maxDistance = Math.max(1500, camera.far / 2);
    const nextDistance = Math.max(3, Math.min(maxDistance, requestedDistance));
    if (nextDistance === state.distance) return;
    const nextTarget = anchor
      ? state.target.clone().addScaledVector(anchor.sub(state.target), 1 - nextDistance / state.distance)
      : state.target.clone();
    updateCamera(state.theta, state.phi, requestedDistance, nextTarget);

    const current = propsRef.current;
    const reference = getCameraReference();
    current.onViewCameraChange?.({
      theta: state.theta,
      phi: state.phi,
      distance: state.distance,
      target: state.target.toArray(),
      referenceDistance: reference.distance,
      referenceTarget: reference.target.toArray(),
    });
  };
}
