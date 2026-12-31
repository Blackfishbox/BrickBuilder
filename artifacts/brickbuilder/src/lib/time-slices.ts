import { yieldInstructionExecution } from "@/platform/pdf-background";

/** Work that can pause at every `yield`. */
export type Steps<T> = Generator<void, T, void>;

/** Runs the work to its end without a pause. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * Runs the work in short slices, so taps and drawing stay fluent in between.
 * Resolves to null if the signal ends the work early.
 */
export async function runStepsInSlices<T>(
  steps: Steps<T>, signal: AbortSignal, sliceMs = 10,
): Promise<T | null> {
  for (;;) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (signal.aborted) return null;
    const end = performance.now() + sliceMs;
    do {
      const next = steps.next();
      if (next.done) return next.value;
    } while (performance.now() < end);
  }
}

/**
 * Call the result between units of work: it lets the interface react about
 * every 12 ms, and does not wait for slowed timers during a background job.
 */
export function createPauses(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < 12) return;
    await yieldInstructionExecution();
    since = performance.now();
  };
}

export async function stepsWithPauses<T>(steps: Steps<T>, pause: () => Promise<void>): Promise<T> {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    await pause();
  }
}
