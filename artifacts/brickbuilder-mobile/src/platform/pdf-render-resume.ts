import type { BuilderDocument } from "../features/editor/model";
import type { InstructionPlan } from "../features/instructions/types";
import { createExportInstructionRenderer } from "../features/instructions/export-renderer";
import { renderInstructionImage, type InstructionImageRenderer } from "../features/instructions/render";
import { instructionPartImage } from "../features/instructions/part-images";
import { studioPartImage } from "../features/instructions/studio-parts-image";
import { openPdfResumeCache, pdfSourceBytesKey } from "./pdf-resume-cache";
import { pdfResumeVersion } from "./pdf-background";

/** Preserve exact rendered pixels; vector text and page layout are rebuilt without rasterizing the PDF. */
export async function createPdfRenderResume(
  document: BuilderDocument, plan: InstructionPlan, settings: unknown, signal: AbortSignal, studio: boolean,
) {
  const { builderDatabase } = await import("../storage/database");
  const build = await pdfResumeVersion();
  const packages = await builderDatabase.partPackages.toArray();
  const { createdAt: _created, updatedAt: _updated, instructions: _instructions, imported, ...model } = document;
  // The original ZIP supplies Studio images, so its content belongs in the key,
  // but serializing its numeric byte array would use far more memory.
  const source = imported ? {
    ...imported, originalBytes: await pdfSourceBytesKey(imported.originalBytes),
  } : undefined;
  const cache = await openPdfResumeCache(document.id, { model, imported: source, plan, settings,
    studio, build: [build.version, build.build], packages }, signal);
  const createRenderer = async (doc: BuilderDocument, renderSignal?: AbortSignal): Promise<InstructionImageRenderer> => {
    let current: InstructionImageRenderer | undefined;
    return {
      image() { throw new Error("Resumable PDF rendering requires the asynchronous image API"); },
      imageAsync: (...args) => cache.image(["model", args], async () => {
        renderSignal?.throwIfAborted();
        current ??= await createExportInstructionRenderer(doc, renderSignal);
        return renderInstructionImage(current, ...args);
      }),
      dispose() { current?.dispose(); },
    };
  };
  // Separate adapters retain the two existing public renderer signatures.
  const normalPart: typeof instructionPartImage = (doc, entry, renderSignal, style, size) =>
    cache.image(["part", entry.key, style, size], () => instructionPartImage(doc, entry, renderSignal, style, size));
  const studioPart: typeof studioPartImage = (...args) =>
    cache.image(["studio-part", args[1].key, ...args.slice(3)], () => studioPartImage(...args));
  return { cache, createRenderer, normalPart, studioPart, studio };
}
