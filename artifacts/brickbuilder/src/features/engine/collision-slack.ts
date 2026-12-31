import { Vector3 } from "three";
import type { Affine } from "../formats/types";
import type { CollisionResult } from "./imported-collision";

/** Building slack in LDU (0.6 mm).
 *
 * Models are drawn by eye wherever parts do not click together: groups sit a
 * fraction off the grid, roofs lean against walls, plates touch at odd angles.
 * Real bricks give way by that much, so overlap that disappears when either
 * part is moved no further than this is contact rather than a collision.
 */
export const BUILDING_SLACK = 1.5;
const SINGLE = [1.05, 0.35, BUILDING_SLACK, 0.7];
// Both components together stay within the slack.
const DOUBLE = [[1.05, 0.35], [0.35, 1.05], [1.05, 1.05]];

export type Nudge = readonly [number, number, number];
const move = (matrix: Affine, [x, y, z]: Nudge): Affine => {
  const moved = [...matrix] as Affine;
  moved[3] += x; moved[7] += y; moved[11] += z;
  return moved;
};

/** Directions in which the two parts' own faces separate. */
function frames(a: Affine, b: Affine): Vector3[][] {
  const axes = (matrix: Affine) => [0, 1, 2]
    .map(i => new Vector3(matrix[i], matrix[4 + i], matrix[8 + i]).normalize());
  const first = axes(a), second = axes(b);
  const same = second.every(axis => first.some(other => Math.abs(axis.dot(other)) > 0.99999));
  return same ? [first] : [first, second];
}

function* candidates(a: Affine, b: Affine, snaps: readonly Nudge[]): Iterable<Nudge> {
  yield* snaps;
  const sets = frames(a, b);
  for (const size of SINGLE) for (const axes of sets) for (const axis of axes) for (const sign of [1, -1]) {
    yield axis.clone().multiplyScalar(sign * size).toArray();
  }
  for (const [p, q] of DOUBLE) for (const axes of sets) for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    for (const s of [p, -p]) for (const t of [q, -q]) {
      yield axes[i].clone().multiplyScalar(s).addScaledVector(axes[j], t).toArray();
    }
  }
}

type MovedQuery = (movedB: Affine) => CollisionResult;

/** The first movement of part B within the building slack that frees both. */
export function freeingMovement(a: Affine, b: Affine, query: MovedQuery, snaps: readonly Nudge[] = []): Nudge | undefined {
  for (const nudge of candidates(a, b, snaps)) if (query(move(b, nudge)) === "clear") return nudge;
  return undefined;
}

/** Whether one of the given movements, in either direction, frees both parts. */
export function freedByAny(b: Affine, query: MovedQuery, movements: readonly Nudge[]): boolean {
  return movements.some(([x, y, z]) => query(move(b, [x, y, z])) === "clear" || query(move(b, [-x, -y, -z])) === "clear");
}

/** Decide whether moving one part within the building slack frees both.
 * Whole groups are usually displaced together, so the movement that freed the
 * previous pairs is tried first.
 */
export function createSlackTest() {
  let recent: Nudge[] = [];
  return (a: Affine, b: Affine, query: MovedQuery, snaps: readonly Nudge[] = []): boolean => {
    for (const nudge of recent) if (query(move(b, nudge)) === "clear") return true;
    const nudge = freeingMovement(a, b, query, snaps);
    if (nudge) recent = [nudge, ...recent].slice(0, 6);
    return Boolean(nudge);
  };
}
