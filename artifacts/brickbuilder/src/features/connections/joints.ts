import { Matrix4, Quaternion, Vector3 } from "three";
import type { BuilderDocument } from "../editor/model";
import type { JointKind, JointSetting } from "../editor/joint-types";
import { brickTransformMatrix } from "../editor/brick-transform";
import { worldMatrix } from "../engine/ldraw-geometry";
import { nativeBrickLinks } from "./connected-move";
import { activeConnections } from "./engine";
import { indexFor } from "./engine-spatial";
import { splitAssembly } from "./joint-assembly";
import { connectorSteps } from "./local-connections";
import { minifigJoint, MINIFIG_TOLERANCE } from "./minifig";
import { isUnitBrick, isStud } from "./unit-brick";
import { axes, intervals } from "./profiles";
import type { ImportedModel } from "../formats/types";
import type { Connector, Contact } from "./types";
import { runSteps, type Steps } from "@/lib/time-slices";

const LINE_DISTANCE = 0.01; // studs
const PARALLEL = 1 - 1e-4;
const MAX_JOINTS = 40;

export interface Joint {
  kind: JointKind;
  /** World position in studs (y up) and unit axis. */
  point: Vector3;
  axis: Vector3;
  /** The two parts the angle is measured between. */
  first: string;
  second: string;
  /** Parts on the selected part's side of the joint. */
  side: string[];
  /** Connection steps from the selected part to the joint. */
  distance: number;
}

/** A joint as offered to the user, with its saved or provisional setting. */
export interface JointView {
  key: string;
  kind: JointKind;
  point: Vector3;
  axis: Vector3;
  setting: JointSetting;
  saved: boolean;
  angle: number;
  side: string[];
  other: string[];
  partNames?: [string, string];
  /** Assembled part that has to be split into its halves before turning. */
  split?: string;
}

const engaged = (a: Connector, b: Connector) => {
  const aa = axes(a), bb = axes(b);
  const offset = aa.position.clone().sub(bb.position).dot(bb.y);
  const direction = aa.y.dot(bb.y) >= 0 ? 1 : -1;
  const locking = (shape: string) => shape === "A" || shape === "S";
  return intervals(a).some(x => intervals(b).some(y => {
    const lo = Math.min(x.lo * direction, x.hi * direction) + offset;
    const hi = Math.max(x.lo * direction, x.hi * direction) + offset;
    return Math.min(hi, y.hi) - Math.max(lo, y.lo) > 1e-4 &&
      locking(x.shape) && locking(y.shape) && Math.abs(x.radius - y.radius) < 1e-4;
  }));
};

/**
 * How a single contact can turn; null means it holds rigidly. Only real joints
 * count: studs, bars in holes and similar press fits can spin, but they are not
 * hinges or joints.
 */
export function contactKind(a: Connector, b: Connector): JointKind | null {
  if (a.family === "clip" || b.family === "clip") return "clip";
  if (a.family === "fingers") return "hinge";
  if (a.family === "generic") {
    if (a.group.startsWith("hg")) return "hinge";
    return a.bounding.startsWith("sph") && a.placement === "free" && b.placement === "free" ? "ball" : null;
  }
  // Axle in axle hole or square in square cannot turn.
  if (engaged(a, b)) return null;
  const male = a.gender === "M" ? a : b;
  if (minifigJoint(a, b)) return "pin";
  if (male.group.startsWith("hg") || male.group === "turnTablePin") return "hinge";
  const has = (radius: number) => male.sections.some(section => section.radius === radius);
  const clicks = male.sections.some(section => section.shape === "_L");
  // Technic pins and axles are longer than a stud of the same radius.
  if (male.length > 4 && has(6)) {
    return male.sections.some(section => section.shape === "A") ? "axle" : "pin";
  }
  // The short click pin of swivel hinges.
  if (clicks && male.length <= 5 && male.sections[0]?.radius === 4) return "hinge";
  // Minifigure shoulder and wrist.
  if (clicks && male.sections[0]?.radius === 5 || male.sections[0]?.radius === 2.5) return "pin";
  return null;
}

