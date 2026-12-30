import { Box3, Camera, Matrix4, Vector4 } from "three";
import { drawHighlightSilhouette } from "../instructions/silhouette";

export interface OutlineGeometry {
  positions: ArrayLike<number>;
  indices?: ArrayLike<number>;
  matrix: Matrix4;
}
export interface OutlinePart { bounds: Box3; geometry: OutlineGeometry[] }
export const OUTLINE_TRIANGLE_BUDGET = 8_000;
const PIXEL_BUDGET = 2_500_000;
const FRAME_BUDGET_MS = 16;
const SELECTION_TRIANGLE_BUDGET = 40_000;
const SELECTION_PIXEL_BUDGET = 5_000_000;
const SELECTION_FRAME_BUDGET_MS = 32;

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
  private oversizedSelectionDrawn = false;
  private pixels = 0;
  private deadline = Infinity;
  private selectionDeadline = Infinity;
  private warningDeadline = Infinity;
  constructor(private readonly now: () => number = () => performance.now()) {}
  /** `selectionBudget`: milliseconds after which a selection contour is given up. */
  beginFrame(selectionBudget = SELECTION_FRAME_BUDGET_MS): void {
    this.triangles = this.pixels = 0;
    this.oversizedSelectionDrawn = false;
    const start = this.now();
    this.deadline = start + FRAME_BUDGET_MS;
    this.selectionDeadline = start + selectionBudget;
    this.warningDeadline = start + FRAME_BUDGET_MS / 2;
  }
  canDraw(priority = true, selection = false): boolean {
    const triangleBudget = selection ? SELECTION_TRIANGLE_BUDGET : OUTLINE_TRIANGLE_BUDGET;
    const pixelBudget = selection ? SELECTION_PIXEL_BUDGET : PIXEL_BUDGET;
    if (priority) {
      return this.triangles < triangleBudget && this.pixels < pixelBudget;
    }
    return this.triangles < triangleBudget / 2 && this.pixels < pixelBudget / 2 && this.now() <= this.warningDeadline;
  }

  draw(
    target: CanvasRenderingContext2D, camera: Camera, part: OutlinePart,
    width: number, height: number, color: string, priority = true, strokeWidth = 2, selection = false,
  ): boolean {
    if (!width || !height || part.bounds.isEmpty() || !part.geometry.length || !this.canDraw(priority, selection)) return false;
    const triangles = part.geometry.reduce((sum, draw) => sum + (draw.indices?.length ?? draw.positions.length / 3) / 3, 0);
    const triangleBudget = selection ? SELECTION_TRIANGLE_BUDGET : OUTLINE_TRIANGLE_BUDGET;
    const pixelBudget = selection ? SELECTION_PIXEL_BUDGET : PIXEL_BUDGET;
    const exceedsTriangleBudget = triangles + this.triangles > triangleBudget;
    const firstOversizedSelection = selection && !this.oversizedSelectionDrawn && triangles > triangleBudget;
    if (!Number.isFinite(triangles) || (exceedsTriangleBudget && !firstOversizedSelection)) return false;
    camera.updateMatrixWorld(true);
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const corners: Vector4[] = [];
    for (const x of [part.bounds.min.x, part.bounds.max.x])
      for (const y of [part.bounds.min.y, part.bounds.max.y])
        for (const z of [part.bounds.min.z, part.bounds.max.z]) {
          corners.push(new Vector4(x, y, z, 1).applyMatrix4(this.projection));
        }
    if (corners.every(p => p.z < -p.w) || corners.every(p => p.z > p.w)) return true;
    const maxRight = Math.ceil(width), maxBottom = Math.ceil(height);
    let left = 0, top = 0, right = maxRight, bottom = maxBottom;
    if (corners.every(p => p.w > 0 && p.z >= -p.w)) {
      const xs = corners.map(p => (p.x / p.w + 1) * width / 2);
      const ys = corners.map(p => (1 - p.y / p.w) * height / 2);
      left = Math.max(0, Math.floor(Math.min(...xs)) - 5);
      top = Math.max(0, Math.floor(Math.min(...ys)) - 5);
      right = Math.min(maxRight, Math.ceil(Math.max(...xs)) + 5);
      bottom = Math.min(maxBottom, Math.ceil(Math.max(...ys)) + 5);
    }
    const tileWidth = right - left, tileHeight = bottom - top;
    if (!Number.isFinite(tileWidth + tileHeight)) return false;
    if (tileWidth <= 0 || tileHeight <= 0) return true;
    if (this.pixels + tileWidth * tileHeight > pixelBudget) return false;
    if (firstOversizedSelection) this.oversizedSelectionDrawn = true;
    else this.triangles += triangles;
    this.pixels += tileWidth * tileHeight;
    if (this.mask.width !== tileWidth) this.mask.width = tileWidth;
    if (this.mask.height !== tileHeight) this.mask.height = tileHeight;
    const context = this.mask.getContext("2d");
    const scratch = this.scratch.getContext("2d");
    if (!context || !scratch || (context.isContextLost?.()) || (scratch.isContextLost?.())) {
      this.deadline = -Infinity;
      this.warningDeadline = -Infinity;
      return false;
    }
    context.clearRect(0, 0, tileWidth, tileHeight);
    context.fillStyle = "#fff";
    context.beginPath();
    const halfW = width / 2, halfH = height / 2;
    let drawn = false;
    for (const geometry of part.geometry) {
      this.combined.multiplyMatrices(this.projection, geometry.matrix);
      const m = this.combined.elements;
      const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3];
      const m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7];
      const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
      const m12 = m[12], m13 = m[13], m14 = m[14], m15 = m[15];
      const positions = geometry.positions, indices = geometry.indices;
      const count = indices?.length ?? positions.length / 3;
      const minArea = triangles > 1_500 ? 0.5 : 1e-8;
      for (let i = 0; i + 2 < count; i += 3) {
        if (i > 0 && i % 768 === 0) {
          if (!priority && this.now() > this.warningDeadline) return false;
          if (priority && this.now() > (selection ? this.selectionDeadline : this.deadline)) return false;
        }
        const i0 = (indices ? indices[i] : i) * 3;
        const i1 = (indices ? indices[i + 1] : i + 1) * 3;
        const i2 = (indices ? indices[i + 2] : i + 2) * 3;
        const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
        const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
        const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
        const x0 = m0 * ax + m4 * ay + m8 * az + m12;
        const y0 = m1 * ax + m5 * ay + m9 * az + m13;
        const z0 = m2 * ax + m6 * ay + m10 * az + m14;
        const w0 = m3 * ax + m7 * ay + m11 * az + m15;
        const x1 = m0 * bx + m4 * by + m8 * bz + m12;
        const y1 = m1 * bx + m5 * by + m9 * bz + m13;
        const z1 = m2 * bx + m6 * by + m10 * bz + m14;
        const w1 = m3 * bx + m7 * by + m11 * bz + m15;
        const x2 = m0 * cx + m4 * cy + m8 * cz + m12;
        const y2 = m1 * cx + m5 * cy + m9 * cz + m13;
        const z2 = m2 * cx + m6 * cy + m10 * cz + m14;
        const w2 = m3 * cx + m7 * cy + m11 * cz + m15;
        if (!Number.isFinite(x0 + y0 + z0 + w0 + x1 + y1 + z1 + w1 + x2 + y2 + z2 + w2)) return false;
        // Trivial frustum reject in clip space.
        if ((z0 < -w0 && z1 < -w1 && z2 < -w2) || (z0 > w0 && z1 > w1 && z2 > w2) ||
          (x0 < -w0 && x1 < -w1 && x2 < -w2) || (x0 > w0 && x1 > w1 && x2 > w2) ||
          (y0 < -w0 && y1 < -w1 && y2 < -w2) || (y0 > w0 && y1 > w1 && y2 > w2)) continue;
        // Zero-allocation fast path when the triangle does not cross the near or far plane.
        if (w0 > 0 && w1 > 0 && w2 > 0 &&
          z0 >= -w0 && z0 <= w0 && z1 >= -w1 && z1 <= w1 && z2 >= -w2 && z2 <= w2) {
          const sx0 = (x0 / w0 + 1) * halfW - left, sy0 = (1 - y0 / w0) * halfH - top;
          const sx1 = (x1 / w1 + 1) * halfW - left, sy1 = (1 - y1 / w1) * halfH - top;
          const sx2 = (x2 / w2 + 1) * halfW - left, sy2 = (1 - y2 / w2) * halfH - top;
          // Every projected triangle must contribute opaque mask coverage:
          // opposite-facing surfaces must not cancel under the nonzero fill rule.
          const area = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
          if (Math.abs(area) < minArea) continue;
          context.moveTo(sx0, sy0);
          if (area > 0) {
            context.lineTo(sx1, sy1);
            context.lineTo(sx2, sy2);
          } else {
            context.lineTo(sx2, sy2);
            context.lineTo(sx1, sy1);
          }
          context.closePath(); drawn = true;
          continue;
        }
        this.vertices[0].set(x0, y0, z0, w0);
        this.vertices[1].set(x1, y1, z1, w1);
        this.vertices[2].set(x2, y2, z2, w2);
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
          x: (p.x / p.w + 1) * halfW - left,
          y: (1 - p.y / p.w) * halfH - top,
        }));
        if (screen.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) continue;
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
    drawHighlightSilhouette(target, this.mask, tileWidth, tileHeight, {
      color, strokeWidth, scratch: this.scratch, x: left, y: top,
    });
    return true;
  }

  dispose(): void {
    this.mask.width = this.mask.height = this.scratch.width = this.scratch.height = 1;
  }
}
