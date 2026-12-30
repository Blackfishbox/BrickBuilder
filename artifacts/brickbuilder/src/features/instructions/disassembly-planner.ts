import { Box3, Vector3 } from "three";
import { jointPermits, type Joint } from "./joint-kinematics";
import type { Direction, Exemption, SweepGeometry } from "./sweep-geometry";

/**
 * Plans a build by taking the finished model apart.
 *
 * Every part that can be pulled out of the remaining model without passing
 * through anything, while the rest stays in one piece, can be put back the same
 * way. Reading the removals backwards therefore yields an order in which each
 * part has a free insertion path and nothing hovers. Searching backwards also
 * cannot run into a dead end by accident: removing a part only ever opens
 * paths for the others.
 */

export const MAX_PARTS_PER_STEP = 5;
const STUD = 20;
/** Parts within roughly one brick of the topmost layer compete by proximity. */
const LAYER_BAND = 1.3 * STUD;
const BATCH_BAND = 2.6 * STUD;
/** Lift distances after which a part may leave sideways: stud, brick, pin and more. */
const DETOURS = [8, 28, 68, 128];
const HAND_DIRECTIONS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as const;
/** How many steps ahead, and how far apart, parts may be brought together. */
const COMPACT_WINDOW = 12;
const COMPACT_REACH = 10 * STUD;
const MAX_PREASSEMBLY = 200;
const MAX_UNIT_CANDIDATES = 80;

/** How a step is carried out:
 * - add: attach each part to what is already there
 * - thread: line the other parts up and push the last one through them
 * - join: plug the parts together first, then attach them as one piece
 * - mount: attach the finished subassembly; `parts` only holds its fasteners */
export type StepKind = "add" | "thread" | "join" | "mount";
export interface PlannedStep {
  parts: number[];
  kind: StepKind;
  /** The separately built subassembly that this step belongs to. */
  assembly?: number[];
  /** The finished subassembly that this step attaches. */
  mounts?: number[];
}
export interface PlannerPart {
  box?: Box3;
  /** Parts sharing a source submodel are preferably built consecutively. */
  scope?: string;
  /** Inserted parts such as axles and pins make poor starting points. */
  insert?: boolean;
}
export interface PlannerInput {
  parts: readonly PlannerPart[];
  geometry: SweepGeometry;
  joints: readonly Joint[];
  /** Parts that merely rest on each other without a verified connector. */
  contacts: readonly (readonly [number, number])[];
  ground: number;
  pause: () => Promise<void>;
  onProgress?: (phase: "access" | "steps", completed: number, checks: number, totalChecks: number) => void;
}
export interface Plan {
  steps: PlannedStep[];
  /** Parts without a verified free path at the time they are added. */
  uncertain: Set<number>;
  /** Subset whose connectors or neighbours demonstrably block the path. */
  blocked: Set<number>;
}

/** One way to take a part out: straight, or a short lift followed by a slide. */
interface Route {
  part: number;
  direction: Direction;
  /** Would require raising the model off the table. */
  lift: boolean;
  /** Connected parts first; everything else along the path follows on demand. */
  others: number[];
  complete: boolean;
  /** 0 = not evaluated, 1 = clear, 2 = blocked, 3 = geometry missing. */
  verdicts: number[];
  detour?: { distance: number; second: Direction; offset: Vector3; split: number };
}
type RouteState = "clear" | "unknown" | "blocked";
interface PartState { state: RouteState; route?: Route }
interface Unit { loose: number[][]; key?: number; size: number; uncertain: boolean }

class Context {
  readonly joints: Map<number, Joint[]>[];
  readonly links: number[][];
  readonly floor: number;
  /** Pairs that already intrude into each other in the finished model. */
  readonly overlaps: [number, number][] = [];
  checks = 0;
  totalChecks = 0;
  private readonly straight = new Map<number, Route[]>();
  private readonly detours = new Map<number, Route[]>();
  readonly enclosing: number[][];

  constructor(readonly input: PlannerInput) {
    const { parts } = input;
    this.joints = parts.map(() => new Map());
    for (const joint of input.joints) for (const [from, to] of [[joint.a, joint.b], [joint.b, joint.a]]) {
      const list = this.joints[from].get(to);
      if (list) list.push(joint); else this.joints[from].set(to, [joint]);
    }
    const links = this.joints.map(map => new Set(map.keys()));
    for (const [a, b] of input.contacts) { links[a].add(b); links[b].add(a); }
    this.links = links.map(set => [...set].sort((a, b) => a - b));
    this.floor = input.ground;
    this.enclosing = enclosure(parts);
  }

