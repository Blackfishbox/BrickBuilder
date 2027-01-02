import { errorText } from "@/i18n/error-text";
import { Box3, Group, Vector3, WebGLRenderer } from "three";
import type { ImportedModel } from "../formats/types";
import { type AssemblyAnimationPart, startAssemblyAnimation } from "./assembly-animation";
import { disposeImported } from "./builder-canvas-renderer";
import { type GraphicsProfile, fitBoundsToView, nextGraphicsProfile, softwareWarning } from "./builder-canvas-utils";
import type { CanvasRefs } from "./canvas-refs";
import { FallbackRenderer } from "./fallback-renderer";
import { SceneBudgetExceeded, createImportedGroupAsync } from "./imported-scene";
import { InstanceIndex, instanceIndex } from "./instance-index";
import { refreshProjection } from "./instruction-camera";
import { reuseGeometryCache } from "./ldraw-geometry";
import { prepareGeometry } from "./prepare-geometry";
import {
  type SoftwareScene, createSoftwareScene, previewSoftwareTranslation, updateSoftwareScene,
} from "./software-scene";
import type { CameraController } from "./use-canvas-camera-controller";
import type { MessageId } from "@/i18n/messages";
import { playSoundEffect } from "@/platform/sound-effects";

interface ModelBuildOptions {
  refs: CanvasRefs;
  camera: Pick<CameraController, "cameraStateRef" | "cameraReferenceRef" | "restoreStepCamera">;
  /** Runs the given framing, then restores the view in which the project was left. */
  showWithSavedView(fit: () => void): void;
  imported: ImportedModel | undefined;
  projectId: string | undefined;
  buildAttempt: number;
  graphicsProfile: GraphicsProfile;
  setGraphicsProfile(profile: GraphicsProfile): void;
  setRenderWarning(message: string | null): void;
  setSceneStatus(message: string | null): void;
  refreshInstructionFocus(): void;
  refreshConnections(): void;
  updateImportedSelection(): void;
}

/** Boxes of missing parts are only estimated, so known parts decide where the floor is. */
function modelBottom(model: ImportedModel, bounds: Box3, partBounds: (id: string) => Box3 | undefined): number {
  let bottom = Infinity;
  for (const instance of model.instances) {
    if (instance.part.status !== "resolved") continue;
    const box = partBounds(instance.id);
    if (box && !box.isEmpty()) bottom = Math.min(bottom, box.min.y);
  }
  return Number.isFinite(bottom) ? bottom : bounds.min.y;
}

