import { Box3, Matrix4, Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import { stackingBounds, localPartBounds } from "../engine/stacking";
import { importedCollisionQuery, importedDragCollisionQuery } from "../engine/imported-collision";
import { worldMatrix } from "../engine/ldraw-geometry";
import { affine, describeConnections, matrix4, transformConnector } from "./description";
import { localConnections } from "./local-connections";
import { axes, intervals, potentialPair, profileOverlap } from "./profiles";
import type { Connector, Contact } from "./types";
import { minifigJoint, MINIFIG_TOLERANCE } from "./minifig";
import { matingVolume, surfacesObstruct } from "./obstruction";
import {
  CAPTURE_REACH_LDU, CELL, CONNECTION_PREVIEW_STUDS, CONTACT_POSITION_TOLERANCE, EPS,
  MAX_CONTACTS, MAX_PREVIEWS, boundsIndex, buckets, indexFor, neighbours, selectedCache,
  type Entry, type Index,
} from "./engine-spatial";

const lduPoint = (point: Vector3): [number, number, number] => [
  point.x / 20, -point.y / 20, point.z / 20,
];
const withinCaptureReach = (distance: number, reach = CAPTURE_REACH_LDU) => distance <= reach;

// Accommodate serialized poses, not clearance between incompatible profiles.
// Limit angular drift more tightly for long inserts than for short clips.
// Studio aligns parts to half an LDU, which moves pins in hole circles such as
// those of wheel hubs sideways. That still counts as centered; depth does not.
const PIN_CENTERING = 0.25;
function alignment(a: Connector, b: Connector) {
  const clip = a.family === "clip" || b.family === "clip";
  const stud = a.family === "cylinder" && b.family === "cylinder" &&
    [a, b].some(c => c.length === 4 && c.sections[0]?.radius === 6);
  const pin = a.clearId === "connhole" || b.clearId === "connhole";
  const tolerance = minifigJoint(a, b) ? MINIFIG_TOLERANCE : clip ? 0.1 : stud ? 0.08 : pin ? 0.06 : CONTACT_POSITION_TOLERANCE;
  return { tolerance, radial: pin ? Math.max(tolerance, PIN_CENTERING) : tolerance, minDot: clip ? Math.cos(0.018) : stud ? Math.cos(0.016) : 1 - EPS };
}

const extent = (c: Connector) => {
  let sections = 0, sequence = 0;
  for (const section of c.sections) sections += section.length;
  for (const length of c.sequence) sequence += length;
  return Math.max(c.length, sections, sequence);
};

/**
 * Connectors reach no further along their axis than their length, and sideways
 * only by a tolerance below one LDU. Most pairs nearby fail this cheap check.
 */
function outOfReach(a: Connector, b: Connector): boolean {
  const x = a.frame[3] - b.frame[3], y = a.frame[7] - b.frame[7], z = a.frame[11] - b.frame[11];
  const reach = extent(a) + extent(b) + 1;
  return x * x + y * y + z * z > reach * reach;
}

type Rejection = "family-or-group" | "position" | "axis" | "profile-or-depth" | "roll";

export function contact(
  a: Connector,
  b: Connector,
  movingId: string,
  targetId: string,
  state: Contact["state"],
  explain?: (reason: Rejection) => void,
): Contact | null {
  if (!explain && outOfReach(a, b)) return null;
  const reject = (reason: Rejection) => { explain?.(reason); return null; };
  if (!potentialPair(a, b)) return reject("family-or-group");
  const { tolerance, radial, minDot } = alignment(a, b);
  const aa = axes(a), bb = axes(b), delta = aa.position.clone().sub(bb.position);
  const offset = delta.dot(bb.y), direction = aa.y.dot(bb.y);
  if (a.family === "generic" && a.placement === "free" && b.placement === "free") {
    if (delta.length() > tolerance) return reject("position");
  } else {
    if (Math.abs(direction) < minDot) return reject("axis");
    if (delta.addScaledVector(bb.y, -offset).length() > radial) return reject("position");
    if (!profileOverlap(a, b, offset, direction > 0 ? 1 : -1, aa.x.dot(bb.x), tolerance)) {
      return reject("profile-or-depth");
    }
    // Generic hinge halves (hg…) turn around their axis and stay engaged.
    if (a.family === "generic" && !a.group.startsWith("hg") && aa.x.dot(bb.x) < 1 - EPS) return reject("roll");
  }
  const ai = intervals(a), bi = intervals(b);
  const center = bb.position.clone();
  if (ai.length && bi.length) {
    const lo = Math.max(
      ...[
        Math.min(...ai.map(s => Math.min(s.lo * direction, s.hi * direction) + offset)),
        Math.min(...bi.map(s => s.lo)),
      ],
    );
    const hi = Math.min(
      ...[
        Math.max(...ai.map(s => Math.max(s.lo * direction, s.hi * direction) + offset)),
        Math.max(...bi.map(s => s.hi)),
      ],
    );
    center.addScaledVector(bb.y, (lo + hi) / 2);
  }
  return {
    id: `${movingId}|${a.id}|${targetId}|${b.id}`,
    movingId,
    movingConnectorId: a.id,
    targetId,
    targetConnectorId: b.id,
    position: lduPoint(center),
    orientation: b.frame,
    family: a.family === "cylinder" ? b.family : a.family,
    state,
    evidence: [a.evidence, b.evidence],
  };
}

/**
 * Parts pushed together on one shaft often overlap by a rounding error or a
 * hair's breadth in saved models. Both are still held by the shaft.
 */
const NEIGHBOR_OVERLAP = 1;

export function occupied(
  index: Index,
  target: Connector,
  targetId: string,
  movingId: string,
  proposed?: Connector,
  /** Overlap in LDU along the shaft that existing neighbors may have. */
  slack = EPS,
): boolean {
  const query = new Box3().setFromPoints([axes(target).position])
    .expandByScalar(target.length + CAPTURE_REACH_LDU);
  for (const entry of neighbours(index, query, targetId)) {
    if (entry.id === movingId || !entry.box.intersectsBox(query)) continue;
    for (const connector of entry.connectors) {
      if (!contact(connector, target, entry.id, targetId, "verified")) continue;
      if (!proposed || target.family === "generic" || target.family === "fingers") return true;
      const inverse = matrix4(target.frame).invert();
      const range = (value: Connector) => {
        const m = matrix4(value.frame).premultiply(inverse);
        const ys = intervals(value).flatMap(segment => [
          new Vector3(0, segment.lo, 0).applyMatrix4(m).y,
          new Vector3(0, segment.hi, 0).applyMatrix4(m).y,
        ]);
        return [Math.min(...ys), Math.max(...ys)];
      };
      const a = range(connector), b = range(proposed);
      if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) >
        Math.max(EPS, Math.min(slack, (a[1] - a[0]) / 4, (b[1] - b[0]) / 4))) return true;
    }
  }
  return false;
}

