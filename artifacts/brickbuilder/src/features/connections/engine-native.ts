import type { ImportedInstance, ImportedModel } from "../formats/types";
import { BRICK_DEFINITIONS, type Brick } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { describeConnections, transformConnector } from "./description";
import { axes } from "./profiles";
import type { Connector } from "./types";
import { activeConnections, contact, occupied } from "./engine-contacts";
import { indexFor, nativeConnectionCaches } from "./engine-spatial";

function compareOccurrenceOrder(a: ImportedInstance, b: ImportedInstance): number {
  const aPath = a.sourceOccurrence ?? [], bPath = b.sourceOccurrence ?? [];
  for (let i = 0; i < Math.min(aPath.length, bPath.length); i++) {
    if (aPath[i] !== bPath[i]) return aPath[i] - bPath[i];
  }
  if (aPath.length !== bPath.length) return aPath.length - bPath.length;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Return native brick IDs connected by verified source-backed connector pairs. */
export function activeNativeBrickConnections(
  model: ImportedModel,
  id: string,
  bricks: readonly Brick[],
): string[] {
  const imported = indexFor(model).entries.get(id);
  if (!imported?.connectors.length) return [];
  const signature = JSON.stringify(bricks.map(brick => [
    brick.id, brick.type, brick.x, brick.y, brick.z, brick.rotation, brick.tiltX, brick.tiltZ,
  ]));
  const cached = nativeConnectionCaches.get(model)?.get(bricks);
  if (cached?.signature === signature) return [...(cached.connections.get(id) ?? [])];
  const index = indexFor(model);
  const connectorsByBrick = new Map<string, Connector[]>();
  for (const brick of bricks) {
    const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
    const matrix = brickLDrawMatrix(brick);
    connectorsByBrick.set(brick.id, describeConnections(reference, model).connectors
      .map(connector => transformConnector(connector, matrix))
      .filter((connector): connector is Connector => !!connector));
  }

  // Every native connector occurrence has exclusive ownership, including
  // axle-profile receivers. Keep claims per connector ID so separate receivers
  // on one brick remain available.
  const claimedNativeConnectors = new Set<string>();
  const connectionsByInstance = new Map<string, Set<string>>();
  const usedByInstance = new Map<string, Set<string>>();
  const orderedBricks = [...bricks].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const orderedInstances = [...model.instances].sort(compareOccurrenceOrder);
  const candidates: Array<{
    instanceId: string;
    source: Connector;
    brickId: string;
    target: Connector;
    distance: number;
    axlePair: boolean;
    sequence: number;
  }> = [];
  let sequence = 0;
  for (const instance of orderedInstances) {
    const entry = index.entries.get(instance.id);
    if (!entry) continue;
    const used = new Set(activeConnections(model, instance.id).map(candidate => candidate.movingConnectorId));
    usedByInstance.set(instance.id, used);
    connectionsByInstance.set(instance.id, new Set());
    for (const brick of orderedBricks) {
      const targets = connectorsByBrick.get(brick.id) ?? [];
      for (const source of entry.connectors) {
        if (used.has(source.id)) continue;
        for (const target of targets) {
          if (!contact(source, target, instance.id, brick.id, "verified") ||
            occupied(index, source, instance.id, brick.id, target)) continue;
          candidates.push({
            instanceId: instance.id,
            source,
            brickId: brick.id,
            target,
            distance: axes(source).position.distanceToSquared(axes(target).position),
            axlePair: source.sections.some(section => section.shape === "A") &&
              target.sections.some(section => section.shape === "S"),
            sequence: sequence++,
          });
        }
      }
    }
  }
  const candidatesByTarget = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const key = `${candidate.brickId}|${candidate.target.id}`;
    const group = candidatesByTarget.get(key) ?? [];
    group.push(candidate);
    candidatesByTarget.set(key, group);
  }
  for (const [key, targetCandidates] of candidatesByTarget) {
    if (targetCandidates.every(candidate => candidate.axlePair)) {
      targetCandidates.sort((a, b) => a.distance - b.distance || a.sequence - b.sequence);
    }
    for (const candidate of targetCandidates) {
      const used = usedByInstance.get(candidate.instanceId);
      if (!used || used.has(candidate.source.id) || claimedNativeConnectors.has(key)) continue;
      claimedNativeConnectors.add(key);
      used.add(candidate.source.id);
      connectionsByInstance.get(candidate.instanceId)!.add(candidate.brickId);
    }
  }

  let byBricks = nativeConnectionCaches.get(model);
  if (!byBricks) {
    byBricks = new WeakMap();
    nativeConnectionCaches.set(model, byBricks);
  }
  byBricks.set(bricks, { signature, connections: connectionsByInstance });
  return [...(connectionsByInstance.get(id) ?? [])];
}
