import { Box3, type Camera, Matrix4, Quaternion, Vector3 } from "three";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import { BRICK_DEFINITIONS, type Brick, type Position3 } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { stackingBounds, localPartBounds, stackedPosition } from "../engine/stacking";
import { importedCollisionQuery, importedDragCollisionQuery } from "../engine/imported-collision";
import { worldMatrix } from "../engine/ldraw-geometry";
import { affine, describeConnections, matrix4, transformConnector } from "./description";
import { localConnections } from "./local-connections";
import { axes, intervals, potentialPair, profileOverlap } from "./profiles";
import type { Connector, Contact, ConnectionTransform } from "./types";
import { matingVolume, surfacesObstruct } from "./obstruction";
import { snapFloorCoordinate } from "../engine/floor-snapping";

/** A stud pitch is 20 LDU. Cover the diagonal halfway point between studs,
 * rather than leaving dead zones around each grid intersection. */
export const MAGNET_CAPTURE_STUDS = 0.75;
export const MAGNET_RELEASE_STUDS = 0.95;
export const CONNECTION_PREVIEW_STUDS = 1.5;
const CELL = 80, CAPTURE_REACH_LDU = MAGNET_CAPTURE_STUDS * 20, EPS = 1e-4, MAX_CONTACTS = 64;
const MAX_PREVIEWS = 12;
interface Entry { id: string; instance: ImportedInstance; connectors: Connector[]; box: Box3 }
interface Index {
  resources: ImportedModel["resources"];
  entries: Map<string, Entry>;
  cells: Map<string, Set<Entry>>;
  wide: Entry[];
  instances: ImportedInstance[];
  transforms: Affine[];
}
const indexes = new WeakMap<ImportedModel, Index>();
const selectedCache = new WeakMap<ImportedModel, Map<string, { resources: ImportedModel["resources"]; contacts: Contact[] }>>();
interface PreviousConnection {
  reference: string;
  matrix: Affine;
  contacts: Contact[];
  scene: Map<string, { reference: string; matrix: Affine }>;
  validatedModel?: ImportedModel;
  restored?: ConnectionTransform | null;
}
const previousConnections = new WeakMap<ImportedModel, Map<string, PreviousConnection>>();
const nativeConnectionCaches = new WeakMap<
  ImportedModel,
  WeakMap<readonly Brick[], { signature: string; connections: Map<string, Set<string>> }>
>();
const boundsCaches = new WeakMap<ImportedModel, {
  resources: ImportedModel["resources"];
  cells: Map<string, string[]>;
  columns: Map<string, string[]>;
  wide: string[];
  floor: number;
}>();
const lduPoint = (p: Vector3): [number, number, number] => [p.x / 20, -p.y / 20, p.z / 20];
function compareOccurrenceOrder(a: ImportedInstance, b: ImportedInstance): number {
  const aPath = a.sourceOccurrence ?? [], bPath = b.sourceOccurrence ?? [];
  for (let i = 0; i < Math.min(aPath.length, bPath.length); i++) {
    if (aPath[i] !== bPath[i]) return aPath[i] - bPath[i];
  }
  if (aPath.length !== bPath.length) return aPath.length - bPath.length;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
// Studio stores transforms as rounded decimal floats. A few thousandths of an
// LDU are serialization noise, not a physically meaningful connector gap.
const CONTACT_POSITION_TOLERANCE = 0.05;
const withinCaptureReach = (distance: number, reach = CAPTURE_REACH_LDU) => distance <= reach;
function buckets(box: Box3, visit: (key: string) => void): void {
  for (let x = Math.floor(box.min.x / CELL); x <= Math.floor(box.max.x / CELL); x++)
    for (let y = Math.floor(box.min.y / CELL); y <= Math.floor(box.max.y / CELL); y++)
      for (let z = Math.floor(box.min.z / CELL); z <= Math.floor(box.max.z / CELL); z++) visit(`${x}:${y}:${z}`);
}
function indexFor(model: ImportedModel): Index {
  const cached = indexes.get(model);
  if (cached && cached.resources === model.resources && cached.instances.length === model.instances.length &&
    cached.instances.every((instance, position) => instance === model.instances[position] &&
      cached.transforms[position].every((value, index) => value === instance.matrix[index]))) return cached;
  if (cached) {
    // Imported models may be edited in place. Invalidate every derived
    // connection/bounds view when occurrences or their transforms change.
    selectedCache.delete(model);
    nativeConnectionCaches.delete(model);
    boundsCaches.delete(model);
    for (const previous of previousConnections.get(model)?.values() ?? []) {
      previous.validatedModel = undefined;
      previous.restored = undefined;
    }
  }
  const index: Index = {
    resources: model.resources,
    entries: new Map(), cells: new Map(), wide: [],
    instances: [...model.instances], transforms: model.instances.map(instance => [...instance.matrix] as Affine),
  };
  for (const instance of model.instances) {
    // Connector descriptions can come from the pinned LDraw/Shadow data even
    // when the visible part mesh is not installed. Keep those independent:
    // missing render geometry must not erase verified IO connections.
    const connectors = localConnections(model, instance.reference)
      .map(c => transformConnector(c, instance.matrix)).filter((c): c is Connector => !!c);
    const box = new Box3();
    for (const c of connectors) {
      const { position, y } = axes(c);
      box.expandByPoint(position);
      box.expandByPoint(position.clone().addScaledVector(y, c.centered ? c.length / 2 : 0));
      box.expandByPoint(position.clone().addScaledVector(y, c.centered ? -c.length / 2 : -c.length));
    }
    const entry = { id: instance.id, instance, connectors, box };
    index.entries.set(instance.id, entry);
    if (box.isEmpty()) continue;
    const size = box.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 512) index.wide.push(entry);
    else buckets(box, key => { const set = index.cells.get(key) ?? new Set(); set.add(entry); index.cells.set(key, set); });
  }
  indexes.set(model, index); return index;
}
function neighbours(index: Index, box: Box3, id: string): Entry[] {
  const result = new Set<Entry>(index.wide.filter(e => e.id !== id));
  const size = box.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
  // An enormous or malformed part is not a reason to scan the entire model.
  if (size.x * size.y * size.z > 1024) return [...result];
  buckets(box, key => { for (const entry of index.cells.get(key) ?? []) if (entry.id !== id) result.add(entry); });
  return [...result];
}
function contact(a: Connector, b: Connector, movingId: string, targetId: string, state: Contact["state"]): Contact | null {
  if (!potentialPair(a, b)) return null;
  const aa = axes(a), bb = axes(b), delta = aa.position.clone().sub(bb.position);
  const offset = delta.dot(bb.y), direction = aa.y.dot(bb.y);
  if (a.family === "generic" && a.placement === "free" && b.placement === "free") {
    if (delta.length() > CONTACT_POSITION_TOLERANCE) return null;
  } else {
    if (Math.abs(direction) < 1 - EPS || delta.addScaledVector(bb.y, -offset).length() > CONTACT_POSITION_TOLERANCE ||
      !profileOverlap(a, b, offset, direction > 0 ? 1 : -1, aa.x.dot(bb.x), CONTACT_POSITION_TOLERANCE)) return null;
    if (a.family === "generic" && aa.x.dot(bb.x) < 1 - EPS) return null;
  }
  const ai = intervals(a), bi = intervals(b);
  const center = bb.position.clone();
  if (ai.length && bi.length) {
    const lo = Math.max(...[Math.min(...ai.map(s => Math.min(s.lo * direction, s.hi * direction) + offset)), Math.min(...bi.map(s => s.lo))]);
    const hi = Math.min(...[Math.max(...ai.map(s => Math.max(s.lo * direction, s.hi * direction) + offset)), Math.max(...bi.map(s => s.hi))]);
    center.addScaledVector(bb.y, (lo + hi) / 2);
  }
  return { id: `${movingId}|${a.id}|${targetId}|${b.id}`, movingId, movingConnectorId: a.id,
    targetId, targetConnectorId: b.id, position: lduPoint(center), orientation: b.frame, family: a.family === "cylinder" ? b.family : a.family,
    state, evidence: [a.evidence, b.evidence] };
}
function occupied(index: Index, target: Connector, targetId: string, movingId: string, proposed?: Connector): boolean {
  const query = new Box3().setFromPoints([axes(target).position]).expandByScalar(target.length + CAPTURE_REACH_LDU);
  for (const entry of neighbours(index, query, targetId)) {
    if (entry.id === movingId) continue;
    for (const c of entry.connectors) if (contact(c, target, entry.id, targetId, "verified")) {
      if (!proposed || target.family === "generic" || target.family === "fingers") return true;
      const inverse = matrix4(target.frame).invert();
      const range = (connector: Connector) => {
        const m = matrix4(connector.frame).premultiply(inverse);
        const ys = intervals(connector).flatMap(s => [new Vector3(0, s.lo, 0).applyMatrix4(m).y, new Vector3(0, s.hi, 0).applyMatrix4(m).y]);
        return [Math.min(...ys), Math.max(...ys)];
      };
      const a = range(c), b = range(proposed);
      if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > EPS) return true;
    }
  }
  return false;
}
function positiveOverlap(a: Box3, b: Box3): boolean {
  return a.min.x < b.max.x - EPS && a.max.x > b.min.x + EPS && a.min.y < b.max.y - EPS &&
    a.max.y > b.min.y + EPS && a.min.z < b.max.z - EPS && a.max.z > b.min.z + EPS;
}
/** Mating volumes are explicitly exempted, never an entire counterpart part.
 * The broad-phase intersection must lie in the connector's axial insertion
 * slab. Non-stud intersections are additionally confined to its radial box.
 * Third-party obstructions never receive this exemption.
 */