/** Mating volumes are explicitly exempted, never an entire counterpart part.
 * Third-party obstructions never receive this exemption. */
export function obstructed(
  model: ImportedModel,
  id: string,
  proposed: Affine,
  contacts: Contact[],
  moving: Connector[],
  nearby: Entry[],
  floor = -Infinity,
  dragSurfaces = false,
): boolean {
  const instance = indexFor(model).entries.get(id)!.instance;
  const boxes = stackingBounds(model), source = boxes.get(id);
  if (!source) return true;
  const toLdu = new Matrix4().makeScale(20, -20, 20);
  const moved = localPartBounds(model, instance.reference).clone().applyMatrix4(worldMatrix(proposed));
  if (moved.min.y < floor - EPS) return true;
  const obstacleIndex = boundsIndex(model);
  const candidates = new Set<string>(obstacleIndex.wide);
  const lduBox = moved.clone().applyMatrix4(toLdu).expandByScalar(CAPTURE_REACH_LDU);
  const size = lduBox.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
  if (size.x * size.y * size.z > 1024) return true;
  buckets(lduBox, key => {
    for (const other of obstacleIndex.cells.get(key) ?? []) candidates.add(other);
  });
  const overlaps = dragSurfaces ? importedDragCollisionQuery(model) : importedCollisionQuery(model);
  const solidOverlaps = dragSurfaces ? importedCollisionQuery(model) : undefined;
  for (const otherId of candidates) {
    if (otherId === id) continue;
    const other = boxes.get(otherId);
    if (!other || !positiveOverlap(moved, other)) continue;
    const target = indexFor(model).entries.get(otherId)?.instance;
    const allowed = contacts.filter(candidate => candidate.targetId === otherId);
    if (target) {
      const dragCollision = overlaps(instance.reference, proposed, target.reference, target.matrix);
      if (dragCollision === "clear") continue;
      if (dragSurfaces && !allowed.length &&
        solidOverlaps?.(instance.reference, proposed, target.reference, target.matrix) !== "overlap") continue;
    }
    if (!allowed.length) return true;
    const slabs = allowed.map(candidate => {
      const a = moving.find(connector => connector.id === candidate.movingConnectorId)!;
      const b = nearby.find(entry => entry.id === otherId)
        ?.connectors.find(connector => connector.id === candidate.targetConnectorId)!;
      const inv = matrix4(b.frame).invert(), localA = matrix4(a.frame).premultiply(inv);
      const ys = intervals(a).flatMap(segment => [
        new Vector3(0, segment.lo, 0).applyMatrix4(localA).y,
        new Vector3(0, segment.hi, 0).applyMatrix4(localA).y,
      ]);
      const bs = intervals(b);
      const low = Math.max(Math.min(...ys), Math.min(...bs.map(segment => segment.lo)));
      const high = Math.min(Math.max(...ys), Math.max(...bs.map(segment => segment.hi)));
      const targetInstance = nearby.find(entry => entry.id === otherId)!.instance;
      const local = localPartBounds(model, instance.reference).clone()
        .applyMatrix4(inv.clone().multiply(matrix4(proposed)))
        .intersect(localPartBounds(model, targetInstance.reference).clone()
          .applyMatrix4(inv.clone().multiply(matrix4(targetInstance.matrix))));
      if (local.isEmpty()) return true;
      const radius = Math.max(
        a.radius, b.radius,
        ...a.sections.map(section => section.radius),
        ...b.sections.map(section => section.radius),
        0,
      ) + 0.1;
      const male = a.gender === "M" ? a : b;
      const stud = male.clearId === "studC" && male.length === 4 &&
        a.family === "cylinder" && b.family === "cylinder";
      if (!bs.length || !ys.length) {
        const bound = b.bounding.split(/\s+/), ns = bound.slice(1).map(Number);
        const ext = bound[0] === "box" ? ns :
          bound[0] === "cyl" ? [ns[0], ns[1] / 2, ns[0]] : [ns[0], ns[0], ns[0]];
        return ext.length === 3 && ext.every(Number.isFinite) &&
          local.min.toArray().every((n, i) => n >= -ext[i] - EPS) &&
          local.max.toArray().every((n, i) => n <= ext[i] + EPS);
      }
      return local.min.y >= low - CONTACT_POSITION_TOLERANCE &&
        local.max.y <= high + CONTACT_POSITION_TOLERANCE &&
        (stud || local.min.x >= -radius - CONTACT_POSITION_TOLERANCE &&
          local.max.x <= radius + CONTACT_POSITION_TOLERANCE &&
          local.min.z >= -radius - CONTACT_POSITION_TOLERANCE &&
          local.max.z <= radius + CONTACT_POSITION_TOLERANCE);
    });
    if (!slabs.some(Boolean)) {
      const volumes = allowed.map(candidate => matingVolume(
        moving.find(connector => connector.id === candidate.movingConnectorId)!,
        nearby.find(entry => entry.id === otherId)!.connectors
          .find(connector => connector.id === candidate.targetConnectorId)!,
      ));
      if (surfacesObstruct(model, id, proposed, otherId, volumes)) return true;
    }
  }
  return false;
}

