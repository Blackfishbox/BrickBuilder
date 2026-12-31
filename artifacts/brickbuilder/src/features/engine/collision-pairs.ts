import { Box3 } from "three";
import type { CollisionResult } from "./imported-collision";

export interface CollisionEntry {
  id: string;
  signature: string;
  box: Box3;
}
export type CollisionPair = [string, string];
interface Pair { a: string; b: string; result: Exclude<CollisionResult, "clear"> }
/** Completed results in a compact form for storage. */
export interface CollisionIndexState {
  ids: string[];
  signatures: string[];
  /** Six numbers per entry: minimum and maximum corner. */
  boxes: Float64Array;
  /** Positions in `ids`. */
  pairs: { a: number; b: number; result: Pair["result"] }[];
}
const EPS = 0.0001, CELL = 4, MAX_CELLS = 512;
/** Share of the progress for finding the pairs; examining them is the main work. */
const FOUND = 3;
function intersects(a: Box3, b: Box3) {
  return a.min.x < b.max.x - EPS && b.min.x < a.max.x - EPS &&
    a.min.y < b.max.y - EPS && b.min.y < a.max.y - EPS &&
    a.min.z < b.max.z - EPS && b.min.z < a.max.z - EPS;
}

/** Broad-phase indexing is linear in the model; geometry queries are local. */
class Neighborhoods {
  private cells = new Map<string, Set<CollisionEntry>>();
  private large: CollisionEntry[] = [];
  constructor(private entries: CollisionEntry[]) {
    for (const entry of entries) {
      const keys = this.keys(entry.box);
      if (!keys) { this.large.push(entry); continue; }
      for (const key of keys) {
        const cell = this.cells.get(key) ?? new Set();
        cell.add(entry); this.cells.set(key, cell);
      }
    }
  }
  private keys(box: Box3): string[] | null {
    const low = box.min.toArray().map(n => Math.floor(n / CELL));
    const high = box.max.toArray().map(n => Math.floor(n / CELL));
    const count = high.reduce((n, value, axis) => n * (value - low[axis] + 1), 1);
    if (!Number.isFinite(count) || count > MAX_CELLS) return null;
    const keys: string[] = [];
    for (let x = low[0]; x <= high[0]; x++) for (let y = low[1]; y <= high[1]; y++) {
      for (let z = low[2]; z <= high[2]; z++) keys.push(`${x},${y},${z}`);
    }
    return keys;
  }
  *near(entry: CollisionEntry): Iterable<CollisionEntry> {
    const keys = this.keys(entry.box);
    const candidates = keys ? new Set(this.large) : new Set(this.entries);
    if (keys) for (const key of keys) for (const other of this.cells.get(key) ?? []) candidates.add(other);
    for (const other of candidates) {
      if (other.id !== entry.id && intersects(entry.box, other.box)) yield other;
    }
  }
}

