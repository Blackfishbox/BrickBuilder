import { Matrix4, Vector3 } from "three";
import { activeConnections } from "../connections/engine";
import { affine, matrix4 } from "../connections/description";
import { localConnections } from "../connections/local-connections";
import type { Connector } from "../connections/types";
import { geometryReferenceFor } from "../formats/geometry-fallback";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import { candidates, normalizeReference } from "@workspace/ldraw-source";
import { poseExaminer } from "./collision-poses";
import { worldMatrix } from "./ldraw-geometry";
import { localPartBounds } from "./stacking";

/** Farthest distance in LDU between the origins of both libraries. */
const REACH = 26;
const CELL = 30, MAX_JUDGED = 8, MAX_CANDIDATES = 80;

const isStud = (c: Connector) => c.family === "cylinder" && c.sections[0]?.radius === 6;
const position = (c: Connector) => new Vector3(c.frame[3], c.frame[7], c.frame[11]);
const axis = (c: Connector) => new Vector3(c.frame[1], c.frame[5], c.frame[9]);
const quarterTurn = (turns: number) => {
  // Exact integers keep converted geometry free of rounding noise.
  const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turns];
  return new Matrix4().set(cos, 0, sin, 0, 0, 1, 0, 0, -sin, 0, cos, 0, 0, 0, 0, 1);
};

interface Placed { owner: string; connector: Connector; position: Vector3; axis: Vector3 }
interface Candidate { frame: Matrix4; turns: number; shift: number; matches: Set<string>; occurrences: Set<string> }

/** Library geometry that may follow another origin than Studio's own part. */
function convertible(model: ImportedModel, reference: string): boolean {
  try {
    const path = candidates(geometryReferenceFor(model, reference)).find(path => Object.hasOwn(model.resources, path));
    const file = path && model.resources[path];
    return Boolean(file) && (file as { license?: string }).license !== "Project-source";
  } catch { return false; }
}

/**
 * Studio places parts by its own part library. A same-numbered LDraw part may
 * be drawn around another origin or turned by a quarter turn, which would show
 * it inside its neighbors. The model itself tells such parts: not one of their
 * occurrences is connected, yet each one intersects other parts. A frame is
 * accepted only if it connects every occurrence and leaves no collision;
 * otherwise the library's origin is kept. Returns library-to-Studio frames in
 * LDU by normalized reference.
 */
