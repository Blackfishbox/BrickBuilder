import { Box3, PerspectiveCamera, Vector3 } from "three";
import type { Contact } from "./types";
import { PartOutlines, type OutlinePart } from "../engine/part-outlines";
import { RectangleOutlines } from "../engine/rectangle-outlines";
import { WarningOutlines, type WarningMark } from "../engine/warning-outlines";

/** Draw at most 32 suggested and 32 committed markers per frame (64 total). */
export const MARKER_LIMIT = 32;
export const INSTRUCTION_CHECKBOX_COLOR = "#00b8d9";
export const INSTRUCTION_ACTIVE_COLOR = "#e45e32";
export const OVERLAPPING_INSTRUCTION_STROKE_WIDTH = 4;
const SUGGESTION_MARKER_CLEARANCE = 16;
/** One small renderer-independent overlay. It never participates in picking,
 * instancing, source geometry, inventory or persistence.
 */
export class ConnectionOverlay {
  readonly canvas = document.createElement("canvas");
  contacts: Contact[] = [];
  previews: Contact[] = [];
  floating = new Map<string, Box3>();
  collisions = new Map<string, Box3>();
  focusedCollisions: ReadonlySet<string> = new Set();
  selection: ReadonlySet<string> = new Set();
  selectionColor = "#e45e32";
  selectionColors: ReadonlyMap<string, string> = new Map();
  selectionAccents: ReadonlyMap<string, { color: string; strokeWidth: number }> = new Map();
  private readonly outlines = new PartOutlines();
  private readonly rectangles: RectangleOutlines;
  private readonly warnings: WarningOutlines;
  private selectionOutlineOffset = 0;
  visible = true;
  constructor(host: HTMLElement) {
    this.canvas.dataset.testid = "connection-overlay";
    this.canvas.setAttribute("aria-hidden", "true");
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "2" });
    this.warnings = new WarningOutlines(host);
    host.appendChild(this.canvas);
    this.rectangles = new RectangleOutlines(host);
  }
  draw(camera: PerspectiveCamera, offset: number, bounds: (id: string) => Box3 | null,
    partGeometry?: (id: string, boundsOnly?: boolean) => OutlinePart | null): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.round(rect.width), height = Math.round(rect.height);
    let context: CanvasRenderingContext2D | null = null;
    try {
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = Math.max(1, width); this.canvas.height = Math.max(1, height);
      }
      context = this.canvas.getContext("2d");
      if (context?.isContextLost?.()) context = null;
      context?.clearRect(0, 0, width, height);
    } catch {
      // SVG rectangles remain available when even the overlay canvas is lost.
      context = null;
    }
    this.canvas.style.visibility = context ? "visible" : "hidden";
    this.outlines.beginFrame();
    this.rectangles.beginFrame(camera, width, height);
    camera.updateMatrixWorld();
    const project = (point: Vector3) => {
      const p = point.project(camera);
      return { x: (p.x + 1) * width / 2, y: (1 - p.y) * height / 2, visible: p.z >= -1 && p.z <= 1 };
    };
    const contacts = (this.visible ? this.contacts : []).slice(0, MARKER_LIMIT);
    const committedPositions = contacts.flatMap(contact => {
      const point = new Vector3(...contact.position); point.y += offset;
      const p = project(point);
      return p.visible ? [p] : [];
    });
    const previews: { contact: Contact; anchor: { x: number; y: number }; marker: { x: number; y: number } }[] = [];
    for (const contact of (this.visible ? this.previews : []).slice(0, MARKER_LIMIT)) {
      const point = new Vector3(...contact.position); point.y += offset;
      const anchor = project(point);
      if (!anchor.visible) continue;
      const occupied = (candidate: { x: number; y: number }) =>
        [...committedPositions, ...previews.map(preview => preview.marker)].some(position =>
          Math.hypot(candidate.x - position.x, candidate.y - position.y) < SUGGESTION_MARKER_CLEARANCE);
      let marker = { x: anchor.x, y: anchor.y };
      if (occupied(marker)) {
        // A deterministic screen-space spiral keeps dense suggestions readable
        // without changing their world-space contact locations.
        for (let attempt = 0; attempt < 128; attempt++) {
          const angle = attempt * 2.399963229728653;
          const radius = SUGGESTION_MARKER_CLEARANCE + 4 * Math.sqrt(attempt);
          const candidate = {
            x: anchor.x + Math.cos(angle) * radius,
            y: anchor.y + Math.sin(angle) * radius,
          };
          if (!occupied(candidate)) { marker = candidate; break; }
        }
      }
      previews.push({ contact, anchor, marker });
    }
    // Diagnostics and selection remain independent of the connection toggle.
    const marked = new Map<string, string>([
      ...[...this.floating.keys()].map(id => [id, "#c52236"] as const),
      ...[...this.collisions.keys()].map(id => [id, "#e87918"] as const),
    ]);
    const focusedCollisionIds: string[] = [];
    for (const id of this.focusedCollisions) {
      if (!this.collisions.has(id)) continue;
      focusedCollisionIds.push(id);
      marked.delete(id);
      marked.set(id, "#00b8d9");
    }
    for (const id of this.selection) {
      marked.delete(id);
      marked.set(id, this.selectionColors.get(id) ?? this.selectionColor);
    }
    const selectedIds = [...this.selection];
    if (selectedIds.length) {
      const start = this.selectionOutlineOffset % selectedIds.length;
      this.selectionOutlineOffset = (start + 1) % selectedIds.length;
      selectedIds.push(...selectedIds.splice(0, start));
    }
    const drawPart = (id: string, color: string, strokeWidth = 2, selection = false) => {
      let part: OutlinePart | null = null;
      try {
        const canDraw = context && this.outlines.canDraw(true, selection);
        part = partGeometry?.(id, selection ? false : !canDraw) ?? null;
        if (canDraw && part && this.outlines.draw(context!, camera, part, width, height, color, true, strokeWidth, selection)) return;
      } catch {
        // A failed mask/geometry read must not suppress the remaining markers.
      }
      if (selection) return;
      let box = part?.bounds;
      if (!box || box.isEmpty()) box = extent(id) ?? undefined;
      if (box) this.rectangles.add(box, width, height, color, strokeWidth);
    };
    const extent = (id: string): Box3 | null => {
      let box = this.collisions.get(id) ?? this.floating.get(id);
      try { box = bounds(id) ?? box; } catch { /* Keep the diagnostic snapshot. */ }
      return box ? box.clone().translate(new Vector3(0, offset, 0)) : null;
    };
    for (const id of selectedIds) {
      const accent = this.selectionAccents.get(id);
      if (accent) drawPart(id, accent.color, accent.strokeWidth, true);
      drawPart(id, marked.get(id)!, 2, true);
    }
    const focused = new Set(focusedCollisionIds);
    const warnings = [...marked].filter(([id]) => !this.selection.has(id)).map(([id, color]): WarningMark => {
      let part: OutlinePart | null = null;
      try { part = partGeometry?.(id) ?? null; } catch { /* Its extent still marks the part. */ }
      return { id, color, part, priority: focused.has(id), box: part ? null : extent(id) };
    }).sort((a, b) => Number(b.priority) - Number(a.priority));
    this.warnings.draw(camera, width, height, warnings);
    const outlined = new Set(marked.keys());
    if (!context) { this.rectangles.finishFrame(); return; }
    for (const { contact, anchor, marker } of previews) {
      context.save();
      context.strokeStyle = "#2878c7"; context.fillStyle = "#fff";
      context.lineWidth = 2; context.setLineDash([2, 2]);
      if (marker.x !== anchor.x || marker.y !== anchor.y) {
        context.globalAlpha = 0.65; context.lineWidth = 1; context.setLineDash([1, 3]);
        context.beginPath(); context.moveTo(anchor.x, anchor.y); context.lineTo(marker.x, marker.y); context.stroke();
        context.globalAlpha = 1; context.lineWidth = 2; context.setLineDash([2, 2]);
      }
      context.beginPath(); context.arc(marker.x, marker.y, 7, 0, Math.PI * 2); context.fill(); context.stroke();
      context.setLineDash([]);
      context.beginPath(); context.moveTo(marker.x - 3, marker.y); context.lineTo(marker.x + 3, marker.y);
      context.moveTo(marker.x, marker.y - 3); context.lineTo(marker.x, marker.y + 3); context.stroke();
      context.restore();
      if (outlined.has(contact.targetId)) continue;
      outlined.add(contact.targetId);
      if (partGeometry) { drawPart(contact.targetId, "#2878c7"); continue; }
      const box = bounds(contact.targetId); if (!box) continue;
      const points = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z])
        points.push(project(new Vector3(x, y + offset, z)));
      if (points.some(v => !v.visible)) continue;
      const xs = points.map(v => v.x), ys = points.map(v => v.y);
      context.save(); context.strokeStyle = "#2878c7"; context.globalAlpha = 0.8;
      context.setLineDash([2, 3]);
      context.strokeRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      context.restore();
    }
    for (const contact of (this.visible ? this.contacts : []).slice(0, MARKER_LIMIT)) {
      const point = new Vector3(...contact.position); point.y += offset;
      const p = project(point); if (!p.visible) continue;
      const color = contact.state === "verified" ? "#087b61" : "#d17b12";
      context.strokeStyle = color; context.lineWidth = 2;
      context.fillStyle = contact.state === "verified" ? "#e4fff4" : "#fff3cf";
      context.beginPath(); context.arc(p.x, p.y, 5, 0, Math.PI * 2); context.fill(); context.stroke();
      context.beginPath(); context.moveTo(p.x - 8, p.y); context.lineTo(p.x + 8, p.y);
      context.moveTo(p.x, p.y - 8); context.lineTo(p.x, p.y + 8); context.stroke();
      if (outlined.has(contact.targetId)) continue;
      outlined.add(contact.targetId);
      if (partGeometry) { drawPart(contact.targetId, color); continue; }
      const box = bounds(contact.targetId); if (!box) continue;
      const points = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(project(new Vector3(x, y + offset, z)));
      if (points.some(v => !v.visible)) continue;
      const xs = points.map(v => v.x), ys = points.map(v => v.y);
      context.save(); context.globalAlpha = 0.65; context.setLineDash([3, 4]); context.lineWidth = 1;
      context.strokeRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      context.restore();
    }
    this.rectangles.finishFrame();
  }
  dispose(): void {
    this.contacts = []; this.previews = []; this.floating.clear(); this.collisions.clear();
    this.focusedCollisions = new Set(); this.selection = new Set();
    this.selectionColors = new Map(); this.selectionAccents = new Map();
    this.outlines.dispose(); this.rectangles.dispose(); this.warnings.dispose(); this.canvas.remove();
  }
}
