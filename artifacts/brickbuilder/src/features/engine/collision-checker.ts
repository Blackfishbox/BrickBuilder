import { Box3, Vector3 } from "three";
import type { Brick } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { collisionModelSnapshot, collisionWarnings, type CollisionPair, type CollisionProgress, type CollisionWarnings } from "./collision-warning";
import { CollisionPairIndex } from "./collision-pairs";
import { startCollisionWorker } from "./collision-worker";
import { helperCount } from "./collision-helpers";
import { PoseVerdicts } from "./collision-poses";

interface Response {
  needHelpers?: true;
  requestId: number;
  progress?: CollisionProgress;
  error?: { name: string; message: string };
  boxes?: [string, [number, number, number], [number, number, number]][];
  pairs?: CollisionPair[];
  uncertain?: boolean;
  uncertainIds?: string[];
}
const aborted = () => new DOMException("Aborted", "AbortError");

/** Helpers survive a canceled check this long, since the next edit usually continues it. */
const HELPER_IDLE = 5000;

/** One checker per open project, including its last fully checked neighborhoods.
 * Large checks are shared by several helper threads, which exist only meanwhile. */
export function createCollisionChecker(projectId?: string) {
  let worker: Worker | undefined, sequence = 0, generation = 0;
  let snapshot: { model: ImportedModel; snapshot: ImportedModel } | undefined;
  let fallback = new CollisionPairIndex(), verdicts = new PoseVerdicts(), queue = Promise.resolve<unknown>(undefined);
  const controllers = new Set<AbortController>();
  const requests = new Map<number, {
    finish: (error?: Error, result?: CollisionWarnings) => void;
    progress?: (progress: CollisionProgress) => void;
  }>();
  let helpers: Worker[] | undefined, idle: ReturnType<typeof setTimeout> | undefined;
  function releaseHelpers() {
    clearTimeout(idle);
    for (const helper of helpers ?? []) helper.terminate();
    helpers = undefined;
  }
  function provideHelpers(target: Worker) {
    clearTimeout(idle);
    if (helpers) { target.postMessage({ ports: null }); return; }
    const ports: MessagePort[] = [], started: Worker[] = [];
    helpers = started;
    try {
      while (started.length < helperCount()) {
        const helper = startCollisionWorker(), position = started.length, { port1, port2 } = new MessageChannel();
        const lost = () => { helper.terminate(); if (helpers === started) target.postMessage({ lost: position }); };
        helper.onerror = lost; helper.onmessageerror = lost;
        started.push(helper);
        helper.postMessage({ serve: port1 }, [port1]);
        ports.push(port2);
      }
    } catch (error) { console.warn("Collision helpers could not be started.", error); }
    target.postMessage({ ports }, ports);
  }
  function settled(completed: boolean) {
    if (!helpers || requests.size) return;
    clearTimeout(idle);
    if (completed) releaseHelpers(); else idle = setTimeout(releaseHelpers, HELPER_IDLE);
  }
  function stop(error: Error = aborted()) {
    worker?.terminate(); worker = undefined; releaseHelpers();
    for (const request of [...requests.values()]) request.finish(error);
  }
  function getWorker() {
    if (worker) return worker;
    const started = worker = startCollisionWorker();
    worker.onmessage = (event: MessageEvent<Response>) => {
      if (event.data.needHelpers) { provideHelpers(started); return; }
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
            return collisionWarnings(bricks, model, active, importedOffset, progress, fallback, verdicts);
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
              requests.delete(requestId); settled(!error); active.removeEventListener("abort", cancel);
              if (error) reject(error); else resolve(result!);
            },
          });
          active.addEventListener("abort", cancel, { once: true });
          try { target.postMessage({ requestId, bricks, model: slim, importedOffset, projectId, helpers: helperCount() }); }
          catch (error) { requests.get(requestId)?.finish(error instanceof Error ? error : new Error(String(error))); }
        });
      } finally {
        controllers.delete(controller); signal.removeEventListener("abort", abort);
      }
    },
    dispose() {
      generation++;
      for (const controller of controllers) controller.abort();
      stop(); snapshot = undefined; fallback = new CollisionPairIndex(); verdicts = new PoseVerdicts();
    },
  };
}
