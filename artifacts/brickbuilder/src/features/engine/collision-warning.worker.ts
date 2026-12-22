import { collisionWarnings, type CollisionPair, type CollisionProgress } from "./collision-warning";
import type { Brick } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { CollisionPairIndex } from "./collision-pairs";
import { stabilizeCollisionSources } from "./collision-sources";

interface CollisionWorkerRequest {
  requestId?: number;
  cancel?: number;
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

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<CollisionWorkerRequest>) => void) | null;
  postMessage: (message: SerializedCollisionResult | { progress: CollisionProgress } | { error: { name: string; message: string } }) => void;
};

const index = new CollisionPairIndex();
const controllers = new Map<number, AbortController>();
let queue = Promise.resolve(), previous: ImportedModel | undefined;
workerScope.onmessage = event => {
  const request = event.data, id = request.requestId ?? 0;
  if (request.cancel !== undefined) { controllers.get(request.cancel)?.abort(); return; }
  const controller = new AbortController();
  controllers.set(id, controller);
  // Sequential transactions retain the last complete result when a newer
  // edit cancels a check. Yield points let cancellation messages run promptly.
  queue = queue.catch(() => {}).then(async () => {
    const post = (message: object) => workerScope.postMessage({
      ...message, ...(request.requestId === undefined ? {} : { requestId: id }),
    } as SerializedCollisionResult);
    try {
      controller.signal.throwIfAborted();
      stabilizeCollisionSources(previous, request.model);
      previous = request.model;
      const result = await collisionWarnings(
        request.bricks, request.model, controller.signal, request.importedOffset,
        progress => post({ progress }), index,
      );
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