/** `contactKind`, plus the single stud between two stacked 1×1 bricks. */
function partContactKind(model: ImportedModel, source: Connector, target: Connector, first: string, second: string) {
  return contactKind(source, target) ??
    (isStud(source, target) && isUnitBrick(model, first) && isUnitBrick(model, second) ? "stud" : null);
}

interface Line { kind: JointKind; point: Vector3; axis: Vector3; independent?: boolean; slack?: number }

function onLine(a: Line, b: Line): boolean {
  if (a.kind === "ball" || b.kind === "ball") {
    return a.kind === b.kind && a.point.distanceTo(b.point) < LINE_DISTANCE;
  }
  if (Math.abs(a.axis.dot(b.axis)) < PARALLEL) return false;
  const delta = b.point.clone().sub(a.point);
  return delta.addScaledVector(a.axis, -delta.dot(a.axis)).length() < Math.max(a.slack ?? LINE_DISTANCE, b.slack ?? LINE_DISTANCE);
}

/** Canonical sign, so the same joint turns the same way from either side. */
function oriented(axis: Vector3): Vector3 {
  const main = axis.toArray().reduce((best, value) => Math.abs(value) > Math.abs(best) + 1e-6 ? value : best, 0);
  if (main < 0) axis.negate();
  return axis.set(axis.x || 0, axis.y || 0, axis.z || 0);
}

export function partMatrix(document: Pick<BuilderDocument, "bricks" | "imported">, id: string): Matrix4 | null {
  const instance = document.imported?.instances.find(value => value.id === id);
  if (instance) return worldMatrix(instance.matrix);
  const brick = document.bricks.find(value => value.id === id);
  return brick ? brickTransformMatrix(brick) : null;
}

interface Graph {
  neighbours: Map<string, Set<string>>;
  /** Pairs that only touch along one turnable line. Every other pair is rigid. */
  turning: Map<string, Line>;
  distance: Map<string, number>;
}

const pairKey = (a: string, b: string) => a < b ? `${a}\n${b}` : `${b}\n${a}`;

function* connectionGraph(document: Pick<BuilderDocument, "bricks" | "imported">, root: string): Steps<Graph> {
  const model = document.imported;
  const native = nativeBrickLinks(model, document.bricks);
  const entries = model ? indexFor(model).entries : undefined;
  const contacts = new Map<string, Contact[]>();
  const neighbours = new Map<string, Set<string>>();
  const distance = new Map([[root, 0]]);
  const link = (a: string, b: string) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      const set = neighbours.get(from) ?? new Set<string>();
      set.add(to);
      neighbours.set(from, set);
    }
  };
  const queue = [root];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    yield;
    const id = queue[cursor];
    for (const other of native.get(id) ?? []) link(id, other);
    if (model && entries?.has(id)) {
      for (const contact of activeConnections(model, id)) {
        link(id, contact.targetId);
        const key = pairKey(id, contact.targetId);
        const list = contacts.get(key) ?? [];
        list.push(contact);
        contacts.set(key, list);
      }
    }
    for (const other of neighbours.get(id) ?? []) {
      if (distance.has(other)) continue;
      distance.set(other, distance.get(id)! + 1);
      queue.push(other);
    }
  }
  const turning = new Map<string, Line>();
  for (const [key, list] of contacts) {
    const [a, b] = key.split("\n");
    if (native.get(a)?.has(b)) continue;
    let line: Line | null = null;
    for (const contact of list) {
      const source = entries!.get(contact.movingId)?.connectors.find(c => c.id === contact.movingConnectorId);
      const target = entries!.get(contact.targetId)?.connectors.find(c => c.id === contact.targetConnectorId);
      const kind = source && target
        ? partContactKind(model!, source, target, contact.movingId, contact.targetId) : null;
      if (!kind) { line = null; break; }
      const y = axes(target!).y;
      const next: Line = {
        kind, point: new Vector3(...contact.position),
        axis: oriented(new Vector3(y.x, -y.y, y.z).normalize()),
      };
      const limb = minifigJoint(source!, target!);
      if (limb) next.slack = MINIFIG_TOLERANCE / 20;
      // Both hips share one axis, as do stacked studs, but each turns on its own.
      if (limb === "hip" || kind === "stud") next.independent = true;
      if (!line) line = next;
      else if (!onLine(line, next)) { line = null; break; }
      // A clip or hinge contact names the joint better than an incidental bore.
      else if (next.kind === "hinge" || next.kind === "clip") (line as Line).kind = next.kind;
    }
    if (line) turning.set(key, line);
  }
  return { neighbours, turning, distance };
}

