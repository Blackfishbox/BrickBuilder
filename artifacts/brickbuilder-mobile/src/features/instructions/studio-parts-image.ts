import type { BuilderDocument } from "../editor/model";
import type { InstructionPart } from "./parts";
import { instructionPartImage, type InstructionPartImageSize } from "./part-images";

const STUDIO_PART_IMAGE_DPI = 300;
const STUDIO_PART_MAX_IMAGE_EDGE = 1536;
const STUDIO_PART_MAX_IMAGE_PIXELS = 2_000_000;

/** Raster a physical Studio PDF part image at print resolution within bounded canvas budgets. */
export function studioPartRasterSize(widthMm: number, heightMm: number): InstructionPartImageSize {
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) {
    throw new RangeError("Studio-Teilebildgröße muss positiv und endlich sein.");
  }
  const scale = Math.min(
    STUDIO_PART_IMAGE_DPI / 25.4,
    STUDIO_PART_MAX_IMAGE_EDGE / Math.max(widthMm, heightMm),
    Math.sqrt(STUDIO_PART_MAX_IMAGE_PIXELS / (widthMm * heightMm)),
  );
  let width = Math.max(1, Math.ceil(widthMm * scale));
  let height = Math.max(1, Math.ceil(heightMm * scale));
  if (width * height > STUDIO_PART_MAX_IMAGE_PIXELS) {
    const correction = Math.sqrt(STUDIO_PART_MAX_IMAGE_PIXELS / (width * height));
    width = Math.max(1, Math.floor(width * correction));
    height = Math.max(1, Math.floor(height * correction));
  }
  return { width, height };
}

/** Catalog thumbnails include framing margins; Studio's parts boxes do not. */
export async function studioPartImage(
  document: BuilderDocument, entry: InstructionPart, signal: AbortSignal, size?: InstructionPartImageSize,
): Promise<string> {
  // Print thumbnails use a shared physical camera scale. Cropping each part
  // independently would remove that scale and make small parts look oversized.
  return instructionPartImage(document, entry, signal, true, size);
}