export function inferStudioFrames(model: ImportedModel): Record<string, Affine> {
  const frames: Record<string, Affine> = {};
  if (model.format !== "io") return frames;
  const occurrences = new Map<string, ImportedInstance[]>();
  for (const instance of model.instances) {
    if (instance.part.status !== "resolved" || instance.flex) continue;
    const list = occurrences.get(instance.reference) ?? [];
    list.push(instance); occurrences.set(instance.reference, list);
  }
  const studs = new Map<string, Connector[]>();
  const grid = new Map<string, Placed[]>();
  const cell = (n: number) => Math.floor(n / CELL);
  for (const [reference, instances] of occurrences) {
    const own = localConnections(model, reference).filter(isStud);
    studs.set(reference, own);
    for (const instance of instances) {
      const matrix = matrix4(instance.matrix);
      for (const connector of own) {
        const point = position(connector).applyMatrix4(matrix);
        const key = `${cell(point.x)},${cell(point.y)},${cell(point.z)}`, list = grid.get(key) ?? [];
        list.push({ owner: instance.id, connector, position: point, axis: axis(connector).transformDirection(matrix) });
        grid.set(key, list);
      }
    }
  }
  function* around(point: Vector3) {
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      yield* grid.get(`${cell(point.x) + x},${cell(point.y) + y},${cell(point.z) + z}`) ?? [];
    }
  }
  const fits = (a: Connector, b: Connector) => a.gender !== b.gender &&
    (a.sections[0].shape === b.sections[0].shape || a.sections[0].shape === "S" || b.sections[0].shape === "S");
  const connected = (instance: ImportedInstance) => {
    const matrix = matrix4(instance.matrix);
    return studs.get(instance.reference)!.some(own => {
      const point = position(own).applyMatrix4(matrix), direction = axis(own).transformDirection(matrix);
      for (const other of around(point)) if (other.owner !== instance.id && fits(own, other.connector) &&
        other.position.distanceTo(point) < 0.5 && Math.abs(other.axis.dot(direction)) > 0.999) return true;
      return false;
    });
  };
  const suspects = new Map([...occurrences].filter(([reference, instances]) => studs.get(reference)!.length &&
    convertible(model, reference) && !instances.some(connected) &&
    !instances.some(({ id }) => activeConnections(model, id).length)));
  if (!suspects.size) return frames;

  const examine = poseExaminer(model), instancesById = new Map(model.instances.map(i => [i.id, i]));
  const moved = (instance: ImportedInstance, frame?: Matrix4): Affine =>
    frame ? affine(matrix4(instance.matrix).multiply(frame)) : instance.matrix;
  const boxOf = (reference: string, matrix: Affine) =>
    localPartBounds(model, reference).clone().applyMatrix4(worldMatrix(matrix));
  const boxes = new Map([...occurrences.values()].flat().flatMap(instance => {
    try { return [[instance.id, boxOf(instance.reference, instance.matrix)] as const]; } catch { return []; }
  }));
  const accepted = new Map<string, Matrix4>();
  /** Neighbors an occurrence collides with if its part followed the frame. */
  const collisions = (instance: ImportedInstance, frame?: Matrix4, limit = Infinity): number => {
    const { reference } = instance, matrix = moved(instance, frame), box = boxOf(reference, matrix).expandByScalar(-0.01);
    let count = 0;
    for (const [id] of boxes) {
      const other = instancesById.get(id)!;
      if (id === instance.id) continue;
      const own = other.reference === reference, solved = own ? frame : accepted.get(other.reference);
      // Another part with a questionable origin is no evidence either way.
      if (!own && !solved && suspects.has(other.reference)) continue;
      const placed = moved(other, solved);
      if (!(solved ? boxOf(other.reference, placed) : boxes.get(id)!).intersectsBox(box)) continue;
      if (examine({
        a: { reference: other.reference, matrix: placed, source: "" }, b: { reference, matrix, source: "" },
      }).result === "overlap" && ++count >= limit) return count;
    }
    return count;
  };
  const strongest = [...suspects].sort(([a, x], [b, y]) => studs.get(b)!.length * y.length - studs.get(a)!.length * x.length);
  for (const [reference, instances] of strongest) {
    const found = new Map<string, Candidate>();
    for (const instance of instances) {
      const matrix = matrix4(instance.matrix), back = matrix.clone().invert();
      for (const own of studs.get(reference)!) for (let turns = 0; turns < 4; turns++) {
        const turn = quarterTurn(turns), start = position(own).applyMatrix4(turn), direction = axis(own).transformDirection(turn);
        for (const other of around(start.clone().applyMatrix4(matrix))) {
          if (other.owner === instance.id || !fits(own, other.connector)) continue;
          if (other.axis.clone().transformDirection(back).dot(direction) < 0.999) continue;
          const shift = other.position.clone().applyMatrix4(back).sub(start);
          if (shift.length() > REACH) continue;
          const rounded = shift.toArray().map(n => Math.round(n * 2) / 2 || 0) as [number, number, number];
          const key = `${turns}|${rounded}`;
          const candidate = found.get(key) ?? { frame: new Matrix4().makeTranslation(...rounded).multiply(turn),
            turns, shift: Math.hypot(...rounded), matches: new Set(), occurrences: new Set() };
          candidate.matches.add(`${instance.id}|${own.id}`); candidate.occurrences.add(instance.id);
          found.set(key, candidate);
        }
      }
    }
    const possible = [...found.values()].filter(({ turns, shift, matches, occurrences }) =>
      // One stud alone does not prove a displacement; it only confirms a turn in place.
      (turns || shift) && occurrences.size === instances.length && (!shift || matches.size >= instances.length * 2))
      .sort((a, b) => b.matches.size - a.matches.size || Number(!!a.turns) - Number(!!b.turns) || a.shift - b.shift)
      .slice(0, MAX_CANDIDATES);
    if (!possible.length) continue;
    const judged = instances.slice(0, MAX_JUDGED);
    const colliding = judged.every(instance => collisions(instance, undefined, 1)) &&
      judged.some(instance => collisions(instance, undefined, 2) > 1);
    if (!colliding) continue;
    const free = possible.filter(({ frame }) => judged.every(instance => !collisions(instance, frame, 1)));
    const [best, next] = free;
    if (!best || next && next.matches.size === best.matches.size && !!next.turns === !!best.turns &&
      Math.abs(next.shift - best.shift) < 0.01) continue;
    accepted.set(reference, best.frame);
    frames[normalizeReference(reference)] = affine(best.frame).map(n => Math.round(n * 2) / 2 || 0) as Affine;
  }
  return frames;
}
