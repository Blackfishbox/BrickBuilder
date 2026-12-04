/**
 * Trace the rendered part silhouette, not its enclosing construction box.
 * The source is an opaque part mask on a transparent background.
 */
export function drawHighlightSilhouette(
  target: CanvasRenderingContext2D, mask: CanvasImageSource, width: number, height: number,
  options: { color?: string; strokeWidth?: number; scratch?: HTMLCanvasElement; x?: number; y?: number } = {},
): void {
  const outline = options.scratch ?? document.createElement("canvas");
  if (outline.width !== width) outline.width = width;
  if (outline.height !== height) outline.height = height;
  try {
    const context = outline.getContext("2d");
    if (!context) throw new Error("PDF silhouette canvas unavailable");
    if (options.scratch) context.clearRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    const stroke = options.strokeWidth ?? Math.max(1, width / 450);
    const color = options.color ?? "#f00000";
    context.filter = `drop-shadow(${stroke}px 0 0 ${color}) drop-shadow(${-stroke}px 0 0 ${color}) drop-shadow(0 ${stroke}px 0 ${color}) drop-shadow(0 ${-stroke}px 0 ${color})`;
    context.drawImage(mask, 0, 0);
    context.filter = "none";
    context.globalCompositeOperation = "destination-out";
    context.drawImage(mask, 0, 0);
    target.drawImage(outline, options.x ?? 0, options.y ?? 0);
  } finally {
    if (options.scratch) {
      const context = outline.getContext("2d");
      if (context) context.globalCompositeOperation = "source-over";
    } else { outline.width = 1; outline.height = 1; }
  }
}
