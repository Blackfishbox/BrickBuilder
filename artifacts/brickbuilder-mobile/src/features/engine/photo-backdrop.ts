import { CanvasTexture, SRGBColorSpace } from "three";

/** Original, deliberately defocused scenery; no downloaded artwork or model uploads. */
export function paintPhotoBackdrop(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.save();
  context.scale(width / 800, height / 800);
  const sky = context.createLinearGradient(0, 0, 0, 800);
  sky.addColorStop(0, "#223956");
  sky.addColorStop(0.35, "#54768d");
  sky.addColorStop(0.6, "#b7a6a3");
  sky.addColorStop(0.78, "#c6c6cc");
  sky.addColorStop(1, "#9eabb6");
  context.fillStyle = sky;
  context.fillRect(0, 0, 800, 800);

  // Broad out-of-focus landscape layers recall illustrated adventure packaging,
  // without recognizable franchise scenery, lettering or competing sharp detail.
  context.filter = "blur(24px)";
  context.fillStyle = "#68788d";
  context.beginPath();
  context.moveTo(-80, 560);
  context.lineTo(-80, 370);
  context.bezierCurveTo(80, 330, 105, 200, 250, 335);
  context.bezierCurveTo(400, 460, 490, 260, 620, 335);
  context.bezierCurveTo(730, 395, 760, 255, 880, 310);
  context.lineTo(880, 560);
  context.closePath();
  context.fill();
  context.filter = "none";

  // Fixed positions keep the backdrop stable across exports and light samples.
  // Keep the central subject area quiet, with soft warm/cool lights near the edges.
  const lights = [
    [78, 185, 110, "255,204,139", 0.46],
    [697, 267, 94, "255,193,118", 0.42],
    [740, 108, 125, "137,202,233", 0.38],
    [112, 405, 72, "202,222,240", 0.26],
    [654, 423, 58, "255,216,173", 0.28],
    [240, 82, 68, "180,207,229", 0.24],
  ] as const;
  for (const [x, y, radius, color, opacity] of lights) {
    const glow = context.createRadialGradient(x, y, 0, x, y, radius);
    glow.addColorStop(0, `rgba(${color},${opacity})`);
    glow.addColorStop(0.45, `rgba(${color},${opacity * 0.7})`);
    glow.addColorStop(1, `rgba(${color},0)`);
    context.fillStyle = glow;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  // A continuous matte foreground receives the model's real cast shadow.
  const foreground = context.createLinearGradient(0, 430, 0, 800);
  foreground.addColorStop(0, "rgba(190,199,207,0)");
  foreground.addColorStop(0.45, "rgba(190,199,207,0.9)");
  foreground.addColorStop(1, "#aab6c1");
  context.fillStyle = foreground;
  context.fillRect(0, 430, 800, 370);
  context.restore();
}

export function createPhotoBackdrop(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 800;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Photo backdrop canvas unavailable");
  paintPhotoBackdrop(context, canvas.width, canvas.height);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
