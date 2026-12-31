import { afterEach, expect, it, vi } from "vitest";
import type { ImportedModel } from "../formats/types";
import { parseLDraw } from "../formats/ldraw/parser";
import type { CompilerAnswer, CompilerRequest } from "./geometry-preparation.worker";
import { hasCompiledPart } from "./ldraw-geometry";
import { checkGeometry } from "./prepare-geometry";

const scope: { onmessage?: (event: MessageEvent<CompilerRequest>) => void; postMessage(answer: CompilerAnswer): void } = { postMessage() {} };
vi.stubGlobal("self", scope);
await import("./geometry-preparation.worker");
vi.unstubAllGlobals();
afterEach(() => vi.unstubAllGlobals());

const references = ["good.dat", "broken.dat", ...Array.from({ length: 9 }, (_, index) => `last-${index}.dat`)];
const file = (path: string, content: string) => ({ path, content, author: "Test", license: "Project-source" as const });
function model(): ImportedModel {
  const source = references.map(name => `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${name}`).join("\n");
  return {
    version: 1, format: "ldr", sourceName: "check.ldr", originalBytes: [], sourceText: source, ...parseLDraw(source),
    resources: Object.fromEntries([
      ...references.map(name => file(`parts/${name}`, name === "broken.dat" ? "3 16 0 0 0 20 0 0 0 20" : "3 16 0 0 0 20 0 0 0 20 0")),
    ].map(entry => [entry.path, entry])), legalDocuments: [],
  };
}
/** Runs the real worker code; `interrupt` ends it after so many answers. */
function useWorker(interrupt = Infinity) {
  const terminate = vi.fn();
  vi.stubGlobal("self", scope);
  vi.stubGlobal("Worker", class {
    onmessage?: (event: MessageEvent<CompilerAnswer>) => void;
    onerror?: (event: Event) => void;
    terminate = terminate;
    postMessage(request: CompilerRequest) {
      let answers = 0;
      scope.postMessage = answer => {
        if (answers++ < interrupt) this.onmessage?.({ data: structuredClone(answer) } as MessageEvent<CompilerAnswer>);
        else if (answers === interrupt + 1) this.onerror?.(new Event("error"));
      };
      queueMicrotask(() => scope.onmessage!({ data: structuredClone(request) } as MessageEvent<CompilerRequest>));
    }
  });
  return terminate;
}

it.each([["a worker", Infinity], ["a worker that ends early", 1], ["no worker", 0]])("rejects only the broken part with %s", async (_, answers) => {
  const terminate = answers ? useWorker(answers) : undefined;
  if (!answers) vi.stubGlobal("Worker", undefined);
  const checked = model();
  const rejected = await checkGeometry(checked, references);
  expect([...rejected]).toEqual([["broken.dat", "Ungültige Geometriezeile: parts/broken.dat"]]);
  expect(references.map(reference => hasCompiledPart(checked, reference))).toEqual(references.map(reference => reference !== "broken.dat"));
  if (terminate) expect(terminate).toHaveBeenCalledOnce();
});

it("compiles a single part without starting a worker", async () => {
  const start = vi.fn();
  vi.stubGlobal("Worker", class { constructor() { start(); } });
  const checked = model();
  expect((await checkGeometry(checked, ["good.dat"])).size).toBe(0);
  expect(hasCompiledPart(checked, "good.dat")).toBe(true);
  expect(start).not.toHaveBeenCalled();
});
