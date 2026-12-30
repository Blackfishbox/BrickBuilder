import { Box3, Camera, Matrix4, Vector4 } from "three";

const NS = "http://www.w3.org/2000/svg";
const EDGES = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3],
  [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];

/** Batched SVG fallback: independent of WebGL, mask allocation and canvas filters.
 * One path per color, not a DOM element or retained canvas per occurrence.
 */
export class RectangleOutlines {
  readonly element = document.createElementNS(NS, "svg");
  private readonly paths = new Map<string, SVGPathElement>();
  private readonly pending = new Map<string, { color: string; strokeWidth: number; commands: string[] }>();
  private readonly projection = new Matrix4();
  constructor(host: HTMLElement) {
    this.element.dataset.testid = "part-outline-fallback";
    this.element.setAttribute("aria-hidden", "true");
    Object.assign(this.element.style, {
      position: "absolute", inset: "0", width: "100%", height: "100%",
      pointerEvents: "none", zIndex: "2", overflow: "hidden",
    });
    host.appendChild(this.element);
  }
  beginFrame(camera: Camera, width: number, height: number): void {
    this.pending.clear();
    camera.updateMatrixWorld(true);
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.element.setAttribute("viewBox", `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`);
  }
  add(box: Box3, width: number, height: number, color: string, strokeWidth = 2): void {
    if (box.isEmpty() || width <= 0 || height <= 0) return;
    const corners: Vector4[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) corners.push(new Vector4(x, y, z, 1).applyMatrix4(this.projection));
    if (corners.every(p => p.z < -p.w) || corners.every(p => p.z > p.w)) return;
    const visible = corners.filter(p => p.w > 0 && p.z >= -p.w && p.z <= p.w);
    // Clip box edges to both depth planes, including boxes crossing the camera.
    for (const [a, b] of EDGES) {
      const start = corners[a], end = corners[b];
      let enter = 0, exit = 1;
      for (const side of [1, -1]) {
        const da = start.w + side * start.z, db = end.w + side * end.z;
        if (da < 0 && db < 0) { exit = -1; break; }
        if ((da < 0) !== (db < 0)) {
          const t = da / (da - db);
          if (da < 0) enter = Math.max(enter, t); else exit = Math.min(exit, t);
        }
      }
      if (enter <= exit) visible.push(start.clone().lerp(end, enter), start.clone().lerp(end, exit));
    }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const p of visible) {
      if (p.w <= 0) continue;
      const x = (p.x / p.w + 1) * width / 2, y = (1 - p.y / p.w) * height / 2;
      if (!Number.isFinite(x + y)) continue;
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
    if (right < 0 || bottom < 0 || left > width || top > height || !Number.isFinite(left + top + right + bottom)) return;
    left = Math.max(2, left - 2); top = Math.max(2, top - 2);
    right = Math.min(width - 2, right + 2); bottom = Math.min(height - 2, bottom + 2);
    this.push(`M${left.toFixed(1)},${top.toFixed(1)}H${right.toFixed(1)}V${bottom.toFixed(1)}H${left.toFixed(1)}Z`, color, strokeWidth);
  }
  /** A closed outline given in screen coordinates. */
  addPolygon(points: readonly (readonly [number, number])[], width: number, height: number, color: string, strokeWidth = 2): void {
    if (points.length < 3 || points.every(p => p[0] < 0) || points.every(p => p[0] > width) ||
      points.every(p => p[1] < 0) || points.every(p => p[1] > height)) return;
    this.push(`M${points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}Z`, color, strokeWidth);
  }
  private push(command: string, color: string, strokeWidth: number): void {
    const key = `${color}\u0000${strokeWidth}`;
    const paths = this.pending.get(key) ?? { color, strokeWidth, commands: [] };
    paths.commands.push(command);
    this.pending.set(key, paths);
  }
  finishFrame(): void {
    for (const [color, path] of this.paths) if (!this.pending.has(color)) path.setAttribute("d", "");
    for (const [key, style] of this.pending) {
      let path = this.paths.get(key);
      if (!path) {
        path = document.createElementNS(NS, "path");
        path.setAttribute("fill", "none"); path.setAttribute("stroke", style.color);
        path.setAttribute("stroke-width", String(style.strokeWidth)); path.setAttribute("vector-effect", "non-scaling-stroke");
        this.element.appendChild(path); this.paths.set(key, path);
      }
      path.setAttribute("d", style.commands.join(""));
    }
  }
  dispose(): void { this.pending.clear(); this.paths.clear(); this.element.remove(); }
}