  route(part: number, direction: Direction): Route {
    const known = this.straight.get(part) ?? [];
    if (!known.length) this.straight.set(part, known);
    const found = known.find(route => route.direction.line === direction.line && route.direction.sign === direction.sign);
    if (found) return found;
    // Connectors decide first: they are cheap and authoritative.
    const others = [...this.joints[part].keys()].sort((a, b) => a - b);
    const route: Route = { part, direction, lift: direction.vector.y < -0.3, others, complete: false, verdicts: [] };
    this.totalChecks += others.length;
    known.push(route);
    return route;
  }

  /** Is there an obstacle to look at under this index? */
  reaches(route: Route, index: number): boolean {
    if (index < route.others.length) return true;
    if (route.complete) return false;
    route.complete = true;
    const seen = new Set(route.others), found = this.input.geometry.ahead(route.part, route.direction).filter(other => !seen.has(other));
    route.others.push(...found);
    this.totalChecks += found.length;
    return index < route.others.length;
  }

  /** The directions that connectors suggest, then the natural hand movements. */
  routes(part: number): Route[] {
    const { geometry } = this.input, directions: Direction[] = [];
    const add = (vector: Vector3) => {
      const next = geometry.direction(vector);
      if (!directions.some(other => other.line === next.line && other.sign === next.sign)) directions.push(next);
    };
    for (const joints of this.joints[part].values()) for (const joint of joints) {
      for (const vector of joint.directions) add(part === joint.a ? vector : vector.clone().negate());
    }
    const suggested = directions.length;
    for (const vector of HAND_DIRECTIONS) add(new Vector3(...vector));
    if (!suggested) add(new Vector3(0, -1, 0));
    // Pressing down from above is the natural motion; try it first.
    return directions.sort((a, b) => b.vector.y - a.vector.y).map(direction => this.route(part, direction));
  }

  /** Under an overhang: disengage first, then slide out horizontally. */
  detourRoutes(part: number): Route[] {
    const known = this.detours.get(part);
    if (known) return known;
    const { geometry, parts } = this.input, box = parts[part].box, result: Route[] = [];
    this.detours.set(part, result);
    if (!box || box.isEmpty() || !geometry.hasGeometry(part)) return result;
    const sides = HAND_DIRECTIONS.slice(1).map(v => geometry.direction(new Vector3(...v)));
    for (const { direction } of this.routes(part)) for (const distance of DETOURS) {
      const offset = direction.vector.clone().multiplyScalar(distance);
      if (box.min.y + offset.y < this.floor - 0.5) continue;
      const start = this.route(part, direction), first = start.others;
      this.reaches(start, first.length);
      for (const second of sides) {
        if (second.line === direction.line) continue;
        const others = [...first, ...geometry.ahead(part, second, offset)];
        this.totalChecks += others.length;
        result.push({ part, direction, lift: false, others, complete: true, verdicts: [],
          detour: { distance, second, offset, split: first.length } });
      }
    }
    return result;
  }

  verdict(route: Route, index: number): number {
    const known = route.verdicts[index];
    if (known) return known;
    this.checks++;
    const { geometry } = this.input, { part, direction, detour } = route, other = route.others[index];
    const joints = detour && index >= detour.split ? undefined : this.joints[part].get(other);
    let result: number;
    if (joints?.some(joint => !jointPermits(joint, part, direction.vector))) result = 2;
    else {
      const exemptions = joints?.flatMap(joint => joint.exemption ? [joint.exemption] : []) as Exemption[] | undefined;
      const state = !detour ? geometry.obstruction(part, other, direction, { exemptions })
        : index < detour.split ? geometry.obstruction(part, other, direction, { exemptions, reach: detour.distance })
          : geometry.obstruction(part, other, detour.second, { offset: detour.offset });
      // An engaged connector proves its own direction even without a mesh.
      result = state === "blocked" ? 2 : state === "unknown" && !joints ? 3 : 1;
      if (state === "overlap") this.overlaps.push([part, other]);
    }
    route.verdicts[index] = result;
    return result;
  }
}

/** For each part, the nearest neighbours that close it in from both sides.
 * They are not physical obstacles from above, but hide the part from view and
 * from fingers. The core is therefore built before its less enclosed walls. */
