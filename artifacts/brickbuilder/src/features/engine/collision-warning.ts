import { BRICK_DEFINITIONS, BRICK_HEIGHT, type Brick } from "../editor/model";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import { Box3, Euler, Matrix3, Matrix4, Vector3 } from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";
import {
  importedBrickWarningQuery, importedDepthQuery, importedWarningQuery, type CollisionResult,
} from "./imported-collision";
import { BUILDING_SLACK, createSlackTest } from "./collision-slack";
import { localPartBounds } from "./stacking";
import { worldMatrix } from "./ldraw-geometry";
import { CollisionPairIndex, type CollisionEntry, type CollisionPair } from "./collision-pairs";
import { collisionSourceSignature } from "./collision-sources";
import { diagnosticMatingRegions, nearMissMovements } from "../connections/engine";
import { candidates } from "@workspace/ldraw-source";
import { referenceLine } from "../formats/ldraw/parser";
import { geometryReferenceFor } from "../formats/geometry-fallback";

export type { CollisionPair };

export interface CollisionWarnings {
  boxes: Map<string, Box3>;
  pairs: CollisionPair[];
  uncertain: boolean;
  uncertainIds: string[];
}

export interface CollisionProgress {
  phase: "snapshot" | "preparing" | "checking";
  percent: number;
}

function warningVolume(brick: Brick) {
  const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type];
  const { tiltX = 0, tiltZ = 0 } = brick as Brick & { tiltX?: number; tiltZ?: number };
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(
    tiltX * Math.PI / 180, brick.rotation * Math.PI / 180, tiltZ * Math.PI / 180, "XYZ",
  ));
  const matrix = rotation.clone().setPosition(brick.x, brick.y, brick.z);
  const half = new Vector3(studsX / 2, BRICK_HEIGHT / 2, studsZ / 2);
  return {
    bounds: new Box3(half.clone().negate(), half.clone()).translate(new Vector3(0, BRICK_HEIGHT / 2, 0)).applyMatrix4(matrix),
    // Shrink only by contact tolerance, so rotated face contact is not penetration.
    solid: new OBB(new Vector3(0, BRICK_HEIGHT / 2, 0).applyMatrix4(matrix),
      half.clone().addScalar(-0.00001), new Matrix3().setFromMatrix4(rotation)),
    // Two of these overlap only beyond the building slack.
    core: new OBB(new Vector3(0, BRICK_HEIGHT / 2, 0).applyMatrix4(matrix),
      half.clone().addScalar(-BUILDING_SLACK / 40), new Matrix3().setFromMatrix4(rotation)),
  };
}

/** Pairwise check for imported parts. Overlap within the building slack is
 * contact. Equal parts in equal relative positions are examined only once.
 */
function importedPairCheck(model: ImportedModel) {
  const query = importedWarningQuery(model), deep = importedDepthQuery(model, BUILDING_SLACK);
  const regions = diagnosticMatingRegions(model), snaps = nearMissMovements(model, BUILDING_SLACK);
  const yields = createSlackTest(), known = new Map<string, CollisionResult>();
  const relative = new Matrix4();
  return (a: ImportedInstance, b: ImportedInstance): CollisionResult => {
    relative.copy(worldMatrix(a.matrix)).invert().multiply(worldMatrix(b.matrix));
    const key = `${a.reference}|${b.reference}|${relative.elements.map(n => Math.round(n * 1e4)).join()}`;
    const previous = known.get(key);
    if (previous) return previous;
    const exempt = (matrix: Affine) => {
      let allowed: ((point: Vector3) => boolean) | undefined;
      return (point: Vector3) => (allowed ??= regions(a.reference, a.matrix, b.reference, matrix))(point);
    };
    const at = (matrix: Affine, clearanceOnly = false) =>
      query(a.reference, a.matrix, b.reference, matrix, exempt(matrix), clearanceOnly);
    let result = at(b.matrix);
    if (result !== "clear" && !deep(a.reference, a.matrix, b.reference, b.matrix, exempt(b.matrix)) &&
      yields(a.matrix, b.matrix, matrix => at(matrix, true), snaps(a.reference, a.matrix, b.reference, b.matrix))) result = "clear";
    known.set(key, result);
    return result;
  };
}

/** The same decision for an imported part beside a brick placed in the editor. */
function importedBrickCheck(model: ImportedModel) {
  const query = importedBrickWarningQuery(model), yields = createSlackTest();
  return (reference: string, matrix: Affine, solid: OBB): CollisionResult => {
    const result = query(reference, matrix, solid);
    if (result === "clear") return result;
    // Rows of the brick's rotation in LDU, where Y points down.
    const r = solid.rotation.elements;
    const own: Affine = [r[0], r[3], r[6], 0, -r[1], -r[4], -r[7], 0, r[2], r[5], r[8], 0];
    return yields(matrix, own, ([, , , x, , , , y, , , , z]) => {
      const moved = new OBB(solid.center.clone().add(new Vector3(x, -y, z).divideScalar(20)), solid.halfSize, solid.rotation);
      return query(reference, matrix, moved, undefined, true);
    }) ? "clear" : result;
  };
}

