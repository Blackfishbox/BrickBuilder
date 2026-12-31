import type { BuilderDocument } from "../editor/model";
import { generateAutomaticInstructionSteps, type AutoInstructionProgress, type AutoInstructionResult } from "./auto-generate";
import type { StepWorkerAnswer } from "./auto-generate.worker";

/** The part of a project that the step search reads. The rest, above all the
 * imported file itself, is not copied to the worker. */
export function stepGenerationInput(document: BuilderDocument): BuilderDocument {
  const { id, bricks, imported } = document;
  return {
    id, bricks,
    ...(imported ? { imported: {
      ...imported, originalBytes: [], sourceText: "", sections: {}, issues: [], legalDocuments: [],
    } } : {}),
  } as unknown as BuilderDocument;
}

class WorkerUnavailable extends Error {}

function generateInWorker(
  document: BuilderDocument, signal: AbortSignal, onProgress: (progress: AutoInstructionProgress) => void,
): Promise<AutoInstructionResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    const finish = (settle: () => void) => {
      signal.removeEventListener("abort", abort);
      worker?.terminate();
      settle();
    };
    const abort = () => finish(() => reject(signal.reason));
    const unavailable = (reason: unknown) => finish(() => reject(new WorkerUnavailable(String(reason))));
    try {
      worker = new Worker(new URL("./auto-generate.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<StepWorkerAnswer>) => {
        if ("progress" in data) onProgress(data.progress);
        else if ("result" in data) finish(() => resolve(data.result));
        else finish(() => reject(Object.assign(new Error(data.error.message), { name: data.error.name })));
      };
      worker.onerror = event => { event.preventDefault(); unavailable(event.message); };
      worker.onmessageerror = () => unavailable("unreadable answer");
      signal.addEventListener("abort", abort, { once: true });
      worker.postMessage(stepGenerationInput(document));
    } catch (error) { unavailable(error); }
  });
}

/** Generates the steps next to the interface; without a worker, between its frames. */
export async function generateSteps(
  document: BuilderDocument, signal: AbortSignal, onProgress: (progress: AutoInstructionProgress) => void,
  pause: () => Promise<void>,
): Promise<AutoInstructionResult> {
  signal.throwIfAborted();
  if (typeof Worker !== "undefined") {
    try { return await generateInWorker(document, signal, onProgress); }
    catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof WorkerUnavailable)) throw error;
      console.warn("Step generation continues without a worker.", error);
    }
  }
  return generateAutomaticInstructionSteps(document, signal, onProgress, pause);
}
