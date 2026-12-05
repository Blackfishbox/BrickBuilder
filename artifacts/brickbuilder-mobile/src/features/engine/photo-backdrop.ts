import { CanvasTexture, SRGBColorSpace } from "three";
import { photoBackdropColor } from "./photo-palette";

/** Original, deliberately defocused scenery; no downloaded artwork or model uploads. */
export function paintPhotoBackdrop(context: CanvasRenderingContext2D, width: number, height: number, hue = 0.59): void {
  context.save();
  context.scale(width / 800, height / 800);
  const sky = context.createLinearGradient(0, 0, 0, 800);
  sky.addColorStop(0, photoBackdropColor(hue, 0.35));
  sky.addColorStop(0.35, photoBackdropColor(hue, 0.52));
  sky.addColorStop(0.6, photoBackdropColor((hue + 0.43) % 1, 0.68, 0.12));
  sky.addColorStop(0.78, photoBackdropColor((hue + 0.08) % 1, 0.73, 0.08));
  sky.addColorStop(1, photoBackdropColor(hue, 0.65));
  context.fillStyle = sky;
  context.fillRect(0, 0, 800, 800);

  // Broad out-of-focus landscape layers recall illustrated adventure packaging,
  // without recognizable franchise scenery, lettering or competing sharp detail.
  context.filter = "blur(24px)";
  context.fillStyle = photoBackdropColor(hue, 0.5, 0.2);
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
    [78, 185, 110, -0.49, 0.46],
    [697, 267, 94, -0.51, 0.42],
    [740, 108, 125, -0.04, 0.38],
    [112, 405, 72, 0, 0.26],
    [654, 423, 58, -0.47, 0.28],
    [240, 82, 68, 0, 0.24],
  ] as const;
  for (const [x, y, radius, hueOffset, opacity] of lights) {
    const glow = context.createRadialGradient(x, y, 0, x, y, radius);
    const color = photoBackdropColor((hue + hueOffset + 1) % 1, 0.85, 0.32)
      .replace("rgb(", "rgba(").replace(")", ",");
    glow.addColorStop(0, `${color}${opacity})`);
    glow.addColorStop(0.45, `${color}${opacity * 0.7})`);
    glow.addColorStop(1, `${color}0)`);
    context.fillStyle = glow;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  // The distant color remains quiet behind the physical wooden tabletop.
  const foreground = context.createLinearGradient(0, 430, 0, 800);
  foreground.addColorStop(0, "rgba(0,0,0,0)");
  foreground.addColorStop(0.45, photoBackdropColor(hue, 0.76, 0.14)
    .replace("rgb(", "rgba(").replace(")", ",0.9)"));
  foreground.addColorStop(1, photoBackdropColor(hue, 0.65));
  context.fillStyle = foreground;
  context.fillRect(0, 430, 800, 370);
  context.restore();
}

export function createPhotoBackdrop(hue = 0.59): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 800;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Photo backdrop canvas unavailable");
  paintPhotoBackdrop(context, canvas.width, canvas.height, hue);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