function enclosure(parts: readonly PlannerPart[]): number[][] {
  const sides: number[][] = parts.map(() => []);
  const depth = new Float64Array(parts.length);
  const slack = 0.5, cell = 40;
  const valid = parts.flatMap(({ box }, i) => box && !box.isEmpty() ? [i] : []);
  for (const [axis, across] of [["x", "z"], ["z", "x"]] as const) {
    const buckets = new Map<string, number[]>(), wide: number[] = [];
    for (const i of valid) {
      const { min, max } = parts[i].box!;
      const a0 = Math.floor(min.y / cell), a1 = Math.floor(max.y / cell);
      const b0 = Math.floor(min[across] / cell), b1 = Math.floor(max[across] / cell);
      if ((a1 - a0 + 1) * (b1 - b0 + 1) > 256) { wide.push(i); continue; }
      for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) {
        const key = `${a}:${b}`, bucket = buckets.get(key);
        if (bucket) bucket.push(i); else buckets.set(key, [i]);
      }
    }
    const lower = new Map<number, number>(), upper = new Map<number, number>();
    const center = new Vector3();
    for (const i of valid) {
      const box = parts[i].box!;
      box.getCenter(center);
      let low = -1, high = -1;
      const near = buckets.get(`${Math.floor(center.y / cell)}:${Math.floor(center[across] / cell)}`) ?? [];
      for (const list of [near, wide]) for (const j of list) {
        if (i === j) continue;
        const { min, max } = parts[j].box!;
        if (min.y > center.y + slack || max.y < center.y - slack ||
          min[across] > center[across] + slack || max[across] < center[across] - slack) continue;
        if (min[axis] >= box.max[axis] - slack && (high < 0 || min[axis] < parts[high].box!.min[axis])) high = j;
        if (max[axis] <= box.min[axis] + slack && (low < 0 || max[axis] > parts[low].box!.max[axis])) low = j;
      }
      if (low >= 0 && high >= 0) { sides[i].push(low, high); lower.set(i, low); upper.set(i, high); }
    }
    const middle = (i: number) => parts[i].box!.min[axis] + parts[i].box!.max[axis];
    const order = [...valid].sort((a, b) => middle(a) - middle(b));
    const layers = (sequence: number[], next: Map<number, number>) => {
      const count = new Map<number, number>();
      for (const i of sequence) if (next.has(i)) count.set(i, 1 + (count.get(next.get(i)!) ?? 0));
      return count;
    };
    const left = layers(order, lower), right = layers([...order].reverse(), upper);
    for (const i of valid) depth[i] += Math.min(left.get(i) ?? 0, right.get(i) ?? 0);
  }
  return sides.map((list, i) => [...new Set(list)].filter(side => depth[side] < depth[i]));
}

class Planner {
  private readonly alive: Uint8Array;
  private readonly states = new Map<number, PartState>();
  private readonly watchers = new Map<number, Set<number>>();
  private readonly cursors = new Map<Route, { next: number; unknown: number[] }>();
  private readonly detoured = new Set<number>();
  private readonly level: Float64Array;
  private readonly rooted: Uint8Array;
  private readonly seeds: Uint8Array;
  private count: number;
  /** Does this build stand on the table, rather than being held in the hand? */
  private readonly standing: boolean;
  private last?: Vector3;
  private lastScope?: string;

  constructor(private readonly context: Context, private readonly members: number[], private readonly onTable: boolean) {
    const size = context.input.parts.length;
    this.alive = new Uint8Array(size);
    this.level = new Float64Array(size).fill(Infinity);
    this.rooted = new Uint8Array(size);
    this.seeds = new Uint8Array(size);
    for (const part of members) this.alive[part] = 1;
    this.count = members.length;
    for (const component of this.pieces(members)) this.foundation(component);
    this.standing = members.some(part => this.rooted[part]);
  }

  private bottom(part: number) {
    const box = this.context.input.parts[part].box;
    return box && !box.isEmpty() ? box.min.y : 0;
  }

  private center(part: number) {
    const box = this.context.input.parts[part].box;
    return box && !box.isEmpty() ? box.getCenter(new Vector3()) : new Vector3();
  }

  private pieces(parts: Iterable<number>): number[][] {
    const seen = new Set<number>(), result: number[][] = [];
    for (const start of parts) {
      if (!this.alive[start] || seen.has(start)) continue;
      const piece = [start];
      seen.add(start);
      for (const part of piece) for (const next of this.context.links[part]) {
        if (this.alive[next] && !seen.has(next)) { seen.add(next); piece.push(next); }
      }
      result.push(piece);
    }
    return result;
  }

