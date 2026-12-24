import type { Affine, ImportedModel } from "../formats/types";
import type { Position3 } from "../editor/model";
import { stackingBounds } from "../engine/stacking";
import { snapFloorCoordinate } from "../engine/floor-snapping";
import type { ConnectionTransform } from "./types";
import { hasUsableConnections } from "./engine-contacts";
import { dragClearance, dragSurfacePosition, localStackedPosition } from "./engine-drag";
import { snapConnection } from "./engine-snap";
import {
  EPS, MAGNET_RELEASE_STUDS, indexFor,
} from "./engine-spatial";

/** Settle a dragged part through its original height using the cached X/Z index. */
export function settledDragPosition(
  model: ImportedModel,
  id: string,
  desired: Position3,
  fromY: number,
  targetY?: number,
): Position3 {
  const preferredY = targetY ?? fromY;
  const instance = indexFor(model).entries.get(id)?.instance;
  const raised = localStackedPosition(model, id, desired, Math.max(fromY, preferredY));
  // Search verified connector positions from the floor before accepting a
  // conservative full lift, including a picked underside without support below.
  const snap = snapConnection(
    model,
    id,
    targetY === undefined ? desired : { ...desired, y: preferredY },
    preferredY,
    true,
  );
  // This helper returns a translation only; never discard a required rotation.
  if (snap && instance && !(targetY === undefined && -snap.matrix[7] / 20 > raised.y + EPS) &&
    ![0, 1, 2, 4, 5, 6, 8, 9, 10]
      .some(i => Math.abs(snap.matrix[i] - instance.matrix[i]) > EPS)) {
    return {
      x: snap.matrix[3] / 20,
      y: -snap.matrix[7] / 20,
      z: snap.matrix[11] / 20,
    };
  }
  return dragSurfacePosition(model, id, desired, fromY, targetY) ?? raised;
}

export function constructionTransform(
  model: ImportedModel,
  id: string,
  desired: Position3,
  snapToWholeStudFloor = false,
): ConnectionTransform {
  const snap = snapConnection(model, id, desired);
  if (snap) return snap;
  const instance = indexFor(model).entries.get(id)!.instance;
  const bounds = snapToWholeStudFloor ? stackingBounds(model).get(id) : undefined;
  const position = instance.tiltX || instance.tiltZ ? desired :
    localStackedPosition(model, id, {
      ...desired,
      x: snapToWholeStudFloor
        ? snapFloorCoordinate(desired.x, bounds?.min.x ?? instance.matrix[3] / 20, instance.matrix[3] / 20)
        : Math.round(desired.x * 2) / 2,
      z: snapToWholeStudFloor
        ? snapFloorCoordinate(desired.z, bounds?.min.z ?? instance.matrix[11] / 20, instance.matrix[11] / 20)
        : Math.round(desired.z * 2) / 2,
    });
  const matrix = [...instance.matrix] as Affine;
  matrix[3] = position.x * 20;
  matrix[7] = -position.y * 20;
  matrix[11] = position.z * 20;
  return {
    matrix,
    contacts: [],
    status: hasUsableConnections(model, id) ? "unconnected" : "no-data",
  };
}

function floorGridPosition(model: ImportedModel, id: string, desired: Position3): Position3 {
  const instance = indexFor(model).entries.get(id)?.instance;
  if (!instance || instance.tiltX || instance.tiltZ) return desired;
  const bounds = stackingBounds(model).get(id);
  const originX = instance.matrix[3] / 20, originZ = instance.matrix[11] / 20;
  return {
    ...desired,
    x: snapFloorCoordinate(desired.x, bounds?.min.x ?? originX, originX),
    z: snapFloorCoordinate(desired.z, bounds?.min.z ?? originZ, originZ),
  };
}

/** Per-gesture latch; immutable model identity invalidates it automatically. */
export interface MagneticLatch {
  model: ImportedModel;
  id: string;
  anchor: Position3;
  transform: ConnectionTransform;
}

export function magneticConstructionTransform(
  model: ImportedModel,
  id: string,
  desired: Position3,
  latch?: MagneticLatch,
  snapToWholeStudFloor = false,
  dragSurfaces = false,
): { transform: ConnectionTransform; latch?: MagneticLatch } {
  if (latch?.model === model && latch.id === id) {
    const matrix = latch.transform.matrix;
    const distance = Math.hypot(desired.x - matrix[3] / 20, desired.z - matrix[11] / 20);
    if (distance <= MAGNET_RELEASE_STUDS &&
      Math.abs(desired.y - latch.anchor.y) <= MAGNET_RELEASE_STUDS) {
      return { transform: latch.transform, latch };
    }
  }
  const target = snapToWholeStudFloor && dragSurfaces
    ? floorGridPosition(model, id, desired)
    : desired;
  const surfaceSnap = dragSurfaces ? snapConnection(model, id, target, target.y, true) : null;
  const clearMatrix = dragSurfaces && !surfaceSnap ? dragClearance(model, id)?.(target) : undefined;
  const transform: ConnectionTransform = surfaceSnap ?? (clearMatrix
    ? {
      matrix: clearMatrix,
      contacts: [],
      status: hasUsableConnections(model, id) ? "unconnected" : "no-data",
    }
    : constructionTransform(model, id, target, snapToWholeStudFloor));
  return {
    transform,
    latch: transform.contacts.length ? { model, id, anchor: { ...desired }, transform } : undefined,
  };
}