function positiveOverlap(a: Box3, b: Box3): boolean {
  return a.min.x < b.max.x - EPS && a.max.x > b.min.x + EPS && a.min.y < b.max.y - EPS &&
    a.max.y > b.min.y + EPS && a.min.z < b.max.z - EPS && a.max.z > b.min.z + EPS;
}

export function allContacts(
  moving: Connector[],
  nearby: Entry[],
  id: string,
  state: Contact["state"],
): Contact[] {
  const result: Contact[] = [];
  for (const entry of nearby) for (const a of moving) for (const b of entry.connectors) {
    const matched = contact(a, b, id, entry.id, state);
    if (matched) result.push(matched);
    if (state === "candidate" && result.length >= MAX_CONTACTS) return result;
  }
  return result;
}

/** Committed contacts are derived from current transforms, never a last-snap flag. */
export function activeConnections(model: ImportedModel, id: string): Contact[] {
  const index = indexFor(model);
  const cache = selectedCache.get(model) ??
    new Map<string, { resources: ImportedModel["resources"]; contacts: Contact[] }>();
  selectedCache.set(model, cache);
  const old = cache.get(id);
  if (old?.resources === model.resources) return old.contacts;
  if (old) cache.delete(id);
  const entry = index.entries.get(id);
  if (!entry || !entry.connectors.length) return [];
  const box = entry.box.clone().expandByScalar(CAPTURE_REACH_LDU);
  const result: Contact[] = [];
  for (const other of neighbours(index, box, id)) {
    if (!other.box.intersectsBox(box)) continue;
    for (const source of entry.connectors) for (const target of other.connectors) {
      const matched = contact(source, target, id, other.id, "verified");
      if (matched && !occupied(index, target, other.id, id, source, NEIGHBOR_OVERLAP)) result.push(matched);
    }
  }
  // A committed joint is local evidence. Whole-body obstructions belong to
  // placement and collision diagnostics, not selection of an existing part.
  cache.set(id, { resources: model.resources, contacts: result });
  return result;
}

