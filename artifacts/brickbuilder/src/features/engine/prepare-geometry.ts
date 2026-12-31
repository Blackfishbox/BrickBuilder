import { yieldPdfExecution } from "../../platform/pdf-background";
import { createPauses } from "@/lib/time-slices";
import type { ImportedModel } from "../formats/types";
import type { CompilerAnswer, CompilerRequest } from "./geometry-preparation.worker";
import { compilePart, hasCompiledPart, installCompiledPart } from "./ldraw-geometry";
import type { SceneBuildOptions } from "./imported-scene";

/** Installs the parts that compile and reports the others, each with its reason. */
function compileInWorker(
  model: ImportedModel, references: string[], { signal, onProgress }: SceneBuildOptions,
  onRejected: (reference: string, message: string) => void,
): Promise<void> {
  const compiler = new Worker(new URL("./geometry-preparation.worker.ts", import.meta.url), { type: "module" });
  return new Promise<void>((resolve, reject) => {
    let completed = 0;
    const abort = () => reject(signal?.reason ?? new DOMException("Abgebrochen", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    const settle = (action: () => void) => { signal?.removeEventListener("abort", abort); action(); };
    compiler.onmessage = ({ data }: MessageEvent<CompilerAnswer>) => {
      if (signal?.aborted) return;
      if (data.kind === "done") { settle(resolve); return; }
      if (data.kind === "failure") { settle(() => reject(new Error(data.message))); return; }
      if (data.kind === "part") installCompiledPart(model, data.reference, data.surfaces);
      else onRejected(data.reference, data.message);
      onProgress?.(++completed, references.length);
    };
    compiler.onerror = event => {
      event.preventDefault();
      settle(() => reject(new Error("Geometrie-Worker nicht verfügbar.")));
    };
    compiler.postMessage({
      references, resources: model.resources, format: model.format,
      ...(Object.keys(model.geometryFallbacks ?? {}).length ? { geometryFallbacks: model.geometryFallbacks } : {}),
      ...(Object.keys(model.geometryFrames ?? {}).length ? { geometryFrames: model.geometryFrames } : {}),
    } satisfies CompilerRequest);
  }).finally(() => compiler.terminate());
}

export async function prepareGeometry(model: ImportedModel, options: SceneBuildOptions = {}): Promise<void> {
  options.signal?.throwIfAborted();
  const references = [...new Set(model.instances.filter(instance => instance.part.status === "resolved")
    .map(instance => instance.reference.toLowerCase()))].filter(reference => !hasCompiledPart(model, reference));
  if (!references.length) return;
  if (typeof Worker !== "undefined") {
    try {
      let rejected = false;
      await compileInWorker(model, references, options, () => { rejected = true; });
      if (!rejected) return;
    } catch {
      options.signal?.throwIfAborted();
      // CSP/worker availability must not discard an otherwise valid project.
      // Remaining work uses the same compiler with cooperative main-thread yields.
    }
  }
  for (let index = 0; index < references.length; index++) {
    options.signal?.throwIfAborted();
    compilePart(model, references[index], "16");
    options.onProgress?.(index + 1, references.length);
    await yieldPdfExecution();
  }
}

/** Starting a worker takes longer than compiling the one part that is placed. */
const WORTH_A_WORKER = 10;

/**
 * Compiles the parts of an import next to the interface. Returns why parts
 * cannot be shown; the others are ready for the first drawing.
 */
export async function checkGeometry(model: ImportedModel, references: readonly string[]): Promise<Map<string, string>> {
  const rejected = new Map<string, string>();
  const open = () => references.filter(reference => !hasCompiledPart(model, reference) && !rejected.has(reference));
  if (typeof Worker !== "undefined" && open().length >= WORTH_A_WORKER) {
    try { await compileInWorker(model, open(), {}, (reference, message) => rejected.set(reference, message)); }
    catch { /* The loop below finishes the work without a worker. */ }
  }
  const pause = createPauses();
  for (const reference of open()) {
    try { compilePart(model, reference, "16"); }
    catch (error) { rejected.set(reference, error instanceof Error ? error.message : String(error)); }
    await pause();
  }
  return rejected;
}