  /** Find what the build starts from, and how far up each part belongs.
   * A model standing broadly on the table grows from there. One that only
   * touches it with its wheels grows from its best-connected core part. */
  private foundation(component: number[]) {
    const { parts } = this.context.input, { links, joints } = this.context;
    const whole = new Box3();
    for (const part of component) if (parts[part].box) whole.union(parts[part].box!);
    const size = whole.isEmpty() ? new Vector3(1, 1, 1) : whole.getSize(new Vector3());
    let starts: number[] = [];
    if (this.onTable) {
      const feet = component.filter(part => parts[part].box && !parts[part].insert && this.bottom(part) <= this.context.floor + 0.5);
      const carrying = feet.filter(part => [...joints[part].values()].some(list =>
        list.some(joint => joint.kind === "shaft" && Math.abs(joint.axis.y) > 0.95)) || !joints[part].size);
      let area = 0;
      for (const part of carrying) {
        const { min, max } = parts[part].box!;
        area += (max.x - min.x) * (max.z - min.z);
      }
      if (carrying.length) {
        const coverage = area / Math.max(1, size.x * size.z);
        // Even two small feet carry a model that is stacked up on them.
        if (area >= 4 * STUD * STUD && coverage > 0.02) starts = feet;
      }
      for (const part of starts) this.rooted[part] = 1;
    }
    if (!starts.length) {
      const middle = whole.isEmpty() ? new Vector3() : whole.getCenter(new Vector3());
      const degree = Math.max(1, ...component.map(part => links[part].length));
      const radius = Math.max(1, size.length() / 2);
      const extent = (part: number) => parts[part].box?.getSize(new Vector3()).length() ?? 0;
      const longest = Math.max(1, ...component.map(extent));
      const score = (part: number) => links[part].length / degree + extent(part) / longest -
        1.5 * this.center(part).distanceTo(middle) / radius - (parts[part].insert ? 2 : 0);
      starts = [component.reduce((best, part) => score(part) > score(best) + 1e-9 ? part : best)];
    }
    // A part never belongs below the one it hangs from: wheels follow their
    // axle and side panels follow their frame, whatever their own height is.
    const queue = [...starts];
    for (const part of starts) { this.level[part] = this.bottom(part); this.seeds[part] = 1; }
    while (queue.length) {
      const part = queue.shift()!;
      for (const next of links[part]) {
        if (!this.alive[next]) continue;
        const level = Math.max(this.bottom(next), this.level[part] + 0.01);
        if (level < this.level[next] - 1e-6) { this.level[next] = level; queue.push(next); }
      }
    }
  }

  /** Parts whose removal would leave others without any hold. */
  private cutParts(): Uint8Array {
    const { links } = this.context, size = this.alive.length, root = size;
    const cut = new Uint8Array(size + 1), order = new Int32Array(size + 1), low = new Int32Array(size + 1);
    const table = this.members.filter(part => this.alive[part] && this.rooted[part]);
    let clock = 0;
    const visit = (start: number) => {
      const stack: { node: number; parent: number; next: number; children: number }[] = [{ node: start, parent: -1, next: 0, children: 0 }];
      order[start] = low[start] = ++clock;
      while (stack.length) {
        const top = stack[stack.length - 1], { node } = top;
        const list = node === root ? table : links[node];
        // The table is an extra neighbour behind a standing part's own links.
        const length = list.length + (node !== root && this.rooted[node] ? 1 : 0);
        if (top.next < length) {
          const next = top.next < list.length ? list[top.next] : root;
          top.next++;
          if (next === top.parent || next !== root && !this.alive[next]) continue;
          if (order[next]) { low[node] = Math.min(low[node], order[next]); continue; }
          order[next] = low[next] = ++clock;
          top.children++;
          stack.push({ node: next, parent: node, next: 0, children: 0 });
          continue;
        }
        stack.pop();
        const above = stack[stack.length - 1];
        if (!above) { cut[node] = top.children > 1 ? 1 : 0; continue; }
        low[above.node] = Math.min(low[above.node], low[node]);
        if (above.node !== start && low[node] >= order[above.node]) cut[above.node] = 1;
      }
    };
    if (table.length) visit(root);
    for (const part of this.members) if (this.alive[part] && !order[part]) visit(part);
    return cut;
  }

  private test(route: Route, ignored?: ReadonlySet<number>): { state: RouteState; blocker?: number; unknown?: number[] } {
    if (ignored) {
      let unknown = false;
      for (let i = 0; this.context.reaches(route, i); i++) {
        const other = route.others[i];
        if (!this.alive[other] || ignored.has(other)) continue;
        const verdict = this.context.verdict(route, i);
        if (verdict === 2) return { state: "blocked", blocker: other };
        unknown ||= verdict === 3;
      }
      return { state: unknown ? "unknown" : "clear" };
    }
    // Obstacles only ever disappear, so a cleared prefix never needs a recheck.
    const cursor = this.cursors.get(route) ?? { next: 0, unknown: [] };
    this.cursors.set(route, cursor);
    for (; this.context.reaches(route, cursor.next); cursor.next++) {
      const other = route.others[cursor.next];
      if (!this.alive[other]) continue;
      const verdict = this.context.verdict(route, cursor.next);
      if (verdict === 2) return { state: "blocked", blocker: other };
      if (verdict === 3) cursor.unknown.push(other);
    }
    const unknown = cursor.unknown.filter(other => this.alive[other]);
    return unknown.length ? { state: "unknown", unknown } : { state: "clear" };
  }

  private watch(part: number, other: number) {
    const set = this.watchers.get(other);
    if (set) set.add(part); else this.watchers.set(other, new Set([part]));
  }

  private evaluate(part: number) {
    const known = this.states.get(part);
    if (known?.state === "clear") return;
    let best: PartState = { state: "blocked" };
    const routes = this.detoured.has(part)
      ? [...this.context.routes(part), ...this.context.detourRoutes(part)] : this.context.routes(part);
    for (const route of routes) {
      if (route.lift) continue;
      const result = this.test(route);
      if (result.state === "clear") { best = { state: "clear", route }; break; }
      if (result.state === "unknown" && best.state === "blocked") best = { state: "unknown", route };
      if (result.blocker !== undefined) this.watch(part, result.blocker);
      for (const other of result.unknown ?? []) this.watch(part, other);
    }
    this.states.set(part, best);
  }

