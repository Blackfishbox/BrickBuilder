import { Box3, Camera, Matrix4, Vector4 } from "three";
import { drawHighlightSilhouette } from "../instructions/silhouette";

export interface OutlineGeometry {
  positions: ArrayLike<number>;
  indices?: ArrayLike<number>;
  matrix: Matrix4;
}
export interface OutlinePart { bounds: Box3; geometry: OutlineGeometry[] }
export const OUTLINE_TRIANGLE_BUDGET = 24_000;
const PIXEL_BUDGET = 2_000_000;

/** Real projected triangles, not a hull, construction box, or sampled edges.
 * Two reusable cropped canvases keep working memory independent of part count.
 * Each part gets its own outline, including adjacent/repeated occurrences.
 */
export class PartOutlines {
  private readonly mask = document.createElement("canvas");
  private readonly scratch = document.createElement("canvas");
  private readonly projection = new Matrix4();
  private readonly combined = new Matrix4();
  private readonly vertices = [new Vector4(), new Vector4(), new Vector4()];
  private triangles = 0;
  private pixels = 0;
  private deadline = Infinity;
  constructor(private readonly now: () => number = () => performance.now()) {}
  beginFrame(): void {
    this.triangles = this.pixels = 0;
    this.deadline = this.now() + 16;
  }
  canDraw(): boolean {
    return this.triangles < OUTLINE_TRIANGLE_BUDGET && this.pixels < PIXEL_BUDGET && this.now() <= this.deadline;
  }

  draw(
    target: CanvasRenderingContext2D, camera: Camera, part: OutlinePart,
    width: number, height: number, color: string,
  ): boolean {
    if (!width || !height || part.bounds.isEmpty() || !part.geometry.length || !this.canDraw()) return false;
    const triangles = part.geometry.reduce((sum, draw) => sum + (draw.indices?.length ?? draw.positions.length / 3) / 3, 0);
    if (!Number.isFinite(triangles) || triangles + this.triangles > OUTLINE_TRIANGLE_BUDGET) return false;
    camera.updateMatrixWorld(true);
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const corners: Vector4[] = [];
    for (const x of [part.bounds.min.x, part.bounds.max.x])
      for (const y of [part.bounds.min.y, part.bounds.max.y])
        for (const z of [part.bounds.min.z, part.bounds.max.z]) {
          corners.push(new Vector4(x, y, z, 1).applyMatrix4(this.projection));
        }
    if (corners.every(p => p.z < -p.w) || corners.every(p => p.z > p.w)) return true;
    let left = 0, top = 0, right = width, bottom = height;
    if (corners.every(p => p.w > 0 && p.z >= -p.w)) {
      const xs = corners.map(p => (p.x / p.w + 1) * width / 2);
      const ys = corners.map(p => (1 - p.y / p.w) * height / 2);
      left = Math.max(0, Math.floor(Math.min(...xs)) - 5);
      top = Math.max(0, Math.floor(Math.min(...ys)) - 5);
      right = Math.min(width, Math.ceil(Math.max(...xs)) + 5);
      bottom = Math.min(height, Math.ceil(Math.max(...ys)) + 5);
    }
    const tileWidth = right - left, tileHeight = bottom - top;
    if (!Number.isFinite(tileWidth + tileHeight)) return false;
    if (tileWidth <= 0 || tileHeight <= 0) return true;
    if (tileWidth < 13 || tileHeight < 13) return false;
    if (this.pixels + tileWidth * tileHeight > PIXEL_BUDGET) return false;
    this.triangles += triangles; this.pixels += tileWidth * tileHeight;
    if (this.mask.width !== tileWidth) this.mask.width = tileWidth;
    if (this.mask.height !== tileHeight) this.mask.height = tileHeight;
    const context = this.mask.getContext("2d");
    const scratch = this.scratch.getContext("2d");
    if (!context || !scratch || typeof scratch.filter !== "string" ||
      (context.isContextLost?.()) || (scratch.isContextLost?.())) {
      this.deadline = -Infinity;
      return false;
    }
    scratch.filter = "drop-shadow(2px 0 0 #fff)";
    if (!scratch.filter.includes("drop-shadow")) { this.deadline = -Infinity; return false; }
    scratch.filter = "none";
    context.clearRect(0, 0, tileWidth, tileHeight);
    context.fillStyle = "#fff";
    context.beginPath();
    let drawn = false;
    for (const geometry of part.geometry) {
      this.combined.multiplyMatrices(this.projection, geometry.matrix);
      const count = geometry.indices?.length ?? geometry.positions.length / 3;
      for (let i = 0; i + 2 < count; i += 3) {
        if (i % 768 === 0 && this.now() > this.deadline) return false;
        for (let j = 0; j < 3; j++) {
          const index = (geometry.indices?.[i + j] ?? i + j) * 3;
          this.vertices[j].set(geometry.positions[index], geometry.positions[index + 1],
            geometry.positions[index + 2], 1).applyMatrix4(this.combined);
        }
        if (this.vertices.some(p => ![p.x, p.y, p.z, p.w].every(Number.isFinite))) return false;
        let polygon = this.vertices;
        // Clip near/far crossings rather than dropping whole triangles or
        // projecting points behind the camera into enormous false contours.
        for (const side of [1, -1]) {
          const distance = (p: Vector4) => p.w + side * p.z;
          if (polygon.every(p => distance(p) >= 0)) continue;
          const clipped: Vector4[] = [];
          for (let k = 0; k < polygon.length; k++) {
            const a = polygon[k], b = polygon[(k + 1) % polygon.length];
            const da = distance(a), db = distance(b);
            if (da >= 0) clipped.push(a);
            if ((da < 0) !== (db < 0)) clipped.push(a.clone().lerp(b, da / (da - db)));
          }
          polygon = clipped;
          if (!polygon.length) break;
        }
        if (polygon.length < 3 || polygon.some(p => p.w <= 0)) continue;
        const screen = polygon.map(p => ({
          x: (p.x / p.w + 1) * width / 2 - left,
          y: (1 - p.y / p.w) * height / 2 - top,
        }));
        if (screen.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) continue;
        // Every projected triangle must contribute opaque mask coverage:
        // opposite-facing surfaces must not cancel under the nonzero fill rule.
        const area = screen.reduce((sum, p, k) => {
          const q = screen[(k + 1) % screen.length];
          return sum + p.x * q.y - q.x * p.y;
        }, 0);
        if (Math.abs(area) < 1e-8) continue;
        if (area < 0) screen.reverse();
        context.moveTo(screen[0].x, screen[0].y);
        for (let k = 1; k < screen.length; k++) context.lineTo(screen[k].x, screen[k].y);
        context.closePath(); drawn = true;
      }
    }
    if (!drawn) return false;
    context.fill();
    if (this.now() > this.deadline) return false;
    drawHighlightSilhouette(target, this.mask, tileWidth, tileHeight, {
      color, strokeWidth: 2, scratch: this.scratch, x: left, y: top,
    });
    return true;
  }

  dispose(): void {
    this.mask.width = this.mask.height = this.scratch.width = this.scratch.height = 1;
  }
}