/** On-demand only: aggregate rejections rather than retaining every tested pair. */
export function diagnoseConnectionPair(model: ImportedModel, id: string, other: string) {
  const index = indexFor(model);
  const source = index.entries.get(id), target = index.entries.get(other);
  const describe = (entry?: Entry) => entry && ({
    reference: entry.instance.reference, usable: entry.connectors.length,
    local: localConnections(model, entry.instance.reference).length,
    diagnostics: describeConnections(entry.instance.reference, model).diagnostics,
  });
  const rejected: Record<string, number> = {};
  const count = (reason: string) => { rejected[reason] = (rejected[reason] ?? 0) + 1; };
  const verified = source && target ? activeConnections(model, id).filter(c => c.targetId === other) : [];
  const accepted = new Set(verified.map(c => c.id));
  if (!source || !target || id === other) count("invalid-pair");
  else if (!source.connectors.length || !target.connectors.length) count("no-usable-connectors");
  else for (const a of source.connectors) for (const b of target.connectors) {
    const match = contact(a, b, id, other, "verified", count);
    if (match && !accepted.has(match.id)) count(occupied(index, b, other, id, a, NEIGHBOR_OVERLAP) ? "occupied" : "outside-index");
  }
  return { source: describe(source), target: describe(target), rejected, verified };
}

function placedConnectors(model: ImportedModel) {
  const cache = new WeakMap<Affine, Map<string, Connector[]>>();
  return (reference: string, matrix: Affine): Connector[] => {
    const refs = cache.get(matrix) ?? new Map<string, Connector[]>();
    cache.set(matrix, refs);
    let result = refs.get(reference);
    if (!result) {
      result = localConnections(model, reference).map(connector => transformConnector(connector, matrix))
        .filter((connector): connector is Connector => Boolean(connector));
      refs.set(reference, result);
    }
    return result;
  };
}

export function diagnosticMatingRegions(model: ImportedModel) {
  const connectors = placedConnectors(model);
  return (referenceA: string, matrixA: Affine, referenceB: string, matrixB: Affine) => {
    const volumes: Array<(point: Vector3) => boolean> = [];
    for (const a of connectors(referenceA, matrixA)) for (const b of connectors(referenceB, matrixB)) {
      if (contact(a, b, "a", "b", "verified")) volumes.push(matingVolume(a, b));
    }
    return (point: Vector3) => {
      const ldu = point.clone().multiply(new Vector3(20, -20, 20));
      return volumes.some(contains => contains(ldu));
    };
  };
}

/** Movements of part B, at most `reach` LDU, that line up a connector which
 * narrowly misses its counterpart, such as a stud beside its socket. */