/** Updates the imported model in place or builds a new scene for it; returns the cancel function. */
export function buildCanvasModel({
  refs, camera: { cameraStateRef, cameraReferenceRef, restoreStepCamera }, showWithSavedView, imported, projectId, buildAttempt,
  graphicsProfile, setGraphicsProfile, setRenderWarning, setSceneStatus, refreshInstructionFocus, refreshConnections,
  updateImportedSelection,
}: ModelBuildOptions) {
  const {
    localeRef, translateRef, hostRef, sceneRef, cameraRef, rendererRef, brickRootRef, importedRootRef,
    sceneModelRef, sceneProjectRef, importedBoundsRef, refreshConstructionAreaRef, softwareSceneRef,
    importedOffsetRef, buildControllerRef, assemblyAnimationRef, rendererProfileRef, requestedProfileRef,
    renderingProjectRef, replaceRendererRef, rollbackRef, attemptRef, invalidatorRef, propsRef,
  } = refs;
  const playModelLoadedSound = () => {
    if (!propsRef.current.muteModelLoadSound) playSoundEffect("modelLoaded");
  };
  assemblyAnimationRef.current?.();
  assemblyAnimationRef.current = null;
  const scene = sceneRef.current;
  const camera = cameraRef.current;
  if (!scene || !camera) return;
  const previousModel = sceneModelRef.current;
  const sameModel = sceneProjectRef.current === projectId && !!imported && previousModel?.originalBytes === imported.originalBytes;
  const previousOffset = importedOffsetRef.current;
  rollbackRef.current?.();
  const retry = attemptRef.current >= 0 && attemptRef.current !== buildAttempt;
  attemptRef.current = buildAttempt;
  const changedProject = renderingProjectRef.current !== projectId;
  renderingProjectRef.current = projectId;
  if (changedProject && !retry &&
    (graphicsProfile !== "standard" || rendererProfileRef.current === "software")) {
    if (rendererProfileRef.current === "software") return;
    setGraphicsProfile("standard");
    return;
  }
  const replace = retry || requestedProfileRef.current !== graphicsProfile ||
    (changedProject && rendererProfileRef.current !== graphicsProfile);
  requestedProfileRef.current = graphicsProfile;
  if (replace) {
    if (importedRootRef.current) {
      scene.remove(importedRootRef.current);
      disposeImported(importedRootRef.current);
      importedRootRef.current = null;
    }
    replaceRendererRef.current?.(graphicsProfile);
  }
  const previous = importedRootRef.current;
  if (imported) reuseGeometryCache(previousModel, imported);
  if (imported && sameModel && !replace) {
    try {
      const index = previous && instanceIndex(previous);
      const software = softwareSceneRef.current;
      if ((index && index.update(imported)) ||
        (rendererRef.current instanceof FallbackRenderer && software && updateSoftwareScene(software, imported))) {
        refreshInstructionFocus();
        sceneModelRef.current = imported;
        const updatedBounds = new Box3();
        if (index) {
          for (const instance of imported.instances) {
            const partBounds = index.bounds(instance.id);
            if (partBounds) updatedBounds.union(partBounds);
          }
        } else if (software) {
          const offset = new Vector3(0, importedOffsetRef.current, 0);
          for (const instance of imported.instances) {
            const partBounds = software.instanceBounds.get(instance.id);
            if (partBounds) updatedBounds.union(partBounds.clone().translate(offset));
          }
        }
        importedBoundsRef.current = updatedBounds.isEmpty() ? null : updatedBounds;
        setSceneStatus(null);
        refreshConstructionAreaRef.current?.();
        if (software) setRenderWarning(softwareWarning(software, localeRef.current, translateRef.current));
        updateImportedSelection();
        refreshConnections();
        return;
      }
    } catch (error) {
      // Replan the scene if an edit makes the previously chosen GPU detail
      // exceed its budget. The index has not mutated its live draws yet.
      if (!(error instanceof SceneBudgetExceeded)) {
        setRenderWarning(translateRef.current("canvas.renderUpdateError", { reason: errorText(error, localeRef.current) }));
        return;
      }
    }
  }
  const controller = new AbortController();
  buildControllerRef.current = controller;
  setRenderWarning(null);
  setSceneStatus(imported ? translateRef.current("canvas.prepareModel") : null);
  const reduceMotion = typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const build = async () => {
    if (!imported) {
      if (previous) { scene.remove(previous); disposeImported(previous); }
      importedRootRef.current = null; softwareSceneRef.current = undefined;
      importedBoundsRef.current = null; importedOffsetRef.current = 0; sceneModelRef.current = undefined;
      sceneProjectRef.current = projectId;
      if (brickRootRef.current) brickRootRef.current.visible = true;
      showWithSavedView(() => undefined);
      updateImportedSelection();
      refreshConnections();
      refreshConstructionAreaRef.current?.();
      return;
    }
    let lastProgress = 0;
    const progress = (stage: MessageId) => (completed: number, total: number) => {
      if (controller.signal.aborted || performance.now() - lastProgress < 80) return;
      lastProgress = performance.now();
      setSceneStatus(translateRef.current("canvas.progress", { stage: translateRef.current(stage), done: completed, total }));
    };
    await prepareGeometry(imported, { signal: controller.signal, onProgress: progress("canvas.geometryStage") });
    let root: Group | null = null, bounds: Box3;
    let software: SoftwareScene | undefined;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
    const maxGeometryBytes = (memory <= 1 ? 32 : memory <= 2 ? 64 : 96) * 1024 * 1024;
    const profile = rendererProfileRef.current;
    if (rendererRef.current instanceof WebGLRenderer && profile !== "software") {
      try {
        root = await createImportedGroupAsync(imported, {
          signal: controller.signal, onProgress: progress("canvas.sceneStage"), maxGeometryBytes,
          viewport: profile, missingParts: true,
        });
      } catch (error) {
        if (!(error instanceof SceneBudgetExceeded)) throw error;
        if (controller.signal.aborted) return;
        if (profile !== "legacy-faces") {
          setGraphicsProfile(nextGraphicsProfile(profile));
          return;
        }
      }
    }
    if (root) {
      try {
        new InstanceIndex(root, imported, maxGeometryBytes);
        bounds = new Box3().setFromObject(root);
      } catch (error) { disposeImported(root); throw error; }
    }
    else {
      software = await createSoftwareScene(imported, { signal: controller.signal, onProgress: progress("canvas.compatibilityStage") });
      controller.signal.throwIfAborted();
      if (rendererRef.current instanceof WebGLRenderer) replaceRendererRef.current?.("software");
      bounds = software.bounds.clone();
      setRenderWarning(softwareWarning(software, localeRef.current, translateRef.current));
    }
    if (controller.signal.aborted) { if (root) disposeImported(root); return; }
    if (previous) { scene.remove(previous); disposeImported(previous); }
    importedRootRef.current = null;
    softwareSceneRef.current = software;
    sceneModelRef.current = imported;
    sceneProjectRef.current = projectId;
    if (brickRootRef.current) brickRootRef.current.visible = true;
    if (!bounds.isEmpty()) {
      const offset = sameModel ? previousOffset : Math.max(0, -modelBottom(imported, bounds, id =>
        (root ? instanceIndex(root)?.records.get(id)?.bounds : software?.instanceBounds.get(id))));
      if (root) root.position.y = offset;
      importedOffsetRef.current = offset;
      bounds.translate(new Vector3(0, offset, 0));
      importedBoundsRef.current = bounds;
      const rectangle = hostRef.current?.getBoundingClientRect();
      if (rectangle && rectangle.height > 0) {
        camera.aspect = rectangle.width / rectangle.height;
        refreshProjection(camera);
      }
      if (!sameModel) {
        showWithSavedView(() => {
          fitBoundsToView(camera, bounds, cameraStateRef.current);
          const state = cameraStateRef.current;
          cameraReferenceRef.current = { distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi };
        });
        if (propsRef.current.viewCamera) restoreStepCamera();
      }
    }
    if (root) { scene.add(root); importedRootRef.current = root; }
    refreshConstructionAreaRef.current?.();
    refreshInstructionFocus();
    updateImportedSelection();
    refreshConnections();
    setSceneStatus(null);
    invalidatorRef.current?.();
    const canAnimateModel = !sameModel && !reduceMotion &&
      !propsRef.current.suppressModelLoadAnimation && imported.instances.length > 20;
    let animationConfigured = false;
    if (canAnimateModel) {
      const index = root ? instanceIndex(root) : undefined;
      const animationParts: AssemblyAnimationPart[] = [];
      for (const instance of imported.instances) {
        const partBounds = index?.records.get(instance.id)?.bounds ?? software?.instanceBounds.get(instance.id);
        if (partBounds && !partBounds.isEmpty()) {
          animationParts.push({ id: instance.id, bottom: partBounds.min.y, matrix: instance.matrix });
        }
      }
      const modelHeight = bounds.isEmpty() ? 0 : bounds.max.y - bounds.min.y;
      let cancelAnimation = () => {};
      cancelAnimation = startAssemblyAnimation(animationParts, {
        onTransform: (id, matrix) => {
          if (index) index.preview(id, matrix, false);
          else if (software) previewSoftwareTranslation(software, id, matrix);
          invalidatorRef.current?.();
        },
        requestFrame: callback => window.requestAnimationFrame(callback),
        cancelFrame: frame => window.cancelAnimationFrame(frame),
        dropDistance: Math.max(2, Math.min(8, modelHeight * 0.12)),
        onStart: () => {
          playModelLoadedSound();
        },
        onComplete: () => {
          if (assemblyAnimationRef.current === cancelAnimation) assemblyAnimationRef.current = null;
        },
      });
      if (animationParts.length) {
        animationConfigured = true;
        assemblyAnimationRef.current = cancelAnimation;
      }
    }
    if (!sameModel && !animationConfigured) {
      if (imported.instances.length <= 20) {
        if (!propsRef.current.muteModelLoadSound) playSoundEffect("brickPlacement");
      } else {
        playModelLoadedSound();
      }
    }
  };
  void build().catch(error => {
    if (controller.signal.aborted) return;
    setSceneStatus(null);
    setRenderWarning(translateRef.current("canvas.buildFailed", { reason: errorText(error, localeRef.current) }));
  });
  invalidatorRef.current?.();
  return () => {
    controller.abort();
  };
}
