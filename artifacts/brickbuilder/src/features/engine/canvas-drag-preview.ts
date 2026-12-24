import type { MutableRefObject } from "react";
import { Box3, Group, Vector3 } from "three";
import type { Affine } from "../formats/types";
import type { BuilderCanvasProps, BrickHit, DragCandidate, LocalizedConnectionStatus } from "./builder-canvas-types";
import type { PointerPoint } from "./camera-gesture";
import type { Brick } from "../editor/model";
import type { SoftwareScene } from "./software-scene";
import type { ConnectionOverlay } from "../connections/overlay";
import { connectedPartComponentAtPosition } from "../connections/connected-move";
import { hasPreviousConnectionNear, magneticConstructionTransform, restoreExistingConnection, settledDragPosition } from "../connections/engine";
import { brickConstructionBounds } from "./construction-floor";
import { instanceIndex } from "./instance-index";
import { liftOverlaps, stackingBounds } from "./stacking";
import { snapFloorCoordinate } from "./floor-snapping";
import { previewSoftware, restoreSoftware } from "./software-scene";

interface CanvasDragPreviewOptions {
  propsRef: MutableRefObject<BuilderCanvasProps>;
  importedOffsetRef: MutableRefObject<number>;
  importedRootRef: MutableRefObject<Group | null>;
  softwareSceneRef: MutableRefObject<SoftwareScene | undefined>;
  dragRef: MutableRefObject<DragCandidate | null>;
  pendingPreviewRef: MutableRefObject<(() => void) | null>;
  previewBrickRef: MutableRefObject<Brick | null>;
  interactionTimeRef: MutableRefObject<number>;
  overlayRef: MutableRefObject<ConnectionOverlay | null>;
  findBrick(point: PointerPoint, excluded?: ReadonlySet<string>): BrickHit | null;
  applyBrickPreview(brick: Brick): void;
  refreshConstructionArea(candidate?: Box3): void;
  updateImportedSelection(): void;
  setConnectionStatus(status: LocalizedConnectionStatus | null): void;
  invalidate(): void;
}

