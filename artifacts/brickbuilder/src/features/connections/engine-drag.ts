import { Matrix4, Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import type { Position3 } from "../editor/model";
import { stackingBounds, stackedPosition } from "../engine/stacking";
import { importedDragCollisionQuery } from "../engine/imported-collision";
import {
  CELL, EPS, boundsIndex, buckets, indexFor, positiveOverlap,
} from "./engine-spatial";

export function localStackedPosition(
  model: ImportedModel,
  id: string,
  desired: Position3,
  settleFromY?: number,
): Position3 {
  const entry = indexFor(model).entries.get(id);
  const source = stackingBounds(model).get(id);
  const instance = entry?.instance;
  if (!entry || !source || !instance) return desired;
  const moved = source.clone().translate(new Vector3(
    desired.x - instance.matrix[3] / 20,
    desired.y + instance.matrix[7] / 20,
    desired.z - instance.matrix[11] / 20,
  ));
  const bounds = boundsIndex(model), ids = new Set(bounds.wide);
  const loX = Math.floor(moved.min.x * 20 / CELL), hiX = Math.floor(moved.max.x * 20 / CELL);
  const loZ = Math.floor(moved.min.z * 20 / CELL), hiZ = Math.floor(moved.max.z * 20 / CELL);
  if ((hiX - loX + 1) * (hiZ - loZ + 1) > 1024) return desired;
  for (let x = loX; x <= hiX; x++) for (let z = loZ; z <= hiZ; z++)
    for (const otherId of bounds.columns.get(`${x}:${z}`) ?? []) if (otherId !== id) ids.add(otherId);
  ids.delete(id);
  return stackedPosition(model, id, desired, ids, settleFromY);
}

/** Share the bounded surface test across candidate heights in one drag update.
 * All neighbours, including parts without connectors, remain obstacles. */
export function dragClearance(model: ImportedModel, id: string) {
  const instance = indexFor(model).entries.get(id)?.instance;
  const source = stackingBounds(model).get(id);
  if (!instance || !source) return undefined;
  const boxes = stackingBounds(model), index = boundsIndex(model);
  const query = importedDragCollisionQuery(model);
  return (position: Position3, requireContact = false): Affine | undefined => {
    const moved = source.clone().translate(new Vector3(
      position.x - instance.matrix[3] / 20,
      position.y + instance.matrix[7] / 20,
      position.z - instance.matrix[11] / 20,
    ));
    if (moved.min.y < index.floor - EPS) return undefined;
    const search = moved.clone().expandByScalar(requireContact ? 0.01 : 0)
      .applyMatrix4(new Matrix4().makeScale(20, -20, 20));
    const size = search.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 1024) return undefined;
    const ids = new Set(index.wide);
    buckets(search, key => { for (const other of index.cells.get(key) ?? []) ids.add(other); });
    const proposed = [...instance.matrix] as Affine;
    proposed[3] = position.x * 20;
    proposed[7] = -position.y * 20;
    proposed[11] = position.z * 20;
    let supported = !requireContact;
    for (const otherId of ids) {
      if (otherId === id) continue;
      const obstacle = boxes.get(otherId)!;
      const other = indexFor(model).entries.get(otherId)?.instance;
      if (positiveOverlap(moved, obstacle) &&
        (!other || query(instance.reference, proposed, other.reference, other.matrix) !== "clear")) return undefined;
      if (!supported && other) {
        for (const dy of [-0.01, 0.01]) {
          const shifted = moved.clone().translate(new Vector3(0, dy, 0));
          if (!positiveOverlap(shifted, obstacle)) continue;
          const probe = [...proposed] as Affine;
          probe[7] -= dy * 20;
          if (query(instance.reference, probe, other.reference, other.matrix) === "overlap") {
            supported = true;
            break;
          }
        }
      }
    }
    return supported ? proposed : undefined;
  };
}

export function dragSurfacePosition(
  model: ImportedModel,
  id: string,
  floor: Position3,
  fromY: number,
  targetY?: number,
): Position3 | undefined {
  const instance = indexFor(model).entries.get(id)?.instance;
  const source = stackingBounds(model).get(id);
  const clear = dragClearance(model, id);
  if (!instance || !source || !clear) return undefined;
  const originY = -instance.matrix[7] / 20;
  const position = { ...floor, x: Math.round(floor.x * 2) / 2, z: Math.round(floor.z * 2) / 2 };
  const moved = source.clone().translate(new Vector3(
    position.x - instance.matrix[3] / 20, 0, position.z - instance.matrix[11] / 20,
  ));
  const index = boundsIndex(model), ids = new Set(index.wide);
  const minX = Math.floor(moved.min.x * 20 / CELL), maxX = Math.floor(moved.max.x * 20 / CELL);
  const minZ = Math.floor(moved.min.z * 20 / CELL), maxZ = Math.floor(moved.max.z * 20 / CELL);
  if ((maxX - minX + 1) * (maxZ - minZ + 1) > 1024) return undefined;
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++)
    for (const other of index.columns.get(`${x}:${z}`) ?? []) ids.add(other);
  const heights = new Set<number>([floor.y]);
  if (targetY !== undefined) heights.add(targetY);
  for (const otherId of ids) {
    if (otherId === id) continue;
    const box = stackingBounds(model).get(otherId)!;
    if (moved.min.x >= box.max.x - EPS || moved.max.x <= box.min.x + EPS ||
      moved.min.z >= box.max.z - EPS || moved.max.z <= box.min.z + EPS) continue;
    const top = box.max.y - (source.min.y - originY);
    if (targetY !== undefined || top <= fromY + source.max.y - source.min.y + EPS) heights.add(top);
  }
  // The picked surface selects the storey, not the previous drag's origin.
  const preferred = targetY ?? fromY;
  for (const y of [...heights]
    .filter(y => y >= floor.y - EPS)
    .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))) {
    const candidate = { ...position, y };
    if (clear(candidate, y > floor.y + EPS)) return candidate;
  }
  return undefined;
}
