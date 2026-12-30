import { Vector3 } from "three";
import { intervals, potentialPair } from "../connections/profiles";
import type { Connector } from "../connections/types";
import type { Exemption } from "./sweep-geometry";

/** Nominal faces within one mating profile may coincide or overlap slightly. */
const AXIAL_SLACK = 0.6;
const PARALLEL = 0.999;
const PERPENDICULAR = 0.05;
const SOLID = 4;

/** One engaged connector pair and the motions that take its parts apart. */
export interface Joint {
  a: number;
  b: number;
  kind: "shaft" | "clip" | "hinge" | "free";
  axis: Vector3;
  /** May part a leave along the positive / negative axis? */
  plus: boolean;
  minus: boolean;
  /** Motions worth trying for part a. Part b uses the opposite ones. */
  directions: Vector3[];
  exemption?: Exemption;
  /** The part whose cross axle passes through its counterpart, if any. */
  axle?: number;
}

/** Connectors are immutable; pairing large parts asks for these repeatedly. */
const poses = new WeakMap<Connector, { position: Vector3; axis: Vector3 }>();
const pose = (connector: Connector) => {
  let known = poses.get(connector);
  if (!known) poses.set(connector, known = { position: position(connector), axis: column(connector, 1) });
  return known;
};
const world = (x: number, y: number, z: number) => new Vector3(x, -y, z);
const column = ({ frame }: Connector, i: number) => world(frame[i], frame[4 + i], frame[8 + i]).normalize();
const position = ({ frame }: Connector) => world(frame[3], frame[7], frame[11]);

interface Span { low: number; high: number; radius: number; shape: string }

/** Connector profile along a world axis, including the solid behind its caps. */
function profile(connector: Connector, axis: Vector3): Span[] {
  const at = position(connector).dot(axis), sign = column(connector, 1).dot(axis) < 0 ? -1 : 1;
  const span = (lo: number, hi: number, radius: number, shape: string): Span => ({
    low: at + Math.min(sign * lo, sign * hi), high: at + Math.max(sign * lo, sign * hi), radius, shape,
  });
  const sections = intervals(connector);
  if (!sections.length) return [];
  const result = sections.map(section => span(section.lo, section.hi, section.radius, section.shape));
  const low = Math.min(...sections.map(section => section.lo)), high = Math.max(...sections.map(section => section.hi));
  const capped = (end: "A" | "B") => connector.caps === "two" || connector.caps === end ||
    connector.caps === "one" && end === (connector.gender === "M" ? "A" : "B");
  const radius = connector.gender === "M" ? Infinity : 0;
  if (capped("A")) result.push(span(high, high + SOLID, radius, "cap"));
  if (capped("B")) result.push(span(low - SOLID, low, radius, "cap"));
  return result;
}

function passes(male: Span, female: Span): boolean {
  if (male.shape === "cap" || female.shape === "cap") return false;
  if (female.shape === "A") return male.shape === "A" && male.radius <= female.radius + 0.01;
  // The corners of a square bar need more room than its sides.
  const reach = male.radius * (male.shape === "S" && female.shape === "R" ? Math.SQRT2 : 1);
  return reach <= female.radius + 0.01;
}

/** Slide the male profile all the way out and compare every section it meets.
 * Collars, stops, blind holes and stud bases follow from the profile alone. */
function slides(male: Span[], female: Span[], sign: 1 | -1): boolean {
  return male.every(m => female.every(f => {
    const overlap = sign === 1 ? f.high - Math.max(f.low, m.low) : Math.min(f.high, m.high) - f.low;
    return overlap <= AXIAL_SLACK || passes(m, f);
  }));
}

