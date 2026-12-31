import type { BuilderDocument } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import { collisionModelSnapshot } from "./collision-warning";
import { startCollisionWorker } from "./collision-worker";

type Frames = NonNullable<ImportedModel["geometryFrames"]>;
const TIMEOUT = 30_000;

/** Runs off the UI thread. Undefined if it could not be completed. */
async function studioFrames(model: ImportedModel): Promise<Frames | undefined> {
  if (typeof Worker === "undefined") return (await import("./studio-part-frames")).inferStudioFrames(model);
  const signal = AbortSignal.timeout(TIMEOUT);
  let worker: Worker | undefined;
  try {
    const snapshot = await collisionModelSnapshot(model, signal);
    const active = worker = startCollisionWorker();
    return await new Promise<Frames>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      active.onmessage = ({ data }: MessageEvent<{ frames?: Frames; error?: { message: string } }>) => {
        if (data.frames) resolve(data.frames); else if (data.error) reject(new Error(data.error.message));
      };
      active.onerror = event => { event.preventDefault(); reject(new Error(event.message || "Worker failed")); };
      active.postMessage({ inferFrames: snapshot });
    });
  } catch (error) {
    console.warn("Studio part origins could not be compared.", error);
    return undefined;
  } finally { worker?.terminate(); }
}

/** Compare the part origins of a Studio project once, and use the result for
 * its undo steps too. Documents without open question are returned unchanged. */
export async function withStudioFrames<T extends BuilderDocument[]>(...documents: T): Promise<T> {
  const model = documents[0]?.imported;
  if (model?.format !== "io" || model.geometryFrames) return documents;
  const geometryFrames = await studioFrames(model);
  if (!geometryFrames) return documents;
  // New identities: derived geometry is cached per resource collection.
  const renewed = new Map<ImportedModel["resources"], ImportedModel["resources"]>();
  const resourcesOf = ({ resources }: ImportedModel) => {
    if (!Object.keys(geometryFrames).length) return resources;
    const next = renewed.get(resources) ?? { ...resources };
    renewed.set(resources, next);
    return next;
  };
  return documents.map(document => document.imported ? {
    ...document, imported: { ...document.imported, geometryFrames, resources: resourcesOf(document.imported) },
  } : document) as T;
}
