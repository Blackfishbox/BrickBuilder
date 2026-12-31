import { Box3, Vector3 } from "three";

/**
 * Exact visibility test for straight insertion paths.
 *
 * Moving a part to infinity along a direction hits another part precisely if,
 * somewhere in the plane perpendicular to that direction, the other part has
 * material ahead of the moving part. Two depth maps per part therefore answer
 * the question for the whole path: no sampled poses that could tunnel through
 * thin plates, and no watertight mesh required.
 *
 * All coordinates are LDU in the editor's orientation (Y points up).
 */

/** Sampling distance. The LEGO system grid is a multiple of this. */
const PIXEL = 2;
/** Nominal contact faces and rounded transforms are not obstacles. */
const DEPTH_TOLERANCE = 1.5;
const MAX_PIXELS = 3_000_000;
/** Buckets of the projected index, two studs wide. */
const CELL = 40;
const MAX_CELLS = 256;
const SAME_DIRECTION = 1 - 2e-6;

export interface SweepPart {
  /** World bounds; empty or missing bounds mean the position is unknown. */
  box?: Box3;
  /** Parts with an equal key share one mesh in local coordinates. */
  shape: string;
  /** Row-major 3x3 basis and translation from the local mesh to the world. */
  basis: readonly number[];
  origin: Vector3;
  /** Triangle soup, nine numbers per triangle. Undefined without geometry. */
  mesh: () => readonly ArrayLike<number>[] | undefined;
}

/** Mating material that is allowed to overlap while a connector disengages. */
export interface Exemption { center: Vector3; half: Vector3; radius: number }
export interface Direction { line: number; sign: 1 | -1; vector: Vector3 }
/** "overlap": the only contact is with a part that already intrudes in the
 * finished model, so its placement rather than the path is at fault. */
export type Obstruction = "clear" | "blocked" | "unknown" | "overlap";

interface Line { n: Vector3; u: Vector3; v: Vector3; rects?: Float64Array; cells: Map<string, number[]>; wide: number[] }
/** Bounds of a part as seen along a line; `low` and `high` are its depth. */
interface Rect { u0: number; u1: number; v0: number; v1: number; low: number; high: number }
interface DepthMap { u: number; v: number; width: number; height: number; low: Float32Array; high: Float32Array }
interface PlacedMap { map: DepthMap; u: number; v: number; depth: number }

function project(line: Line, basis: readonly number[]) {
  const row = (axis: Vector3) => [0, 1, 2].map(i =>
    axis.x * basis[i] + axis.y * basis[3 + i] + axis.z * basis[6 + i]);
  return { u: row(line.u), v: row(line.v), n: row(line.n) };
}

function rasterize(mesh: readonly ArrayLike<number>[], axes: ReturnType<typeof project>, du: number, dv: number): DepthMap | undefined {
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  const at = (axis: number[], p: ArrayLike<number>, i: number) => axis[0] * p[i] + axis[1] * p[i + 1] + axis[2] * p[i + 2];
  for (const p of mesh) for (let i = 0; i + 2 < p.length; i += 3) {
    const u = at(axes.u, p, i) / PIXEL + du, v = at(axes.v, p, i) / PIXEL + dv;
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
  }
  if (!Number.isFinite(minU + maxU + minV + maxV)) return;
  const u0 = Math.floor(minU), v0 = Math.floor(minV);
  const width = Math.max(1, Math.ceil(maxU) - u0), height = Math.max(1, Math.ceil(maxV) - v0);
  if (width * height > MAX_PIXELS) return;
  const low = new Float32Array(width * height).fill(Infinity);
  const high = new Float32Array(width * height).fill(-Infinity);
  for (const p of mesh) for (let i = 0; i + 8 < p.length; i += 9) {
    const ax = at(axes.u, p, i) / PIXEL + du - u0, ay = at(axes.v, p, i) / PIXEL + dv - v0;
    const bx = at(axes.u, p, i + 3) / PIXEL + du - u0, by = at(axes.v, p, i + 3) / PIXEL + dv - v0;
    const cx = at(axes.u, p, i + 6) / PIXEL + du - u0, cy = at(axes.v, p, i + 6) / PIXEL + dv - v0;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-7) continue;
    const az = at(axes.n, p, i), bz = at(axes.n, p, i + 3), cz = at(axes.n, p, i + 6);
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const b = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area;
      const c = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
      if (b < -1e-6 || c < -1e-6 || b + c > 1 + 1e-6) continue;
      const z = az + b * (bz - az) + c * (cz - az), k = y * width + x;
      if (z < low[k]) low[k] = z;
      if (z > high[k]) high[k] = z;
    }
  }
  return { u: u0, v: v0, width, height, low, high };
}

export class SweepGeometry {
  private readonly lines: Line[] = [];
  private readonly maps = new Map<string, DepthMap | null>();
  private readonly placed = new Map<number, PlacedMap | null>();