function obstructed(model: ImportedModel, id: string, proposed: Affine, contacts: Contact[], moving: Connector[], nearby: Entry[], floor = -Infinity, dragSurfaces = false): boolean {
  const instance = indexFor(model).entries.get(id)!.instance;
  const boxes = stackingBounds(model), source = boxes.get(id);
  if (!source) return true;
  const toLdu = new Matrix4().makeScale(20, -20, 20);
  const moved = localPartBounds(model, instance.reference).clone().applyMatrix4(worldMatrix(proposed));
  if (moved.min.y < floor - EPS) return true;
  // Bounds use a separate cached spatial index so parts without connectors
  // remain obstacles, without walking every part on each pointer event.
  const obstacleIndex = boundsIndex(model);
  const candidates = new Set<string>(obstacleIndex.wide);
  const lduBox = moved.clone().applyMatrix4(toLdu).expandByScalar(CAPTURE_REACH_LDU);
  const size = lduBox.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
  if (size.x * size.y * size.z > 1024) return true;
  buckets(lduBox, key => { for (const other of obstacleIndex.cells.get(key) ?? []) candidates.add(other); });
  const overlaps = dragSurfaces ? importedDragCollisionQuery(model) : importedCollisionQuery(model);
  const solidOverlaps = dragSurfaces ? importedCollisionQuery(model) : undefined;
  for (const otherId of candidates) {
    if (otherId === id) continue;
    const other = boxes.get(otherId);
    if (!other || !positiveOverlap(moved, other)) continue;
    const target = indexFor(model).entries.get(otherId)?.instance;
    const allowed = contacts.filter(c => c.targetId === otherId);
    if (target) {
      const dragCollision = overlaps(instance.reference, proposed, target.reference, target.matrix);
      if (dragCollision === "clear") continue;
      // A source-backed connector match may still be physically valid when open
      // LDraw shells cross at their seams on an unrelated neighbour. Keep the
      // mating-volume check for the connected counterpart itself, and still
      // reject any proven closed-solid overlap.
      if (dragSurfaces && !allowed.length &&
          solidOverlaps?.(instance.reference, proposed, target.reference, target.matrix) !== "overlap") continue;
    }
    if (!allowed.length) return true;
    const slabs = allowed.map(c => {
      const a = moving.find(v => v.id === c.movingConnectorId)!;
      const b = nearby.find(v => v.id === otherId)?.connectors.find(v => v.id === c.targetConnectorId)!;
      const inv = matrix4(b.frame).invert(), localA = matrix4(a.frame).premultiply(inv);
      const ys = intervals(a).flatMap(s => [new Vector3(0, s.lo, 0).applyMatrix4(localA).y, new Vector3(0, s.hi, 0).applyMatrix4(localA).y]);
      const bs = intervals(b), low = Math.max(Math.min(...ys), Math.min(...bs.map(s => s.lo))), high = Math.min(Math.max(...ys), Math.max(...bs.map(s => s.hi)));
      // Intersect bounds AFTER transforming the original part-local boxes
      // into the mating frame. Rotating an already intersected world AABB
      // invents overlap outside the stud layer for perfectly mated tilted parts.
      const targetInstance = nearby.find(v => v.id === otherId)!.instance;
      const local = localPartBounds(model, instance.reference).clone()
        .applyMatrix4(inv.clone().multiply(matrix4(proposed)))
        .intersect(localPartBounds(model, targetInstance.reference).clone()
          .applyMatrix4(inv.clone().multiply(matrix4(targetInstance.matrix))));
      if (local.isEmpty()) return true;
      const radius = Math.max(a.radius, b.radius, ...a.sections.map(s => s.radius), ...b.sections.map(s => s.radius), 0) + 0.1;
      // Repeated ordinary antistuds use S6 holes; the slab is the stud layer,
      // not a body-wide exception for Technic/clip/generic insertion.
      const male = a.gender === "M" ? a : b;
      const stud = male.clearId === "studC" && male.length === 4 && a.family === "cylinder" && b.family === "cylinder";
      if (!bs.length || !ys.length) {
        // Generic bounding boxes describe an explicit mating volume.
        const bound = b.bounding.split(/\s+/), ns = bound.slice(1).map(Number);
        const ext = bound[0] === "box" ? ns : bound[0] === "cyl" ? [ns[0], ns[1] / 2, ns[0]] : [ns[0], ns[0], ns[0]];
        return ext.length === 3 && ext.every(Number.isFinite) && local.min.toArray().every((n, i) => n >= -ext[i] - EPS) && local.max.toArray().every((n, i) => n <= ext[i] + EPS);
      }
      // Four-decimal Studio transforms can leave the transformed body bounds
      // a few thousandths outside an otherwise verified connector's mating
      // slab. Keep that serialization allowance local to the mating volume;
      // it does not change profile matching or magnetic capture distance.
      return local.min.y >= low - CONTACT_POSITION_TOLERANCE && local.max.y <= high + CONTACT_POSITION_TOLERANCE &&
        (stud || local.min.x >= -radius - CONTACT_POSITION_TOLERANCE && local.max.x <= radius + CONTACT_POSITION_TOLERANCE &&
          local.min.z >= -radius - CONTACT_POSITION_TOLERANCE && local.max.z <= radius + CONTACT_POSITION_TOLERANCE);
    });
    if (!slabs.some(Boolean)) {
      const volumes = allowed.map(c => matingVolume(moving.find(v => v.id === c.movingConnectorId)!,
        nearby.find(e => e.id === otherId)!.connectors.find(v => v.id === c.targetConnectorId)!));
      if (surfacesObstruct(model, id, proposed, otherId, volumes)) return true;
    }
  }
  return false;
}
function boundsIndex(model: ImportedModel) {
  const old = boundsCaches.get(model); if (old?.resources === model.resources) return old;
  const index = { resources: model.resources, cells: new Map<string, string[]>(), columns: new Map<string, string[]>(), wide: [] as string[], floor: 0 };
  for (const [id, box] of stackingBounds(model)) {
    index.floor = Math.min(index.floor, box.min.y);
    const b = box.clone().applyMatrix4(new Matrix4().makeScale(20, -20, 20));
    const size = b.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 512) index.wide.push(id);
    else {
      buckets(b, key => { const ids = index.cells.get(key) ?? []; ids.push(id); index.cells.set(key, ids); });
      for (let x = Math.floor(b.min.x / CELL); x <= Math.floor(b.max.x / CELL); x++)
        for (let z = Math.floor(b.min.z / CELL); z <= Math.floor(b.max.z / CELL); z++) {
          const key = `${x}:${z}`, ids = index.columns.get(key) ?? []; ids.push(id); index.columns.set(key, ids);
        }
    }
  }
  boundsCaches.set(model, index); return index;
}
function localStackedPosition(model: ImportedModel, id: string, desired: Position3, settleFromY?: number): Position3 {
  const entry = indexFor(model).entries.get(id);
  const source = stackingBounds(model).get(id);
  const instance = entry?.instance;
  if (!entry || !source || !instance) return desired;
  const moved = source.clone().translate(new Vector3(desired.x - instance.matrix[3] / 20, desired.y + instance.matrix[7] / 20, desired.z - instance.matrix[11] / 20));
  const bounds = boundsIndex(model), ids = new Set(bounds.wide);
  const loX = Math.floor(moved.min.x * 20 / CELL), hiX = Math.floor(moved.max.x * 20 / CELL);
  const loZ = Math.floor(moved.min.z * 20 / CELL), hiZ = Math.floor(moved.max.z * 20 / CELL);
  if ((hiX - loX + 1) * (hiZ - loZ + 1) > 1024) return desired;
  for (let x = loX; x <= hiX; x++) for (let z = loZ; z <= hiZ; z++)
    for (const otherId of bounds.columns.get(`${x}:${z}`) ?? []) if (otherId !== id) ids.add(otherId);
  ids.delete(id);
  return stackedPosition(model, id, desired, ids, settleFromY);
}

