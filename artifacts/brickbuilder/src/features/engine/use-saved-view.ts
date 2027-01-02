import { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { type PerspectiveCamera, Vector3 } from "three";
import { readProjectView, saveProjectView } from "../editor/project-view";
import type { CameraController } from "./use-canvas-camera-controller";

interface SavedViewOptions {
  /** Only the workspace keeps its view; previews and instructions frame the model themselves. */
  enabled: boolean;
  projectId?: string;
  cameraRef: MutableRefObject<PerspectiveCamera | null>;
  camera: Pick<CameraController, "cameraStateRef" | "cameraReferenceRef" | "updateCamera">;
}

/** Opens a project as it was last seen on this device instead of always showing it from the front. */
export function useSavedView({
  enabled, projectId, cameraRef, camera: { cameraStateRef, cameraReferenceRef, updateCamera },
}: SavedViewOptions) {
  const pendingRef = useRef(enabled);

  useLayoutEffect(() => {
    if (!enabled || !projectId) return;
    pendingRef.current = true;
    let timer = 0;
    const save = () => {
      window.clearTimeout(timer);
      // Before the model is shown, the camera does not belong to the project yet.
      if (pendingRef.current || !cameraRef.current) return;
      const { theta, phi, distance, target } = cameraStateRef.current, fitted = cameraReferenceRef.current;
      const moved = Math.abs(distance - fitted.distance) > 1e-3 || target.distanceTo(fitted.target) > 1e-3;
      saveProjectView(projectId, { camera: { theta, phi, ...(moved && { distance, target: target.toArray() }) } });
    };
    const saveSoon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 800);
    };
    const saveHidden = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pointerup", saveSoon, true);
    window.addEventListener("wheel", saveSoon, { capture: true, passive: true });
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", saveHidden);
    return () => {
      save();
      window.removeEventListener("pointerup", saveSoon, true);
      window.removeEventListener("wheel", saveSoon, true);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", saveHidden);
    };
  }, [enabled, projectId]);

  /** Frames a newly shown model with `fit`, then returns to the saved view if this is the project's first one. */
  const showWithSavedView = (fit: () => void) => {
    const saved = enabled && pendingRef.current && projectId ? readProjectView(projectId).camera : undefined;
    pendingRef.current = false;
    const state = cameraStateRef.current;
    if (saved) Object.assign(state, { theta: saved.theta, phi: saved.phi });
    fit();
    if (saved) {
      updateCamera(state.theta, state.phi, saved.distance ?? state.distance,
        saved.target ? new Vector3(...saved.target) : state.target);
    }
  };
  return showWithSavedView;
}