/** Full initial coverage, then only changed entries and their spatial neighbors.
 * Bounds select candidates; only positive geometric evidence produces warnings.
 */
export async function collisionWarnings(
  bricks: Brick[], model: ImportedModel | undefined, signal: AbortSignal, importedOffset?: number,
  onProgress?: (progress: CollisionProgress) => void,
  index = new CollisionPairIndex(),
): Promise<CollisionWarnings> {
  signal.throwIfAborted();
  onProgress?.({ phase: "preparing", percent: 0 });
  const total = new Box3();
  const entries: CollisionEntry[] = [];
  const signatures = new Map<string, string>();
  const incompleteIds = new Set<string>();
  let slice = performance.now(), prepared = 0;
  for (const instance of model?.instances ?? []) {
    if (signal.aborted) throw abortError();
    if (++prepared % 32 === 0 || performance.now() - slice > 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      slice = performance.now();
      signal.throwIfAborted();
      onProgress?.({ phase: "preparing", percent: 100 * prepared / model!.instances.length });
    }
    if (instance.part.status !== "resolved") { incompleteIds.add(instance.id); continue; }
    let source = signatures.get(instance.reference);
    if (!source) {
      source = collisionSourceSignature(model!, instance.reference);
      signatures.set(instance.reference, source);
    }
    const signature = JSON.stringify(["imported", source, instance.matrix]);
    try {
      const box = index.cachedBounds(instance.id, signature) ??
        localPartBounds(model!, instance.reference).clone().applyMatrix4(worldMatrix(instance.matrix));
      if (box.isEmpty()) { incompleteIds.add(instance.id); continue; }
      entries.push({ id: instance.id, signature, box });
      total.union(box);
    } catch { incompleteIds.add(instance.id); }
  }
  const offset = model ? importedOffset ?? (total.isEmpty() ? 0 : Math.max(0, -total.min.y)) : 0;
  const volumes = new Map(bricks.map(brick => [brick.id, warningVolume(brick)]));
  for (const brick of bricks) {
    const tilt = brick as Brick & { tiltX?: number; tiltZ?: number };
    const volume = volumes.get(brick.id)!;
    volume.bounds.translate(new Vector3(0, -offset, 0));
    volume.solid.center.y -= offset;
    volume.core.center.y -= offset;
    entries.push({ id: brick.id, box: volume.bounds, signature: JSON.stringify([
      "brick", brick.type, brick.x, brick.y - offset, brick.z, brick.rotation, tilt.tiltX ?? 0, tilt.tiltZ ?? 0,
    ]) });
  }
  const instances = new Map(model?.instances.map(instance => [instance.id, instance]));
  const query = model ? importedPairCheck(model) : null;
  const brickQuery = model ? importedBrickCheck(model) : null;
  const result = await index.update(entries, (id, otherId) => {
    const a = instances.get(id), b = instances.get(otherId);
    if (a && b && query) return query(a, b);
    if (a && volumes.has(otherId) && brickQuery) return brickQuery(a.reference, a.matrix, volumes.get(otherId)!.solid);
    if (b && volumes.has(id) && brickQuery) return brickQuery(b.reference, b.matrix, volumes.get(id)!.solid);
    if (volumes.has(id) && volumes.has(otherId)) {
      return volumes.get(id)!.core.intersectsOBB(volumes.get(otherId)!.core) ? "overlap" : "clear";
    }
    return "unknown";
  }, signal, percent => onProgress?.({ phase: "checking", percent }));
  const uncertainIds = [...new Set([...incompleteIds, ...result.uncertainIds])].sort();
  return { boxes: result.boxes, pairs: result.pairs, uncertain: uncertainIds.length > 0, uncertainIds };
}

