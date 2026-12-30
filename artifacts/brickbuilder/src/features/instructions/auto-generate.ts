import { brickConstructionBounds } from "../engine/construction-floor";
import { stackingBounds } from "../engine/stacking";
import { indexFor } from "../connections/engine-spatial";
import type { Contact } from "../connections/types";
import { insideOutOrder } from "./inside-out";
import { assemblyOrder, stabilizeBatches } from "./assembly-order";
import { insertionOrder } from "./insertion-order";
import { activeConnections } from "../connections/engine";
import { nativeBrickLinks } from "../connections/connected-move";
import { hasClearInsertionPath, type InsertionPathProgress } from "./insertion-path";
import type { BuilderDocument } from "../editor/model";
import type { InstructionStep } from "./types";

export class InsertionOrderError extends Error {}

const MAX_PARTS_PER_STEP = 4;
const LAYER_EPSILON = 0.025;
const SUPPORT_HEIGHT_EPSILON = 0.08;

interface Node {
  id: string;
  y: number;
  knownBottom: boolean;
  x: number;
  z: number;
  order: number;
}

export interface AutoInstructionProgress {
  phase: "analysis" | "connections" | "steps" | "access";
  completed: number;
  total: number;
  path?: InsertionPathProgress;
}

export interface AutoInstructionResult {
  steps: InstructionStep[];
  unconnectedPartIds: string[];
  missingGeometryPartIds: string[];
  fallbackPartIds: string[];
  insertionWarningPartIds?: string[];
  constrainedSteps?: number[];
}

/** Keep route uncertainty attached to the generated step that adds each part. */
export function attachInsertionWarnings(steps: InstructionStep[], partIds: readonly string[]): InstructionStep[] {
  const warned = new Set(partIds);
  return steps.map(step => {
    const insertionWarningPartIds = step.partIds.filter(id => warned.has(id));
    return insertionWarningPartIds.length ? { ...step, insertionWarningPartIds } : step;
  });
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

function compare(a: Node, b: Node) {
  return a.y - b.y || a.z - b.z || a.x - b.x || a.order - b.order;
}

function orderedComponents(nodes: Map<string, Node>, neighbours: Map<string, Set<string>>): Node[][] {
  const remaining = new Set(nodes.keys());
  const components: Node[][] = [];
  for (const first of [...nodes.values()].sort(compare)) {
    if (!remaining.delete(first.id)) continue;
    const component: Node[] = [], queue = [first.id];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      component.push(nodes.get(id)!);
      for (const neighbour of neighbours.get(id) ?? []) {
        if (!remaining.delete(neighbour)) continue;
        queue.push(neighbour);
      }
    }
    components.push(component.sort(compare));
  }
  return components.sort((a, b) => {
    const firstA = a[0], firstB = b[0];
    return firstA.y - firstB.y || firstA.z - firstB.z || firstA.x - firstB.x || firstA.order - firstB.order;
  });
}