/** Only completed transactions become reusable. Cancellation cannot poison the cache. */
export class CollisionPairIndex {
  private entries = new Map<string, CollisionEntry>();
  private pairs = new Map<string, Pair>();
  cachedBounds(id: string, signature: string): Box3 | undefined {
    const entry = this.entries.get(id);
    return entry?.signature === signature ? entry.box : undefined;
  }
  /** Changes whenever completed results differ from the previous ones. */
  revision = 0;
  get empty() { return this.entries.size === 0; }
  state(): CollisionIndexState {
    const entries = [...this.entries.values()], position = new Map(entries.map((entry, i) => [entry.id, i]));
    const boxes = new Float64Array(entries.length * 6);
    entries.forEach(({ box }, i) => { box.min.toArray(boxes, i * 6); box.max.toArray(boxes, i * 6 + 3); });
    return {
      ids: entries.map(entry => entry.id), signatures: entries.map(entry => entry.signature), boxes,
      pairs: [...this.pairs.values()].map(({ a, b, result }) => ({ a: position.get(a)!, b: position.get(b)!, result })),
    };
  }
  /** Continue from stored results. Signatures still decide what is reused. */
  restore({ ids, signatures, boxes, pairs }: CollisionIndexState) {
    this.entries = new Map(ids.map((id, i) => {
      const box = new Box3();
      box.min.fromArray(boxes, i * 6); box.max.fromArray(boxes, i * 6 + 3);
      return [id, { id, signature: signatures[i], box }];
    }));
    this.pairs = new Map(pairs.map(pair => {
      const a = ids[pair.a], b = ids[pair.b];
      return [JSON.stringify([a, b].sort()), { a, b, result: pair.result }];
    }));
  }
  /** `prepare` receives all pairs to be queried and may work on them in any
   * order, for instance in parallel, before `query` asks for each result. */
  async update(
    entries: CollisionEntry[], query: (a: string, b: string) => CollisionResult,
    signal: AbortSignal, progress?: (percent: number) => void,
    prepare?: (pairs: CollisionPair[], progress: (percent: number) => void) => Promise<void>,
  ): Promise<{ boxes: Map<string, Box3>; pairs: CollisionPair[]; uncertain: boolean; uncertainIds: string[] }> {
    signal.throwIfAborted();
    const next = new Map(entries.map(entry => [entry.id, entry]));
    const changed = new Set<string>();
    for (const entry of entries) {
      if (this.entries.get(entry.id)?.signature !== entry.signature) changed.add(entry.id);
    }
    for (const id of this.entries.keys()) if (!next.has(id)) changed.add(id);
    const pairs = new Map(this.pairs);
    for (const [key, pair] of pairs) {
      if (changed.has(pair.a) || changed.has(pair.b)) pairs.delete(key);
    }
    const neighborhoods = new Neighborhoods(entries);
    const targets = entries.filter(entry => changed.has(entry.id));
    let work = 0, slice = performance.now();
    const checkpoint = async () => {
      signal.throwIfAborted();
      if (++work % 32 === 0 || performance.now() - slice > 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        slice = performance.now(); signal.throwIfAborted();
      }
    };
    progress?.(0);
    const examined: CollisionPair[] = [];
    for (let i = 0; i < targets.length; i++) {
      const entry = targets[i];
      await checkpoint();
      for (const other of neighborhoods.near(entry)) {
        // When both changed, query once. Unchanged pairs are never queried.
        if (changed.has(other.id) && other.id < entry.id) continue;
        examined.push([entry.id, other.id]);
      }
      progress?.(FOUND * (i + 1) / targets.length);
    }
    let prepared = FOUND;
    await prepare?.(examined, percent => { prepared = FOUND + (100 - FOUND) * percent / 100; progress?.(prepared); });
    for (let i = 0; i < examined.length; i++) {
      await checkpoint();
      const [a, b] = examined[i], result = query(a, b);
      if (result !== "clear") pairs.set(JSON.stringify([a, b].sort()), { a, b, result });
      progress?.(prepared + (100 - prepared) * (i + 1) / examined.length);
    }
    signal.throwIfAborted();
    const boxes = new Map<string, Box3>();
    const confirmedPairs: CollisionPair[] = [];
    const uncertainIds = new Set<string>();
    for (const pair of pairs.values()) {
      if (pair.result === "unknown") {
        uncertainIds.add(pair.a);
        uncertainIds.add(pair.b);
      } else {
        boxes.set(pair.a, next.get(pair.a)!.box.clone());
        boxes.set(pair.b, next.get(pair.b)!.box.clone());
        confirmedPairs.push(pair.a < pair.b ? [pair.a, pair.b] : [pair.b, pair.a]);
      }
    }
    confirmedPairs.sort((first, second) =>
      first[0] < second[0] ? -1 : first[0] > second[0] ? 1 : first[1] < second[1] ? -1 : first[1] > second[1] ? 1 : 0,
    );
    this.entries = next; this.pairs = pairs;
    if (changed.size) this.revision++;
    progress?.(100);
    return { boxes, pairs: confirmedPairs, uncertain: uncertainIds.size > 0, uncertainIds: [...uncertainIds].sort() };
  }
}
