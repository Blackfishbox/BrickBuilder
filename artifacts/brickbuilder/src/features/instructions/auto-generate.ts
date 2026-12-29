import { brickConstructionBounds } from "../engine/construction-floor";
import { stackingBounds } from "../engine/stacking";
import { indexFor } from "../connections/engine-spatial";
import type { Contact } from "../connections/types";
import { insertionOrder, repairInsertionOrder } from "./insertion-order";
import { activeConnections } from "../connections/engine";
import { nativeBrickLinks } from "../connections/connected-move";
import type { BuilderDocument } from "../editor/model";
import type { InstructionStep } from "./types";

export class InsertionOrderError extends Error {}

const MAX_PARTS_PER_STEP = 8;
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
  completed: number;
  total: number;
}

export interface AutoInstructionResult {
  steps: InstructionStep[];
  unconnectedPartIds: string[];
  missingGeometryPartIds: string[];
  fallbackPartIds: string[];
  constrainedSteps?: number[];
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
): Promise<AutoInstructionResult> {
  const allParts = [...document.bricks, ...(document.imported?.instances ?? [])];
  if (!allParts.length) return {
    steps: [], unconnectedPartIds: [], missingGeometryPartIds: [], fallbackPartIds: [],
  };

  const nodes = new Map<string, Node>();
  const neighbours = new Map<string, Set<string>>();
  const supports = new Map<string, Set<string>>();
  checkAbort(signal);
  const missingGeometryPartIds: string[] = [];
  const imported = document.imported;

  document.bricks.forEach((brick, index) => {
    const box = brickConstructionBounds(brick);
    nodes.set(brick.id, { id: brick.id, y: box.min.y, knownBottom: true, x: brick.x, z: brick.z, order: index });
    neighbours.set(brick.id, new Set());
    supports.set(brick.id, new Set());
  });
  const importedInstances = imported?.instances ?? [];
  const bounds = imported && stackingBounds(imported);
  importedInstances.forEach((instance, index) => {
    const x = instance.matrix[3] / 20, y = -instance.matrix[7] / 20, z = instance.matrix[11] / 20;
    const bottom = bounds?.get(instance.id)?.min.y;
    nodes.set(instance.id, {
      id: instance.id,
      y: bottom ?? y, knownBottom: bottom !== undefined, x, z,
      order: document.bricks.length + index,
    });
    neighbours.set(instance.id, new Set());
    supports.set(instance.id, new Set());
    if (instance.part.status !== "resolved") missingGeometryPartIds.push(instance.id);
  });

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
  for (const [id, adjacent] of nativeBrickLinks(imported, upright)) {
    for (const other of adjacent) if (id < other) link(id, other, true);
  }

  const contacts: Contact[] = [];
  for (const [index, instance] of importedInstances.entries()) {
    checkAbort(signal);
    for (const contact of activeConnections(imported!, instance.id)) {
      contacts.push(contact);
      link(instance.id, contact.targetId, Math.abs(contact.orientation[5]) > 0.75);
    }
    if (index % 8 === 0 || index === importedInstances.length - 1) {
      onProgress?.({ completed: document.bricks.length + index + 1, total: allParts.length });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }

  const insertion = insertionOrder(imported && indexFor(imported), contacts);
  const components = orderedComponents(nodes, neighbours);
  const steps: InstructionStep[] = [];
  const fallbackPartIds: string[] = [];
  const constrainedSteps: number[] = [];
  let ground = Infinity;
  for (const part of nodes.values()) if (part.knownBottom) ground = Math.min(ground, part.y);
  for (const component of components) {
    // Only start independent feet on the same measured plane. An unknown
    // origin cannot prove floor contact. Otherwise grow from a single seed.
    const start = insertion.seed(component);
    const frontier = new Set(start ? [nodes.get(start)!] : component.filter(part => part.knownBottom && part.y <= ground + LAYER_EPSILON));
    if (!frontier.size) {
      const seed = component.find(part => !supports.get(part.id)!.size) ?? component[0];
      frontier.add(seed);
      if (component.length > 1) fallbackPartIds.push(seed.id);
    }
    let groups: string[][] = [];
    const placed = new Set<string>();
    while (frontier.size) {
      if (groups.length && groups.length % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkAbort(signal);
      const candidates = [...frontier].filter(part => insertion.accessible(part.id, placed))
        .map(part => ({ part, rank: insertion.priority(part.id, placed),
          closes: insertion.closesPath(part.id, placed),
          locked: insertion.constrained(part.id, placed),
          supported: [...supports.get(part.id)!].every(id => placed.has(id)),
        }))
        .sort((a, b) => Number(a.locked) - Number(b.locked) || Number(a.closes) - Number(b.closes) || b.rank - a.rank ||
          Number(b.supported) - Number(a.supported) || compare(a.part, b.part));
      // When two shafts share receivers, an intermediate piece may need to
      // start its own subassembly. Never force it between occupied stations.
      if (!candidates.length) {
        const next = component.find(part => !placed.has(part.id) && insertion.accessible(part.id, placed));
        if (!next) throw new InsertionOrderError();
        frontier.add(next);
        fallbackPartIds.push(next.id);
        continue;
      }
      const first = candidates[0];
      // Show each threading operation separately. A simultaneous batch would
      // leave its internal order unspecified and could close the access path.
      const batch = [first.part];
      if (!insertion.mechanical(first.part.id) && !first.locked && !first.closes && first.supported) {
        const provisional = new Set(placed).add(first.part.id);
        for (const candidate of candidates.slice(1)) {
          if (batch.length >= MAX_PARTS_PER_STEP) break;
          const id = candidate.part.id;
          if (!candidate.supported || insertion.mechanical(id) || insertion.constrained(id, provisional) ||
            insertion.closesPath(id, provisional) || batch.some(part => neighbours.get(id)!.has(part.id))) continue;
          provisional.add(id);
          batch.push(candidate.part);
        }
      }
      groups.push(batch.map(part => part.id));
      for (const part of batch) {
        frontier.delete(part);
        placed.add(part.id);
        for (const id of neighbours.get(part.id)!) {
          if (!placed.has(id)) frontier.add(nodes.get(id)!);
        }
      }
    }
    placed.clear();
    // A repair can open a different removal path. Stop at the first pass
    // without improvement and bound retries on highly interconnected builds.
    for (let pass = 0; pass < 3; pass++) {
      checkAbort(signal);
      const repaired = repairInsertionOrder(groups, neighbours, insertion);
      if (repaired === groups) break;
      groups = repaired;
    }
    for (const partIds of groups) {
      const number = steps.length + 1;
      let constrained = false;
      for (const id of partIds) {
        const locked = insertion.constrained(id, placed);
        constrained ||= locked;
        // An assembly held on a shaft can grow downwards from an installed
        // part. Do not mistake that for an unsupported floating occurrence.
        const attached = [...neighbours.get(id)!].some(other => placed.has(other));
        if (locked || (!start && [...supports.get(id)!].some(other => !placed.has(other))) ||
          (start && id !== start && !attached)) {
          fallbackPartIds.push(id);
        }
        placed.add(id);
      }
      if (constrained) constrainedSteps.push(number);
      steps.push({ id: `auto-step-${number}`, title: `Step ${number}`, notes: "", partIds });
    }
  }

  const unconnectedPartIds = [...neighbours].filter(([, adjacent]) => adjacent.size === 0).map(([id]) => id);
  onProgress?.({ completed: allParts.length, total: allParts.length });
  return { steps, unconnectedPartIds, missingGeometryPartIds, constrainedSteps, fallbackPartIds: [...new Set(fallbackPartIds)] };
}