/** Settle a dragged part through its original height using the cached X/Z index. */
export function settledDragPosition(model: ImportedModel, id: string, desired: Position3, fromY: number, targetY?: number): Position3 {
  const preferredY = targetY ?? fromY;
  const instance = indexFor(model).entries.get(id)?.instance;
  const raised = localStackedPosition(model, id, desired, Math.max(fromY, preferredY));
  // Stud tips make the broad-phase landing higher than the actual mating
  // plane. In a close-fitting opening that small lift can hit the ceiling
  // and skip a valid intermediate storey altogether. Try verified connector
  // positions from the floor before accepting the conservative full lift.
  // A targeted underside can hang over empty space with no support below.
  // Search at the actual target height too, rather than requiring a floor
  // collision to lift the search into its neighbourhood.
  const snap = snapConnection(model, id, targetY === undefined ? desired : { ...desired, y: preferredY }, preferredY, true);
  // This helper returns a translation only; never discard a required rotation.
  if (snap && instance && !(targetY === undefined && -snap.matrix[7] / 20 > raised.y + EPS) &&
    ![0, 1, 2, 4, 5, 6, 8, 9, 10].some(i => Math.abs(snap.matrix[i] - instance.matrix[i]) > EPS)) {
    return { x: snap.matrix[3] / 20, y: -snap.matrix[7] / 20, z: snap.matrix[11] / 20 };
  }
  return dragSurfacePosition(model, id, desired, fromY, targetY) ?? raised;
}

/** Share the bounded surface test across candidate heights in one drag update.
 * All neighbours, including parts without connectors, remain obstacles. */
function dragClearance(model: ImportedModel, id: string) {
  const instance = indexFor(model).entries.get(id)?.instance;
  const source = stackingBounds(model).get(id);
  if (!instance || !source) return undefined;
  const boxes = stackingBounds(model), index = boundsIndex(model);
  const query = importedDragCollisionQuery(model);
  return (position: Position3, requireContact = false): Affine | undefined => {
    const moved = source.clone().translate(new Vector3(position.x - instance.matrix[3] / 20,
      position.y + instance.matrix[7] / 20, position.z - instance.matrix[11] / 20));
    if (moved.min.y < index.floor - EPS) return undefined;
    const search = moved.clone().expandByScalar(requireContact ? 0.01 : 0)
      .applyMatrix4(new Matrix4().makeScale(20, -20, 20));
    const size = search.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 1024) return undefined;
    const ids = new Set(index.wide);
    buckets(search, key => { for (const other of index.cells.get(key) ?? []) ids.add(other); });
    const proposed = [...instance.matrix] as Affine;
    proposed[3] = position.x * 20; proposed[7] = -position.y * 20; proposed[11] = position.z * 20;
    let supported = !requireContact;
    for (const otherId of ids) {
      if (otherId === id) continue;
      const obstacle = boxes.get(otherId)!;
      const other = indexFor(model).entries.get(otherId)?.instance;
      if (positiveOverlap(moved, obstacle) &&
        (!other || query(instance.reference, proposed, other.reference, other.matrix) !== "clear")) return undefined;
      if (!supported && other) {
        for (const dy of [-0.01, 0.01]) {
          const shifted = moved.clone().translate(new Vector3(0, dy, 0));
          if (!positiveOverlap(shifted, obstacle)) continue;
          const probe = [...proposed] as Affine; probe[7] -= dy * 20;
          if (query(instance.reference, probe, other.reference, other.matrix) === "overlap") { supported = true; break; }
        }
      }
    }
    return supported ? proposed : undefined;
  };
}