/** Plan connected growth around open insertion paths and supported layers. */
export async function generateAutomaticInstructionSteps(
  document: BuilderDocument,
  signal?: AbortSignal,
  onProgress?: (progress: AutoInstructionProgress) => void,
  pause = () => new Promise<void>(resolve => setTimeout(resolve, 0)),
): Promise<AutoInstructionResult> {
  // Share one time budget across components, candidates and collision samples.
  let deadline = performance.now() + 12;
  const yieldToUI = async () => {
    checkAbort(signal);
    if (performance.now() < deadline) return;
    await pause();
    checkAbort(signal);
    deadline = performance.now() + 12;
  };
  const allParts = [...document.bricks, ...(document.imported?.instances ?? [])];
  if (!allParts.length) return {
    steps: [], unconnectedPartIds: [], missingGeometryPartIds: [], fallbackPartIds: [],
  };
  onProgress?.({ phase: "analysis", completed: 0, total: allParts.length });

  const nodes = new Map<string, Node>();
  const neighbours = new Map<string, Set<string>>();
  const supports = new Map<string, Set<string>>();
  const nativeBounds = new Map<string, ReturnType<typeof brickConstructionBounds>>();
  checkAbort(signal);
  const missingGeometryPartIds: string[] = [];
  const imported = document.imported;

  for (const [index, brick] of document.bricks.entries()) {
    checkAbort(signal);
    const box = brickConstructionBounds(brick);
    nativeBounds.set(brick.id, box);
    nodes.set(brick.id, { id: brick.id, y: box.min.y, knownBottom: true, x: brick.x, z: brick.z, order: index });
    neighbours.set(brick.id, new Set());
    supports.set(brick.id, new Set());
    if (index % 32 === 31) {
      onProgress?.({ phase: "analysis", completed: index + 1, total: allParts.length });
      await yieldToUI();
    }
  }
  const importedInstances = imported?.instances ?? [];
  if (imported) {
    onProgress?.({ phase: "analysis", completed: document.bricks.length, total: allParts.length });
    await yieldToUI();
  }
  const bounds = imported && stackingBounds(imported);
  for (const [index, instance] of importedInstances.entries()) {
    checkAbort(signal);
    const x = instance.matrix[3] / 20, y = -instance.matrix[7] / 20, z = instance.matrix[11] / 20;
    const bottom = bounds?.get(instance.id)?.min.y;
    nodes.set(instance.id, {
      id: instance.id,
      y: bottom ?? y, knownBottom: bottom !== undefined, x, z,
      order: document.bricks.length + index,
    });
    neighbours.set(instance.id, new Set());
    supports.set(instance.id, new Set());
    if (instance.part.status !== "resolved" || !bounds?.has(instance.id)) missingGeometryPartIds.push(instance.id);
    const completed = document.bricks.length + index + 1;
    if (completed % 32 === 0 || completed === allParts.length) {
      onProgress?.({ phase: "analysis", completed, total: allParts.length });
      await yieldToUI();
    }
  }

  // A vertical pivot does not establish which half supports the other.
  // Use the physical bottoms, not connector polarity or part-local origins.
  function link(a: string, b: string, vertical: boolean) {
    const first = nodes.get(a), second = nodes.get(b);
    if (!first || !second || a === b) return;
    neighbours.get(a)!.add(b);
    neighbours.get(b)!.add(a);
    if (vertical && Math.abs(first.y - second.y) > SUPPORT_HEIGHT_EPSILON) {
      const [lower, upper] = first.y < second.y ? [a, b] : [b, a];
      supports.get(upper)!.add(lower);
    }
  }

  const upright = document.bricks.filter(brick => Math.abs(brick.tiltX ?? 0) < 0.001 &&
    Math.abs(brick.tiltZ ?? 0) < 0.001 && Math.abs(brick.rotation / 90 - Math.round(brick.rotation / 90)) < 0.001);
  onProgress?.({ phase: "connections", completed: 0, total: allParts.length });
  await yieldToUI();
  for (const [id, adjacent] of nativeBrickLinks(imported, upright)) {
    for (const other of adjacent) if (id < other) link(id, other, true);
  }
  onProgress?.({ phase: "connections", completed: document.bricks.length, total: allParts.length });

  const contacts: Contact[] = [];
  for (const [index, instance] of importedInstances.entries()) {
    checkAbort(signal);
    for (const contact of activeConnections(imported!, instance.id)) {
      contacts.push(contact);
      link(instance.id, contact.targetId, Math.abs(contact.orientation[5]) > 0.75);
    }
    if (index % 4 === 3 || index === importedInstances.length - 1) {
      onProgress?.({ phase: "connections", completed: document.bricks.length + index + 1, total: allParts.length });
      await yieldToUI();
    }
  }
  if (!importedInstances.length) onProgress?.({ phase: "connections", completed: allParts.length, total: allParts.length });

  await yieldToUI();
  const insertion = insertionOrder(imported && indexFor(imported), contacts);
  const importedBounds = bounds ?? new Map();
  const bricksById = new Map(document.bricks.map(brick => [brick.id, brick]));
  const components = orderedComponents(nodes, neighbours);
  const steps: InstructionStep[] = [];
  const fallbackPartIds: string[] = [];
  const insertionWarningPartIds = new Set<string>();
  const constrainedPartIds = new Set<string>();
  let ground = Infinity;
  for (const part of nodes.values()) if (part.knownBottom) ground = Math.min(ground, part.y);
  const placed = new Set<string>();
  onProgress?.({ phase: "steps", completed: 0, total: allParts.length });
  await yieldToUI();
  const assembly = imported && !document.bricks.length ? assemblyOrder(imported, insertion, neighbours) : undefined;
  if (!assembly) for (const component of components) {
    const feet = component.filter(part => part.knownBottom && part.y <= ground + LAYER_EPSILON);
    const seed = insertion.seed(component);
    // A detached axle assembly has no grounded bearing. Keep even its first
    // loose gear in the threading operation rather than suspending it alone.
    const preferred = !feet.length && seed
      ? insertion.tracksFor(seed).find(track => track.axle)?.id ?? seed : seed;
    const start = preferred && component.some(part => part.id === preferred)
      ? preferred : (feet[0] ?? component[0]).id;
    if (!feet.length) fallbackPartIds.push(start);
    const frontier = new Set(feet.length ? feet : [nodes.get(start)!]);
    const groups: string[][] = [];

    while (frontier.size) {
      await yieldToUI();
      onProgress?.({ phase: "steps", completed: placed.size, total: allParts.length });
      const rankCandidates = (
        a: { part: Node; rank: number; supported: boolean },
        b: { part: Node; rank: number; supported: boolean },
      ) => Number(b.part.id === start) - Number(a.part.id === start) ||
        b.rank - a.rank || Number(b.supported) - Number(a.supported) || compare(a.part, b.part);
      const ranked = [...frontier].map(part => ({
        part,
        rank: insertion.priority(part.id, placed),
        supported: [...supports.get(part.id)!].every(id => placed.has(id)),
      })).sort(rankCandidates);
      const canThread = (id: string) => {
        const pending = insertion.axleBatch(id, placed);
        if (!pending.length) return insertion.accessible(id, placed);
        const aligned = new Set(placed);
        for (const other of pending) {
          if (!insertion.accessible(other, aligned)) return false;
          aligned.add(other);
        }
        return insertion.accessible(id, aligned);
      };
      const isEligible = (part: Node) => canThread(part.id) &&
        (!supports.get(part.id)!.size || [...supports.get(part.id)!].some(id => placed.has(id)) ||
          [...neighbours.get(part.id)!].some(id => placed.has(id))) &&
        (part.id === start || part.y <= ground + LAYER_EPSILON ||
          [...neighbours.get(part.id)!].some(id => placed.has(id))) &&
        !insertion.constrained(part.id, placed) &&
        (insertion.axleBatch(part.id, placed).length > 0 || !insertion.closesPath(part.id, placed));
      let safeIndex = -1;
      let testedCandidates = 0;
      for (let index = 0; index < ranked.length; index++) {
        const candidate = ranked[index];
        if (isEligible(candidate.part)) {
          const id = candidate.part.id;
          const pending = insertion.axleBatch(id, placed);
          const aligned = pending.length ? new Set(placed) : placed;
          let clear = true;
          for (const next of [...pending, id]) {
            if (insertion.constrained(next, aligned) || insertion.closesPath(next, aligned) ||
              !await hasClearInsertionPath(next, aligned, imported, importedBounds, bricksById,
                neighbours, signal, path => onProgress?.({
                  phase: "steps", completed: placed.size, total: allParts.length, path,
                }), yieldToUI, insertion.axleDirections(next))) {
              clear = false;
              break;
            }
            if (next !== id) aligned.add(next);
          }
          if (clear) {
            safeIndex = index;
            break;
          }
        }
        if (++testedCandidates % 8 === 0) await yieldToUI();
      }
      const fallback = safeIndex >= 0 ? [] : ranked.map(candidate => ({
        ...candidate,
        supported: [...supports.get(candidate.part.id)!].some(id => placed.has(id)) ||
          [...neighbours.get(candidate.part.id)!].some(id => placed.has(id)),
      })).sort((a, b) =>
        Number(b.part.id === start) - Number(a.part.id === start) ||
        Number(b.part.y <= ground + LAYER_EPSILON) - Number(a.part.y <= ground + LAYER_EPSILON) ||
        b.rank - a.rank || Number(b.supported) - Number(a.supported) || compare(a.part, b.part));
      const safeFirst = safeIndex >= 0;
      const first = safeFirst ? ranked[safeIndex] : fallback.find(candidate => isEligible(candidate.part)) ?? fallback[0];
      // Apply this rule even on the warning path: a fallback must never leave
      // a receiver for a later step after its axle has already been installed.
      const pending = insertion.axleBatch(first.part.id, placed);
      const batch = [...pending.map(id => nodes.get(id)!), first.part];
      if (!safeFirst) fallbackPartIds.push(first.part.id);
      if (!safeFirst) {
        const inaccessible = !canThread(first.part.id);
        const constrained = insertion.constrained(first.part.id, placed);
        const closesPath = insertion.closesPath(first.part.id, placed);
        insertionWarningPartIds.add(first.part.id);
        if (pending.length || inaccessible || constrained || closesPath) constrainedPartIds.add(first.part.id);
      }
      const groundSeed = safeFirst && first.part.y <= ground + LAYER_EPSILON &&
        !insertion.mechanical(first.part.id) && supports.get(first.part.id)!.size === 0;
      if (groundSeed) {
        for (const candidate of ranked.slice(safeIndex + 1)) {
          if (batch.length >= MAX_PARTS_PER_STEP) break;
          const id = candidate.part.id;
          if (!isEligible(candidate.part)) continue;
          if (candidate.part.y > ground + LAYER_EPSILON || insertion.mechanical(id) ||
            supports.get(id)!.size || batch.some(part => neighbours.get(id)!.has(part.id))) continue;
          const boundsFor = (partId: string) => importedBounds.get(partId) ?? nativeBounds.get(partId);
          const nextBounds = boundsFor(id);
          if (!nextBounds || batch.some(part => {
            const existing = boundsFor(part.id);
            return !existing || (["x", "y", "z"] as const).every(axis =>
              nextBounds.max[axis] > existing.min[axis] + 1e-5 &&
              existing.max[axis] > nextBounds.min[axis] + 1e-5);
          })) continue;
          const proposed = [...batch.map(part => part.id), id];
          const proposedPlaced = new Set(placed);
          for (const other of proposed) proposedPlaced.add(other);
          let independent = true;
          for (const partId of proposed) {
            if (!await hasClearInsertionPath(partId, proposedPlaced, imported, importedBounds, bricksById, neighbours,
              signal, path => onProgress?.({
                phase: "steps", completed: placed.size, total: allParts.length, path,
              }), yieldToUI)) {
              independent = false;
              break;
            }
          }
          if (independent) batch.push(candidate.part);
        }
      }
      if (pending.length) groups.push(batch.map(part => part.id));
      else for (let index = 0; index < batch.length; index += MAX_PARTS_PER_STEP) {
        groups.push(batch.slice(index, index + MAX_PARTS_PER_STEP).map(part => part.id));
      }
      for (const part of batch) {
        frontier.delete(part);
        placed.add(part.id);
        for (const id of neighbours.get(part.id)!) {
          if (!placed.has(id)) frontier.add(nodes.get(id)!);
        }
        if (placed.size < allParts.length) onProgress?.({ phase: "steps", completed: placed.size, total: allParts.length });
      }

    }
    for (const partIds of groups) {
      const number = steps.length + 1;
      steps.push({ id: `auto-step-${number}`, title: `Step ${number}`, notes: "", partIds });
    }
  }

  let original = assembly ? assembly.batches.flatMap(batch => {
    const groups: string[][] = [];
    for (let i = 0; i < batch.length; i += MAX_PARTS_PER_STEP) groups.push(batch.slice(i, i + MAX_PARTS_PER_STEP));
    return groups;
  }) : steps.map(step => step.partIds);
  let unresolvedParts: string[] = [];
  if (assembly) {
    const grounded = new Set([...nodes.values()]
      .filter(part => part.knownBottom && part.y <= ground + LAYER_EPSILON)
      .map(part => part.id));
    const stabilized = stabilizeBatches(original, neighbours, grounded, MAX_PARTS_PER_STEP);
    original = stabilized.batches;
    unresolvedParts = stabilized.unresolved;
  }
  const preferred = await insideOutOrder(original,
    new Map([...nativeBounds, ...importedBounds]),
    neighbours, supports, insertion, ground, yieldToUI, assembly?.scope);
  let batches = preferred.batches;
  const conflicts = preferred.conflicts;
  if (assembly || batches !== original || conflicts.length) {
    const phase = assembly ? "steps" : "access";
    onProgress?.({ phase, completed: 0, total: allParts.length });
    const oldPositions = new Map(original.flat().map((id, i) => [id, i]));
    const previousWarnings = new Set([...fallbackPartIds, ...unresolvedParts]);
    const missing = new Set(missingGeometryPartIds);
    const unstablePartsIn = (sequence: readonly string[][]) => {
      const built = new Set<string>();
      const unstable = new Set<string>();
      for (const partIds of sequence) {
        const current = new Set(partIds);
        const unseen = new Set(partIds);
        while (unseen.size) {
          const first = unseen.values().next().value as string;
          unseen.delete(first);
          const component = [first];
          for (let cursor = 0; cursor < component.length; cursor++) {
            for (const neighbour of neighbours.get(component[cursor]) ?? []) {
              if (current.has(neighbour) && unseen.delete(neighbour)) component.push(neighbour);
            }
          }
          const anchored = component.some(id => {
            const part = nodes.get(id);
            return !!part && part.knownBottom && part.y <= ground + LAYER_EPSILON ||
              [...(neighbours.get(id) ?? [])].some(other => built.has(other));
          });
          const missingSupport = component.some(id => {
            const options = supports.get(id) ?? new Set<string>();
            return options.size > 0 && ![...options].some(other => built.has(other) || current.has(other));
          });
          const isolated = component.length === 1 && component.every(id =>
            !(nodes.get(id)?.knownBottom && nodes.get(id)!.y <= ground + LAYER_EPSILON) &&
            !(neighbours.get(id)?.size));
          if ((!anchored && missingSupport) || isolated) {
            component.forEach(id => unstable.add(id));
          }
        }
        for (const id of partIds) built.add(id);
      }
      return unstable;
    };
    const assessSequence = async (sequence: string[][], checkEveryPart: boolean) => {
      const built = new Set<string>();
      const unsafe = new Set<string>();
      const warnings = new Set<string>();
      const constrained = new Set<string>();
      const unstable = new Set<string>();
      let furthest = -1;
      for (const partIds of sequence) {
        const priorBuilt = new Set(built);
        for (const id of partIds) {
          await yieldToUI();
          const position = oldPositions.get(id)!;
          const changed = checkEveryPart || furthest >= built.size || position !== built.size;
          furthest = Math.max(furthest, position);
          if (changed) {
            const blocked = !insertion.accessible(id, built) ||
              insertion.constrained(id, built) || insertion.closesPath(id, built);
            const clear = await hasClearInsertionPath(id, built, imported, importedBounds, bricksById,
              neighbours, signal, path => onProgress?.({
                phase, completed: built.size, total: allParts.length, path,
              }), yieldToUI, insertion.axleDirections(id));
            if (blocked) constrained.add(id);
            if (blocked || !clear) warnings.add(id);
            if (!missing.has(id) && (blocked || !clear)) unsafe.add(id);
          }
          built.add(id);
          onProgress?.({ phase, completed: built.size, total: allParts.length });
        }
        const current = new Set(partIds);
        const unseen = new Set(partIds);
        while (unseen.size) {
          const first = unseen.values().next().value as string;
          unseen.delete(first);
          const component = [first];
          for (let cursor = 0; cursor < component.length; cursor++) {
            for (const neighbour of neighbours.get(component[cursor]) ?? []) {
              if (current.has(neighbour) && unseen.delete(neighbour)) component.push(neighbour);
            }
          }
          const anchored = component.some(id => {
            const part = nodes.get(id);
            return !!part && part.knownBottom && part.y <= ground + LAYER_EPSILON ||
              [...(neighbours.get(id) ?? [])].some(other => priorBuilt.has(other));
          });
          const missingSupport = component.some(id => {
            const options = supports.get(id) ?? new Set<string>();
            return options.size > 0 && ![...options].some(other => priorBuilt.has(other) || current.has(other));
          });
          const isolated = component.length === 1 && component.every(id =>
            !(nodes.get(id)?.knownBottom && nodes.get(id)!.y <= ground + LAYER_EPSILON) &&
            !(neighbours.get(id)?.size));
          if ((!anchored && missingSupport) || isolated) {
            component.forEach(id => {
              unstable.add(id);
              warnings.add(id);
              unsafe.add(id);
            });
          }
        }
      }
      return { unsafe, warnings, constrained, unstable };
    };

    let assessment = await assessSequence(batches, !!assembly);
    if (batches !== original && assessment.unsafe.size) {
      if (assembly) {
        const originalAssessment = await assessSequence(original, true);
        const introducesInstability = [...assessment.unstable]
          .some(id => !originalAssessment.unstable.has(id));
        const introducesUnsafePart = [...assessment.unsafe]
          .some(id => !originalAssessment.unsafe.has(id));
        if (introducesInstability || introducesUnsafePart) {
          batches = original;
          assessment = originalAssessment;
        }
      } else {
        const originalUnstable = unstablePartsIn(original);
        const introducesInstability = [...assessment.unstable]
          .some(id => !originalUnstable.has(id));
        const introducesUnsafePart = [...assessment.unsafe].some(id => !previousWarnings.has(id));
        if (introducesInstability || introducesUnsafePart) {
          // Never accept a reorder that makes an already selected prefix unsafe.
          batches = original;
          assessment = await assessSequence(original, true);
        }
      }
    }

    const uncertain = new Set([
      ...conflicts, ...previousWarnings, ...missing, ...assessment.warnings,
    ]);
    for (const id of assessment.constrained) constrainedPartIds.add(id);
    for (const id of uncertain) insertionWarningPartIds.add(id);
    steps.length = fallbackPartIds.length = 0;
    for (const partIds of batches) {
      const number = steps.length + 1;
      steps.push({ id: `auto-step-${number}`, title: `Step ${number}`, notes: "", partIds });
    }
    fallbackPartIds.push(...uncertain);
  }

  for (const id of [...fallbackPartIds, ...missingGeometryPartIds, ...unresolvedParts]) {
    insertionWarningPartIds.add(id);
  }

  const unconnectedPartIds = [...neighbours].filter(([, adjacent]) => adjacent.size === 0).map(([id]) => id);
  onProgress?.({ phase: "steps", completed: allParts.length, total: allParts.length });
  const constrainedSteps = steps.flatMap((step, index) =>
    step.partIds.some(id => constrainedPartIds.has(id)) ? [index + 1] : []);
  return {
    steps, unconnectedPartIds, missingGeometryPartIds,
    constrainedSteps: [...new Set(constrainedSteps)],
    fallbackPartIds: [...new Set(fallbackPartIds)],
    insertionWarningPartIds: [...insertionWarningPartIds],
  };
}
