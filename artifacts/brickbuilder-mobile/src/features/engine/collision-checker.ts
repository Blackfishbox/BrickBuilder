import { Box3, Vector3 } from "three";
import type { Brick } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { collisionModelSnapshot, collisionWarnings, type CollisionPair, type CollisionProgress, type CollisionWarnings } from "./collision-warning";
import { CollisionPairIndex } from "./collision-pairs";

interface Response {
  requestId: number;
  progress?: CollisionProgress;
  error?: { name: string; message: string };
  boxes?: [string, [number, number, number], [number, number, number]][];
  pairs?: CollisionPair[];
  uncertain?: boolean;
  uncertainIds?: string[];
}
const aborted = () => new DOMException("Aborted", "AbortError");

/** One checker per open project, including its last fully checked neighborhoods. */
export function createCollisionChecker() {
  let worker: Worker | undefined, sequence = 0, generation = 0;
  let snapshot: { model: ImportedModel; snapshot: ImportedModel } | undefined;
  let fallback = new CollisionPairIndex(), queue = Promise.resolve<unknown>(undefined);
  const controllers = new Set<AbortController>();
  const requests = new Map<number, {
    finish: (error?: Error, result?: CollisionWarnings) => void;
    progress?: (progress: CollisionProgress) => void;
  }>();
  function stop(error: Error = aborted()) {
    worker?.terminate(); worker = undefined;
    for (const request of [...requests.values()]) request.finish(error);
  }
  function getWorker() {
    if (worker) return worker;
    worker = new Worker(new URL("./collision-warning.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<Response>) => {
      const data = event.data, request = requests.get(data.requestId);
      if (!request) return;
      if (data.progress) { request.progress?.(data.progress); return; }
      if (data.error) request.finish(Object.assign(new Error(data.error.message), { name: data.error.name }));
      else if (data.boxes) request.finish(undefined, {
        boxes: new Map(data.boxes.map(([id, min, max]) => [id, new Box3(new Vector3(...min), new Vector3(...max))])),
        pairs: data.pairs ?? [],
        uncertain: Boolean(data.uncertain),
        uncertainIds: data.uncertainIds ?? [],
      });
      else request.finish(new Error("Collision worker returned no result"));
    };
    worker.onerror = event => stop(new Error(event.message || "Collision worker failed"));
    worker.onmessageerror = () => stop(new Error("Collision worker response could not be read"));
    return worker;
  }
  return {
    async check(bricks: Brick[], model: ImportedModel | undefined, signal: AbortSignal, importedOffset?: number,
      progress?: (progress: CollisionProgress) => void): Promise<CollisionWarnings> {
      signal.throwIfAborted();
      const controller = new AbortController(), currentGeneration = generation;
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort, { once: true }); controllers.add(controller);
      const active = controller.signal;
      try {
        if (typeof Worker === "undefined") {
          const run = queue.catch(() => {}).then(() => {
            active.throwIfAborted();
            return collisionWarnings(bricks, model, active, importedOffset, progress, fallback);
          });
          queue = run;
          return await run;
        }
        progress?.({ phase: model ? "snapshot" : "preparing", percent: 0 });
        const slim = model ? await collisionModelSnapshot(model, active, progress, snapshot) : undefined;
        active.throwIfAborted();
        if (generation !== currentGeneration) throw aborted();
        if (model && slim) snapshot = { model, snapshot: slim };
        const target = getWorker(), requestId = ++sequence;
        return await new Promise<CollisionWarnings>((resolve, reject) => {
          const cancel = () => {
            target.postMessage({ cancel: requestId });
            requests.get(requestId)?.finish(aborted());
          };
          requests.set(requestId, {
            progress: value => { if (!active.aborted) progress?.(value); },
            finish(error, result) {
              requests.delete(requestId); active.removeEventListener("abort", cancel);
              if (error) reject(error); else resolve(result!);
            },
          });
          active.addEventListener("abort", cancel, { once: true });
          try { target.postMessage({ requestId, bricks, model: slim, importedOffset }); }
          catch (error) { requests.get(requestId)?.finish(error instanceof Error ? error : new Error(String(error))); }
        });
      } finally {
        controllers.delete(controller); signal.removeEventListener("abort", abort);
      }
    },
    dispose() {
      generation++;
      for (const controller of controllers) controller.abort();
      stop(); snapshot = undefined; fallback = new CollisionPairIndex();
    },
  };
}