function dragSurfacePosition(model: ImportedModel, id: string, floor: Position3, fromY: number, targetY?: number): Position3 | undefined {
  const instance = indexFor(model).entries.get(id)?.instance, source = stackingBounds(model).get(id);
  const clear = dragClearance(model, id);
  if (!instance || !source || !clear) return undefined;
  const originY = -instance.matrix[7] / 20;
  const position = { ...floor, x: Math.round(floor.x * 2) / 2, z: Math.round(floor.z * 2) / 2 };
  const moved = source.clone().translate(new Vector3(position.x - instance.matrix[3] / 20, 0, position.z - instance.matrix[11] / 20));
  const index = boundsIndex(model), ids = new Set(index.wide);
  const minX = Math.floor(moved.min.x * 20 / CELL), maxX = Math.floor(moved.max.x * 20 / CELL);
  const minZ = Math.floor(moved.min.z * 20 / CELL), maxZ = Math.floor(moved.max.z * 20 / CELL);
  if ((maxX - minX + 1) * (maxZ - minZ + 1) > 1024) return undefined;
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++)
    for (const other of index.columns.get(`${x}:${z}`) ?? []) ids.add(other);
  const heights = new Set<number>([floor.y]);
  if (targetY !== undefined) heights.add(targetY);
  for (const otherId of ids) {
    if (otherId === id) continue;
    const box = stackingBounds(model).get(otherId)!;
    if (moved.min.x >= box.max.x - EPS || moved.max.x <= box.min.x + EPS ||
      moved.min.z >= box.max.z - EPS || moved.max.z <= box.min.z + EPS) continue;
    const top = box.max.y - (source.min.y - originY);
    if (targetY !== undefined || top <= fromY + source.max.y - source.min.y + EPS) heights.add(top);
  }
  // The picked surface selects the storey, not the previous drag's origin.
  const preferred = targetY ?? fromY;
  for (const y of [...heights].filter(y => y >= floor.y - EPS).sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))) {
    const candidate = { ...position, y };
    if (clear(candidate, y > floor.y + EPS)) return candidate;
  }
  return undefined;
}
function allContacts(moving: Connector[], nearby: Entry[], id: string, state: Contact["state"]): Contact[] {
  const result: Contact[] = [];
  for (const entry of nearby) for (const a of moving) for (const b of entry.connectors) {
    const c = contact(a, b, id, entry.id, state);
    if (c) result.push(c);
    if (result.length >= MAX_CONTACTS) return result;
  }
  return result;
}
/** Committed contacts are derived from current transforms, never a last-snap flag. */
export function activeConnections(model: ImportedModel, id: string): Contact[] {
  const cache = selectedCache.get(model) ??
    new Map<string, { resources: ImportedModel["resources"]; contacts: Contact[] }>();
  selectedCache.set(model, cache);
  const old = cache.get(id);
  if (old?.resources === model.resources) return old.contacts;
  if (old) cache.delete(id);
  const index = indexFor(model), entry = index.entries.get(id);
  if (!entry || !entry.connectors.length) return [];
  const near = neighbours(index, entry.box.clone().expandByScalar(CAPTURE_REACH_LDU), id);
  const matched = allContacts(entry.connectors, near, id, "verified");
  const result = matched.filter(c => {
    const target = near.find(e => e.id === c.targetId)!.connectors.find(v => v.id === c.targetConnectorId)!;
    const source = entry.connectors.find(v => v.id === c.movingConnectorId)!;
    return !occupied(index, target, c.targetId, id, source);
  });
  const instance = entry.instance;
  // A missing source mesh cannot prove body clearance. The connector pairs
  // still establish a real connection; run the additional obstruction check
  // only when the moving part has usable source bounds.
  if (instance && result.length && stackingBounds(model).has(id) &&
    obstructed(model, id, instance.matrix, result, entry.connectors, near)) result.length = 0;
  cache.set(id, { resources: model.resources, contacts: result }); return result;
}

/** Return native brick IDs connected to an imported instance by verified
 * source-backed connector pairs. Bounding-box overlap is never connection
 * evidence. */
export function activeNativeBrickConnections(
  model: ImportedModel,
  id: string,
  bricks: readonly Brick[],
): string[] {
  const imported = indexFor(model).entries.get(id);
  if (!imported?.connectors.length) return [];

  const signature = JSON.stringify(bricks.map(brick => [
    brick.id, brick.type, brick.x, brick.y, brick.z, brick.rotation, brick.tiltX, brick.tiltZ,
  ]));
  const cached = nativeConnectionCaches.get(model)?.get(bricks);
  if (cached?.signature === signature) return [...(cached.connections.get(id) ?? [])];

  const index = indexFor(model);
  const connectorsByBrick = new Map<string, Connector[]>();
  for (const brick of bricks) {
    const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
    const matrix = brickLDrawMatrix(brick);
    connectorsByBrick.set(brick.id, describeConnections(reference, model).connectors
      .map(connector => transformConnector(connector, matrix))
      .filter((connector): connector is Connector => !!connector));
  }

  // Every native connector occurrence has exclusive ownership, including
  // axle-profile receivers. For axle-to-hole matches, prefer the closest
  // eligible imported connector; source positions break equal-distance ties.
  // Other connector types retain source-order ownership. Keep claims per
  // connector ID so separate receivers on one brick remain available.
  const claimedNativeConnectors = new Set<string>();
  const connectionsByInstance = new Map<string, Set<string>>();
  const usedByInstance = new Map<string, Set<string>>();
  const orderedBricks = [...bricks].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const orderedInstances = [...model.instances].sort(compareOccurrenceOrder);
  const candidates: Array<{
    instanceId: string;
    source: Connector;
    brickId: string;
    target: Connector;
    distance: number;
    axlePair: boolean;
    sequence: number;
  }> = [];
  let sequence = 0;
  for (const instance of orderedInstances) {
    const entry = index.entries.get(instance.id);
    if (!entry) continue;
    const used = new Set(activeConnections(model, instance.id).map(c => c.movingConnectorId));
    usedByInstance.set(instance.id, used);
    connectionsByInstance.set(instance.id, new Set());
    for (const brick of orderedBricks) {
      const targets = connectorsByBrick.get(brick.id) ?? [];
      for (const source of entry.connectors) {
        if (used.has(source.id)) continue;
        for (const target of targets) {
          if (!contact(source, target, instance.id, brick.id, "verified") ||
            occupied(index, source, instance.id, brick.id, target)) continue;
          candidates.push({
            instanceId: instance.id,
            source,
            brickId: brick.id,
            target,
            distance: axes(source).position.distanceToSquared(axes(target).position),
            axlePair: source.sections.some(section => section.shape === "A") &&
              target.sections.some(section => section.shape === "S"),
            sequence: sequence++,
          });
        }
      }
    }
  }
  const candidatesByTarget = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const key = `${candidate.brickId}|${candidate.target.id}`;
    const group = candidatesByTarget.get(key) ?? [];
    group.push(candidate);
    candidatesByTarget.set(key, group);
  }
  for (const [key, targetCandidates] of candidatesByTarget) {
    if (targetCandidates.every(candidate => candidate.axlePair)) {
      targetCandidates.sort((a, b) => a.distance - b.distance || a.sequence - b.sequence);
    }
    for (const candidate of targetCandidates) {
      const used = usedByInstance.get(candidate.instanceId);
      if (!used || used.has(candidate.source.id) || claimedNativeConnectors.has(key)) continue;
      claimedNativeConnectors.add(key);
      used.add(candidate.source.id);
      connectionsByInstance.get(candidate.instanceId)!.add(candidate.brickId);
    }
  }

  let byBricks = nativeConnectionCaches.get(model);
  if (!byBricks) { byBricks = new WeakMap(); nativeConnectionCaches.set(model, byBricks); }
  byBricks.set(bricks, { signature, connections: connectionsByInstance });
  return [...(connectionsByInstance.get(id) ?? [])];
}

