/// <reference lib="webworker" />
import { compilePart, type Surface } from "./ldraw-geometry";
import type { ImportedModel } from "../formats/types";

export type CompilerRequest = { references: string[] } &
  Pick<ImportedModel, "resources" | "format" | "geometryFallbacks" | "geometryFrames">;
export type CompilerAnswer =
  | { kind: "part"; reference: string; surfaces: Surface[] }
  | { kind: "rejected"; reference: string; message: string }
  | { kind: "done" }
  /** The worker itself could not go on; this says nothing about a part. */
  | { kind: "failure"; message: string };
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const post = (answer: CompilerAnswer, transfer: ArrayBuffer[] = []) => self.postMessage(answer, { transfer });

self.onmessage = (event: MessageEvent<CompilerRequest>) => {
  // Never clone project archives, instances, histories or per-instance metadata
  // into the compiler worker. Only the shared source files are needed here.
  const { references, ...sources } = event.data;
  const model = sources as ImportedModel;
  try {
    for (const reference of references) {
      let surfaces: Surface[];
      try { surfaces = compilePart(model, reference, "16"); }
      catch (error) { post({ kind: "rejected", reference, message: messageOf(error) }); continue; }
      post({ kind: "part", reference, surfaces }, surfaces.flatMap(surface => [
        surface.positions.buffer, surface.normals.buffer, surface.edges.buffer,
      ]) as ArrayBuffer[]);
    }
    post({ kind: "done" });
  } catch (error) { post({ kind: "failure", message: messageOf(error) }); }
};
