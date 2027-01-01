import { Box3, PerspectiveCamera, Vector3 } from "three";
import type { Contact } from "./types";
import { PartOutlines, type OutlinePart } from "../engine/part-outlines";
import { MarkedOutlines, type OutlineMark } from "../engine/marked-outlines";

/** Draw at most 32 suggested and 32 committed markers per frame (64 total). */
export const MARKER_LIMIT = 32;
export const INSTRUCTION_CHECKBOX_COLOR = "#00b8d9";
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
  private readonly warnings: MarkedOutlines;
  private readonly neighbors: MarkedOutlines;
  private readonly selected: MarkedOutlines;
  visible = true;
  constructor(host: HTMLElement) {
    this.canvas.dataset.testid = "connection-overlay";
    this.canvas.setAttribute("aria-hidden", "true");
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "2" });
    this.warnings = new MarkedOutlines(host, "warning-outlines");
    this.neighbors = new MarkedOutlines(host, "neighbor-outlines");
    this.selected = new MarkedOutlines(host, "selection-outlines");
    host.appendChild(this.canvas);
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
      // The marked parts keep their SVG shapes when even this canvas is lost.
      context = null;
    }
    this.canvas.style.visibility = context ? "visible" : "hidden";
    this.outlines.beginFrame();
    camera.updateMatrixWorld();
    const project = (point: Vector3) => {
      const p = point.project(camera);
      return { x: (p.x + 1) * width / 2, y: (1 - p.y) * height / 2, visible: p.z >= -1 && p.z <= 1 };
    };
    const contacts = (this.visible ? this.contacts : []).slice(0, MARKER_LIMIT);
    const committed = contacts.flatMap(contact => {
      const point = new Vector3(...contact.position); point.y += offset;
      const p = project(point);
      return p.visible ? [{ contact, p, color: contact.state === "verified" ? "#087b61" : "#d17b12" }] : [];
    });
    const previews: { contact: Contact; anchor: { x: number; y: number }; marker: { x: number; y: number } }[] = [];
    for (const contact of (this.visible ? this.previews : []).slice(0, MARKER_LIMIT)) {
      const point = new Vector3(...contact.position); point.y += offset;
      const anchor = project(point);
      if (!anchor.visible) continue;
      const occupied = (candidate: { x: number; y: number }) =>
        [...committed.map(({ p }) => p), ...previews.map(preview => preview.marker)].some(position =>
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
    const drawSelected = (id: string, color: string, strokeWidth = 2) => {
      try {
        const part = partGeometry?.(id, false);
        if (part && context && this.outlines.canDraw(true, true)) this.outlines.draw(context, camera, part, width, height, color, true, strokeWidth, true);
      } catch {
        // A failed mask/geometry read must not suppress the remaining markers.
      }
    };
    const extent = (id: string): Box3 | null => {
      let box = this.collisions.get(id) ?? this.floating.get(id);
      try { box = bounds(id) ?? box; } catch { /* Keep the diagnostic snapshot. */ }
      return box ? box.clone().translate(new Vector3(0, offset, 0)) : null;
    };
    // A single part follows every movement exactly. Several would exceed the
    // time of a frame, so their contours are completed once the view rests.
    const several: OutlineMark[] = [];
    for (const id of this.selection) {
      const accent = this.selectionAccents.get(id), color = marked.get(id)!;
      if (this.selection.size === 1) {
        if (accent) drawSelected(id, accent.color, accent.strokeWidth);
        drawSelected(id, color);
        continue;
      }
      let part: OutlinePart | null = null;
      try { part = partGeometry?.(id, false) ?? null; } catch { /* Selected parts are never marked by a mere box. */ }
      if (!part?.geometry.length) continue;
      const priority = several.length === 0;
      if (accent) several.push({ id, part, color: accent.color, strokeWidth: accent.strokeWidth, priority });
      several.push({ id, part, color, priority });
    }
    this.selected.draw(camera, width, height, several);
    const focused = new Set(focusedCollisionIds);
    const mark = (id: string, color: string, priority = false): OutlineMark => {
      let part: OutlinePart | null = null;
      try { part = partGeometry?.(id) ?? null; } catch { /* Its extent still marks the part. */ }
      return { id, color, part, priority, box: part ? null : extent(id) };
    };
    const warnings = [...marked].filter(([id]) => !this.selection.has(id))
      .map(([id, color]) => mark(id, color, focused.has(id)))
      .sort((a, b) => Number(b.priority) - Number(a.priority));
    this.warnings.draw(camera, width, height, warnings);
    // Suggested neighbors first; a part with several contacts is outlined once.
    const neighbors = new Map<string, string>();
    const addNeighbor = (id: string, color: string) => {
      if (!marked.has(id) && !neighbors.has(id)) neighbors.set(id, color);
    };
    for (const { contact } of previews) addNeighbor(contact.targetId, "#2878c7");
    for (const { contact, color } of committed) addNeighbor(contact.targetId, color);
    this.neighbors.draw(camera, width, height, [...neighbors].map(([id, color]) => mark(id, color)));
    if (!context) return;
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
    }
    for (const { contact, p, color } of committed) {
      context.strokeStyle = color; context.lineWidth = 2;
      context.fillStyle = contact.state === "verified" ? "#e4fff4" : "#fff3cf";
      context.beginPath(); context.arc(p.x, p.y, 5, 0, Math.PI * 2); context.fill(); context.stroke();
      context.beginPath(); context.moveTo(p.x - 8, p.y); context.lineTo(p.x + 8, p.y);
      context.moveTo(p.x, p.y - 8); context.lineTo(p.x, p.y + 8); context.stroke();
    }
  }
  dispose(): void {
    this.contacts = []; this.previews = []; this.floating.clear(); this.collisions.clear();
    this.focusedCollisions = new Set(); this.selection = new Set();
    this.selectionColors = new Map(); this.selectionAccents = new Map();
    this.outlines.dispose(); this.warnings.dispose(); this.neighbors.dispose(); this.selected.dispose(); this.canvas.remove();
  }
}