  private async remove(parts: readonly number[]) {
    const affected = new Set<number>();
    for (const part of parts) {
      this.alive[part] = 0;
      this.count--;
      for (const other of this.watchers.get(part) ?? []) affected.add(other);
      this.watchers.delete(part);
    }
    for (const part of affected) if (this.alive[part]) { this.evaluate(part); await this.context.input.pause(); }
    const center = new Vector3();
    for (const part of parts) center.add(this.center(part));
    this.last = center.divideScalar(parts.length);
    this.lastScope = this.context.input.parts[parts[0]].scope;
  }

  private enclosed(part: number) { return this.context.enclosing[part].some(side => this.alive[side]); }

  /** Choose what to take off first: outer before inner, upper before lower,
   * then close to the previous step so that the build does not jump around. */
  private leader(candidates: number[]): number {
    const open = candidates.filter(part => !this.enclosed(part));
    const pool = open.length ? open : candidates;
    let top = -Infinity;
    for (const part of pool) top = Math.max(top, this.level[part]);
    let best = pool[0], bestCost = Infinity;
    for (const part of pool) {
      if (this.level[part] < top - LAYER_BAND) continue;
      const cost = (top - this.level[part]) / STUD + (this.seeds[part] ? 3 : 0) +
        (this.last ? 0.15 * Math.min(20, this.center(part).distanceTo(this.last) / STUD) : 0) -
        (this.lastScope !== undefined && this.context.input.parts[part].scope === this.lastScope ? 1 : 0);
      // Equally good parts keep the order in which they were modelled.
      if (cost <= bestCost + 1e-9) { best = part; bestCost = Math.min(cost, bestCost); }
    }
    return best;
  }

  private held(part: number) { return this.rooted[part] === 1 || this.context.links[part].some(other => this.alive[other]); }

  /** Explore one side of a removed part, giving up beyond `limit` parts. */
  private flood(start: number, limit: number): number[] | undefined {
    const piece = [start], seen = new Set(piece);
    for (const part of piece) {
      if (this.rooted[part] || piece.length > limit) return;
      for (const other of this.context.links[part]) if (this.alive[other] && !seen.has(other)) { seen.add(other); piece.push(other); }
    }
    return piece.length > limit ? undefined : piece;
  }

  /** The groups that lose their hold without `parts`: everything except what
   * stands on the table or, for a free-standing model, its main body. */
  private floating(parts: readonly number[]): number[][] {
    for (const part of parts) this.alive[part] = 0;
    const pieces = this.pieces(new Set(parts.flatMap(part => this.context.links[part])));
    for (const part of parts) this.alive[part] = 1;
    const loose = pieces.filter(piece => !piece.some(part => this.rooted[part]));
    // On the table, the build never loses its last standing part this way.
    if (loose.length === pieces.length && !this.standing) {
      const base = (piece: number[]) => piece.length + (piece.some(part => this.seeds[part]) ? 0.5 : 0);
      loose.sort((a, b) => base(b) - base(a) || a[0] - b[0]).shift();
    }
    return loose;
  }

  private loosened(part: number, limit: number): number[][] | undefined {
    this.alive[part] = 0;
    const seen = new Set<number>(), small: number[][] = [];
    let remaining = 0;
    for (const start of this.context.links[part]) {
      if (!this.alive[start] || seen.has(start)) continue;
      const piece = this.flood(start, limit);
      if (!piece) { remaining++; continue; }
      piece.forEach(other => seen.add(other));
      small.push(piece);
    }
    this.alive[part] = 1;
    // Several larger sides may still be one body; only then look at all of it.
    const loose = remaining === 1 ? small : this.floating([part]);
    return loose.reduce((sum, piece) => sum + piece.length, 0) <= limit ? loose : undefined;
  }

  private unitState(unit: readonly number[], direction: Direction): RouteState {
    const inside = new Set(unit);
    let state: RouteState = "clear";
    for (const part of unit) {
      const result = this.test(this.context.route(part, direction), inside).state;
      if (result === "blocked") return result;
      if (result === "unknown") state = result;
    }
    return state;
  }