export function createCanvasDragPreviewController({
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
  refreshConstructionArea,
  updateImportedSelection,
  setConnectionStatus,
  invalidate,
}: CanvasDragPreviewOptions) {
  const resolveDrag = (drag: DragCandidate) => {
    if (!drag.destination || !drag.needsSnap) return;
    const pointerDestination = { ...drag.destination };
    let onConstructionFloor = false;
    if (drag.matrix && propsRef.current.imported) {
      const offset = importedOffsetRef.current;
      const instance = propsRef.current.imported.instances.find(item => item.id === drag.id);
      const bounds = stackingBounds(propsRef.current.imported).get(drag.id);
      const originY = instance ? -instance.matrix[7] / 20 + offset : drag.origin.y;
      let support: BrickHit | null = null;
      let supportTarget: { x: number; z: number } | undefined;
      if (instance && bounds && !instance.tiltX && !instance.tiltZ) {
        const modelOriginY = originY - offset;
        const floorPosition = modelOriginY - bounds.min.y;
        support = drag.pointer ? findBrick(drag.pointer, new Set(drag.members.map(member => member.id))) : null;
        const supportBounds = support ? stackingBounds(propsRef.current.imported).get(support.id) : undefined;
        const undersideY = supportBounds ? supportBounds.min.y - (bounds.max.y - modelOriginY) : -Infinity;
        const face = supportBounds && support && undersideY >= floorPosition &&
          support.point.y - offset < (supportBounds.min.y + supportBounds.max.y) / 2 ? "bottom" : "top";
        if (drag.supportId !== support?.id || drag.supportFace !== face) drag.magneticLatch = undefined;
        drag.supportId = support?.id;
        drag.supportFace = face;
        const targetY = supportBounds
          ? face === "bottom" ? undersideY : supportBounds.max.y + floorPosition
          : undefined;
        const target = supportBounds && support && drag.grabOffset
          ? { x: support.point.x + drag.grabOffset.x, z: support.point.z + drag.grabOffset.z }
          : drag.destination;
        if (supportBounds && support) supportTarget = { x: target.x, z: target.z };
        drag.destination = settledDragPosition(propsRef.current.imported, drag.id, {
          ...target,
          y: floorPosition,
        }, modelOriginY, targetY);
        drag.destination.y += offset;
        onConstructionFloor = Math.abs(drag.destination.y - (floorPosition + offset)) < 0.05;
      } else {
        onConstructionFloor = !!bounds &&
          Math.abs(bounds.min.y + offset + drag.destination.y - originY) < 0.05;
      }
      const requested = { ...drag.destination, y: drag.destination.y - offset };
      let magnetic = onConstructionFloor
        ? magneticConstructionTransform(propsRef.current.imported, drag.id, requested, drag.magneticLatch, true, true)
        : magneticConstructionTransform(propsRef.current.imported, drag.id, requested, drag.magneticLatch, false, true);
      if (support && supportTarget &&
          !magnetic.transform.contacts.some(contact => contact.targetId === support!.id)) {
        // Coaxial and side-mounted connections mate near the 3D hit point.
        const supportHitY = support.point.y - offset;
        const candidates = [
          { x: supportTarget.x, y: supportHitY, z: supportTarget.z },
          ...(drag.grabOffset && (Math.abs(drag.grabOffset.x) > 1e-4 || Math.abs(drag.grabOffset.z) > 1e-4)
            ? [{ x: support.point.x, y: supportHitY, z: support.point.z }]
            : []),
        ];
        for (const candidate of candidates) {
          const attempt = magneticConstructionTransform(
            propsRef.current.imported, drag.id, candidate, drag.magneticLatch, false, true,
          );
          if (attempt.transform.contacts.some(contact => contact.targetId === support!.id)) {
            magnetic = attempt;
            break;
          }
        }
      }
      let result = magnetic.transform;
      const returnTarget = {
        x: pointerDestination.x,
        y: pointerDestination.y - offset,
        z: pointerDestination.z,
      };
      if (!result.contacts.length && drag.matrix && drag.importedAtStart &&
          propsRef.current.imported === drag.importedAtStart && drag.members.length === 1 &&
          hasPreviousConnectionNear(drag.importedAtStart, drag.id, returnTarget)) {
        const previous = restoreExistingConnection(drag.importedAtStart, drag.id, returnTarget);
        if (previous && !previous.contacts.some(contact =>
          drag.members.some(member => member.id === contact.targetId))) result = previous;
      }
      drag.magneticLatch = result === magnetic.transform ? magnetic.latch : undefined;
      drag.connection = result;
      if (overlayRef.current) overlayRef.current.contacts = result.contacts;
      setConnectionStatus(result.status === "candidate"
        ? { id: "canvas.magnetSnapped", values: { count: result.contacts.length } }
        : { id: result.status === "no-data" ? "canvas.connectionDataUnavailable" : "canvas.noMatchingConnection" });
      const position = { x: result.matrix[3] / 20, y: -result.matrix[7] / 20, z: result.matrix[11] / 20 };
      drag.destination = { ...position, y: position.y + offset };
    } else {
      const brick = drag.members.find(member => member.id === drag.id)?.brick;
      const originalBounds = brick ? brickConstructionBounds(brick) : null;
      if (brick && originalBounds && !brick.tiltX && !brick.tiltZ) {
        drag.destination.y = brick.y - originalBounds.min.y;
      }
      onConstructionFloor = !!originalBounds &&
        Math.abs(originalBounds.min.y + drag.destination.y - drag.origin.y) < 0.05;
      if (brick && onConstructionFloor) {
        drag.destination.x = snapFloorCoordinate(drag.destination.x, originalBounds!.min.x, brick.x);
        drag.destination.z = snapFloorCoordinate(drag.destination.z, originalBounds!.min.z, brick.z);
      } else {
        drag.destination.x = Math.round(drag.destination.x * 2) / 2;
        drag.destination.z = Math.round(drag.destination.z * 2) / 2;
      }
      if (brick && originalBounds && !brick.tiltX && !brick.tiltZ) {
        const moving = originalBounds.clone().translate(new Vector3(
          drag.destination.x - brick.x, drag.destination.y - brick.y, drag.destination.z - brick.z,
        ));
        drag.destination.y += liftOverlaps(moving,
          propsRef.current.bricks.filter(other => other.id !== brick.id).map(brickConstructionBounds));
      }
    }
    drag.needsSnap = false;
  };

  const updateNativeDragSelection = (drag: DragCandidate) => {
    if (drag.members.length !== 1 || drag.matrix || !drag.destination) return;
    const current = propsRef.current;
    if (!current.onSelectParts) return;
    const ids = [...connectedPartComponentAtPosition(
      current.imported, current.bricks, [drag.id], drag.id, drag.destination,
    )];
    const previousIds = drag.selectionPreviewIds ?? drag.startingSelection ?? [];
    const previous = new Set(previousIds);
    if (ids.length === previous.size && ids.every(id => previous.has(id))) return;
    drag.selectionPreviewIds = ids;
    drag.selectionPreviewed = true;
    current.onSelectParts(ids, "replace");
  };

  const queuePreview = (drag: DragCandidate) => {
    pendingPreviewRef.current = () => {
      if (dragRef.current !== drag || !drag.destination) return;
      const grouped = drag.members.length > 1;
      if (!grouped) resolveDrag(drag);
      const position = drag.destination;
      if (grouped) {
        const delta = {
          x: position.x - drag.origin.x,
          y: position.y - drag.origin.y,
          z: position.z - drag.origin.z,
        };
        for (const member of drag.members) {
          if (member.matrix) {
            const matrix = [...member.matrix] as Affine;
            matrix[3] += delta.x * 20;
            matrix[7] -= delta.y * 20;
            matrix[11] += delta.z * 20;
            if (importedRootRef.current) instanceIndex(importedRootRef.current)?.preview(member.id, matrix);
            if (softwareSceneRef.current) previewSoftware(softwareSceneRef.current, member.id, matrix);
          } else if (member.brick) {
            const preview = {
              ...member.brick,
              x: member.brick.x + delta.x, y: member.brick.y + delta.y, z: member.brick.z + delta.z,
            };
            applyBrickPreview(preview);
            refreshConstructionArea(brickConstructionBounds(preview));
          }
        }
        updateImportedSelection();
      } else if (drag.matrix) {
        const matrix = [...(drag.connection?.matrix ?? drag.matrix)] as Affine;
        if (!drag.connection) {
          matrix[3] = position.x * 20;
          matrix[7] = -(position.y - importedOffsetRef.current) * 20;
          matrix[11] = position.z * 20;
        }
        if (importedRootRef.current) instanceIndex(importedRootRef.current)?.preview(drag.id, matrix);
        if (softwareSceneRef.current) previewSoftware(softwareSceneRef.current, drag.id, matrix);
        updateImportedSelection();
      } else {
        const brick = propsRef.current.bricks.find(value => value.id === drag.id);
        if (brick) {
          previewBrickRef.current = { ...brick, ...position };
          applyBrickPreview(previewBrickRef.current);
          refreshConstructionArea(brickConstructionBounds(previewBrickRef.current));
          updateNativeDragSelection(drag);
        }
      }
      if (grouped) {
        const root = importedRootRef.current;
        if (root) {
          root.updateMatrixWorld(true);
          const groupBounds = new Box3();
          for (const member of drag.members) {
            if (member.matrix) {
              const record = instanceIndex(root)?.records.get(member.id);
              if (record && !record.bounds.isEmpty()) groupBounds.union(record.bounds);
            }
          }
          if (!groupBounds.isEmpty()) refreshConstructionArea(groupBounds);
        }
      } else if (drag.matrix) {
        const root = importedRootRef.current;
        const record = root && instanceIndex(root)?.records.get(drag.id);
        if (record && !record.bounds.isEmpty()) {
          root.updateMatrixWorld(true);
          refreshConstructionArea(record.bounds.clone().applyMatrix4(root.matrixWorld));
        } else {
          const bounds = softwareSceneRef.current?.instanceBounds.get(drag.id);
          if (bounds) refreshConstructionArea(bounds.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
        }
      }
    };
    interactionTimeRef.current = performance.now();
    invalidate();
  };

  return { resolveDrag, updateNativeDragSelection, queuePreview };
}
