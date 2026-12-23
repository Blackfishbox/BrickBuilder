import { Vector3 } from "three";
import type { Brick, Position3 } from "../editor/model";
import { brickConstructionBounds } from "../engine/construction-floor";
import type { ImportedModel } from "../formats/types";
import { activeConnections, activeNativeBrickConnections } from "./engine";

const CONTACT_EPSILON = 0.025;
const NATIVE_CELL_SIZE = 1;

function heightKey(value: number): number {
  return Math.round(value / CONTACT_EPSILON);
}

function addNativePartToIndex(
  index: Map<string, Set<string>>,
  brick: Brick,
): void {
  const bounds = brickConstructionBounds(brick);
  const layer = heightKey(bounds.min.y);
  const minX = Math.floor(bounds.min.x / NATIVE_CELL_SIZE);
  const maxX = Math.floor((bounds.max.x - 1e-6) / NATIVE_CELL_SIZE);
  const minZ = Math.floor(bounds.min.z / NATIVE_CELL_SIZE);
  const maxZ = Math.floor((bounds.max.z - 1e-6) / NATIVE_CELL_SIZE);
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
    const key = `${layer}:${x}:${z}`;
    const parts = index.get(key) ?? new Set<string>();
    parts.add(brick.id);
    index.set(key, parts);
  }
}

function nativePartsAbove(
  brick: Brick,
  bricksById: Map<string, Brick>,
  index: Map<string, Set<string>>,
): string[] {
  const bounds = brickConstructionBounds(brick);
  const layer = heightKey(bounds.max.y);
  const minX = Math.floor(bounds.min.x / NATIVE_CELL_SIZE);
  const maxX = Math.floor((bounds.max.x - 1e-6) / NATIVE_CELL_SIZE);
  const minZ = Math.floor(bounds.min.z / NATIVE_CELL_SIZE);
  const maxZ = Math.floor((bounds.max.z - 1e-6) / NATIVE_CELL_SIZE);
  const centerY = bounds.getCenter(new Vector3()).y;
  const candidates = new Set<string>();
  for (let nearbyLayer = layer - 1; nearbyLayer <= layer + 1; nearbyLayer++) {
    for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
      for (const id of index.get(`${nearbyLayer}:${x}:${z}`) ?? []) candidates.add(id);
    }
  }
  return [...candidates].filter(id => {
    if (id === brick.id) return false;
    const above = bricksById.get(id);
    if (!above) return false;
    const aboveBounds = brickConstructionBounds(above);
    if (Math.abs(aboveBounds.min.y - bounds.max.y) > CONTACT_EPSILON) return false;
    if (aboveBounds.getCenter(new Vector3()).y <= centerY + CONTACT_EPSILON) return false;
    const overlapX = Math.min(bounds.max.x, aboveBounds.max.x) - Math.max(bounds.min.x, aboveBounds.min.x);
    const overlapZ = Math.min(bounds.max.z, aboveBounds.max.z) - Math.max(bounds.min.z, aboveBounds.min.z);
    return overlapX > CONTACT_EPSILON && overlapZ > CONTACT_EPSILON;
  });
}

/** Returns the full connected assembly, regardless of which part is selected. */
export function connectedPartComponent(
  imported: ImportedModel | undefined,
  bricks: readonly Brick[],
  roots: Iterable<string>,
): Set<string> {
  const brickIds = new Set(bricks.map(brick => brick.id));
  const instanceIds = new Set((imported?.instances ?? []).map(instance => instance.id));
  const validIds = new Set([...brickIds, ...instanceIds]);
  const result = new Set([...roots].filter(id => validIds.has(id)));
  if (!result.size) return result;

  const nativeIndex = new Map<string, Set<string>>();
  const bricksById = new Map(bricks.map(brick => [brick.id, brick]));
  for (const brick of bricks) addNativePartToIndex(nativeIndex, brick);
  const nativeNeighbors = new Map<string, Set<string>>();
  for (const brick of bricks) {
    for (const aboveId of nativePartsAbove(brick, bricksById, nativeIndex)) {
      const from = nativeNeighbors.get(brick.id) ?? new Set<string>();
      from.add(aboveId);
      nativeNeighbors.set(brick.id, from);
      const to = nativeNeighbors.get(aboveId) ?? new Set<string>();
      to.add(brick.id);
      nativeNeighbors.set(aboveId, to);
    }
  }
  const crossNeighbors = new Map<string, Set<string>>();
  if (imported) {
    for (const instance of imported.instances) {
      for (const brickId of activeNativeBrickConnections(imported, instance.id, bricks)) {
        const from = crossNeighbors.get(instance.id) ?? new Set<string>();
        from.add(brickId);
        crossNeighbors.set(instance.id, from);
        const to = crossNeighbors.get(brickId) ?? new Set<string>();
        to.add(instance.id);
        crossNeighbors.set(brickId, to);
      }
    }
  }

  const queue = [...result];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    const neighbors = new Set([
      ...(nativeNeighbors.get(id) ?? []),
      ...(crossNeighbors.get(id) ?? []),
    ]);
    if (imported && instanceIds.has(id)) {
      for (const contact of activeConnections(imported, id)) neighbors.add(contact.targetId);
    }
    for (const neighbor of neighbors) {
      if (!validIds.has(neighbor) || result.has(neighbor)) continue;
      result.add(neighbor);
      queue.push(neighbor);
    }
  }
  return result;
}

/** Returns the connected component for a native brick at a temporary drag position. */
export function connectedPartComponentAtPosition(
  imported: ImportedModel | undefined,
  bricks: readonly Brick[],
  roots: Iterable<string>,
  brickId: string,
  position: Position3,
): Set<string> {
  const previewBricks = bricks.map(brick => brick.id === brickId
    ? { ...brick, ...position }
    : brick);
  return connectedPartComponent(imported, previewBricks, roots);
}
