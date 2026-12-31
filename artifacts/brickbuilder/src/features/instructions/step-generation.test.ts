import { afterEach, expect, it, vi } from "vitest";
import { createEmptyDocument, type BuilderDocument } from "../editor/model";
import { connectionFixture, partLine } from "../connections/fixtures";
import { generateAutomaticInstructionSteps, type AutoInstructionResult } from "./auto-generate";
import type { StepWorkerAnswer } from "./auto-generate.worker";
import { generateSteps, stepGenerationInput } from "./step-generation";

const document = (): BuilderDocument => ({
  ...createEmptyDocument(),
  bricks: [{ id: "native", type: "brick-2x2", color: "#d75b3f", x: 9, y: 0, z: 9, rotation: 0 }],
  imported: connectionFixture([partLine("3937"), partLine("3938")].join("\n")),
});
const result: AutoInstructionResult = {
  steps: [], unconnectedPartIds: [], missingGeometryPartIds: [], fallbackPartIds: [],
};
const pause = async () => {};

class FakeWorker {
  static answers: StepWorkerAnswer[] = [];
  static last: FakeWorker;
  onmessage?: (event: { data: StepWorkerAnswer }) => void;
  onerror?: (event: { message: string; preventDefault(): void }) => void;
  received?: BuilderDocument;
  terminate = vi.fn();
  constructor() { FakeWorker.last = this; }
  postMessage(message: BuilderDocument) {
    this.received = structuredClone(message);
    for (const data of FakeWorker.answers) this.onmessage?.({ data });
  }
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("finds the same steps in the reduced and copied project", async () => {
  const full = document();
  const input = structuredClone(stepGenerationInput(full));
  expect(input.imported?.originalBytes).toHaveLength(0);
  expect(await generateAutomaticInstructionSteps(input)).toEqual(await generateAutomaticInstructionSteps(full));
});

it("passes progress and the result on and ends the worker", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const progress = { phase: "steps" as const, completed: 1, total: 3 }, onProgress = vi.fn();
  FakeWorker.answers = [{ progress }, { result }];
  expect(await generateSteps(document(), new AbortController().signal, onProgress, pause)).toEqual(result);
  expect(onProgress).toHaveBeenCalledWith(progress);
  expect(FakeWorker.last.received?.bricks).toHaveLength(1);
  expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
});

it("ends the worker when canceled", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  FakeWorker.answers = [];
  const controller = new AbortController();
  const generation = generateSteps(document(), controller.signal, vi.fn(), pause);
  controller.abort();
  await expect(generation).rejects.toHaveProperty("name", "AbortError");
  expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
});

it("reports an error of the search instead of repeating it", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  FakeWorker.answers = [{ error: { name: "RangeError", message: "broken" } }];
  await expect(generateSteps(document(), new AbortController().signal, vi.fn(), pause)).rejects.toThrow("broken");
});

it("continues without a worker that cannot start", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("Worker", FakeWorker);
  FakeWorker.answers = [];
  const generation = generateSteps(document(), new AbortController().signal, vi.fn(), pause);
  FakeWorker.last.onerror?.({ message: "blocked", preventDefault() {} });
  const { steps } = await generation;
  expect(steps.flatMap(step => step.partIds)).toHaveLength(3);
});
