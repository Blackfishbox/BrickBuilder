import { Matrix4, PerspectiveCamera, Vector4, type Box3, type Camera } from "three";
import { PartOutlines, type OutlineGeometry, type OutlinePart } from "./part-outlines";
import { RectangleOutlines } from "./rectangle-outlines";

export interface OutlineMark {
  id: string;
  color: string;
  strokeWidth?: number;
  /** Traced before other marks, even while the view is moving. */
  priority?: boolean;
  part: OutlinePart | null;
  /** Last known extent, for parts without any geometry on screen. */
  box?: Box3 | null;
}

/** Below this, every contour can be traced anew in each frame. */
export const LIVE_TRIANGLES = 4_000;
/** Contours of larger sets are traced once the view has rested this long. */
export const SETTLE_MS = 120;
/** Meshes beyond this would freeze the view noticeably; their hull stays. */
export const TRACEABLE_TRIANGLES = 80_000;
const FRAME_MS = 12;

const DIRECTIONS = Array.from({ length: 96 }, (_, i) => {
  const y = 1 - 2 * (i + 0.5) / 96, radius = Math.sqrt(1 - y * y), angle = i * Math.PI * (3 - Math.sqrt(5));
  return [radius * Math.cos(angle), y, radius * Math.sin(angle)];
});
const extremes = new WeakMap<object, number[]>();
/** The few vertices that span a mesh. Found once per mesh, not per part. */
export function extremePoints(positions: ArrayLike<number>): number[] {
  const known = extremes.get(positions as object);
  if (known) return known;
  const best = DIRECTIONS.map(() => -Infinity), at = DIRECTIONS.map(() => -1);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    for (let d = 0; d < DIRECTIONS.length; d++) {
      const reach = DIRECTIONS[d][0] * x + DIRECTIONS[d][1] * y + DIRECTIONS[d][2] * z;
      if (reach > best[d]) { best[d] = reach; at[d] = i; }
    }
  }
  const points = [...new Set(at)].filter(i => i >= 0).flatMap(i => [positions[i], positions[i + 1], positions[i + 2]]);
  extremes.set(positions as object, points);
  return points;
}

