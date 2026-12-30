import { Box3, Matrix4, Vector3 } from "three";
import { brickConstructionBounds } from "../engine/construction-floor";
import { importedWarningQuery } from "../engine/imported-collision";
import { stackingBounds } from "../engine/stacking";
import { compilePart, getCompiledPart } from "../engine/ldraw-geometry";
import { brickLDrawMatrix, brickTransformMatrix } from "../editor/brick-transform";
import { BRICK_DEFINITIONS, BRICK_HEIGHT, type BuilderDocument } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { activeConnections } from "../connections/engine";
import { contact } from "../connections/engine-contacts";
import { indexFor } from "../connections/engine-spatial";
import { nativeBrickLinks } from "../connections/connected-move";
import { describeConnections, transformConnector } from "../connections/description";
import type { Connector } from "../connections/types";
import { planAssembly, type PlannerPart, type StepKind } from "./disassembly-planner";
import { jointFor, probableJoint, type Joint } from "./joint-kinematics";
import { SweepGeometry, type SweepPart } from "./sweep-geometry";
import type { InstructionStep } from "./types";

const LDU_PER_STUD = 20;
const TOUCH = 1.2;

export interface AutoInstructionProgress {
  phase: "analysis" | "connections" | "steps" | "access";
  completed: number;
  total: number;
  /** Insertion checks finished so far, out of those known to be needed. */
  path?: { completed: number; total: number };
}

