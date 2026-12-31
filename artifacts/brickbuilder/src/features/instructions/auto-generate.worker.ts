/// <reference lib="webworker" />
import { generateAutomaticInstructionSteps, type AutoInstructionProgress, type AutoInstructionResult } from "./auto-generate";
import { prepareConnectionRecords, releaseConnectionRecords } from "../connections/dataset";
import type { BuilderDocument } from "../editor/model";

export type StepWorkerAnswer =
  | { progress: AutoInstructionProgress }
  | { result: AutoInstructionResult }
  | { error: { name: string; message: string } };

const PROGRESS_INTERVAL = 80;
const post = (answer: StepWorkerAnswer) => self.postMessage(answer);

self.onmessage = async (event: MessageEvent<BuilderDocument>) => {
  let phase: AutoInstructionProgress["phase"] | undefined, last = -Infinity;
  try {
    await prepareConnectionRecords().catch(() => undefined);
    // Nothing has to be drawn here and canceling ends the whole worker, so the
    // work never waits for a timer, which Android slows down in the background.
    const result = await generateAutomaticInstructionSteps(event.data, undefined, progress => {
      // Every connector is known by now; the records would only occupy memory.
      if (phase === "connections" && progress.phase !== phase) releaseConnectionRecords();
      const now = performance.now();
      if (phase === progress.phase && now - last < PROGRESS_INTERVAL && progress.completed < progress.total) return;
      phase = progress.phase;
      last = now;
      post({ progress });
    }, async () => {});
    post({ result });
  } catch (error) {
    post({ error: {
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    } });
  }
};