type Point = [number, number];
/** Convex outline of screen points (monotone chain). */
export function screenHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const half = (input: Point[]) => {
    const chain: Point[] = [];
    for (const p of input) {
      while (chain.length > 1) {
        const [a, b] = chain.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

const triangleCount = (geometry: OutlineGeometry[]) =>
  geometry.reduce((sum, draw) => sum + (draw.indices?.length ?? draw.positions.length / 3) / 3, 0);

/** Contours of all marked parts, such as warnings, connected neighbors or a selection.
 *
 * Tracing a real silhouette costs milliseconds per part, too much to repeat for
 * dozens of parts in every frame. They are therefore traced over several frames
 * while the view rests, and kept until something moves. Until a part's turn
 * comes, and during movement, a tight hull of its own geometry marks it.
 */
export class MarkedOutlines {
  readonly canvas = document.createElement("canvas");
  private readonly outlines = new PartOutlines();
  private readonly shapes: RectangleOutlines;
  private readonly camera = new PerspectiveCamera();
  private state: unknown[] = [];
  private queue: OutlineMark[] = [];
  /** Marks whose contour cannot be traced; their hull stays. */
  private untraceable: OutlineMark[] = [];
  private width = 0;
  private height = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame: number | undefined;

  constructor(host: HTMLElement, name: string) {
    this.canvas.dataset.testid = name;
    this.canvas.setAttribute("aria-hidden", "true");
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "2" });
    host.appendChild(this.canvas);
    this.shapes = new RectangleOutlines(host);
  }

  draw(camera: Camera, width: number, height: number, marks: OutlineMark[]): void {
    camera.updateMatrixWorld(true);
    const state: unknown[] = [width, height, ...camera.projectionMatrix.elements, ...camera.matrixWorldInverse.elements];
    for (const { id, color, strokeWidth, part, box } of marks) {
      state.push(id, color, strokeWidth, part?.geometry.length ?? -1);
      for (const draw of part?.geometry ?? []) state.push(draw.positions, ...draw.matrix.elements);
      const extent = part?.bounds ?? box;
      if (extent) state.push(extent.min.x, extent.min.y, extent.min.z, extent.max.x, extent.max.y, extent.max.z);
    }
    // Nothing moved: keep the finished contours, or let the tracing go on.
    if (state.length === this.state.length && state.every((value, i) => value === this.state[i])) return;
    this.state = state;
    this.stop();
    this.width = width; this.height = height;
    // The scene mirrors its camera between frames, so keep this frame's view.
    this.camera.matrixAutoUpdate = this.camera.matrixWorldAutoUpdate = false;
    this.camera.projectionMatrix.copy(camera.projectionMatrix);
    this.camera.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.camera.matrixWorld.copy(camera.matrixWorld);
    this.camera.matrixWorldInverse.copy(camera.matrixWorldInverse);
    const traceable = ({ part }: OutlineMark) => !!part?.geometry.length && triangleCount(part.geometry) <= TRACEABLE_TRIANGLES;
    this.untraceable = marks.filter(mark => !traceable(mark));
    this.queue = marks.filter(traceable);
    const context = this.context(true);
    if (context && this.queue.length) {
      const live = this.queue.reduce((sum, mark) => sum + triangleCount(mark.part!.geometry), 0) <= LIVE_TRIANGLES;
      this.outlines.beginFrame();
      this.queue = this.queue.filter(mark => !((live || mark.priority) && this.trace(context, mark)));
      if (this.queue.length) this.timer = setTimeout(() => this.continue(), SETTLE_MS);
    }
    this.showShapes();
  }

  private context(clear = false): CanvasRenderingContext2D | null {
    let context: CanvasRenderingContext2D | null = null;
    try {
      const width = Math.max(1, this.width), height = Math.max(1, this.height);
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      context = this.canvas.getContext("2d");
      if (context?.isContextLost?.()) context = null;
      if (clear) context?.clearRect(0, 0, width, height);
    } catch { context = null; }
    this.canvas.style.visibility = context ? "visible" : "hidden";
    return context;
  }

  private trace(context: CanvasRenderingContext2D, mark: OutlineMark): boolean {
    try {
      return this.outlines.canDraw(true, true) &&
        this.outlines.draw(context, this.camera, mark.part!, this.width, this.height, mark.color, true, mark.strokeWidth ?? 2, true);
    } catch {
      return false; // One failed mask must not suppress the remaining marks.
    }
  }

  private continue(): void {
    this.frame = window.requestAnimationFrame(() => {
      this.frame = undefined;
      const context = this.context();
      if (!context) { this.untraceable.push(...this.queue); this.queue = []; this.showShapes(); return; }
      // One contour per frame is always finished, however long it takes: giving
      // up on a detailed part would repeat the same futile work forever.
      const start = performance.now();
      do {
        const mark = this.queue.shift()!;
        this.outlines.beginFrame(Infinity);
        if (!this.trace(context, mark)) this.untraceable.push(mark);
      } while (this.queue.length && performance.now() - start < FRAME_MS);
      this.showShapes();
      if (this.queue.length) this.continue();
    });
  }

  private showShapes(): void {
    this.shapes.beginFrame(this.camera, this.width, this.height);
    const projection = new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    for (const { part, box, color, strokeWidth } of [...this.untraceable, ...this.queue]) {
      const hull = part && this.hull(part, projection);
      if (hull) this.shapes.addPolygon(hull, this.width, this.height, color, strokeWidth);
      else {
        const extent = part?.bounds ?? box;
        if (extent) this.shapes.add(extent, this.width, this.height, color);
      }
    }
    this.shapes.finishFrame();
  }

  private hull(part: OutlinePart, projection: Matrix4): Point[] | null {
    const points: Point[] = [], combined = new Matrix4(), p = new Vector4();
    for (const { positions, matrix } of part.geometry) {
      combined.multiplyMatrices(projection, matrix);
      const source = extremePoints(positions);
      for (let i = 0; i < source.length; i += 3) {
        p.set(source[i], source[i + 1], source[i + 2], 1).applyMatrix4(combined);
        if (p.w <= 0 || p.z < -p.w || !Number.isFinite(p.x + p.y + p.w)) return null; // Reaches behind the camera.
        points.push([(p.x / p.w + 1) * this.width / 2, (1 - p.y / p.w) * this.height / 2]);
      }
    }
    const hull = screenHull(points);
    return hull.length > 2 ? hull : null;
  }

  private stop(): void {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  dispose(): void {
    this.stop();
    this.queue = []; this.untraceable = []; this.state = [];
    this.outlines.dispose(); this.shapes.dispose(); this.canvas.remove();
  }
}
