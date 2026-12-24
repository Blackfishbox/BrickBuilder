import { Box3, Matrix4, Vector3 } from "three";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import type { Brick } from "../editor/model";
import { stackingBounds } from "../engine/stacking";
import { transformConnector } from "./description";
import { localConnections } from "./local-connections";
import { axes } from "./profiles";
import type { Connector, Contact, ConnectionTransform } from "./types";

/** A stud pitch is 20 LDU. */
export const MAGNET_CAPTURE_STUDS = 0.75;
export const MAGNET_RELEASE_STUDS = 0.95;
export const CONNECTION_PREVIEW_STUDS = 1.5;
export const CELL = 80;
export const CAPTURE_REACH_LDU = MAGNET_CAPTURE_STUDS * 20;
export const EPS = 1e-4;
export const MAX_CONTACTS = 64;
export const MAX_PREVIEWS = 12;
export const CONTACT_POSITION_TOLERANCE = 0.05;

export interface Entry { id: string; instance: ImportedInstance; connectors: Connector[]; box: Box3 }
export interface Index {
  resources: ImportedModel["resources"];
  entries: Map<string, Entry>;
  cells: Map<string, Set<Entry>>;
  wide: Entry[];
  instances: ImportedInstance[];
  transforms: Affine[];
}
export interface BoundsIndex {
  resources: ImportedModel["resources"];
  cells: Map<string, string[]>;
  columns: Map<string, string[]>;
  wide: string[];
  floor: number;
}
export interface PreviousConnection {
  reference: string;
  matrix: Affine;
  contacts: Contact[];
  scene: Map<string, { reference: string; matrix: Affine }>;
  validatedModel?: ImportedModel;
  restored?: ConnectionTransform | null;
}

export const indexes = new WeakMap<ImportedModel, Index>();
export const selectedCache = new WeakMap<ImportedModel, Map<string, {
  resources: ImportedModel["resources"];
  contacts: Contact[];
}>>();
export const previousConnections = new WeakMap<ImportedModel, Map<string, PreviousConnection>>();
export const nativeConnectionCaches = new WeakMap<
  ImportedModel,
  WeakMap<readonly Brick[], {
    signature: string;
    connections: Map<string, Set<string>>;
  }>
>();
export const boundsCaches = new WeakMap<ImportedModel, BoundsIndex>();

export function buckets(box: Box3, visit: (key: string) => void): void {
  for (let x = Math.floor(box.min.x / CELL); x <= Math.floor(box.max.x / CELL); x++)
    for (let y = Math.floor(box.min.y / CELL); y <= Math.floor(box.max.y / CELL); y++)
      for (let z = Math.floor(box.min.z / CELL); z <= Math.floor(box.max.z / CELL); z++) visit(`${x}:${y}:${z}`);
}

export function indexFor(model: ImportedModel): Index {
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
    // Connector descriptions can come from pinned source data even when the
    // visible part mesh is not installed.
    const connectors = localConnections(model, instance.reference)
      .map(connector => transformConnector(connector, instance.matrix))
      .filter((connector): connector is Connector => !!connector);
    const box = new Box3();
    for (const connector of connectors) {
      const { position, y } = axes(connector);
      box.expandByPoint(position);
      box.expandByPoint(position.clone().addScaledVector(y, connector.centered ? connector.length / 2 : 0));
      box.expandByPoint(position.clone().addScaledVector(y, connector.centered ? -connector.length / 2 : -connector.length));
    }
    const entry = { id: instance.id, instance, connectors, box };
    index.entries.set(instance.id, entry);
    if (box.isEmpty()) continue;
    const size = box.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 512) index.wide.push(entry);
    else buckets(box, key => {
      const set = index.cells.get(key) ?? new Set<Entry>();
      set.add(entry);
      index.cells.set(key, set);
    });
  }
  indexes.set(model, index);
  return index;
}

export function neighbours(index: Index, box: Box3, id: string): Entry[] {
  const result = new Set<Entry>(index.wide.filter(entry => entry.id !== id));
  const size = box.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
  // An enormous or malformed part is not a reason to scan the entire model.
  if (size.x * size.y * size.z > 1024) return [...result];
  buckets(box, key => {
    for (const entry of index.cells.get(key) ?? []) if (entry.id !== id) result.add(entry);
  });
  return [...result];
}

export function positiveOverlap(a: Box3, b: Box3): boolean {
  return a.min.x < b.max.x - EPS && a.max.x > b.min.x + EPS && a.min.y < b.max.y - EPS &&
    a.max.y > b.min.y + EPS && a.min.z < b.max.z - EPS && a.max.z > b.min.z + EPS;
}

export function boundsIndex(model: ImportedModel): BoundsIndex {
  const old = boundsCaches.get(model);
  if (old?.resources === model.resources) return old;
  const index: BoundsIndex = {
    resources: model.resources,
    cells: new Map(),
    columns: new Map(),
    wide: [],
    floor: 0,
  };
  for (const [id, box] of stackingBounds(model)) {
    index.floor = Math.min(index.floor, box.min.y);
    const b = box.clone().applyMatrix4(new Matrix4().makeScale(20, -20, 20));
    const size = b.getSize(new Vector3()).divideScalar(CELL).addScalar(2);
    if (size.x * size.y * size.z > 512) index.wide.push(id);
    else {
      buckets(b, key => {
        const ids = index.cells.get(key) ?? [];
        ids.push(id);
        index.cells.set(key, ids);
      });
      for (let x = Math.floor(b.min.x / CELL); x <= Math.floor(b.max.x / CELL); x++)
        for (let z = Math.floor(b.min.z / CELL); z <= Math.floor(b.max.z / CELL); z++) {
          const key = `${x}:${z}`, ids = index.columns.get(key) ?? [];
          ids.push(id);
          index.columns.set(key, ids);
        }
    }
  }
  boundsCaches.set(model, index);
  return index;
}
