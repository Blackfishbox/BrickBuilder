import { Mesh, MeshLambertMaterial, WebGLRenderer } from "three";
import { errorText } from "@/i18n/error-text";
import { appearanceCode } from "../editor/ldraw-editing";
import { resolveColor } from "../formats/colors";
import type { Affine, ImportedModel } from "../formats/types";
import { brickGeometry, disposePlacementRoot } from "./builder-canvas-renderer";
import { PLACEMENT_PREVIEW_ID } from "./canvas-placement-preview";
import type { CanvasLiveProps, CanvasRefs } from "./canvas-refs";
import { createImportedGroup } from "./imported-scene";
import { InstanceIndex } from "./instance-index";
import { compilePart } from "./ldraw-geometry";
import { createLocalBrickEdgeBatches } from "./local-brick-edge-batches";
import type { CameraController } from "./use-canvas-camera-controller";
import type { Brick } from "@/features/editor/model";

interface PlacementRootOptions extends Pick<CanvasLiveProps,
  "placementPreview" | "selectedType" | "selectedColor" | "selectedColorCode" | "toolMode"> {
  refs: CanvasRefs;
  cameraStateRef: CameraController["cameraStateRef"];
  setToggleToast(message: string): void;
}

/** Rebuilds the transparent preview of the part that the next tap places. */
export function rebuildPlacementRoot({
  refs, cameraStateRef, placementPreview, selectedType, selectedColor, selectedColorCode, toolMode, setToggleToast,
}: PlacementRootOptions) {
  const {
    sceneRef, rendererRef, placementRootRef, placementIndexRef, placementPreviewGeometryRef,
    placementPreviewBrickRef, placementTargetRef, placementMatrixRef, stalePlacementPreviewRef,
    placementBottomRef, placementSourceMatrixRef, rendererProfileRef, invalidatorRef,
  } = refs;
  const scene = sceneRef.current;
  if (!scene) return;
  if (placementRootRef.current) {
    scene.remove(placementRootRef.current);
    disposePlacementRoot(placementRootRef.current);
  }
  placementRootRef.current = null;
  placementIndexRef.current = null;
  placementPreviewGeometryRef.current = null;
  placementPreviewBrickRef.current = null;
  placementSourceMatrixRef.current = null;
  placementBottomRef.current = 0;
  if (toolMode !== "build" || stalePlacementPreviewRef.current) {
    invalidatorRef.current?.();
    return;
  }
  const target = placementTargetRef.current ?? cameraStateRef.current.target;
  placementTargetRef.current = { ...target };
  if (placementPreview) {
    try {
      const source = placementPreview.model.instances[0];
      if (!source || source.part.status !== "resolved") throw new Error("Part geometry is unavailable.");
      const colorCode = appearanceCode(selectedColor, selectedColorCode);
      const instance = { ...source, id: PLACEMENT_PREVIEW_ID, colorCode, color: resolveColor(colorCode) };
      const model: ImportedModel = { ...placementPreview.model, instances: [instance] };
      const matrix = placementMatrixRef.current
        ? [...placementMatrixRef.current] as Affine
        : [...source.matrix] as Affine;
      if (!placementMatrixRef.current) {
        matrix[3] = target.x * 20;
        matrix[7] = (placementPreview.bottom - target.y) * 20;
        matrix[11] = target.z * 20;
      }
      placementSourceMatrixRef.current = [...source.matrix] as Affine;
      placementBottomRef.current = placementPreview.bottom;
      placementPreviewGeometryRef.current = {
        surfaces: compilePart(model, source.reference, "16"), matrix, colorCode,
      };
      if (rendererRef.current instanceof WebGLRenderer) {
        const profile = rendererProfileRef.current;
        const root = createImportedGroup(model, profile === "standard" ? undefined : {
          compactFaces: true, edges: profile === "legacy" ? "legacy" : "none",
        });
        const index = new InstanceIndex(root, model);
        index.preview(PLACEMENT_PREVIEW_ID, matrix);
        root.name = "placement-preview";
        root.traverse(object => {
          if (object instanceof Mesh) object.renderOrder = 5;
        });
        scene.add(root);
        placementRootRef.current = root;
        placementIndexRef.current = index;
      }
    } catch (error) {
      setToggleToast(`${placementPreview.part.ldrawId}: ${errorText(error, refs.localeRef.current)}`);
      placementPreviewGeometryRef.current = null;
    }
  } else {
    const brick: Brick = {
      id: "placement-preview-brick", type: selectedType, color: selectedColor,
      x: target.x, y: target.y, z: target.z, rotation: 0,
    };
    placementPreviewBrickRef.current = brick;
    if (rendererRef.current instanceof WebGLRenderer) {
      const material = new MeshLambertMaterial({
        color: selectedColor,
      });
      const mesh = new Mesh(brickGeometry(selectedType).clone(), material);
      mesh.name = "placement-preview";
      mesh.position.set(target.x, target.y, target.z);
      mesh.renderOrder = 5;
      const profile = rendererProfileRef.current;
      if (profile === "standard" || profile === "legacy") {
        mesh.add(...createLocalBrickEdgeBatches([{ ...brick, x: 0, y: 0, z: 0 }], profile === "legacy"));
      }
      scene.add(mesh);
      placementRootRef.current = mesh;
    }
  }
  invalidatorRef.current?.();
}
