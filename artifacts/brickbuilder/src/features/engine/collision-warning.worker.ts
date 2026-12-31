import { collisionWarnings, type CollisionPair, type CollisionProgress } from "./collision-warning";
import type { Brick } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { CollisionPairIndex } from "./collision-pairs";
import { PoseVerdicts } from "./collision-poses";
import { MIN_SHARED_POSES, PoseHelpers, serveHelper } from "./collision-helpers";
import { collisionBuild, loadCollisionResults, saveCollisionResults } from "@/storage/collision-results";
import { inferStudioFrames } from "./studio-part-frames";
import { stabilizeCollisionSources } from "./collision-sources";

interface CollisionWorkerRequest {
  requestId?: number;
  cancel?: number;
  /** Turns this thread into a helper of another collision worker. */
  serve?: MessagePort;
  /** Answer to `needHelpers`: new helpers, or null to keep the current ones. */
  ports?: MessagePort[] | null;
  /** Only compare the part origins of this model. */
  inferFrames?: ImportedModel;
  /** Position of a helper that failed. */
  lost?: number;
  /** Number of helpers that may be requested. */
  helpers?: number;
  /** Completed results are kept for this project. */
  projectId?: string;
  bricks: Brick[];
  model?: ImportedModel;
  importedOffset?: number;
}

interface SerializedCollisionResult {
  boxes: [string, [number, number, number], [number, number, number]][];
  pairs: CollisionPair[];
  uncertain: boolean;
  uncertainIds: string[];
}

type Answer = SerializedCollisionResult | { progress: CollisionProgress } | { error: { name: string; message: string } };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<CollisionWorkerRequest>) => void) | null;
  postMessage: (message: (Answer & { requestId: number }) | { needHelpers: true }
    | { frames: NonNullable<ImportedModel["geometryFrames"]> } | { error: { name: string; message: string } }) => void;
};

const index = new CollisionPairIndex(), poses = new PoseVerdicts();
const build = collisionBuild();
const awaitingHelpers: (() => void)[] = [];
let helpers: PoseHelpers | undefined;
let restored = false, saving: ReturnType<typeof setTimeout> | undefined;
/** Results of long checks are stored at once, those of quick edits after a pause. */
const LONG_CHECK = 1000, SAVE_PAUSE = 2000;
function save(projectId: string, delay: number) {
  clearTimeout(saving);
  saving = setTimeout(() => {
    void saveCollisionResults(projectId, build!, { ...index.state(), movements: poses.movements });
  }, delay);
}
const controllers = new Map<number, AbortController>();
let queue = Promise.resolve(), previous: ImportedModel | undefined;
workerScope.onmessage = event => {
  const request = event.data, id = request.requestId ?? 0;
  if (request.cancel !== undefined) { controllers.get(request.cancel)?.abort(); return; }
  if (request.inferFrames) {
    try { workerScope.postMessage({ frames: inferStudioFrames(request.inferFrames) }); }
    catch (error) {
      workerScope.postMessage({ error: { name: "Error", message: error instanceof Error ? error.message : String(error) } });
    }
    return;
  }
  if (request.serve) { serveHelper(request.serve); return; }
  if (request.lost !== undefined) { helpers?.lose(request.lost); return; }
  if (request.ports !== undefined) {
    if (request.ports) helpers = new PoseHelpers(request.ports);
    awaitingHelpers.shift()?.();
    return;
  }
  const controller = new AbortController();
  controllers.set(id, controller);
  // Sequential transactions retain the last complete result when a newer
  // edit cancels a check. Yield points let cancellation messages run promptly.
  queue = queue.catch(() => {}).then(async () => {
    const post = (message: Answer) => workerScope.postMessage({ ...message, requestId: id });
    try {
      controller.signal.throwIfAborted();
      stabilizeCollisionSources(previous, request.model);
      previous = request.model;
      const { projectId } = request, started = performance.now();
      if (projectId && build && !restored) {
        restored = true;
        const stored = index.empty ? await loadCollisionResults(projectId, build) : undefined;
        if (stored) { index.restore(stored); poses.movements = stored.movements; }
      }
      const before = index.revision;
      const result = await collisionWarnings(
        request.bricks, request.model, controller.signal, request.importedOffset,
        progress => post({ progress }), index, poses,
        async (pairs, local) => {
          if (!request.helpers || pairs < MIN_SHARED_POSES) return local;
          await new Promise<void>(resolve => {
            awaitingHelpers.push(resolve);
            workerScope.postMessage({ needHelpers: true });
          });
          controller.signal.throwIfAborted();
          return helpers?.runner(request.model!, local) ?? local;
        },
      );
      if (projectId && build && index.revision !== before) {
        save(projectId, performance.now() - started > LONG_CHECK ? 0 : SAVE_PAUSE);
      }
      post({
        boxes: [...result.boxes].map(([id, box]) => [id, box.min.toArray(), box.max.toArray()]),
        pairs: result.pairs,
        uncertain: result.uncertain,
        uncertainIds: result.uncertainIds,
      });
    } catch (error) {
      post({ error: {
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error),
      } });
    } finally { controllers.delete(id); }
  });
};
