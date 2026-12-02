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
  let rasterSize = size;
  for (let attempt = 0; ; attempt++) {
    const source = await instructionPartImage(document, entry, signal, true, rasterSize);
    signal.throwIfAborted();
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("PDF part image unavailable"));
      image.src = source;
    });
    signal.throwIfAborted();
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("PDF part image canvas unavailable");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let left = canvas.width, right = -1, top = canvas.height, bottom = -1;
      for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
        if (data[(y * canvas.width + x) * 4 + 3] < 16) continue;
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      if (right < left || bottom < top ||
        (left === 0 && top === 0 && right === canvas.width - 1 && bottom === canvas.height - 1)) return source;
      // Retain a pixel of antialiasing at each edge.
      left = Math.max(0, left - 1); top = Math.max(0, top - 1);
      const width = Math.min(canvas.width, right + 2) - left;
      const height = Math.min(canvas.height, bottom + 2) - top;
      // The requested DPI applies to the cropped, printed part, not to empty
      // framing margins. Re-render before cropping instead of enlarging pixels.
      if (size && attempt < 2) {
        const gain = Math.min(size.width / width, size.height / height);
        const scale = Math.min(gain * 1.04,
          STUDIO_PART_MAX_IMAGE_EDGE / Math.max(canvas.width, canvas.height),
          Math.sqrt(STUDIO_PART_MAX_IMAGE_PIXELS / (canvas.width * canvas.height)));
        if (gain > 1.05 && scale > 1.05) {
          rasterSize = { width: Math.floor(canvas.width * scale), height: Math.floor(canvas.height * scale) };
          continue;
        }
      }
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, left, top, width, height, 0, 0, width, height);
      const cropped = context.getImageData(0, 0, width, height);
      canvas.width = width; canvas.height = height;
      context.putImageData(cropped, 0, 0);
      return canvas.toDataURL("image/png");
    } finally { canvas.width = 1; canvas.height = 1; }
  }
}