  /** Can this rigid group be taken away as a whole? */
  private unitPath(unit: readonly number[]): RouteState {
    const directions: Direction[] = [], inside = new Set(unit);
    for (const part of unit) for (const [other, joints] of this.context.joints[part]) {
      if (!this.alive[other] || inside.has(other)) continue;
      for (const joint of joints) for (const vector of joint.directions) {
        directions.push(this.context.input.geometry.direction(part === joint.a ? vector : vector.clone().negate()));
      }
    }
    for (const vector of HAND_DIRECTIONS) {
      directions.push(this.context.input.geometry.direction(new Vector3(...vector)));
    }
    const tried = new Set<string>();
    let best: RouteState = "blocked";
    for (const direction of directions) {
      const key = `${direction.line}:${direction.sign}`;
      if (tried.has(key) || direction.vector.y < -0.3) continue;
      tried.add(key);
      const state = this.unitState(unit, direction);
      if (state === "clear") return state;
      if (state === "unknown") best = state;
    }
    return best;
  }

  /** An axle holding loose gears, spacers or wheels: line them up and push it
   * through. This is one operation, not a series of hovering parts. */
  private joining(key: number, limit: number): Unit | undefined {
    const loose = this.loosened(key, limit - 1);
    // Everything held loosely by hand has to fit into the one joining step.
    if (!loose?.length || loose.filter(piece => piece.length === 1).length >= MAX_PARTS_PER_STEP) return;
    this.alive[key] = 0;
    let uncertain = this.states.get(key)?.state !== "clear";
    let fits = true;
    for (const [index, piece] of loose.entries()) {
      // Pieces placed later in the same operation are not in the way yet.
      const later = loose.slice(0, index).flat();
      for (const part of later) this.alive[part] = 0;
      const path = this.unitPath(piece);
      for (const part of later) this.alive[part] = 1;
      if (path === "blocked") { fits = false; break; }
      uncertain ||= path === "unknown";
    }
    this.alive[key] = 1;
    if (!fits) return;
    const from = this.center(key);
    loose.sort((a, b) => this.center(b[0]).distanceTo(from) - this.center(a[0]).distanceTo(from));
    return { loose, key, size: 1 + loose.reduce((sum, piece) => sum + piece.length, 0), uncertain };
  }

  /** Grow a group from everything that blocks one part, until it moves freely. */
  private rigid(part: number, direction: Direction, limit: number): number[] | undefined {
    const unit = new Set([part]);
    let checked = 0;
    const members: number[] = [part];
    const add = (other: number) => { if (!unit.has(other)) { unit.add(other); members.push(other); } };
    for (;;) {
      for (; checked < members.length; checked++) {
        const route = this.context.route(members[checked], direction);
        for (let i = 0; this.context.reaches(route, i); i++) {
          const other = route.others[i];
          if (!this.alive[other] || unit.has(other) || this.context.verdict(route, i) !== 2) continue;
          if (unit.size >= limit) return;
          add(other);
        }
      }
      // Whatever only hung on this group has to come along.
      const extra = this.floating(members).flat();
      if (!extra.length) break;
      if (unit.size + extra.length > limit) return;
      extra.forEach(add);
    }
    if (unit.size >= this.count) return;
    // It must hold together on its own before it can be attached as a whole.
    const connected = [part];
    const reached = new Set(connected);
    for (const next of connected) for (const other of this.context.links[next]) {
      if (unit.has(other) && !reached.has(other)) { reached.add(other); connected.push(other); }
    }
    return reached.size === unit.size ? members : undefined;
  }

  private async findUnit(limit: number, cut: Uint8Array): Promise<Unit | undefined> {
    let best: Unit | undefined;
    const consider = (unit: Unit | undefined) => {
      if (unit && (!best || (Number(unit.uncertain) - Number(best.uncertain) || unit.size - best.size) < 0)) best = unit;
    };
    const candidates = this.members.filter(part => this.alive[part])
      .sort((a, b) => this.level[b] - this.level[a] || a - b).slice(0, limit <= MAX_PARTS_PER_STEP ? undefined : MAX_UNIT_CANDIDATES);
    for (const part of candidates) {
      await this.context.input.pause();
      if (cut[part] && this.states.get(part)?.state !== "blocked") {
        consider(this.joining(part, limit));
      }
      for (const { direction, lift } of this.context.routes(part)) {
        if (lift) continue;
        const members = this.rigid(part, direction, limit);
        if (!members || members.length < 2) continue;
        const uncertain = this.unitState(members, direction) !== "clear";
        consider({ loose: [members], size: members.length, uncertain });
      }
      if (best && !best.uncertain && best.size <= MAX_PARTS_PER_STEP) return best;
    }
    return best;
  }

  private preassemble(parts: number[], uncertain: Set<number>, blocked: Set<number>): Promise<PlannedStep[]> {
    return new Planner(this.context, parts, false).run(uncertain, blocked);
  }