function reach(graph: Graph, start: string, cut: ReadonlySet<string>): Set<string> {
  const result = new Set([start]);
  for (const id of result) {
    for (const other of graph.neighbours.get(id) ?? []) {
      if (!cut.has(pairKey(id, other))) result.add(other);
    }
  }
  return result;
}

/** Turnable axes that split the assembly around the selected part into two sides. */
export function detectJoints(document: Pick<BuilderDocument, "bricks" | "imported">, selectedId: string) {
  return runSteps(jointSteps(document, selectedId));
}

function* jointSteps(
  document: Pick<BuilderDocument, "bricks" | "imported">, selectedId: string,
): Steps<{ joints: Joint[]; component: string[] }> {
  const graph = yield* connectionGraph(document, selectedId);
  const component = [...graph.distance.keys()];
  type Group = Line & { pairs: Set<string> };
  const lines: Group[] = [];
  const buckets = new Map<string, Group[]>();
  for (const [key, line] of graph.turning) {
    // Point of the line closest to the origin: equal for every contact on it.
    const anchor = line.kind === "ball" ? line.point
      : line.point.clone().addScaledVector(line.axis, -line.point.dot(line.axis));
    const cell = anchor.toArray().map(value => Math.round(value * 4));
    let found: Group | undefined;
    for (let x = -1; x <= 1 && !found; x++) for (let y = -1; y <= 1 && !found; y++) {
      for (let z = -1; z <= 1 && !found; z++) {
        found = buckets.get(`${cell[0] + x},${cell[1] + y},${cell[2] + z}`)
          ?.find(candidate => !candidate.independent && !line.independent && onLine(candidate, line));
      }
    }
    if (!found) {
      found = { ...line, pairs: new Set() };
      lines.push(found);
      const list = buckets.get(cell.join(",")) ?? [];
      list.push(found);
      buckets.set(cell.join(","), list);
    } else if (line.kind === "hinge" || line.kind === "clip") found.kind = line.kind;
    found.pairs.add(key);
  }

  const joints: Joint[] = [];
  for (const line of lines) {
    yield;
    const side = reach(graph, selectedId, line.pairs);
    const pairs = [...line.pairs].map(key => key.split("\n"));
    const crossing = pairs.filter(([a, b]) => side.has(a) !== side.has(b));
    if (!crossing.length) continue;
    // A lone part that joins two bodies (a pin) is not one of the bodies.
    const bodies = new Map<string, number>(), members: string[][] = [];
    for (const id of pairs.flat()) {
      if (bodies.has(id)) continue;
      const body = [...reach(graph, id, line.pairs)];
      for (const member of body) bodies.set(member, members.length);
      members.push(body);
    }
    const connects = (id: string) => new Set(pairs.filter(pair => pair.includes(id))
      .map(([a, b]) => bodies.get(a === id ? b : a))).size;
    const near = crossing.map(([a, b]) => side.has(a) ? a : b).sort();
    const far = pairs.flat().filter(id => !side.has(id)).sort();
    const opposite = far.find(id => members[bodies.get(id)!].length > 1 || connects(id) < 2) ?? far[0];
    const [first, second] = [near[0], opposite].sort();
    const base = {
      kind: line.kind, point: line.point, first, second, side: [...side],
      distance: Math.min(...near.map(id => graph.distance.get(id)!)),
    };
    if (line.kind !== "ball") {
      joints.push({ ...base, axis: line.axis });
      continue;
    }
    // A ball turns freely: offer the three axes of the reference part.
    const frame = partMatrix(document, second)!;
    for (let column = 0; column < 3; column++) {
      joints.push({ ...base, axis: oriented(new Vector3().setFromMatrixColumn(frame, column).normalize()) });
    }
  }
  joints.sort((a, b) => a.distance - b.distance || a.side.length - b.side.length ||
    a.first.localeCompare(b.first) || a.second.localeCompare(b.second));
  return { joints: joints.slice(0, MAX_JOINTS), component };
}

