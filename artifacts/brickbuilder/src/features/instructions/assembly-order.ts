import type { ImportedModel } from "../formats/types";
import type { insertionOrder } from "./insertion-order";
import { sourceInstructionPlan } from "./model";

/** Delay isolated root parts until a step connects them or a grounded base exists. */
export function stabilizeRootBatches(
  batches: string[][],
  neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  scope: ReadonlyMap<string, string>,
  grounded: ReadonlySet<string>,
  maxParts = 8,
) {
  const output: string[][] = [];
  const built = new Set<string>();
  let pending: string[] = [];

  const resolve = (ids: string[]) => {
    const candidates = new Set(ids);
    const unseen = new Set(ids);
    const ready = new Set<string>(), waiting: string[] = [];
    while (unseen.size) {
      const first = unseen.values().next().value as string;
      unseen.delete(first);
      const component = [first];
      for (let cursor = 0; cursor < component.length; cursor++) {
        for (const id of neighbours.get(component[cursor]) ?? []) {
          if (candidates.has(id) && unseen.delete(id)) component.push(id);
        }
      }
      const attached = component.some(id => grounded.has(id) ||
        [...(neighbours.get(id) ?? [])].some(other => built.has(other)));
      if (attached || component.length > 1) component.forEach(id => ready.add(id));
      else waiting.push(...component);
    }
    const orderedReady = ids.filter(id => ready.has(id));
    for (let offset = 0; offset < orderedReady.length; offset += maxParts) {
      const batch = orderedReady.slice(offset, offset + maxParts);
      output.push(batch);
      for (const id of batch) built.add(id);
    }
    pending = waiting;
  };

  for (const batch of batches) {
    // Keep authored nested-module sequences intact; only root steps may be
    // delayed while their module is being attached to the existing build.
    if (!batch.every(id => !(scope.get(id) ?? ""))) {
      output.push(batch);
      for (const id of batch) built.add(id);
      if (pending.length) resolve(pending);
      continue;
    }
    resolve([...batch, ...pending]);
  }
  const unresolved = [...pending];
  for (let offset = 0; offset < pending.length; offset += maxParts) {
    output.push(pending.slice(offset, offset + maxParts));
  }
  return { batches: output, unresolved };
}

/** Build a nested module's late mounting interface before its loose interior. */
export function promoteMountingBatches(
  batches: string[][],
  neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  scope: ReadonlyMap<string, string>,
) {
  const firstByScope = new Map<string, number>();
  const batchPosition = new Map<string, number>();
  for (const [index, batch] of batches.entries()) for (const id of batch) {
    batchPosition.set(id, index);
    const key = scope.get(id) ?? "";
    if (key && (!firstByScope.has(key) || index < firstByScope.get(key)!)) firstByScope.set(key, index);
  }

  const mounts = new Map<string, { ids: Set<string>; first: number }>();
  for (const [id, key] of scope) {
    if (!key) continue;
    const first = firstByScope.get(key);
    const batch = batchPosition.get(id);
    if (first === undefined || batch === undefined || batch <= first) continue;
    const connectsToEarlierParent = [...(neighbours.get(id) ?? [])].some(other =>
      (scope.get(other) ?? "") !== key && (batchPosition.get(other) ?? Infinity) < first);
    if (!connectsToEarlierParent) continue;
    const current = mounts.get(key) ?? { ids: new Set<string>(), first };
    current.ids.add(id);
    mounts.set(key, current);
  }
  if (!mounts.size) return batches;

  const promotedIds = new Set([...mounts.values()].flatMap(mount => [...mount.ids]));
  const result = batches
    .map(batch => batch.filter(id => !promotedIds.has(id)))
    .filter(batch => batch.length > 0);
  for (const [key, mount] of [...mounts].sort((a, b) => a[1].first - b[1].first)) {
    const firstBatch = batches[mount.first];
    const targetId = firstBatch.find(id => (scope.get(id) ?? "") === key);
    if (!targetId) continue;
    const promotedBatches = batches
      .map(batch => batch.filter(id => mount.ids.has(id)))
      .filter(batch => batch.length > 0);
    const to = result.findIndex(batch => batch.includes(targetId));
    if (to >= 0) result.splice(to, 0, ...promotedBatches);
  }
  return result;
}

/** A parent axle may engage the interior of several independently built
 * subassemblies. Height sorting in the final pose can close their shells first.
 * Hoist the authored core steps, not just the bearings: side-mounted plates
 * between two bearings must still be fitted while the sides are open. */
export function assemblyOrder(
  model: ImportedModel,
  insertion: ReturnType<typeof insertionOrder>,
  neighbours: ReadonlyMap<string, ReadonlySet<string>>,
) {
  if (!model.instances.some(part => (part.sourceOccurrence?.length ?? 0) > 1)) return;
  let source;
  try { source = sourceInstructionPlan(model).steps; }
  catch { return; } // Missing source hierarchy: use the geometry planner.
  const steps = source.filter(step => step.partIds.length);
  const position = new Map<string, number>();
  const scopes = new Map<string, number[]>();
  for (const [i, step] of steps.entries()) {
    const key = step.sourceAssembly?.join("/") ?? "";
    const indices = scopes.get(key) ?? [];
    indices.push(i);
    scopes.set(key, indices);
    for (const id of step.partIds) {
      if (position.has(id)) return;
      position.set(id, i);
    }
  }
  if (position.size !== model.instances.length || model.instances.some(part => !position.has(part.id))) return;

  const rank = steps.map((_, i) => i);
  const axles = new Map<string, string[]>();
  const empty = new Set<string>();
  let nested = false;
  for (const [id, i] of position) {
    const bearings = insertion.axleBatch(id, empty);
    if (!bearings.length) continue;
    axles.set(id, bearings);
    const parent = steps[i].sourceAssembly ?? [];
    for (const bearing of bearings) {
      const end = position.get(bearing)!;
      const child = steps[end].sourceAssembly;
      if (!child || child.length <= parent.length || !parent.every((value, depth) => child[depth] === value)) continue;
      const indices = scopes.get(child.join("/"))!;
      if (indices.length < 2 || end <= i) continue;
      nested = true;
      for (const index of indices) {
        if (index > end) break;
        rank[index] = Math.min(rank[index], i);
      }
    }
  }
  if (!nested) return;

  // Delay each shaft until all its stations are present, even if a parent
  // bearing is added after the original axle step. Preserve occurrence IDs.
  const batches: string[][] = [];
  const placed = new Set<string>();
  const waiting = new Set<string>();
  for (const i of steps.map((_, i) => i).sort((a, b) => rank[a] - rank[b] || a - b)) {
    const batch: string[] = [];
    for (const id of steps[i].partIds) {
      if (axles.has(id)) waiting.add(id);
      else { batch.push(id); placed.add(id); }
    }
    if (batch.length) batches.push(batch);
    let changed;
    do {
      changed = false;
      for (const id of waiting) {
        if (!axles.get(id)!.every(other => placed.has(other))) continue;
        batches.push([id]);
        placed.add(id);
        waiting.delete(id);
        changed = true;
      }
    } while (changed);
  }
  // A cycle cannot be linearized safely; let the ordinary planner handle it.
  if (waiting.size) return;
  const scope = new Map<string, string>();
  for (const step of steps) for (const id of step.partIds) scope.set(id, step.sourceAssembly?.join("/") ?? "");
  return { batches: promoteMountingBatches(batches, neighbours, scope), scope };
}