  private readonly intrusions = new Map<number, boolean>();

  /** `intrudes` tells whether two parts occupy the same space when finished. */
  constructor(readonly parts: readonly SweepPart[], private readonly intrudes?: (a: number, b: number) => boolean) {
    for (const axis of [new Vector3(0, 1, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 1)]) this.direction(axis);
  }

  direction(vector: Vector3): Direction {
    const n = vector.clone().normalize();
    for (const [line, known] of this.lines.entries()) {
      const dot = known.n.dot(n);
      if (Math.abs(dot) >= SAME_DIRECTION) {
        return { line, sign: dot > 0 ? 1 : -1, vector: known.n.clone().multiplyScalar(dot > 0 ? 1 : -1) };
      }
    }
    // Keep the raster aligned with the building grid wherever possible.
    const helper = Math.abs(n.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const u = helper.addScaledVector(n, -helper.dot(n)).normalize();
    this.lines.push({ n, u, v: new Vector3().crossVectors(n, u), cells: new Map(), wide: [] });
    return { line: this.lines.length - 1, sign: 1, vector: n.clone() };
  }

  /** Six numbers per part; objects would dominate the memory of a large model. */
  private rects(line: Line): Float64Array {
    if (line.rects) return line.rects;
    const rects = line.rects = new Float64Array(this.parts.length * 6);
    const corner = new Vector3();
    for (const [index, { box }] of this.parts.entries()) {
      const rect: Rect = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity, low: Infinity, high: -Infinity };
      if (box && !box.isEmpty()) for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        const u = corner.dot(line.u), v = corner.dot(line.v), n = corner.dot(line.n);
        rect.u0 = Math.min(rect.u0, u); rect.u1 = Math.max(rect.u1, u);
        rect.v0 = Math.min(rect.v0, v); rect.v1 = Math.max(rect.v1, v);
        rect.low = Math.min(rect.low, n); rect.high = Math.max(rect.high, n);
      }
      rects.set([rect.u0, rect.u1, rect.v0, rect.v1, rect.low, rect.high], index * 6);
      if (!Number.isFinite(rect.u0)) continue;
      if (!this.eachCell(rect, key => {
        const bucket = line.cells.get(key);
        if (bucket) bucket.push(index); else line.cells.set(key, [index]);
      })) line.wide.push(index);
    }
    return rects;
  }

  private rectAt(rects: Float64Array, part: number): Rect {
    const at = part * 6;
    return { u0: rects[at], u1: rects[at + 1], v0: rects[at + 2], v1: rects[at + 3], low: rects[at + 4], high: rects[at + 5] };
  }

  private eachCell(rect: Rect, visit: (key: string) => void): boolean {
    const u0 = Math.floor(rect.u0 / CELL), u1 = Math.floor(rect.u1 / CELL);
    const v0 = Math.floor(rect.v0 / CELL), v1 = Math.floor(rect.v1 / CELL);
    if ((u1 - u0 + 1) * (v1 - v0 + 1) > MAX_CELLS) return false;
    for (let u = u0; u <= u1; u++) for (let v = v0; v <= v1; v++) visit(`${u}:${v}`);
    return true;
  }

  /** Parts whose bounds reach into the path, nearest first. */
  ahead(part: number, direction: Direction, offset?: Vector3): number[] {
    const line = this.lines[direction.line], rects = this.rects(line);
    let rect = this.rectAt(rects, part);
    if (!Number.isFinite(rect.u0)) return [];
    if (offset) {
      const u = offset.dot(line.u), v = offset.dot(line.v), n = offset.dot(line.n);
      rect = { u0: rect.u0 + u, u1: rect.u1 + u, v0: rect.v0 + v, v1: rect.v1 + v, low: rect.low + n, high: rect.high + n };
    }
    const found = new Set<number>(line.wide);
    if (!this.eachCell(rect, key => { for (const other of line.cells.get(key) ?? []) found.add(other); })) {
      for (let index = 0; index < this.parts.length; index++) if (Number.isFinite(rects[index * 6])) found.add(index);
    }
    found.delete(part);
    const slack = PIXEL / 2;
    const forward = direction.sign === 1;
    const gap = (other: number) => forward ? rects[other * 6 + 4] - rect.high : rect.low - rects[other * 6 + 5];
    return [...found].filter(index => {
      const other = this.rectAt(rects, index);
      return other.u0 < rect.u1 - slack && other.u1 > rect.u0 + slack && other.v0 < rect.v1 - slack && other.v1 > rect.v0 + slack &&
        (forward ? other.high > rect.low + DEPTH_TOLERANCE : other.low < rect.high - DEPTH_TOLERANCE);
    }).sort((a, b) => gap(a) - gap(b) || a - b);
  }

  private depthMap(part: number, lineIndex: number): PlacedMap | null {
    const id = part * 4096 + lineIndex, known = this.placed.get(id);
    if (known !== undefined) return known;
    const line = this.lines[lineIndex], { shape, basis, origin, mesh } = this.parts[part];
    const axes = project(line, basis);
    const ou = origin.dot(line.u) / PIXEL, ov = origin.dot(line.v) / PIXEL;
    // Identical parts on the same grid phase share one raster.
    const pu = Math.round(ou * 8) / 8, pv = Math.round(ov * 8) / 8;
    const iu = Math.floor(pu), iv = Math.floor(pv);
    const key = [shape, ...[...axes.u, ...axes.v, ...axes.n].map(value => Math.round(value * 1e4)), pu - iu, pv - iv].join("|");
    let map = this.maps.get(key);
    if (map === undefined) {
      const triangles = mesh();
      map = triangles && rasterize(triangles, axes, pu - iu, pv - iv) || null;
      this.maps.set(key, map);
    }
    const result = map && { map, u: map.u + iu, v: map.v + iv, depth: origin.dot(line.n) };
    this.placed.set(id, result);
    return result;
  }

  hasGeometry(part: number): boolean { return !!this.depthMap(part, 0); }

  /** Does `other` stand in the way of `part`, optionally starting displaced
   * by `offset` and travelling only `reach` instead of leaving entirely? */
  obstruction(part: number, other: number, direction: Direction, options: {
    exemptions?: readonly Exemption[]; offset?: Vector3; reach?: number;
  } = {}): Obstruction {
    const a = this.depthMap(part, direction.line), b = this.depthMap(other, direction.line);
    if (!a || !b) return "unknown";
    const line = this.lines[direction.line], { offset, reach = Infinity } = options;
    const au = a.u + (offset ? Math.round(offset.dot(line.u) / PIXEL) : 0);
    const av = a.v + (offset ? Math.round(offset.dot(line.v) / PIXEL) : 0);
    const u0 = Math.max(au, b.u), u1 = Math.min(au + a.map.width, b.u + b.map.width);
    const v0 = Math.max(av, b.v), v1 = Math.min(av + a.map.height, b.v + b.map.height);
    const width = u1 - u0;
    if (width < 2 || v1 - v0 < 2) return "clear";
    const forward = direction.sign === 1;
    const shift = a.depth + (offset ? offset.dot(line.n) : 0) - b.depth;
    const exempt = options.exemptions?.map(({ center, half, radius }) => ({
      u: center.dot(line.u), v: center.dot(line.v), hu: half.dot(line.u), hv: half.dot(line.v), r: radius * radius,
    }));
    const allowed = (u: number, v: number) => !!exempt?.some(zone => {
      const x = (u + 0.5) * PIXEL - zone.u, y = (v + 0.5) * PIXEL - zone.v;
      const length = zone.hu * zone.hu + zone.hv * zone.hv;
      const t = length > 1e-9 ? Math.max(-1, Math.min(1, (x * zone.hu + y * zone.hv) / length)) : 0;
      return (x - t * zone.hu) ** 2 + (y - t * zone.hv) ** 2 <= zone.r;
    });
    let previous = new Uint8Array(width), current = new Uint8Array(width), touched = false;
    for (let v = v0; v < v1; v++) {
      const rowA = (v - av) * a.map.width - au, rowB = (v - b.v) * b.map.width - b.u;
      for (let u = u0; u < u1; u++) {
        const i = u - u0, ka = rowA + u, kb = rowB + u;
        const lowA = a.map.low[ka] + shift, highA = a.map.high[ka] + shift, lowB = b.map.low[kb], highB = b.map.high[kb];
        // Empty pixels hold infinities and never satisfy the comparisons.
        const hit = forward
          ? highB > lowA + DEPTH_TOLERANCE && lowB < highA + reach - DEPTH_TOLERANCE
          : lowB < highA - DEPTH_TOLERANCE && highB > lowA - reach + DEPTH_TOLERANCE;
        // 2 = material strictly ahead, 1 = alongside or around the moving part.
        const apart = forward ? lowB > highA - DEPTH_TOLERANCE : highB < lowA + DEPTH_TOLERANCE;
        current[i] = hit && !allowed(u, v) ? apart ? 2 : 1 : 0;
        // One stray pixel row is rounding at a shared face, not material.
        if (!i || !current[i] || !current[i - 1] || !previous[i] || !previous[i - 1]) continue;
        if (options.exemptions?.length || !this.intrudes || Math.min(current[i], current[i - 1], previous[i], previous[i - 1]) === 2) return "blocked";
        touched = true;
      }
      [previous, current] = [current, previous];
    }
    if (!touched) return "clear";
    return this.intruding(part, other) ? "overlap" : "blocked";
  }

  private intruding(a: number, b: number): boolean {
    const key = Math.min(a, b) * this.parts.length + Math.max(a, b);
    let known = this.intrusions.get(key);
    if (known === undefined) this.intrusions.set(key, known = this.intrudes!(a, b));
    return known;
  }
}