export function jointLine(setting: JointSetting, second: Matrix4): { point: Vector3; axis: Vector3 } {
  return {
    point: new Vector3(...setting.point).applyMatrix4(second),
    axis: new Vector3(...setting.axis).transformDirection(second),
  };
}

/** Degrees turned from the saved zero pose; null if the parts moved in another way. */
export function jointAngle(setting: JointSetting, first: Matrix4, second: Matrix4): number | null {
  const inverse = second.clone().invert();
  const relative = inverse.clone().multiply(first);
  const turned = second.clone().multiply(relative)
    .multiply(new Matrix4().fromArray(setting.zero).invert()).multiply(inverse);
  const { point, axis } = jointLine(setting, second);
  if (point.clone().applyMatrix4(turned).distanceTo(point) > 0.02) return null;
  const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
  turned.decompose(position, rotation, scale);
  if (scale.distanceTo(new Vector3(1, 1, 1)) > 0.01) return null;
  const vector = new Vector3(rotation.x, rotation.y, rotation.z);
  const along = vector.dot(axis);
  if (vector.addScaledVector(axis, -along).length() > 0.01) return null;
  const degrees = 2 * Math.atan2(along, rotation.w) * 180 / Math.PI;
  const wrapped = ((degrees + 180) % 360 + 360) % 360 - 180;
  const rounded = Math.round(wrapped * 10) / 10;
  return rounded === -180 ? 180 : rounded || 0;
}

// Round local pivot coordinates to absorb small transform noise without merging distinct pivots.
const viewKey = (setting: JointSetting) =>
  `${setting.first}|${setting.second}|${setting.point.map(value => Math.round(value * 10) || 0)}|` +
  `${setting.axis.map(value => Math.round(value * 100) || 0)}`;