  /** Steps for a unit, in build order. */
  private async unitSteps(unit: Unit, uncertain: Set<number>, blocked: Set<number>): Promise<PlannedStep[]> {
    const steps: PlannedStep[] = [], together: number[] = [], assembled: number[] = [];
    if (unit.uncertain) for (const part of [...unit.loose.flat(), ...(unit.key === undefined ? [] : [unit.key])]) uncertain.add(part);
    for (const piece of unit.loose) {
      const own = piece.length > 1 ? await this.preassemble(piece, uncertain, blocked) : [];
      if (piece.length === 1 || unit.size <= MAX_PARTS_PER_STEP) {
        together.push(...(own.length ? own.flatMap(step => step.parts) : piece));
        continue;
      }
      assembled.push(...piece);
      steps.push(...own.map(step => ({ ...step, assembly: step.assembly ?? piece })));
    }
    if (unit.key !== undefined) together.push(unit.key);
    if (assembled.length) steps.push({ parts: together.splice(0), kind: "mount", mounts: assembled });
    if (together.length) steps.push({ parts: together, kind: unit.key === undefined ? "join" : "thread" });
    return steps;
  }

  /** Nothing is provably free: take the part with the fewest obstacles, but
   * still never leave another part hovering. */
  private leastBlocked(candidates: number[]): { part: number; blocked: boolean } {
    let best = candidates[0], bestCost = Infinity, bestBlocked = true;
    for (const part of candidates) for (const route of this.context.routes(part)) {
      let blockers = 0, unknown = 0;
      for (let i = 0; this.context.reaches(route, i); i++) {
        if (!this.alive[route.others[i]]) continue;
        const verdict = this.context.verdict(route, i);
        if (verdict === 2) blockers++; else if (verdict === 3) unknown++;
      }
      const cost = blockers * 4 + unknown + (route.lift ? 2 : 0) + (this.enclosed(part) ? 0.5 : 0) + (this.seeds[part] ? 1 : 0);
      if (cost < bestCost || cost === bestCost && this.level[part] >= this.level[best]) {
        best = part; bestCost = cost; bestBlocked = blockers > 0;
      }
    }
    return { part: best, blocked: bestBlocked };
  }

  async run(uncertain: Set<number>, blocked: Set<number>): Promise<PlannedStep[]> {
    const { input } = this.context;
    const reversed: PlannedStep[] = [];
    for (const [index, part] of this.members.entries()) {
      this.evaluate(part);
      if (this.onTable) input.onProgress?.("access", index + 1, this.context.checks, this.context.totalChecks);
      await input.pause();
    }
    const total = this.members.length;
    while (this.count) {
      await input.pause();
      if (this.onTable) input.onProgress?.("steps", total - this.count, this.context.checks, this.context.totalChecks);
      const cut = this.cutParts();
      const alive = this.members.filter(part => this.alive[part]);
      const unit = this.count > 1 ? this.threadable(alive, cut) : undefined;
      const covered = new Set(unit?.flatMap(({ loose }) => loose.flat()));
      const ready = (state: RouteState) => alive.filter(part =>
        !cut[part] && !covered.has(part) && this.states.get(part)!.state === state);
      let singles = ready("clear");
      const keys = (unit ?? []).map(entry => entry.key!);
      if (!singles.length && !keys.length) {
        // Straight paths are exhausted; allow lifting clear and sliding out.
        for (const part of alive) if (!cut[part] && !this.detoured.has(part)) {
          this.detoured.add(part);
          this.evaluate(part);
          await input.pause();
        }
        singles = ready("clear");
      }
      if (singles.length || keys.length) {
        const leader = this.leader([...singles, ...keys]);
        const chosen = unit?.find(entry => entry.key === leader);
        if (chosen) await this.commit(reversed, await this.unitSteps(chosen, uncertain, blocked));
        else await this.batch(reversed, leader, singles);
        continue;
      }
      const vague = ready("unknown");
      if (vague.length) {
        const part = this.leader(vague);
        uncertain.add(part);
        await this.commit(reversed, [{ parts: [part], kind: "add" }]);
        continue;
      }
      const group = await this.findUnit(Math.min(MAX_PARTS_PER_STEP, this.count - 1), cut) ??
        await this.findUnit(Math.min(MAX_PREASSEMBLY, this.count - 1), cut);
      if (group) { await this.commit(reversed, await this.unitSteps(group, uncertain, blocked)); continue; }
      const fallback = this.leastBlocked(alive.filter(part => !cut[part]));
      // In the hand, a subassembly can be turned over; on the table it cannot.
      if (fallback.blocked || this.onTable) uncertain.add(fallback.part);
      if (fallback.blocked) blocked.add(fallback.part);
      await this.commit(reversed, [{ parts: [fallback.part], kind: "add" }]);
    }
    if (this.onTable) input.onProgress?.("steps", total, this.context.checks, this.context.checks);
    return this.compact(reversed.reverse());
  }

