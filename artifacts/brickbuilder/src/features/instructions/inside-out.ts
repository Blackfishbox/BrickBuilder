import { Box3, Vector3 } from "three";
import type { insertionOrder } from "./insertion-order";

type Axis = "x" | "y" | "z";
const axes: Axis[] = ["x", "y", "z"];
const epsilon = 0.025;
interface Part { id: string; box: Box3; center: Vector3; sides: string[]; depth: number; above?: string }

/** Find covers from nested assemblies that are already installed in the build.
 * Later sibling assemblies remain independent preassemblies and are not blockers.
 */
function earlierAssemblyCovers(parts: readonly Part[][], scope: ReadonlyMap<string, string> | undefined,
  index: ReadonlyMap<string, number>) {
  const all = parts.flat();
  const buckets = new Map<string, Part[]>(), wide: Part[] = [];
  const cell = (n: number) => Math.floor(n / 2);
  const oversized = (box: Box3) => (cell(box.max.x) - cell(box.min.x) + 1) *
    (cell(box.max.z) - cell(box.min.z) + 1) > 256;
  for (const part of all) {
    const { min, max } = part.box;
    if (oversized(part.box)) { wide.push(part); continue; }
    for (let x = cell(min.x); x <= cell(max.x); x++) for (let z = cell(min.z); z <= cell(max.z); z++) {
      const key = `${x}:${z}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push(part);
      buckets.set(key, bucket);
    }
  }
  const covers = new Map<string, Set<string>>();
  for (const part of all) {
    const candidates = new Set(oversized(part.box) ? all : wide);
    if (!oversized(part.box)) {
      for (let x = cell(part.box.min.x); x <= cell(part.box.max.x); x++) {
        for (let z = cell(part.box.min.z); z <= cell(part.box.max.z); z++) {
          for (const other of buckets.get(`${x}:${z}`) ?? []) candidates.add(other);
        }
      }
    }
    for (const other of candidates) {
      if (other === part || (scope?.get(other.id) ?? "") === (scope?.get(part.id) ?? "") ||
          index.get(other.id)! >= index.get(part.id)! ||
          other.box.min.y < part.box.max.y - 0.22 ||
          other.box.max.x <= part.box.min.x + epsilon || other.box.min.x >= part.box.max.x - epsilon ||
          other.box.max.z <= part.box.min.z + epsilon || other.box.min.z >= part.box.max.z - epsilon) continue;
      const owners = covers.get(part.id) ?? new Set<string>();
      owners.add(other.id);
      covers.set(part.id, owners);
    }
  }
  return covers;
}

/** Keep nested covers after every hidden part, including across cover chains.
 * Preserve unrelated parts in mixed steps and flag cyclic dependencies.
 */
function deferMountedCovers(
  batches: string[][],
  coversByPart: ReadonlyMap<string, ReadonlySet<string>>,
  prerequisites: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const result = batches.map(batch => [...batch]);
  const partsByCover = new Map<string, Set<string>>();
  for (const [part, covers] of coversByPart) for (const cover of covers) {
    const parts = partsByCover.get(cover) ?? new Set<string>();
    parts.add(part);
    partsByCover.set(cover, parts);
  }
  const dependencies: [part: string, cover: string][] = [];
  const originalOrder = new Map(batches.flat().map((id, index) => [id, index]));
  const flattenedPositions = new Map(result.flat().map((id, index) => [id, index]));
  const moved = new Set<string>();
  const flattenedPosition = (id: string) => flattenedPositions.get(id) ?? -1;
  for (const [cover, parts] of partsByCover) {
    dependencies.push(...[...parts].map(part => [part, cover] as [string, string]));
    // A nested cover may also be the only support or mounting prerequisite
    // for parts outside its geometric footprint. Never move that support late.
    if ([...prerequisites.values()].some(parts => parts.has(cover))) continue;
    const coverPosition = flattenedPosition(cover);
    const covered = [...parts].map(part => ({ id: part, position: flattenedPosition(part) }))
      .filter(part => part.position >= 0);
    const lastCovered = covered.sort((a, b) => b.position - a.position)[0];
    if (coverPosition < 0 || !lastCovered || coverPosition > lastCovered.position) continue;
    moved.add(cover);
  }
  const remaining = result
    .map(batch => batch.filter(id => !moved.has(id)))
    .filter(batch => batch.length > 0);
  const pending = new Set(moved);
  const conflicts = new Set<string>();
  while (pending.size) {
    const stepIndices = new Map(remaining.flatMap((batch, index) => batch.map(id => [id, index] as const)));
    const flatIndices = new Map(remaining.flat().map((id, index) => [id, index] as const));
    const ready = new Map<number, Set<string>>();
    for (const cover of pending) {
      const coveredParts = partsByCover.get(cover) ?? new Set();
      if ([...coveredParts].some(part => pending.has(part))) continue;
      const anchor = [...coveredParts]
        .filter(part => flatIndices.has(part))
        .sort((a, b) => flatIndices.get(b)! - flatIndices.get(a)!)[0];
      if (!anchor) continue;
      const stepIndex = stepIndices.get(anchor)!;
      const covers = ready.get(stepIndex) ?? new Set<string>();
      covers.add(cover);
      ready.set(stepIndex, covers);
    }
    if (!ready.size) {
      for (const cover of pending) {
        conflicts.add(cover);
        for (const part of partsByCover.get(cover) ?? []) conflicts.add(part);
      }
      const unresolved = [...pending].sort((a, b) => originalOrder.get(a)! - originalOrder.get(b)!);
      for (let index = 0; index < unresolved.length; index += 4) {
        remaining.push(unresolved.slice(index, index + 4));
      }
      break;
    }
    for (const [stepIndex, covers] of [...ready].sort(([a], [b]) => b - a)) {
      const ordered = [...covers].sort((a, b) => originalOrder.get(a)! - originalOrder.get(b)!);
      const groups: string[][] = [];
      for (let index = 0; index < ordered.length; index += 4) groups.push(ordered.slice(index, index + 4));
      remaining.splice(stepIndex + 1, 0, ...groups);
      for (const cover of covers) pending.delete(cover);
    }
  }
  return { batches: remaining, dependencies, conflicts };
}

/** Index projected footprints rather than scanning the entire model for each
 * part. A wall can block a route without sharing a single connector. */
async function enclosure(parts: Part[], pause: () => Promise<void>) {
  for (const axis of axes) {
    const [a, b] = axes.filter(other => other !== axis);
    const buckets = new Map<string, Part[]>(), wide: Part[] = [];
    const cell = (n: number) => Math.floor(n / 2);
    const oversized = (box: Box3) => (cell(box.max[a]) - cell(box.min[a]) + 1) *
      (cell(box.max[b]) - cell(box.min[b]) + 1) > 256;
    for (const part of parts) {
      const { min, max } = part.box;
      const x0 = cell(min[a]), x1 = cell(max[a]), z0 = cell(min[b]), z1 = cell(max[b]);
      if (oversized(part.box)) { wide.push(part); continue; }
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const key = `${x}:${z}`;
        const bucket = buckets.get(key) ?? [];
        bucket.push(part);
        buckets.set(key, bucket);
      }
    }
    const negative = new Map<Part, Part>(), positive = new Map<Part, Part>();
    for (const [i, part] of parts.entries()) {
      if (i % 32 === 0) await pause();
      const { center, box } = part;
      let low: Part | undefined, high: Part | undefined;
      const nearby = buckets.get(`${cell(center[a])}:${cell(center[b])}`) ?? [];
      for (const group of [nearby, wide]) for (const other of group) {
        if (part === other) continue;
        const { min, max } = other.box;
        if (min[a] > center[a] + epsilon || max[a] < center[a] - epsilon ||
            min[b] > center[b] + epsilon || max[b] < center[b] - epsilon) continue;
        // Allow mating studs to overlap a cover, not an intersecting body.
        const tolerance = axis === "y" ? 0.22 : epsilon;
        if (min[axis] >= box.max[axis] - tolerance && (!high || min[axis] < high.box.min[axis])) high = other;
        if (max[axis] <= box.min[axis] + tolerance && (!low || max[axis] > low.box.max[axis])) low = other;
      }
      if (axis === "y") {
        // Even a partial overhang can block a straight insertion. Search the
        // entire footprint, not only a ray through the center of a long part.
        const inspect = (candidate: Part) => {
          const { min, max } = candidate.box;
          if (candidate === part || min.y < box.max.y - 0.22 || (high && min.y >= high.box.min.y)) return;
          if (max.x > box.min.x + epsilon && min.x < box.max.x - epsilon &&
              max.z > box.min.z + epsilon && min.z < box.max.z - epsilon) high = candidate;
        };
        if (oversized(box)) parts.forEach(inspect);
        else {
          wide.forEach(inspect);
          for (let x = cell(box.min.x); x <= cell(box.max.x); x++) {
            for (let z = cell(box.min.z); z <= cell(box.max.z); z++) buckets.get(`${x}:${z}`)?.forEach(inspect);
          }
        }
        part.above = high?.id;
      }
      else if (low && high) {
        part.sides.push(low.id, high.id);
        negative.set(part, low);
        positive.set(part, high);
      }
    }
    if (axis !== "y") {
      const sorted = [...parts].sort((p, q) => p.center[axis] - q.center[axis]);
      const layers = (order: Part[], next: Map<Part, Part>) => {
        const distance = new Map<Part, number>();
        for (const part of order) {
          const neighbour = next.get(part);
          if (neighbour) distance.set(part, 1 + (distance.get(neighbour) ?? 0));
        }
        return distance;
      };
      const left = layers(sorted, negative), right = layers(sorted.reverse(), positive);
      for (const part of parts) part.depth += Math.min(left.get(part) ?? 0, right.get(part) ?? 0);
    }
  }
}

/** Keep supports and mechanical sequences intact. For each enclosed part,
 * defer the roof and less enclosed sides until the core is present. Resolve
 * dependencies across components and split simultaneous wall/core batches. */
export async function insideOutOrder(
  batches: string[][], bounds: ReadonlyMap<string, Box3>, neighbours: Map<string, Set<string>>,
  supports: Map<string, Set<string>>, insertion: ReturnType<typeof insertionOrder>,
  ground: number, pause: () => Promise<void>, scope?: ReadonlyMap<string, string>,
) {
  const ids = batches.flat();
  const parts = new Map<string, Part>();
  for (const id of ids) {
    const box = bounds.get(id);
    if (box && !box.isEmpty() && [...box.min, ...box.max].every(Number.isFinite)) {
      parts.set(id, { id, box, center: box.getCenter(new Vector3()), sides: [], depth: 0 });
    }
  }
  // Independently preassembled modules are open on the workbench. Nearby
  // siblings in the final pose cannot obstruct them until they are mounted.
  const modules = new Map<string, Part[]>();
  for (const part of parts.values()) {
    const key = scope?.get(part.id) ?? "";
    const module = modules.get(key) ?? [];
    module.push(part);
    modules.set(key, module);
  }
  for (const module of modules.values()) await enclosure(module, pause);
  const index = new Map(ids.map((id, i) => [id, i]));
  const group = new Map(batches.flatMap((batch, i) => batch.map(id => [id, i] as const)));
  const installedCovers = scope ? earlierAssemblyCovers([...modules.values()], scope, index) :
    new Map<string, Set<string>>();
  const fixed = new Set<number>();
  for (const [i, batch] of batches.entries()) {
    if (scope || batch.some(id => insertion.mechanical(id))) fixed.add(i);
  }
  const required = new Map<string, Set<string>>(), interior = new Map<string, Set<string>>();
  const depend = (map: Map<string, Set<string>>, id: string, before: string) => {
    const set = map.get(id) ?? new Set<string>();
    set.add(before);
    map.set(id, set);
  };
  const lastOnTrack = new Map<object, string>();
  for (const id of ids) {
    const earlier = (other: string) => index.get(other)! < index.get(id)!;
    const part = parts.get(id);
    for (const track of insertion.tracksFor(id)) {
      const previous = lastOnTrack.get(track);
      if (previous) depend(required, id, previous);
      lastOnTrack.set(track, id);
    }
    // Preserve the mating sequence of already connected subassembly steps.
    if (scope) for (const other of neighbours.get(id)!) {
      if (earlier(other) && scope.get(id) === scope.get(other)) depend(required, id, other);
    }
    const below = [...supports.get(id)!].filter(earlier);
    for (const other of below) depend(required, id, other);
    if (!below.length && (!part || part.box.min.y > ground + epsilon)) {
      // A hanging piece may genuinely require the overhead support first.
      const anchor = [...neighbours.get(id)!].filter(earlier).sort((a, b) => index.get(a)! - index.get(b)!)[0];
      if (anchor) depend(required, id, anchor);
    }
    if (!part) continue;
    if (part.above && !required.get(id)?.has(part.above)) depend(interior, part.above, id);
    for (const cover of installedCovers.get(id) ?? []) {
      if (!required.get(id)?.has(cover)) depend(interior, cover, id);
    }
    for (const side of part.sides) {
      if (parts.get(side)!.depth < part.depth && !required.get(id)?.has(side)) depend(interior, side, id);
    }
  }
  const conflicts: string[] = [];
  // Move a threaded operation or authored preassembly as a unit. The last
  // member represents a prerequisite and the first represents a cover.
  const first = (id: string) => fixed.has(group.get(id)!) ? batches[group.get(id)!][0] : id;
  const last = (id: string) => fixed.has(group.get(id)!) ? batches[group.get(id)!].at(-1)! : id;
  for (const [i, batch] of batches.entries()) if (fixed.has(i)) {
    for (let n = 1; n < batch.length; n++) depend(required, batch[n], batch[n - 1]);
  }
  const edges = [...interior];
  interior.clear();
  for (const [wall, core] of edges) for (const id of core) {
    if (first(id) !== first(wall)) depend(interior, first(wall), last(id));
  }
  if (![...interior].some(([id, before]) => [...before].some(other => group.get(other)! >= group.get(id)!))) {
    const deferred = deferMountedCovers(batches, installedCovers, required);
    conflicts.push(...deferred.conflicts);
    return { batches: deferred.batches, conflicts, coverDependencies: deferred.dependencies };
  }
  // Move only the missing core and its prerequisite chain, not every other
  // ready part in the model. Keep already satisfied enclosure edges stable.
  const order = [...ids];
  const split = new Set<string>();
  for (const [wall, core] of interior) for (const id of core) {
    if (index.get(id)! < index.get(wall)!) depend(required, wall, id);
  }
  for (const [i, wall] of ids.entries()) {
    if (i % 32 === 0) await pause();
    for (const id of interior.get(wall) ?? []) {
      const start = index.get(wall)!;
      if (index.get(id)! > start) {
        const move = new Set([id]);
        const end = index.get(id)!;
        for (const next of move) {
          if (next === wall) break;
          for (const dependency of required.get(next) ?? []) {
            if (index.get(dependency)! >= start) move.add(group.get(dependency) === group.get(next) ? dependency : last(dependency));
          }
        }
        if (move.has(wall)) {
          conflicts.push(id, wall);
          continue;
        }
        const range = order.slice(start, end + 1);
        let cursor = start;
        for (const moving of [true, false]) for (const part of range) {
          if (move.has(part) !== moving) continue;
          index.set(part, cursor);
          order[cursor++] = part;
        }
      }
      depend(required, wall, id);
      if (group.get(wall) === group.get(id)) split.add(wall);
    }
  }
  const result: string[][] = [];
  for (const id of order) {
    const last = result.at(-1);
    if (!split.has(id) && last && group.get(last[0]) === group.get(id)) last.push(id);
    else result.push([id]);
  }
  const deferred = deferMountedCovers(result, installedCovers, required);
  conflicts.push(...deferred.conflicts);
  return { batches: deferred.batches, conflicts, coverDependencies: deferred.dependencies };
}