/** Joints at the selected part, merged with what was saved for them. */
function* placedJointViews(
  document: Pick<BuilderDocument, "bricks" | "imported" | "joints">, selectedId: string,
): Steps<JointView[]> {
  if (document.imported) yield* connectorSteps(document.imported);
  const saved = (document.joints ?? []).filter(setting => setting.kind !== "stud" || !!document.imported &&
    isUnitBrick(document.imported, setting.first) && isUnitBrick(document.imported, setting.second));
  // Cheap check first: most selected parts do not sit at any joint.
  const touching = turnableNeighbours(document, selectedId);
  const atSelected = (setting: JointSetting) => [setting.first, setting.second]
    .some(id => id === selectedId || touching.has(id));
  if (!touching.size && !saved.some(atSelected)) return [];
  const { joints: all, component } = yield* jointSteps(document, selectedId);
  const joints = all.filter(joint => joint.distance === 0);
  const used = new Set<JointSetting>();
  const complement = (side: ReadonlySet<string>) => component.filter(id => !side.has(id));
  const matrices = new Map<string, Matrix4 | null>();
  const matrix = (id: string) => {
    if (!matrices.has(id)) matrices.set(id, partMatrix(document, id));
    return matrices.get(id)!;
  };
  const views: JointView[] = joints.map(joint => {
    const side = new Set(joint.side);
    let angle = 0;
    const match = saved.find(setting => {
      if (used.has(setting) || setting.kind !== joint.kind ||
        side.has(setting.first) === side.has(setting.second)) return false;
      const first = matrix(setting.first), second = matrix(setting.second);
      if (!first || !second) return false;
      const line = jointLine(setting, second);
      if (!onLine({ kind: joint.kind, ...line }, joint) ||
        Math.abs(line.axis.dot(joint.axis)) < PARALLEL) return false;
      const measured = jointAngle(setting, first, second);
      if (measured === null) return false;
      angle = measured;
      return true;
    });
    let setting = match;
    if (match) used.add(match);
    else {
      const inverse = matrix(joint.second)!.clone().invert();
      setting = {
        kind: joint.kind, first: joint.first, second: joint.second,
        point: joint.point.clone().applyMatrix4(inverse).toArray(),
        axis: joint.axis.clone().transformDirection(inverse).toArray(),
        zero: inverse.clone().multiply(matrix(joint.first)!).toArray(),
        side: side.has(joint.first) ? joint.side : complement(side),
      };
    }
    const axis = match ? jointLine(match, matrix(match.second)!).axis : joint.axis;
    return {
      key: viewKey(setting!), kind: joint.kind, point: joint.point, axis,
      setting: setting!, saved: !!match, angle, side: joint.side, other: complement(side),
    };
  });
  // Turned into a pose with extra contacts (a closed lid), a joint is no longer
  // detectable. The saved setting keeps it available for turning back.
  const connected = new Set(component);
  for (const setting of saved) {
    if (used.has(setting) || !atSelected(setting)) continue;
    const first = matrix(setting.first), second = matrix(setting.second);
    if (!first || !second || !(connected.has(setting.first) || connected.has(setting.second))) continue;
    const angle = jointAngle(setting, first, second);
    if (angle === null) continue;
    const moving = new Set(setting.side.filter(id => matrix(id)));
    const rest = component.filter(id => !moving.has(id));
    const side = moving.has(selectedId) ? [...moving] : rest;
    const other = moving.has(selectedId) ? rest : [...moving];
    if (!side.includes(selectedId) || !other.length) continue;
    const { point, axis } = jointLine(setting, second);
    views.push({ key: viewKey(setting), kind: setting.kind, point, axis, setting, saved: true, angle, side, other });
  }
  // Resolve against this model, including the temporary halves before the first turn.
  if (views.length && document.imported) {
    const entries = indexFor(document.imported).entries;
    for (const view of views) {
      const first = entries.get(view.setting.first)?.instance.part.name?.trim();
      const second = entries.get(view.setting.second)?.instance.part.name?.trim();
      if (first && second) view.partNames = [first, second];
    }
  }
  return views;
}

function turnableNeighbours(document: Pick<BuilderDocument, "imported">, id: string): Set<string> {
  const model = document.imported;
  const result = new Set<string>();
  if (!model) return result;
  const entries = indexFor(model).entries;
  for (const contact of activeConnections(model, id)) {
    const source = entries.get(contact.movingId)?.connectors.find(c => c.id === contact.movingConnectorId);
    const target = entries.get(contact.targetId)?.connectors.find(c => c.id === contact.targetConnectorId);
    if (source && target && partContactKind(model, source, target, id, contact.targetId)) result.add(contact.targetId);
  }
  return result;
}

/**
 * Joints to offer for the selected part. A hinge delivered as one assembled part
 * (e.g. 73983) is judged by its halves, which become separate parts once turned.
 */
export function* jointViewSteps(
  document: Pick<BuilderDocument, "bricks" | "imported" | "joints">, selectedId: string,
): Steps<JointView[]> {
  const placed = yield* placedJointViews(document, selectedId);
  const split = splitAssembly(document, selectedId);
  if (!split) return placed;
  const halves = new Set(split.ids);
  const internal = new Map<string, JointView>();
  for (const id of split.ids) {
    for (const view of yield* placedJointViews(split.document, id)) {
      if (halves.has(view.setting.first) && halves.has(view.setting.second)) {
        internal.set(view.key, { ...view, split: selectedId });
      }
    }
  }
  return [...new Map([...placed, ...internal.values()].map(view => [view.key, view])).values()];
}

/** The same search without a pause. */
export function jointViews(document: Pick<BuilderDocument, "bricks" | "imported" | "joints">, selectedId: string) {
  return runSteps(jointViewSteps(document, selectedId));
}
