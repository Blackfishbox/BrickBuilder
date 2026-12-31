import { Matrix4, type Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import { importedDepthQuery, importedWarningQuery, type CollisionResult } from "./imported-collision";
import { BUILDING_SLACK, freedByAny, freeingMovement, type Nudge } from "./collision-slack";
import { worldMatrix } from "./ldraw-geometry";
import { diagnosticMatingRegions, nearMissMovements } from "../connections/engine";

export interface PlacedPart {
  reference: string;
  matrix: Affine;
  /** Fingerprint of the geometry behind the reference. */
  source: string;
}
export interface PoseTask {
  a: PlacedPart;
  b: PlacedPart;
  /** Only find out whether one of these movements frees the parts. */
  movements?: Nudge[];
}
export interface PoseVerdict {
  result: CollisionResult;
  /** The movement within the building slack that freed the parts. */
  movement?: Nudge;
  /** Proven to overlap too deeply for any movement within the slack. */
  firm?: boolean;
}
/** Examines all tasks in any order and reports each verdict once. */
export type PoseRunner = (tasks: PoseTask[], signal: AbortSignal,
  report: (task: number, verdict: PoseVerdict) => void) => Promise<void>;

/** Judge one pair of imported parts, independent of all other pairs. Overlap
 * within the building slack is contact. */
export function poseExaminer(model: ImportedModel): (task: PoseTask) => PoseVerdict {
  const query = importedWarningQuery(model), deep = importedDepthQuery(model, BUILDING_SLACK);
  const regions = diagnosticMatingRegions(model), snaps = nearMissMovements(model, BUILDING_SLACK);
  return ({ a, b, movements }) => {
    const exempt = (matrix: Affine) => {
      let allowed: ((point: Vector3) => boolean) | undefined;
      return (point: Vector3) => (allowed ??= regions(a.reference, a.matrix, b.reference, matrix))(point);
    };
    const at = (matrix: Affine, clearanceOnly = false) =>
      query(a.reference, a.matrix, b.reference, matrix, exempt(matrix), clearanceOnly);
    const moved = (matrix: Affine) => at(matrix, true);
    if (movements) return { result: freedByAny(b.matrix, moved, movements) ? "clear" : "unknown" };
    const result = at(b.matrix);
    if (result === "clear") return { result };
    if (deep(a.reference, a.matrix, b.reference, b.matrix, exempt(b.matrix))) return { result, firm: true };
    const near = snaps(a.reference, a.matrix, b.reference, b.matrix);
    const movement = freeingMovement(a.matrix, b.matrix, moved, near);
    if (movement) return { result: "clear", movement };
    // Open surfaces may leave clearance unproven. Evidence of a collision that
    // vanishes within the slack does not show a collision beyond it either.
    const fades = result === "overlap" &&
      freeingMovement(a.matrix, b.matrix, matrix => at(matrix) === "overlap" ? "overlap" : "clear", near);
    return { result: fades ? "unknown" : result };
  };
}

/** Examine poses one after another in this thread. */
export function localPoseRunner(model: ImportedModel): PoseRunner {
  let examine: ReturnType<typeof poseExaminer> | undefined;
  return async (tasks, signal, report) => {
    let slice = performance.now();
    for (let i = 0; i < tasks.length; i++) {
      signal.throwIfAborted();
      if (performance.now() - slice > 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        slice = performance.now(); signal.throwIfAborted();
      }
      report(i, (examine ??= poseExaminer(model))(tasks[i]));
    }
  };
}

const MAX_KNOWN = 50_000, MAX_MOVEMENTS = 12;

/** Equal parts in equal relative positions share one key, in either order. */
function canonicalPose(a: PlacedPart, b: PlacedPart): { key: string; task: PoseTask } {
  const relative = (from: PlacedPart, to: PlacedPart) => new Matrix4().copy(worldMatrix(from.matrix)).invert()
    .multiply(worldMatrix(to.matrix)).elements.map(n => Math.round(n * 1e4) || 0).join();
  const part = ({ reference, source }: PlacedPart) => `${reference}|${source}`;
  const first = part(a), second = part(b);
  if (first !== second) {
    return first < second ? { key: `${first}|${second}|${relative(a, b)}`, task: { a, b } }
      : { key: `${second}|${first}|${relative(b, a)}`, task: { a: b, b: a } };
  }
  const forward = relative(a, b), backward = relative(b, a);
  return forward <= backward ? { key: `${first}|${second}|${forward}`, task: { a, b } }
    : { key: `${first}|${second}|${backward}`, task: { a: b, b: a } };
}

/** The most frequent movements first; opposite directions count as one. */
function commonMovements(found: Iterable<Nudge>, previous: readonly Nudge[]): Nudge[] {
  const counted = new Map<string, { movement: Nudge; count: number }>();
  const add = (movement: Nudge, count: number) => {
    const sign = Math.sign(movement.find(n => Math.abs(n) > 1e-3) ?? 1);
    const rounded = movement.map(n => Math.round(n * sign * 100) / 100 || 0) as [number, number, number];
    const key = rounded.join(), entry = counted.get(key) ?? { movement: rounded, count: 0 };
    entry.count += count; counted.set(key, entry);
  };
  for (const movement of previous) add(movement, 1);
  for (const movement of found) add(movement, 1);
  return [...counted].sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1))
    .slice(0, MAX_MOVEMENTS).map(([, { movement }]) => movement);
}

/** Verdicts per relative pose. They depend only on the two parts, so they
 * outlive edits and canceled checks. */
export class PoseVerdicts {
  private known = new Map<string, PoseVerdict>();
  /** Movements that freed parts of this project before. */
  movements: Nudge[] = [];

  /** Every pose is first judged on its own. Whole groups are usually displaced
   * together, so open pairs then try the movements that freed other pairs. This
   * keeps the result independent of the order in which pairs are examined. */
  async examine(
    pairs: { a: PlacedPart; b: PlacedPart }[], run: PoseRunner, signal: AbortSignal, progress?: (percent: number) => void,
  ): Promise<(a: PlacedPart, b: PlacedPart) => CollisionResult> {
    if (this.known.size > MAX_KNOWN) this.known.clear();
    const poses = new Map<string, PoseTask>();
    let slice = performance.now();
    for (const { a, b } of pairs) {
      const { key, task } = canonicalPose(a, b);
      if (!poses.has(key)) poses.set(key, task);
      if (performance.now() - slice > 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        slice = performance.now(); signal.throwIfAborted();
      }
    }
    const open = [...poses].filter(([key]) => !this.known.has(key));
    let done = 0;
    await run(open.map(([, task]) => task), signal, (i, verdict) => {
      this.known.set(open[i][0], verdict);
      progress?.(97 * ++done / open.length);
    });
    signal.throwIfAborted();
    const verdicts = [...poses.keys()].map(key => this.known.get(key)!);
    const movements = commonMovements(verdicts.flatMap(({ movement }) => movement ? [movement] : []), this.movements);
    const retry = movements.length ? [...poses].filter(([key]) => {
      const { result, firm } = this.known.get(key)!;
      return result !== "clear" && !firm;
    }) : [];
    await run(retry.map(([, task]) => ({ ...task, movements })), signal, (i, { result }) => {
      if (result === "clear") this.known.set(retry[i][0], { result });
    });
    signal.throwIfAborted();
    this.movements = movements;
    return (a, b) => this.known.get(canonicalPose(a, b).key)!.result;
  }
}
