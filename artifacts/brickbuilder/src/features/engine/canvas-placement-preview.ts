import type { MutableRefObject } from "react";
import { Group, Mesh } from "three";
import type { Affine } from "../formats/types";
import type { PreparedPart } from "../editor/ldraw-editing";
import type { Brick, Position3 } from "../editor/model";
import type { BuilderCanvasProps, LocalizedConnectionStatus, PlacementPreviewGeometry } from "./builder-canvas-types";
import type { ConnectionOverlay } from "../connections/overlay";
import type { InstanceIndex } from "./instance-index";
import { magneticConstructionTransform } from "../connections/engine";
import { placementSnapModel, PLACEMENT_SNAP_ID } from "./placement-snapping";
import { BRICK_HEIGHT } from "../editor/model";
import type { PointerPoint } from "./camera-gesture";
import type { BrickHit } from "./builder-canvas-types";

export const PLACEMENT_PREVIEW_ID = "placement-preview";

interface PlacementPreviewOptions {
  propsRef: MutableRefObject<BuilderCanvasProps>;
  importedOffsetRef: MutableRefObject<number>;
  placementTargetRef: MutableRefObject<Position3 | null>;
  placementPreviewBrickRef: MutableRefObject<Brick | null>;
  placementRootRef: MutableRefObject<Group | Mesh | null>;
  placementPreviewGeometryRef: MutableRefObject<PlacementPreviewGeometry | null>;
  placementSourceMatrixRef: MutableRefObject<Affine | null>;
  placementBottomRef: MutableRefObject<number>;
  placementMatrixRef: MutableRefObject<Affine | null>;
  placementIndexRef: MutableRefObject<InstanceIndex | null>;
  overlayRef: MutableRefObject<ConnectionOverlay | null>;
  findBrick(point: PointerPoint): BrickHit | null;
  projectToPlane(point: PointerPoint, y: number): Position3 | null;
  setConnectionStatus(status: LocalizedConnectionStatus | null): void;
  invalidate(): void;
}

export function createCanvasPlacementPreview({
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
  invalidate,
}: PlacementPreviewOptions) {
  let snapContext: { original?: BuilderCanvasProps["imported"]; prepared: PreparedPart; model: NonNullable<BuilderCanvasProps["imported"]> } | undefined;
  let placementLatch: ReturnType<typeof magneticConstructionTransform>["latch"];

  const placementTarget = (point: PointerPoint): Position3 | null => {
    const hit = findBrick(point);
    if (!hit) return projectToPlane(point, 0);
    const brick = propsRef.current.bricks.find(item => item.id === hit.id);
    const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, hit.point.y);
    return projectToPlane(point, y);
  };

  const updatePlacementPreview = (destination: Position3 | null): Affine | undefined => {
    if (!destination || propsRef.current.toolMode !== "build") return;
    const x = Math.round(destination.x * 2) / 2;
    const z = Math.round(destination.z * 2) / 2;
    placementTargetRef.current = { x, y: destination.y, z };
    const brick = placementPreviewBrickRef.current;
    if (brick) {
      const next = { ...brick, x, y: destination.y, z };
      placementPreviewBrickRef.current = next;
      const mesh = placementRootRef.current;
      if (mesh instanceof Mesh) {
        mesh.position.set(x, destination.y, z);
        mesh.rotation.set(0, 0, 0);
      }
    }
    const preview = placementPreviewGeometryRef.current;
    if (preview) {
      let matrix = [...(placementSourceMatrixRef.current ?? preview.matrix)] as Affine;
      matrix[3] = x * 20;
      matrix[7] = (placementBottomRef.current - destination.y) * 20;
      matrix[11] = z * 20;
      const { imported: original, placementPreview: prepared } = propsRef.current;
      if (prepared) {
        if (snapContext?.original !== original || snapContext?.prepared !== prepared) {
          snapContext = { original, prepared, model: placementSnapModel(original, prepared) };
          placementLatch = undefined;
        }
        const onFloor = Math.abs(destination.y) < 0.01;
        let snapped = magneticConstructionTransform(snapContext.model, PLACEMENT_SNAP_ID, {
          x: destination.x,
          y: destination.y - importedOffsetRef.current - prepared.bottom,
          z: destination.z,
        }, placementLatch, onFloor);
        if (!onFloor && !snapped.transform.contacts.length) {
          // Coaxial/side-mounted parts (e.g. wheels, gears, propellers on a
          // horizontal axle) mate near the 3D hit height rather than shifted
          // above it by their full bounding-box bottom.
          const directHit = magneticConstructionTransform(snapContext.model, PLACEMENT_SNAP_ID, {
            x: destination.x,
            y: destination.y - importedOffsetRef.current,
            z: destination.z,
          }, placementLatch, false, !!original);
          if (directHit.transform.contacts.length) snapped = directHit;
        }
        placementLatch = snapped.latch;
        matrix = [...snapped.transform.matrix] as Affine;
        if (overlayRef.current) overlayRef.current.contacts = snapped.transform.contacts;
        setConnectionStatus(snapped.transform.contacts.length
          ? { id: "canvas.magnetSnapped", values: { count: snapped.transform.contacts.length } }
          : null);
        // The preview root is in world coordinates; project transforms are not.
        const world = [...matrix] as Affine;
        world[7] -= importedOffsetRef.current * 20;
        preview.matrix = world;
        placementMatrixRef.current = [...world] as Affine;
        placementIndexRef.current?.preview(PLACEMENT_PREVIEW_ID, world);
        invalidate();
        return matrix;
      }
      preview.matrix = matrix;
      placementMatrixRef.current = [...matrix] as Affine;
      placementIndexRef.current?.preview(PLACEMENT_PREVIEW_ID, matrix);
    }
    invalidate();
    return undefined;
  };

  return {
    placementTarget,
    updatePlacementPreview,
    resetPlacementLatch: () => { placementLatch = undefined; },
  };
}