/** Only declared, actually engaged connector volumes may excuse penetration.
 * The caller must still test every surface outside these small regions.
 */
export function diagnosticMatingRegions(model: ImportedModel) {
  const cache = new WeakMap<Affine, Map<string, Connector[]>>();
  const connectors = (reference: string, matrix: Affine): Connector[] => {
    const refs = cache.get(matrix) ?? new Map<string, Connector[]>();
    cache.set(matrix, refs);
    let result = refs.get(reference);
    if (!result) {
      result = localConnections(model, reference).map(c => transformConnector(c, matrix))
        .filter((c): c is Connector => Boolean(c));
      refs.set(reference, result);
    }
    return result;
  };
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
export function hasUsableConnections(model: ImportedModel, id: string): boolean {
  return !!indexFor(model).entries.get(id)?.connectors.length;
}

/** Nearby compatible contacts are display-only suggestions; they never move
 * the part or participate in magnetic snapping. */
export function previewConnections(
  model: ImportedModel, id: string, desired: Position3, rangeStuds = CONNECTION_PREVIEW_STUDS,
): Contact[] {
  const index = indexFor(model), original = index.entries.get(id), instance = original?.instance;
  if (!instance || !original.connectors.length) return [];
  const reach = Math.max(0, Number.isFinite(rangeStuds) ? rangeStuds : CONNECTION_PREVIEW_STUDS) * 20;
  const matrix = [...instance.matrix] as Affine;
  matrix[3] = desired.x * 20; matrix[7] = -desired.y * 20; matrix[11] = desired.z * 20;
  const moving = localConnections(model, instance.reference)
    .map(c => transformConnector(c, matrix)).filter((c): c is Connector => !!c);
  const query = original.box.clone()
    .translate(new Vector3(matrix[3] - instance.matrix[3], matrix[7] - instance.matrix[7], matrix[11] - instance.matrix[11]))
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
    else for (const x of ai.flatMap(s => [s.lo * direction, s.hi * direction]))
      for (const y of bi.flatMap(s => [s.lo, s.hi])) offsets.add(y - x);
    let bestOffset: number | undefined, bestDistance = Infinity;
    const currentOffset = aa.position.clone().sub(bb.position).dot(bb.y);
    for (const offset of offsets) {
      const roll = aa.x.dot(bb.x);
      if (!profileOverlap(a, b, offset, direction, roll)) continue;
      const wanted = bb.position.clone().addScaledVector(bb.y, offset);
      const delta = wanted.clone().sub(aa.position);
      if (!withinCaptureReach(Math.hypot(delta.x, delta.z), reach) || !withinCaptureReach(Math.abs(delta.y), reach)) continue;
      const distance = Math.abs(offset - currentOffset) + delta.length() * 0.001;
      if (distance < bestDistance) { bestOffset = offset; bestDistance = distance; }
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

/** Remember verified contacts before an edit moves an imported instance. */
export function rememberExistingConnection(model: ImportedModel, id: string): void {
  const instance = indexFor(model).entries.get(id)?.instance;
  if (!instance) return;
  const contacts = activeConnections(model, id);
  if (!contacts.length) return;
  const entries = new Map(previousConnections.get(model) ?? []);
  entries.set(id, {
    reference: instance.reference,
    matrix: [...instance.matrix] as Affine,
    contacts: contacts.map(contact => ({ ...contact, state: "candidate" })),
    scene: new Map(model.instances.map(current => [current.id, {
      reference: current.reference,
      matrix: [...current.matrix] as Affine,
    }])),
  });
  previousConnections.set(model, entries);
}

/** Carry the small in-memory connection history across immutable model edits. */
export function carryPreviousConnections(from: ImportedModel, to: ImportedModel): void {
  const entries = previousConnections.get(from);
  if (entries) previousConnections.set(to, new Map([...entries].map(([id, previous]) => [id, {
    ...previous,
    validatedModel: undefined,
    restored: undefined,
  }])));
}

/** Fast guard for drag frames; full scene validation runs only near the old pose. */
export function hasPreviousConnectionNear(model: ImportedModel, id: string, desired: Position3): boolean {
  const instance = indexFor(model).entries.get(id)?.instance;
  const previous = previousConnections.get(model)?.get(id);
  if (!instance || !previous || instance.reference !== previous.reference) return false;
  return Math.hypot(
    desired.x - previous.matrix[3] / 20,
    desired.y + previous.matrix[7] / 20,
    desired.z - previous.matrix[11] / 20,
  ) <= MAGNET_CAPTURE_STUDS;
}

/** Restore a formerly verified contact when the user returns to its old pose. */
export function restoreExistingConnection(
  model: ImportedModel,
  id: string,
  desired: Position3,
): ConnectionTransform | null {
  if (!previousConnections.get(model)?.has(id)) rememberExistingConnection(model, id);
  const instance = indexFor(model).entries.get(id)?.instance;
  const previous = previousConnections.get(model)?.get(id);
  if (!instance || !previous || instance.reference !== previous.reference) return null;
  const originalPosition = {
    x: previous.matrix[3] / 20,
    y: -previous.matrix[7] / 20,
    z: previous.matrix[11] / 20,
  };
  if (Math.hypot(
    desired.x - originalPosition.x,
    desired.y - originalPosition.y,
    desired.z - originalPosition.z,
  ) > MAGNET_CAPTURE_STUDS) return null;
  if (previous.validatedModel === model) {
    return previous.restored ? {
      ...previous.restored,
      matrix: [...previous.restored.matrix] as Affine,
      contacts: previous.restored.contacts.map(contact => ({ ...contact })),
    } : null;
  }
  if (previous.scene.size !== model.instances.length || model.instances.some(current => {
    const old = previous.scene.get(current.id);
    return !old || old.reference !== current.reference ||
      (current.id !== id && !current.matrix.every((value, index) => value === old.matrix[index]));
  })) {
    previous.validatedModel = model;
    previous.restored = null;
    return null;
  }
  const restoredModel: ImportedModel = {
    ...model,
    instances: model.instances.map(current => current.id === id
      ? { ...current, matrix: [...previous.matrix] as Affine }
      : current),
  };
  const contacts = activeConnections(restoredModel, id).filter(contact =>
    previous.contacts.some(previousContact =>
      contact.targetId === previousContact.targetId &&
      contact.targetConnectorId === previousContact.targetConnectorId &&
      contact.movingConnectorId === previousContact.movingConnectorId));
  previous.validatedModel = model;
  previous.restored = contacts.length ? {
    matrix: [...previous.matrix] as Affine,
    contacts: contacts.map(contact => ({ ...contact, state: "candidate" })),
    status: "candidate",
  } : null;
  return previous.restored ? {
    ...previous.restored,
    matrix: [...previous.restored.matrix] as Affine,
    contacts: previous.restored.contacts.map(contact => ({ ...contact })),
  } : null;
}

export function snapConnection(model: ImportedModel, id: string, desired: Position3, preferredY?: number, dragSurfaces = false): ConnectionTransform | null {
  const index = indexFor(model), original = index.entries.get(id), instance = original?.instance;
  if (!instance) return null;
  if (!original?.connectors.length) return null;
  const desiredMatrix = [...instance.matrix] as Affine;
  desiredMatrix[3] = desired.x * 20; desiredMatrix[7] = -desired.y * 20; desiredMatrix[11] = desired.z * 20;
  const local = localConnections(model, instance.reference);
  let floor = -Infinity, hasMovingGeometry = false;
  try {
    const bounds = localPartBounds(model, instance.reference);
    if (!bounds.isEmpty()) {
      hasMovingGeometry = true;
      floor = Math.min(boundsIndex(model).floor, bounds.clone().applyMatrix4(worldMatrix(desiredMatrix)).min.y);
    }
  } catch {
    // LDraw connection evidence remains useful when a project has not loaded
    // the display mesh. In that case we magnetically align connectors and
    // skip only the body-level obstruction test that requires triangles.
  }
  const moving = local.map(c => transformConnector(c, desiredMatrix)).filter((c): c is Connector => !!c);
  const shift = new Vector3(desiredMatrix[3] - instance.matrix[3], desiredMatrix[7] - instance.matrix[7], desiredMatrix[11] - instance.matrix[11]);
  const query = original.box.clone().translate(shift).expandByScalar(CAPTURE_REACH_LDU);
  // Preserve collision-driven lifting for ordinary top-down dragging. Search
  // the raised destination as well, but never an unrelated overhead assembly.
  const raised = localStackedPosition(model, id, desired);
  query.union(original.box.clone().translate(shift)
    .translate(new Vector3(0, -(raised.y - desired.y) * 20, 0)).expandByScalar(CAPTURE_REACH_LDU));
  const near = neighbours(index, query, id);
  // Explicit editor tilt is an orientation constraint, not an invitation to
  // flatten the part onto the nearest stud. Translate matching rotated frames
  // only. Untilted parts retain automatic pin/axle orientation alignment.
  const preserveOrientation = !!(instance.tiltX || instance.tiltZ);
  let best: ConnectionTransform | null = null, score = Infinity;
  const tried = new Set<string>();
  for (const a of moving) for (const entry of near) for (const b of entry.connectors) {
    if (!potentialPair(a, b)) continue;
    const aa = axes(a), bb = axes(b), distance = aa.position.distanceTo(bb.position);
    const planar = aa.position.clone().sub(bb.position); planar.addScaledVector(bb.y, -planar.dot(bb.y));
    if (!withinCaptureReach(planar.length())) continue;
    if (!withinCaptureReach(distance, Math.max(a.length, b.length) + CAPTURE_REACH_LDU + Math.abs(raised.y - desired.y) * 20)) continue;
    for (const direction of [1, -1]) {
      let rotation: Matrix4;
      if (preserveOrientation) {
        if (!(a.family === "generic" && a.placement === "free" && b.placement === "free") &&
          aa.y.dot(bb.y) * direction < 1 - EPS) continue;
        rotation = new Matrix4();
      } else if (a.family === "generic" && a.placement === "free" && b.placement === "free") rotation = new Matrix4();
      else if (a.family === "generic") {
        rotation = matrix4(b.frame).setPosition(0, 0, 0).multiply(matrix4(a.frame).setPosition(0, 0, 0).invert());
      } else rotation = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(aa.y, bb.y.clone().multiplyScalar(direction)));
      if (!preserveOrientation && a.sections.some(s => ["A", "S"].includes(s.shape)) && b.sections.some(s => ["A", "S"].includes(s.shape))) {
        const x = aa.x.clone().transformDirection(rotation);
        const angle = Math.atan2(bb.y.dot(x.clone().cross(bb.x)), x.dot(bb.x));
        const correction = angle - Math.round(angle / (Math.PI / 2)) * Math.PI / 2;
        rotation.premultiply(new Matrix4().makeRotationAxis(bb.y, correction));
      }
      const offsets = new Set<number>();
      const ai = intervals(a), bi = intervals(b);
      if (a.family === "generic") offsets.add(0);
      else {
        for (const x of ai.flatMap(s => [s.lo * direction, s.hi * direction])) for (const y of bi.flatMap(s => [s.lo, s.hi])) offsets.add(y - x);
        if (a.slide || b.slide) offsets.add(aa.position.clone().sub(bb.position).dot(bb.y));
      }
      for (const offset of offsets) {
        const roll = aa.x.clone().transformDirection(rotation).dot(bb.x);
        if (!profileOverlap(a, b, offset, direction, roll)) continue;
        const wanted = bb.position.clone().addScaledVector(bb.y, offset);
        const delta = wanted.clone().sub(aa.position);
        const horizontal = Math.hypot(delta.x, delta.z), vertical = Math.abs(delta.y);
        if (!withinCaptureReach(horizontal) ||
          !withinCaptureReach(vertical, CAPTURE_REACH_LDU + Math.abs(raised.y - desired.y) * 20)) continue;
        // Rotate about the moving connector, never the model origin.
        const sourceConnector = local.find(c => c.id === a.id)!;
        const transform = rotation.clone().multiply(matrix4(desiredMatrix).setPosition(0, 0, 0));
        const anchor = new Vector3(sourceConnector.frame[3], sourceConnector.frame[7], sourceConnector.frame[11]).applyMatrix4(transform);
        // Cancel connector-local offsets before adding the target's original
        // translation. (3.4 + 10) - 10 must not mutate an exact imported 3.4.
        const targetSource = localConnections(model, entry.instance.reference).find(c => c.id === b.id)!;
        const targetAnchor = new Vector3(targetSource.frame[3], targetSource.frame[7], targetSource.frame[11])
          .applyMatrix4(matrix4(entry.instance.matrix).setPosition(0, 0, 0));
        transform.setPosition(targetAnchor.addScaledVector(bb.y, offset).sub(anchor)
          .add(new Vector3(entry.instance.matrix[3], entry.instance.matrix[7], entry.instance.matrix[11])));
        const matrix = affine(transform);
        if (preserveOrientation) {
          // Preserve even the exact imported basis coefficients.
          for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) matrix[i] = desiredMatrix[i];
        }
        const key = matrix.map(n => n.toFixed(5)).join(",");
        if (tried.has(key)) continue; tried.add(key);
        const transformed = local.map(c => transformConnector(c, matrix)).filter((c): c is Connector => !!c);
        const contacts = allContacts(transformed, near, id, "candidate");
        if (!contacts.length || contacts.some(c => {
          const target = near.find(e => e.id === c.targetId)!.connectors.find(v => v.id === c.targetConnectorId)!;
          const source = transformed.find(v => v.id === c.movingConnectorId)!;
          return occupied(index, target, c.targetId, id, source);
        }) || hasMovingGeometry && obstructed(model, id, matrix, contacts, transformed, near, floor, dragSurfaces)) continue;
        // Lifting expands the search range, not the preferred landing plane:
        // a valid intermediate mating position must not lose to the top shelf.
        const cost = horizontal + Math.abs(matrix[7] + (preferredY ?? desired.y) * 20) * 0.05 +
          (1 - Math.abs(aa.y.dot(bb.y))) * 0.5 - contacts.length * 0.002;
        if (cost < score) { score = cost; best = { matrix, contacts, status: "candidate" }; }
      }
    }
  }
  return best;
}

export function constructionTransform(
  model: ImportedModel, id: string, desired: Position3, snapToWholeStudFloor = false,
): ConnectionTransform {
  const snap = snapConnection(model, id, desired);
  if (snap) return snap;
  const instance = indexFor(model).entries.get(id)!.instance;
  const bounds = snapToWholeStudFloor ? stackingBounds(model).get(id) : undefined;
  // A missed connection must not replace deliberate tilted placement with
  // axis-aligned grid rounding or whole-box automatic lifting.
  const position = instance.tiltX || instance.tiltZ ? desired :
    localStackedPosition(model, id, {
      ...desired,
      x: snapToWholeStudFloor
        ? snapFloorCoordinate(desired.x, bounds?.min.x ?? instance.matrix[3] / 20, instance.matrix[3] / 20)
        : Math.round(desired.x * 2) / 2,
      z: snapToWholeStudFloor
        ? snapFloorCoordinate(desired.z, bounds?.min.z ?? instance.matrix[11] / 20, instance.matrix[11] / 20)
        : Math.round(desired.z * 2) / 2,
    });
  const matrix = [...instance.matrix] as Affine;
  matrix[3] = position.x * 20; matrix[7] = -position.y * 20; matrix[11] = position.z * 20;
  return { matrix, contacts: [], status: hasUsableConnections(model, id) ? "unconnected" : "no-data" };
}

function floorGridPosition(model: ImportedModel, id: string, desired: Position3): Position3 {
  const instance = indexFor(model).entries.get(id)?.instance;
  if (!instance || instance.tiltX || instance.tiltZ) return desired;
  const bounds = stackingBounds(model).get(id);
  const originX = instance.matrix[3] / 20, originZ = instance.matrix[11] / 20;
  return {
    ...desired,
    x: snapFloorCoordinate(desired.x, bounds?.min.x ?? originX, originX),
    z: snapFloorCoordinate(desired.z, bounds?.min.z ?? originZ, originZ),
  };
}

/** Per-gesture latch: immutable model identity invalidates it automatically.
 * The raw pointer anchor, not an automatically lifted height, controls release.
 * No document state is mutated until the editor commits the final transform. */
export interface MagneticLatch {
  model: ImportedModel;
  id: string;
  anchor: Position3;
  transform: ConnectionTransform;
}
export function magneticConstructionTransform(
  model: ImportedModel, id: string, desired: Position3, latch?: MagneticLatch, snapToWholeStudFloor = false,
  dragSurfaces = false,
): { transform: ConnectionTransform; latch?: MagneticLatch } {
  if (latch?.model === model && latch.id === id) {
    const matrix = latch.transform.matrix;
    const distance = Math.hypot(desired.x - matrix[3] / 20, desired.z - matrix[11] / 20);
    if (distance <= MAGNET_RELEASE_STUDS && Math.abs(desired.y - latch.anchor.y) <= MAGNET_RELEASE_STUDS) {
      return { transform: latch.transform, latch };
    }
  }
  const target = snapToWholeStudFloor && dragSurfaces ? floorGridPosition(model, id, desired) : desired;
  const surfaceSnap = dragSurfaces ? snapConnection(model, id, target, target.y, true) : null;
  const clearMatrix = dragSurfaces && !surfaceSnap ? dragClearance(model, id)?.(target) : undefined;
  const transform: ConnectionTransform = surfaceSnap ?? (clearMatrix
    ? { matrix: clearMatrix, contacts: [], status: hasUsableConnections(model, id) ? "unconnected" : "no-data" }
    : constructionTransform(model, id, target, snapToWholeStudFloor));
  return { transform, latch: transform.contacts.length ? { model, id, anchor: { ...desired }, transform } : undefined };
}

export interface FlexEndpointSnap {
  worldScene: [number, number, number];
  /** Outward unit axis of the snapped stud/pin/connector in Three.js scene space. */
  axisWorldScene?: [number, number, number];
  targetId: string;
  connectorId: string;
}

export interface FlexSnapPointer {
  camera: Camera;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  maxScreenPx?: number;
}

/**
 * Magnetically snap a flexible part's endpoint (in Three.js scene stud coordinates)
 * to the nearest connector on any other visible part or native brick.
 * When `pointer` is supplied, matches connectors directly under the user's cursor/finger
 * across all 3D depths (preferring top/male studs & pins and frontmost visible connectors),
 * falling back to 3D proximity around `worldScenePoint`.
 */
export function snapFlexEndpoint(
  model: ImportedModel | undefined,
  bricks: readonly Brick[],
  flexId: string,
  worldScenePoint: Vector3,
  offsetY: number,
  hiddenIds?: ReadonlySet<string>,
  reachStuds = 1.25,
  pointer?: FlexSnapPointer,
): FlexEndpointSnap | null {
  if (pointer && pointer.width > 0 && pointer.height > 0) {
    const maxPx = pointer.maxScreenPx ?? 48;
    const maxPxSq = maxPx * maxPx;
    pointer.camera.updateMatrixWorld();
    const camPos = new Vector3();
    pointer.camera.getWorldPosition(camPos);
    const tmp = new Vector3();
    const worldVec = new Vector3();
    let bestScore = Infinity;
    let bestScreen: FlexEndpointSnap | null = null;

    const considerWorldScene = (
      wx: number,
      wy: number,
      wz: number,
      targetId: string,
      connectorId: string,
      axisScene?: [number, number, number],
      priorityBonus = 0,
    ) => {
      worldVec.set(wx, wy, wz);
      tmp.copy(worldVec).project(pointer.camera);
      if (tmp.z < -1 || tmp.z > 1) return;
      const sx = (tmp.x * 0.5 + 0.5) * pointer.width;
      const sy = (-tmp.y * 0.5 + 0.5) * pointer.height;
      const dx = sx - pointer.screenX;
      const dy = sy - pointer.screenY;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxPxSq) return;
      // Primary: closeness to pointer in pixels; tie-break: closer to camera in world studs + stud/pin preference.
      const camDist = camPos.distanceTo(worldVec);
      const score = Math.sqrt(distSq) + camDist * 0.35 - priorityBonus;
      if (score < bestScore) {
        bestScore = score;
        bestScreen = {
          worldScene: [wx, wy, wz],
          ...(axisScene ? { axisWorldScene: axisScene } : {}),
          targetId,
          connectorId,
        };
      }
    };

    if (model) {
      const idx = indexFor(model);
      for (const entry of idx.entries.values()) {
        if (entry.id === flexId || hiddenIds?.has(entry.id) || entry.connectors.length === 0) continue;
        for (const connector of entry.connectors) {
          const f = connector.frame;
          const axisLdu = new Vector3(f[1], f[5], f[9]);
          const axisLen = axisLdu.length();
          let axisScene: [number, number, number] | undefined;
          if (axisLen > 1e-4) {
            axisLdu.divideScalar(axisLen);
            // In LDraw SNAP_CYL, a non-centered stud/pin extends from y = 0 to y = -length
            // (along -Y of connector.frame). So outward in LDraw is -axisLdu;
            // converting LDraw -> Three.js scene (flip Y) yields (-x, +y, -z).
            axisScene = [-axisLdu.x, axisLdu.y, -axisLdu.z];
          }
          // Strongly prefer male studs / upward-facing connectors over underside anti-studs.
          const isMale = connector.gender === "M";
          const bonus = isMale ? 8 : 0;
          considerWorldScene(f[3] / 20, -f[7] / 20 + offsetY, f[11] / 20, entry.id, connector.id, axisScene, bonus);
          if (connector.length > 4 && axisLen > 1e-4) {
            const lo = connector.centered ? -connector.length * 0.5 : 0;
            const hi = connector.centered ? connector.length * 0.5 : connector.length;
            for (const endOffset of [lo, hi]) {
              if (Math.abs(endOffset) < 1e-3) continue;
              const px = f[3] + axisLdu.x * endOffset;
              const py = f[7] + axisLdu.y * endOffset;
              const pz = f[11] + axisLdu.z * endOffset;
              considerWorldScene(px / 20, -py / 20 + offsetY, pz / 20, entry.id, connector.id, axisScene, bonus);
            }
          }
        }
      }
    }

    for (const brick of bricks) {
      if (brick.id === flexId || hiddenIds?.has(brick.id)) continue;
      const def = BRICK_DEFINITIONS[brick.type];
      const mat = matrix4(brickLDrawMatrix(brick));
      const upLdu = new Vector3(0, -1, 0).transformDirection(mat);
      const axisScene: [number, number, number] = [upLdu.x, -upLdu.y, upLdu.z];
      for (let sx = 0; sx < def.studsX; sx++) {
        for (let sz = 0; sz < def.studsZ; sz++) {
          const lx = (sx - (def.studsX - 1) / 2) * 20;
          const lz = (sz - (def.studsZ - 1) / 2) * 20;
          const studLdu = new Vector3(lx, 0, lz).applyMatrix4(mat);
          considerWorldScene(studLdu.x / 20, -studLdu.y / 20, studLdu.z / 20, brick.id, `stud-${sx}-${sz}`, axisScene, 8);
        }
      }
    }

    if (bestScreen) return bestScreen;
  }

  const reachLdu = reachStuds * 20;
  const queryLdu = new Vector3(
    worldScenePoint.x * 20,
    -(worldScenePoint.y - offsetY) * 20,
    worldScenePoint.z * 20,
  );
  let bestDistSq = reachLdu * reachLdu;
  let best: FlexEndpointSnap | null = null;

  if (model) {
    const idx = indexFor(model);
    const searchBox = new Box3(
      queryLdu.clone().addScalar(-reachLdu),
      queryLdu.clone().addScalar(reachLdu),
    );
    const candidates = new Set<Entry>(idx.wide);
    buckets(searchBox, key => {
      for (const entry of idx.cells.get(key) ?? []) candidates.add(entry);
    });
    for (const entry of candidates) {
      if (entry.id === flexId || hiddenIds?.has(entry.id)) continue;
      if (!entry.box.intersectsBox(searchBox)) continue;
      for (const connector of entry.connectors) {
        const f = connector.frame;
        const origin = new Vector3(f[3], f[7], f[11]);
        let candidatePoint = origin;
        if (connector.length > 4) {
          const axis = new Vector3(f[1], f[5], f[9]);
          const axisLen = axis.length();
          if (axisLen > 1e-4) {
            axis.divideScalar(axisLen);
            const lo = connector.centered ? -connector.length * 0.5 : 0;
            const hi = connector.centered ? connector.length * 0.5 : connector.length;
            const proj = Math.max(lo, Math.min(hi, queryLdu.clone().sub(origin).dot(axis)));
            candidatePoint = origin.clone().addScaledVector(axis, proj);
          }
        }
        const distSq = queryLdu.distanceToSquared(candidatePoint);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          best = {
            worldScene: [candidatePoint.x / 20, -candidatePoint.y / 20 + offsetY, candidatePoint.z / 20],
            targetId: entry.id,
            connectorId: connector.id,
          };
        }
      }
    }
  }

  for (const brick of bricks) {
    if (brick.id === flexId || hiddenIds?.has(brick.id)) continue;
    const def = BRICK_DEFINITIONS[brick.type];
    const m = brickLDrawMatrix(brick);
    const mat = matrix4(m);
    for (let sx = 0; sx < def.studsX; sx++) {
      for (let sz = 0; sz < def.studsZ; sz++) {
        const lx = (sx - (def.studsX - 1) / 2) * 20;
        const lz = (sz - (def.studsZ - 1) / 2) * 20;
        const studLdu = new Vector3(lx, 0, lz).applyMatrix4(mat);
        const distSq = queryLdu.distanceToSquared(studLdu);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          best = {
            worldScene: [studLdu.x / 20, -studLdu.y / 20, studLdu.z / 20],
            targetId: brick.id,
            connectorId: `stud-${sx}-${sz}`,
          };
        }
      }
    }
  }

  return best;
}