export function nearMissMovements(model: ImportedModel, reach: number) {
  const connectors = placedConnectors(model);
  return (referenceA: string, matrixA: Affine, referenceB: string, matrixB: Affine) => {
    const found = new Map<string, [number, number, number]>();
    for (const a of connectors(referenceA, matrixA)) for (const b of connectors(referenceB, matrixB)) {
      const aa = axes(a), bb = axes(b), delta = aa.position.clone().sub(bb.position);
      const free = a.family === "generic" && a.placement === "free" && b.placement === "free";
      if (delta.length() > a.length + b.length + reach) continue;
      if (!free) {
        if (Math.abs(aa.y.dot(bb.y)) < 0.999) continue;
        delta.addScaledVector(bb.y, -delta.dot(bb.y));
      }
      const distance = delta.length();
      if (distance <= EPS || distance > reach || !potentialPair(a, b)) continue;
      found.set(delta.toArray().map(n => n.toFixed(2)).join(), delta.toArray());
    }
    return [...found.values()];
  };
}

export function hasUsableConnections(model: ImportedModel, id: string): boolean {
  return !!indexFor(model).entries.get(id)?.connectors.length;
}

/** Nearby compatible contacts are display-only suggestions. */
export function previewConnections(
  model: ImportedModel,
  id: string,
  desired: import("../editor/model").Position3,
  rangeStuds = CONNECTION_PREVIEW_STUDS,
): Contact[] {
  const index = indexFor(model), original = index.entries.get(id), instance = original?.instance;
  if (!instance || !original.connectors.length) return [];
  const reach = Math.max(0, Number.isFinite(rangeStuds) ? rangeStuds : CONNECTION_PREVIEW_STUDS) * 20;
  const matrix = [...instance.matrix] as Affine;
  matrix[3] = desired.x * 20;
  matrix[7] = -desired.y * 20;
  matrix[11] = desired.z * 20;
  const moving = localConnections(model, instance.reference)
    .map(connector => transformConnector(connector, matrix))
    .filter((connector): connector is Connector => !!connector);
  const query = original.box.clone()
    .translate(new Vector3(
      matrix[3] - instance.matrix[3],
      matrix[7] - instance.matrix[7],
      matrix[11] - instance.matrix[11],
    ))
    .expandByScalar(reach);
  const near = neighbours(index, query, id), result: Contact[] = [], seen = new Set<string>();
  for (const a of moving) for (const entry of near) for (const b of entry.connectors) {
    if (!potentialPair(a, b) || occupied(index, b, entry.id, id, a)) continue;
    const aa = axes(a), bb = axes(b), direction = aa.y.dot(bb.y) >= 0 ? 1 : -1;
    const genericFree = a.family === "generic" && a.placement === "free" && b.placement === "free";
    if (!genericFree && Math.abs(aa.y.dot(bb.y)) < Math.cos(Math.PI / 12)) continue;
    const planar = aa.position.clone().sub(bb.position);
    planar.addScaledVector(bb.y, -planar.dot(bb.y));
    if (!withinCaptureReach(planar.length(), reach)) continue;
    const ai = intervals(a), bi = intervals(b), offsets = new Set<number>();
    if (a.family === "generic") offsets.add(0);
    else for (const x of ai.flatMap(segment => [segment.lo * direction, segment.hi * direction]))
      for (const y of bi.flatMap(segment => [segment.lo, segment.hi])) offsets.add(y - x);
    let bestOffset: number | undefined, bestDistance = Infinity;
    const currentOffset = aa.position.clone().sub(bb.position).dot(bb.y);
    for (const offset of offsets) {
      if (!profileOverlap(a, b, offset, direction, aa.x.dot(bb.x))) continue;
      const wanted = bb.position.clone().addScaledVector(bb.y, offset);
      const delta = wanted.clone().sub(aa.position);
      if (!withinCaptureReach(Math.hypot(delta.x, delta.z), reach) ||
        !withinCaptureReach(Math.abs(delta.y), reach)) continue;
      const distance = Math.abs(offset - currentOffset) + delta.length() * 0.001;
      if (distance < bestDistance) {
        bestOffset = offset;
        bestDistance = distance;
      }
    }
    if (bestOffset === undefined) continue;
    const alignedFrame = matrix4(a.frame).setPosition(bb.position.clone()
      .addScaledVector(bb.y, bestOffset));
    const suggestion = contact({ ...a, frame: affine(alignedFrame) }, b, id, entry.id, "candidate");
    if (!suggestion) continue;
    const key = `${suggestion.targetId}|${suggestion.targetConnectorId}|${suggestion.movingConnectorId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(suggestion);
    if (result.length >= MAX_PREVIEWS) return result;
  }
  return result;
}
