import type { BuilderDocument } from "../features/editor/model";
import type { InstructionPlan } from "../features/instructions/types";
import { createExportInstructionRenderer } from "../features/instructions/export-renderer";
import { renderInstructionImage, type InstructionImageRenderer } from "../features/instructions/render";
import { instructionPartImage } from "../features/instructions/part-images";
import { studioPartImage } from "../features/instructions/studio-parts-image";
import { openPdfResumeCache, pdfCacheKey, pdfSourceBytesKey } from "./pdf-resume-cache";
import { pdfResumeVersion } from "./pdf-background";

function rasterSettings(settings: unknown) {
  if (!settings || typeof settings !== "object") return {};
  const options = settings as Record<string, unknown>;
  return {
    highlight: options.highlight,
    fadePreviousParts: options.fadePreviousParts,
  };
}

/** Preserve exact rendered pixels; vector text and page layout are rebuilt without rasterizing the PDF. */
export async function createPdfRenderResume(
  document: BuilderDocument, plan: InstructionPlan, settings: unknown, signal: AbortSignal, studio: boolean,
  lease?: symbol,
) {
  const { builderDatabase } = await import("../storage/database");
  const build = await pdfResumeVersion();
  const packages = await builderDatabase.partPackages.toArray();
  const packageFiles = await builderDatabase.libraryFiles.toArray();
  // Manifest hashes identify the downloaded package archive, but stored files
  // can change independently. Include their content in the cache identity so
  // resumed rasters never use geometry from an older installed package.
  const packageContent = await pdfCacheKey(packageFiles);
  const { createdAt: _created, updatedAt: _updated, instructions: _instructions, imported, ...model } = document;
  // The original ZIP supplies Studio images, while imported resources supply
  // the rendered part geometry. Hash those inputs explicitly without retaining
  // another serialized copy of their potentially large content.
  let source: Record<string, unknown> | undefined;
  if (imported) {
    const { originalBytes, resources, geometryFallbacks, geometryFrames, ...model } = imported;
    const [archive, geometry] = await Promise.all([
      studio ? pdfSourceBytesKey(originalBytes) : Promise.resolve(undefined),
      pdfCacheKey({ resources, geometryFallbacks,
        ...(Object.keys(geometryFrames ?? {}).length ? { geometryFrames } : {}) }),
    ]);
    source = { ...model, ...(studio ? { archive } : {}), geometry };
  }
  const commonFingerprint = { model, imported: source, plan,
    studioLayout: studio ? document.instructions?.studioLayout : undefined,
    studio, build: [build.version, build.build], packages, packageContent };
  const cache = await openPdfResumeCache(document.id, { ...commonFingerprint, settings }, signal, lease, {
    ...commonFingerprint,
    // These options change model pixels. Locale, branding, and page limits only
    // affect final PDF composition and must not invalidate rasterized pages.
    settings: rasterSettings(settings),
  });
  const createRenderer = async (doc: BuilderDocument, renderSignal?: AbortSignal): Promise<InstructionImageRenderer> => {
    let current: InstructionImageRenderer | undefined;
    return {
      image() { throw new Error("Resumable PDF rendering requires the asynchronous image API"); },
      imageAsync: (...args) => cache.image(["model", args], async () => {
        renderSignal?.throwIfAborted();
        current ??= await createExportInstructionRenderer(doc, renderSignal);
        try {
          return await renderInstructionImage(current, ...args);
        } catch (error) {
          current.dispose();
          current = undefined;
          throw error;
        }
      }),
      dispose() {
        current?.dispose();
        current = undefined;
      },
    };
  };
  // Separate adapters retain the two existing public renderer signatures.
  const normalPart: typeof instructionPartImage = (doc, entry, renderSignal, style, size) =>
    cache.image(["part", entry.key, style, size], () => instructionPartImage(doc, entry, renderSignal, style, size));
  const studioPart: typeof studioPartImage = (...args) =>
    cache.image(["studio-part", args[1].key, ...args.slice(3)], () => studioPartImage(...args));
  return { cache, createRenderer, normalPart, studioPart, studio };
}