  /** Pull later steps forward into earlier ones with room to spare. Taking the
   * model apart ties the order together more than building it up requires. */
  private compact(steps: PlannedStep[]): PlannedStep[] {
    const built = new Uint8Array(this.alive.length);
    const single = (step: PlannedStep) => step.kind === "add" && !step.assembly;
    const middle = (parts: readonly number[]) => parts.reduce((sum, part) => sum.add(this.center(part)), new Vector3()).divideScalar(parts.length);
    for (let i = 0; i < steps.length; i++) {
      const target = steps[i];
      for (let j = i + 1; single(target) && j < steps.length && j <= i + COMPACT_WINDOW && single(steps[j]); j++) {
        const { parts } = steps[j];
        if (target.parts.length >= MAX_PARTS_PER_STEP) break;
        if (target.parts.length + parts.length > MAX_PARTS_PER_STEP) continue;
        const from = middle(target.parts);
        if (middle(parts).distanceTo(from) > COMPACT_REACH || !parts.every(part => this.seeds[part] === this.seeds[target.parts[0]] &&
          (this.rooted[part] || this.context.links[part].some(other => built[other])) &&
          steps.slice(i, j).every(step => step.parts.every(other => this.tolerates(other, part))))) continue;
        target.parts.push(...parts);
        steps.splice(j--, 1);
      }
      for (const part of target.parts) built[part] = 1;
    }
    return steps;
  }

  /** Can `part` still be added in the same way if `early` is already there? */
  private tolerates(part: number, early: number): boolean {
    const route = this.states.get(part)?.state === "clear" ? this.states.get(part)!.route : undefined;
    if (!route || this.context.enclosing[part].includes(early)) return false;
    for (let i = 0; this.context.reaches(route, i); i++) {
      if (route.others[i] === early && this.context.verdict(route, i) !== 1) return false;
    }
    return true;
  }

  private threadable(alive: number[], cut: Uint8Array): Unit[] {
    const result: Unit[] = [];
    for (const part of alive) {
      if (!cut[part] || !this.context.input.parts[part].insert || this.states.get(part)!.state !== "clear") continue;
      const axle = [...this.context.joints[part].values()].some(list => list.some(joint => joint.axle === part));
      const unit = this.joining(part, MAX_PARTS_PER_STEP);
      if (!unit || unit.uncertain) continue;
      const free = (piece: number[]) => piece.length === 1 && !cut[piece[0]] && this.states.get(piece[0])!.state === "clear";
      // A pin whose panel simply slides off does not need this.
      if (axle || !unit.loose.every(free)) result.push(unit);
    }
    return result;
  }

  private async commit(reversed: PlannedStep[], steps: PlannedStep[]) {
    for (const step of [...steps].reverse()) reversed.push(step);
    await this.remove(steps.flatMap(step => step.parts));
  }

  /** Combine parts that attach independently of each other into one step. */
  private async batch(reversed: PlannedStep[], leader: number, singles: number[]) {
    const { parts } = this.context.input, batch = [leader], top = this.level[leader];
    const scope = parts[leader].scope, from = this.center(leader);
    this.alive[leader] = 0;
    if (this.held(leader)) {
      const nearby = singles.filter(part => part !== leader && !this.seeds[part] === !this.seeds[leader] &&
        Math.abs(this.level[part] - top) <= BATCH_BAND && !this.enclosedBefore(part, batch))
        .map(part => ({ part, cost: this.center(part).distanceTo(from) + Math.abs(this.level[part] - top) +
          (parts[part].scope === scope ? 0 : 2 * STUD) }))
        .sort((a, b) => a.cost - b.cost || a.part - b.part);
      let cut = this.cutParts();
      for (const { part } of nearby) {
        if (batch.length >= MAX_PARTS_PER_STEP) break;
        if (cut[part]) continue;
        this.alive[part] = 0;
        // Each part needs something from an earlier step to hold on to.
        if (![...batch, part].every(other => this.held(other))) { this.alive[part] = 1; continue; }
        batch.push(part);
        cut = this.cutParts();
      }
    }
    for (const part of batch) this.alive[part] = 1;
    batch.sort((a, b) => this.bottom(a) - this.bottom(b) || this.center(a).z - this.center(b).z ||
      this.center(a).x - this.center(b).x || a - b);
    await this.commit(reversed, [{ parts: batch, kind: "add" }]);
  }

  private enclosedBefore(part: number, batch: readonly number[]) {
    return this.context.enclosing[part].some(side => this.alive[side] || batch.includes(side));
  }
}

export async function planAssembly(input: PlannerInput): Promise<Plan> {
  const uncertain = new Set<number>(), blocked = new Set<number>();
  if (!input.parts.length) return { steps: [], uncertain, blocked };
  const context = new Context(input);
  const steps = await new Planner(context, input.parts.map((_, i) => i), true).run(uncertain, blocked);
  // Of two parts in the same place, the one added later may not fit as drawn.
  const built = new Map(steps.flatMap(step => step.parts).map((part, i) => [part, i]));
  for (const [a, b] of context.overlaps) uncertain.add(built.get(a)! > built.get(b)! ? a : b);
  return { steps, uncertain, blocked };
}