interface WorkerCollisionResult {
  boxes: [string, [number, number, number], [number, number, number]][];
  pairs?: CollisionPair[];
  uncertain: boolean;
  uncertainIds: string[];
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

/** Keep only the geometry dependencies the checker needs before transferring
 * the model. This avoids cloning unrelated archive data and library resources.
 */
export async function collisionModelSnapshot(
  model: ImportedModel,
  signal: AbortSignal,
  onProgress?: (progress: CollisionProgress) => void,
  previous?: { model: ImportedModel; snapshot: ImportedModel },
): Promise<ImportedModel> {
  const resources: ImportedModel["resources"] = previous?.model.resources === model.resources &&
    JSON.stringify(previous.model.geometryFallbacks) === JSON.stringify(model.geometryFallbacks)
    ? { ...previous.snapshot.resources } : {};
  const pending: string[] = [];
  const instances: ImportedModel["instances"] = [];
  let work = 0, sliceStart = performance.now(), progressUnits = 0, totalWork = 1;
  const reportProgress = (percent: number) => {
    if (!signal.aborted) onProgress?.({ phase: "snapshot", percent: Math.min(100, percent) });
  };
  const checkpoint = async (report = true) => {
    if (signal.aborted) throw abortError();
    if (++work % 128 === 0 || performance.now() - sliceStart > 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (signal.aborted) throw abortError();
      sliceStart = performance.now();
      if (report) reportProgress(2 + 97 * Math.min(progressUnits / totalWork, 1));
    }
  };
  const resourcePaths = Object.keys(model.resources);
  let estimatedContentLength = 0;
  for (let index = 0; index < resourcePaths.length; index++) {
    estimatedContentLength += model.resources[resourcePaths[index]].content.length;
    await checkpoint(false);
    if (work % 128 === 0) reportProgress(2 * ((index + 1) / resourcePaths.length));
  }
  totalWork = Math.max(1, model.instances.length + estimatedContentLength);
  for (const instance of model.instances) {
    instances.push({
      id: instance.id,
      reference: instance.reference,
      colorCode: instance.colorCode,
      matrix: [...instance.matrix] as typeof instance.matrix,
      sourcePath: [],
      part: { ldrawId: instance.part.ldrawId, status: instance.part.status },
    });
    if (instance.part.status === "resolved") pending.push(geometryReferenceFor(model, instance.reference));
    progressUnits++;
    await checkpoint();
  }
  while (pending.length) {
    await checkpoint();
    progressUnits++;
    const reference = pending.pop()!;
    let path: string | undefined;
    try { path = candidates(reference).find(candidate => Object.hasOwn(model.resources, candidate)); }
    catch { continue; }
    if (!path || Object.hasOwn(resources, path)) continue;
    const source = model.resources[path];
    // Source licensing distinguishes authoritative project meshes from library
    // geometry with a format-specific local origin.
    resources[path] = {
      content: source.content, license: source.license,
      ...(source.sha256 ? { sha256: source.sha256 } : {}),
    } as ImportedModel["resources"][string];
    let start = 0;
    while (start < source.content.length) {
      const newline = source.content.indexOf("\n", start);
      const end = newline < 0 ? source.content.length : newline;
      const line = source.content.slice(start, end);
      progressUnits += end - start + (newline < 0 ? 0 : 1);
      start = end + 1;
      if (/^\s*1\s/.test(line)) {
        try { pending.push(referenceLine(line).reference); } catch { /* Invalid lines are handled as unknown by the worker. */ }
      }
      await checkpoint();
    }
  }
  reportProgress(100);
  return {
    version: 1,
    format: model.format,
    sourceName: model.sourceName,
    originalBytes: [],
    sourceText: "",
    root: model.root,
    sections: {},
    instances,
    issues: [],
    resources,
    geometryFallbacks: model.geometryFallbacks,
    legalDocuments: [],
  };
}

/** Run the optional diagnostic off the UI thread. Terminating the dedicated
 * worker makes cancellation immediate, even during a synchronous geometry
 * compilation, connection-index build, or narrow-phase query.
 */
export async function collisionWarningsInWorker(
  bricks: Brick[], model: ImportedModel | undefined, signal: AbortSignal, importedOffset?: number,
  onProgress?: (progress: CollisionProgress) => void,
): Promise<CollisionWarnings> {
  if (signal.aborted) throw abortError();
  onProgress?.({ phase: "preparing", percent: 0 });
  // Non-browser test and server environments have no Worker implementation.
  if (typeof Worker === "undefined") return collisionWarnings(bricks, model, signal, importedOffset, onProgress);
  if (model) onProgress?.({ phase: "snapshot", percent: 0 });
  const snapshot = model ? await collisionModelSnapshot(model, signal, onProgress) : undefined;
  if (signal.aborted) throw abortError();

  const worker = new Worker(new URL("./collision-warning.worker.ts", import.meta.url), { type: "module" });
  return new Promise<CollisionWarnings>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      callback();
    };
    const onAbort = () => finish(() => reject(abortError()));
    signal.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerCollisionResult | { progress: CollisionProgress } | { error: { name: string; message: string } }>) => {
      const result = event.data;
      if ("progress" in result) {
        if (!signal.aborted) onProgress?.(result.progress);
        return;
      }
      if ("error" in result) {
        finish(() => reject(Object.assign(new Error(result.error.message), { name: result.error.name })));
        return;
      }
      finish(() => resolve({
        boxes: new Map(result.boxes.map(([id, min, max]) => [id, new Box3(new Vector3(...min), new Vector3(...max))])),
        pairs: result.pairs ?? [],
        uncertain: result.uncertain,
        uncertainIds: result.uncertainIds ?? [],
      }));
    };
    worker.onerror = event => finish(() => reject(new Error(event.message || "Collision worker failed")));
    worker.onmessageerror = () => finish(() => reject(new Error("Collision worker response could not be read")));
    worker.postMessage({ bricks, model: snapshot, importedOffset });
  });
}