export function jointFor(a: number, b: number, first: Connector, second: Connector): Joint {
  const cross = (connector: Connector) => connector.gender === "M" && connector.length >= 12 &&
    connector.sections.some(section => section.shape === "A");
  const base = { a, b, ...(cross(first) ? { axle: a } : cross(second) ? { axle: b } : {}) };
  if (first.family === "generic" || second.family === "generic") {
    const axes = [0, 1, 2].map(i => column(second, i));
    const [kind, size] = second.bounding.split(/\s+/);
    const radius = Number(size);
    return {
      ...base, kind: "free", axis: axes[1], plus: true, minus: true,
      directions: axes.flatMap(axis => [axis, axis.clone().negate()]),
      ...(Number.isFinite(radius) && radius > 0 ? { exemption: {
        center: position(second), half: new Vector3(), radius: radius * (kind === "sph" ? 1 : Math.SQRT2) + 2,
      } } : {}),
    };
  }
  const receiver = first.gender === "F" ? first : second, insert = receiver === first ? second : first;
  const axis = column(receiver, 1);
  const hinge = first.family === "fingers" || second.family === "fingers";
  const clip = first.family === "clip" || second.family === "clip";
  const male = profile(insert, axis), female = profile(receiver, axis);
  // Moving the receiver is the same relative motion with the sign reversed.
  const insertPlus = hinge || slides(male, female, 1), insertMinus = hinge || slides(male, female, -1);
  const [plus, minus] = insert === first ? [insertPlus, insertMinus] : [insertMinus, insertPlus];
  const directions = [...(plus ? [axis] : []), ...(minus ? [axis.clone().negate()] : [])];
  if (hinge || clip) for (const i of [0, 2]) {
    const radial = column(receiver, i);
    directions.push(radial, radial.clone().negate());
  }
  const spans = [...male, ...female].filter(span => span.shape !== "cap");
  const radius = Math.max(first.radius, second.radius, ...spans.map(span => span.radius * (span.shape === "S" ? Math.SQRT2 : 1)));
  const low = Math.max(Math.min(...male.map(s => s.low)), Math.min(...female.map(s => s.low)));
  const high = Math.min(Math.max(...male.map(s => s.high)), Math.max(...female.map(s => s.high)));
  const center = position(receiver);
  if (Number.isFinite(low + high)) center.addScaledVector(axis, (low + high) / 2 - center.dot(axis));
  const half = axis.clone().multiplyScalar(Number.isFinite(low + high) ? Math.max(0, high - low) / 2 : 0);
  return {
    ...base, kind: hinge ? "hinge" : clip ? "clip" : "shaft", axis, plus, minus, directions,
    // Snapping jaws bend around their bar; a rigid hole only needs clearance.
    exemption: { center, half, radius: radius + (hinge || clip ? 4 : 1.5) },
  };
}

const NEAR_AXIS = 0.6;
const NEAR_PARALLEL = Math.cos(Math.PI / 180);
const ENGAGEMENT = 2;

/** Recognize an engagement that strict connector matching leaves out: a gear
 * turned freely on its axle, a bore shared by several parts, or a slightly
 * rounded placement. The pair must still be coaxial and overlap in depth. */
export function probableJoint(a: number, b: number, first: Connector, second: Connector): Joint | undefined {
  if (first.family !== "cylinder" || second.family !== "cylinder" || first.gender === second.gender) return;
  const { position: from, axis: own } = pose(first), { position: to, axis } = pose(second);
  if (Math.abs(own.dot(axis)) < NEAR_PARALLEL) return;
  const x = from.x - to.x, y = from.y - to.y, z = from.z - to.z, along = x * axis.x + y * axis.y + z * axis.z;
  if (Math.abs(along) > first.length + second.length || x * x + y * y + z * z - along * along > NEAR_AXIS * NEAR_AXIS) return;
  if (!potentialPair(first, second)) return;
  const solid = (connector: Connector) => profile(connector, axis).filter(span => span.shape !== "cap");
  const [males, females] = first.gender === "M" ? [solid(first), solid(second)] : [solid(second), solid(first)];
  let engaged = 0;
  for (const male of males) for (const female of females) {
    const overlap = Math.min(male.high, female.high) - Math.max(male.low, female.low);
    // A thin bar rattling in a wide hole does not hold anything.
    if (overlap > 0 && passes(male, female) && female.radius - male.radius < 1) engaged += overlap;
  }
  if (engaged < ENGAGEMENT) return;
  const joint = jointFor(a, b, first, second);
  if (joint.plus || joint.minus) return joint;
  // The profiles disagree with the actual placement; let the meshes decide.
  return { ...joint, plus: true, minus: true, directions: [joint.axis, joint.axis.clone().negate()] };
}

/** Can `part` leave its counterpart along this unit vector? */
export function jointPermits(joint: Joint, part: number, vector: Vector3): boolean {
  if (joint.kind === "free") return true;
  const dot = joint.axis.dot(vector) * (part === joint.a ? 1 : -1);
  if (dot > PARALLEL) return joint.plus;
  if (dot < -PARALLEL) return joint.minus;
  return joint.kind !== "shaft" && Math.abs(dot) < PERPENDICULAR;
}