export interface AutoInstructionResult {
  steps: InstructionStep[];
  /** How each step is carried out, parallel to `steps`. */
  stepKinds?: StepKind[];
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

/** A native brick as a plain box in its own frame. Its studs and sockets are
 * covered by the connection between two stacked bricks. */
function boxMesh(width: number, height: number, depth: number): Float32Array {
  const corner = (i: number) => [(i & 1 ? 0.5 : -0.5) * width, i & 2 ? height : 0, (i & 4 ? 0.5 : -0.5) * depth];
  return Float32Array.from([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ].flatMap(corner));
}

function importedMesh(model: ImportedModel, reference: string): readonly ArrayLike<number>[] | undefined {
  try {
    const surfaces = getCompiledPart(model, reference) ?? compilePart(model, reference, "16");
    return surfaces.length ? surfaces.map(surface => surface.positions) : undefined;
  } catch {
    return; // Missing or invalid geometry: only connectors can vouch for this part.
  }
}

const scaled = (box: Box3 | undefined) => box && !box.isEmpty() && [...box.min, ...box.max].every(Number.isFinite)
  ? new Box3(box.min.clone().multiplyScalar(LDU_PER_STUD), box.max.clone().multiplyScalar(LDU_PER_STUD)) : undefined;

/** Pairs of parts whose bounds touch or overlap. */
function touchingPairs(parts: readonly PlannerPart[]): [number, number][] {
  const cell = 80, cells = new Map<string, number[]>(), wide: number[] = [], result: [number, number][] = [];
  parts.forEach(({ box }, i) => {
    if (!box) return;
    const near = new Set(wide), grown = box.clone().expandByScalar(TOUCH);
    const low = grown.min.clone().divideScalar(cell).floor(), high = grown.max.clone().divideScalar(cell).floor();
    const large = (high.x - low.x + 1) * (high.y - low.y + 1) * (high.z - low.z + 1) > 512;
    if (large) { for (let j = 0; j < i; j++) near.add(j); wide.push(i); }
    else for (let x = low.x; x <= high.x; x++) for (let y = low.y; y <= high.y; y++) for (let z = low.z; z <= high.z; z++) {
      const key = `${x}:${y}:${z}`, bucket = cells.get(key);
      if (!bucket) { cells.set(key, [i]); continue; }
      for (const other of bucket) near.add(other);
      bucket.push(i);
    }
    for (const j of near) if (parts[j].box && grown.intersectsBox(parts[j].box!)) result.push([j, i]);
  });
  return result;
}

/** Without connector data a part can still rest on, or lean against, others.
 * Such contacts only join groups that would otherwise have no hold at all. */
function restingContacts(parts: readonly PlannerPart[], joints: readonly Joint[], touching: readonly [number, number][], ground: number) {
  const parent = parts.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (const { a, b } of joints) parent[find(a)] = find(b);
  const grounded = new Set(parts.flatMap(({ box }, i) => box && box.min.y <= ground + 0.5 ? [find(i)] : []));
  return touching.filter(([a, b]) => find(a) !== find(b) && !(grounded.has(find(a)) && grounded.has(find(b))));
}

/** Plan a physically buildable sequence by taking the model apart virtually. */
export async function generateAutomaticInstructionSteps(
  document: BuilderDocument,
  signal?: AbortSignal,
  onProgress?: (progress: AutoInstructionProgress) => void,
  pause = () => new Promise<void>(resolve => setTimeout(resolve, 0)),
): Promise<AutoInstructionResult> {
  // One shared time budget keeps the interface responsive in every phase.
  let deadline = performance.now() + 12;
  const yieldToUI = async () => {
    checkAbort(signal);
    if (performance.now() < deadline) return;
    await pause();
    checkAbort(signal);
    deadline = performance.now() + 12;
  };
  const { bricks, imported } = document, instances = imported?.instances ?? [];
  const ids = [...bricks.map(part => part.id), ...instances.map(part => part.id)], total = ids.length;
  if (!total) return { steps: [], unconnectedPartIds: [], missingGeometryPartIds: [], fallbackPartIds: [] };
  const indexOf = new Map(ids.map((id, i) => [id, i]));
  onProgress?.({ phase: "analysis", completed: 0, total });
  checkAbort(signal);

  const parts: PlannerPart[] = [], shapes: SweepPart[] = [];
  const missing = new Set<number>();
  const add = (part: PlannerPart, shape: Omit<SweepPart, "box">) => { parts.push(part); shapes.push({ ...shape, box: part.box }); };
  const advance = async () => {
    if (parts.length % 32 && parts.length !== total) return;
    onProgress?.({ phase: "analysis", completed: parts.length, total });
    await yieldToUI();
  };
  for (const brick of bricks) {
    const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type];
    const m = brickTransformMatrix(brick).premultiply(new Matrix4().makeScale(LDU_PER_STUD, LDU_PER_STUD, LDU_PER_STUD)).elements;
    const mesh = [boxMesh(studsX, BRICK_HEIGHT, studsZ)];
    add({ box: scaled(brickConstructionBounds(brick)) }, {
      shape: `native:${brick.type}`, basis: [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]],
      origin: new Vector3(m[12], m[13], m[14]), mesh: () => mesh,
    });
    await advance();
  }
  const bounds = imported && stackingBounds(imported);
  for (const instance of instances) {
    const m = instance.matrix, resolved = instance.part.status === "resolved" && bounds!.has(instance.id);
    if (!resolved) missing.add(parts.length);
    add({
      box: scaled(bounds!.get(instance.id)) ?? new Box3().setFromPoints([new Vector3(m[3], -m[7], m[11])]),
      scope: instance.sourceOccurrence?.slice(0, -1).join("/"),
    }, {
      shape: instance.reference, basis: [m[0], m[1], m[2], -m[4], -m[5], -m[6], m[8], m[9], m[10]],
      origin: new Vector3(m[3], -m[7], m[11]),
      mesh: () => resolved ? importedMesh(imported!, instance.reference) : undefined,
    });
    await advance();
  }
  let ground = Infinity;
  parts.forEach(({ box }, i) => { if (box && !missing.has(i)) ground = Math.min(ground, box.min.y); });

  onProgress?.({ phase: "connections", completed: 0, total });
  await yieldToUI();
  const joints: Joint[] = [];
  const upright = bricks.filter(brick => Math.abs(brick.tiltX ?? 0) < 0.001 && Math.abs(brick.tiltZ ?? 0) < 0.001 &&
    Math.abs(brick.rotation / 90 - Math.round(brick.rotation / 90)) < 0.001);
  const nativeConnectors = new Map<number, Connector[]>();
  // Looking up the index verifies every transform; once per run is enough.
  const entries = imported && indexFor(imported).entries;
  const connectorsOf = (part: number): readonly Connector[] => {
    if (part >= bricks.length) return entries!.get(ids[part])?.connectors ?? [];
    let result = nativeConnectors.get(part);
    if (!result) {
      const brick = bricks[part];
      result = describeConnections(`${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`, imported).connectors
        .map(connector => transformConnector(connector, brickLDrawMatrix(brick)))
        .filter((connector): connector is Connector => !!connector);
      nativeConnectors.set(part, result);
    }
    return result;
  };
  const stacked = (a: number, b: number): Joint => {
    const [lower, upper] = parts[a].box!.min.y < parts[b].box!.min.y ? [a, b] : [b, a];
    return { a: upper, b: lower, kind: "shaft", axis: new Vector3(0, 1, 0), plus: true, minus: false, directions: [new Vector3(0, 1, 0)] };
  };
  for (const [id, adjacent] of nativeBrickLinks(imported, upright)) for (const otherId of adjacent) {
    const a = indexOf.get(id)!, b = indexOf.get(otherId)!;
    if (a > b) continue;
    const found = b < bricks.length ? [] : connectorsOf(a).flatMap(first => connectorsOf(b).flatMap(second =>
      contact(first, second, id, otherId, "verified") ? [jointFor(a, b, first, second)] : []));
    joints.push(...(found.length ? found : [stacked(a, b)]));
  }
  onProgress?.({ phase: "connections", completed: bricks.length, total });
  const joined = new Set<string>();
  for (const [index, instance] of instances.entries()) {
    const a = bricks.length + index;
    for (const found of activeConnections(imported!, instance.id)) {
      const b = indexOf.get(found.targetId);
      if (b === undefined || b === a) continue;
      // Both sides usually report the same engagement.
      const key = [[a, found.movingConnectorId], [b, found.targetConnectorId]]
        .sort((x, y) => Number(x[0]) - Number(y[0])).map(side => side.join(":")).join("|");
      if (joined.has(key)) continue;
      joined.add(key);
      const first = connectorsOf(a).find(connector => connector.id === found.movingConnectorId);
      const second = connectorsOf(b).find(connector => connector.id === found.targetConnectorId);
      if (first && second) joints.push(jointFor(a, b, first, second));
    }
    if (index % 4 === 3 || index === instances.length - 1) {
      onProgress?.({ phase: "connections", completed: bricks.length + index + 1, total });
      await yieldToUI();
    }
  }
  if (!instances.length) onProgress?.({ phase: "connections", completed: total, total });
  const connected = new Set(joints.flatMap(joint => [joint.a, joint.b]));

  const touching = touchingPairs(parts), verified = new Map<string, Joint[]>();
  for (const joint of joints) {
    const key = `${Math.min(joint.a, joint.b)}:${Math.max(joint.a, joint.b)}`;
    verified.set(key, [...(verified.get(key) ?? []), joint]);
  }
  for (const [a, b] of touching) {
    await yieldToUI();
    if (b < bricks.length) continue;
    const known = verified.get(`${a}:${b}`) ?? [];
    for (const first of connectorsOf(a)) for (const second of connectorsOf(b)) {
      const joint = probableJoint(a, b, first, second);
      if (!joint || known.some(other => Math.abs(other.axis.dot(joint.axis)) > 0.999)) continue;
      joints.push(joint);
    }
  }

  // Axles, pins and bars hold other parts together rather than carry them.
  for (const [index, instance] of instances.entries()) {
    const connectors = connectorsOf(bricks.length + index);
    const insert = connectors.some(connector => connector.gender === "M" && connector.family === "cylinder" &&
      connector.length >= 12 && (connector.slide || connector.sections.some(section => section.shape === "A")));
    if (insert) parts[bricks.length + index].insert = true;
  }
  const overlapping = imported && importedWarningQuery(imported);
  const geometry = new SweepGeometry(shapes, (a, b) => {
    const first = instances[a - bricks.length], second = instances[b - bricks.length];
    return !!first && !!second && overlapping!(first.reference, first.matrix, second.reference, second.matrix) === "overlap";
  });
  const plan = await planAssembly({
    parts, joints, geometry, ground: Number.isFinite(ground) ? ground : 0,
    contacts: restingContacts(parts, joints, touching, ground), pause: yieldToUI,
    onProgress: (phase, completed, checks, totalChecks) =>
      onProgress?.({ phase, completed, total, path: { completed: checks, total: Math.max(checks, totalChecks) } }),
  });
  checkAbort(signal);

  const steps = plan.steps.map((step, i): InstructionStep => ({
    id: `auto-step-${i + 1}`, title: `Step ${i + 1}`, notes: "", partIds: step.parts.map(part => ids[part]),
    ...(step.assembly ? { assemblyPartIds: step.assembly.map(part => ids[part]) } : {}),
    ...(step.mounts ? { mountPartIds: step.mounts.map(part => ids[part]) } : {}),
  }));
  const uncertain = [...new Set([...plan.uncertain, ...missing])].sort((a, b) => a - b).map(part => ids[part]);
  return {
    steps, stepKinds: plan.steps.map(step => step.kind),
    unconnectedPartIds: ids.filter((_, i) => !connected.has(i)),
    missingGeometryPartIds: [...missing].map(part => ids[part]),
    constrainedSteps: plan.steps.flatMap((step, i) => step.parts.some(part => plan.blocked.has(part)) ? [i + 1] : []),
    fallbackPartIds: uncertain,
    insertionWarningPartIds: uncertain,
  };
}
