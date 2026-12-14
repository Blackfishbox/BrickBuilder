import { Box3, PerspectiveCamera, Vector3 } from "three";

export type RotationAxis = "x" | "y" | "z";
export type RotationHandleKey = `${RotationAxis}:${1 | -1}`;
export type RotationHandleLabels = {
  group: string;
  handles: Record<RotationHandleKey, string>;
  formatDegrees?: (degrees: number) => string;
  angleLabel?: (axis: RotationAxis, degrees: number) => string;
};

type HandleLayout = {
  axis: RotationAxis;
  key: RotationHandleKey;
  center: Vector3;
  tangentX: number;
  tangentY: number;
  radiusPixels: number;
};

type ActiveDrag = HandleLayout & {
  pointerId: number;
  startX: number;
  startY: number;
};

type PendingChange = {
  axis: RotationAxis;
  deltaDegrees: number;
  pivot: [number, number, number];
};

const AXES: Record<RotationAxis, Vector3> = {
  x: new Vector3(1, 0, 0),
  y: new Vector3(0, 1, 0),
  z: new Vector3(0, 0, 1),
};

const RADIALS: Record<RotationAxis, Vector3> = {
  x: new Vector3(0, 1, 0),
  y: new Vector3(0, 0, 1),
  z: new Vector3(1, 0, 0),
};

const HANDLES: readonly { axis: RotationAxis; sign: 1 | -1 }[] = [
  { axis: "x", sign: 1 }, { axis: "x", sign: -1 },
  { axis: "y", sign: 1 }, { axis: "y", sign: -1 },
  { axis: "z", sign: 1 }, { axis: "z", sign: -1 },
];

export class SelectionRotationGizmo {
  readonly root = document.createElement("div");
  readonly readout = document.createElement("output");
  private readonly buttons = new Map<RotationHandleKey, HTMLButtonElement>();
  private readonly layouts = new Map<RotationHandleKey, HandleLayout>();
  private activeDrag: ActiveDrag | null = null;
  private labels?: RotationHandleLabels;
  private readoutAnchor = { x: 0, y: 0 };
  private pendingChange: PendingChange | null = null;
  private pendingFrame: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    host: HTMLElement,
    private readonly callbacks: {
      onStart(): void;
      onChange(axis: RotationAxis, deltaDegrees: number, pivot: [number, number, number]): void;
      onEnd(): void;
    },
  ) {
    this.root.className = "selection-rotation-gizmo";
    this.root.dataset.testid = "selection-rotation-gizmo";
    this.root.setAttribute("role", "group");
    this.root.style.display = "none";
    this.readout.className = "selection-rotation-readout";
    this.readout.dataset.testid = "selection-rotation-readout";
    this.readout.style.display = "none";
    this.root.appendChild(this.readout);
    for (const { axis, sign } of HANDLES) {
      const key: RotationHandleKey = `${axis}:${sign}`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "selection-rotation-handle";
      button.dataset.axis = axis;
      button.dataset.sign = String(sign);
      button.dataset.testid = `rotation-handle-${axis}-${sign > 0 ? "positive" : "negative"}`;
      button.tabIndex = 0;
      button.innerHTML = '<svg viewBox="0 0 36 36" aria-hidden="true"><path class="rotation-arrow-outline" d="M8 13a11 11 0 1 1 1.3 10.7"/><path class="rotation-arrow-outline" d="m5 20 4.3 3.7 3.4-4.5"/><path class="rotation-arrow" d="M8 13a11 11 0 1 1 1.3 10.7"/><path class="rotation-arrow" d="m5 20 4.3 3.7 3.4-4.5"/></svg><span class="selection-rotation-axis" aria-hidden="true"></span>';
      button.querySelector(".selection-rotation-axis")!.textContent = axis.toUpperCase();
      button.addEventListener("pointerdown", event => this.startDrag(key, event));
      button.addEventListener("pointermove", event => this.moveDrag(event));
      button.addEventListener("pointerup", event => this.finishDrag(event.pointerId));
      button.addEventListener("pointercancel", event => this.finishDrag(event.pointerId));
      button.addEventListener("click", event => {
        if (event.detail !== 0) return;
        const layout = this.layouts.get(key);
        if (!layout) return;
        event.preventDefault();
        this.callbacks.onStart();
        this.callbacks.onChange(axis, 15, [layout.center.x, layout.center.y, layout.center.z]);
        this.callbacks.onEnd();
      });
      this.buttons.set(key, button);
      this.root.appendChild(button);
    }
    host.appendChild(this.root);
  }

  get isDragging(): boolean { return this.activeDrag !== null; }

  update(
    camera: PerspectiveCamera,
    bounds: Box3,
    enabled: boolean,
    labels: RotationHandleLabels,
    pivotOverride: Vector3 | null = null,
  ): void {
    this.labels = labels;
    this.root.setAttribute("aria-label", labels.group);
    const host = this.root.parentElement;
    const rectangle = host?.getBoundingClientRect();
    if (!enabled || bounds.isEmpty() || !rectangle?.width || !rectangle.height) {
      this.root.style.display = "none";
      for (const button of this.buttons.values()) button.style.display = "none";
      if (!this.activeDrag) this.layouts.clear();
      return;
    }

    camera.updateMatrixWorld(true);
    this.root.style.display = "block";
    const center = pivotOverride?.clone() ?? bounds.getCenter(new Vector3());
    const centerPoint = center.clone().project(camera);
    if (centerPoint.z < -1 || centerPoint.z > 1) {
      this.root.style.display = "none";
      return;
    }
    const centerScreen = {
      x: (centerPoint.x + 1) * rectangle.width / 2,
      y: (1 - centerPoint.y) * rectangle.height / 2,
    };
    this.readoutAnchor = centerScreen;
    this.positionReadout();
    const size = bounds.getSize(new Vector3());
    const radius = Math.max(size.length() * 0.58, camera.position.distanceTo(center) * 0.1, 1);
    this.layouts.clear();

    for (const { axis, sign } of HANDLES) {
      const key: RotationHandleKey = `${axis}:${sign}`;
      const button = this.buttons.get(key)!;
      button.setAttribute("aria-label", labels.handles[key]);
      button.title = labels.handles[key];

      const radial = RADIALS[axis].clone().multiplyScalar(sign);
      const tangent = AXES[axis].clone().cross(radial).normalize();
      const worldPoint = center.clone().addScaledVector(radial, radius);
      const projected = worldPoint.clone().project(camera);
      const projectedTangent = worldPoint.clone().addScaledVector(tangent, radius * 0.25).project(camera);
      if (projected.z < -1 || projected.z > 1) {
        button.style.display = "none";
        continue;
      }
      const x = (projected.x + 1) * rectangle.width / 2;
      const y = (1 - projected.y) * rectangle.height / 2;
      let tangentX = (projectedTangent.x - projected.x) * rectangle.width / 2;
      let tangentY = -(projectedTangent.y - projected.y) * rectangle.height / 2;
      let radiusPixels = Math.hypot(x - centerScreen.x, y - centerScreen.y);
      let tangentLength = Math.hypot(tangentX, tangentY);
      if (radiusPixels < 9 || tangentLength < 2) {
        const fallbackAngle = (axis === "x" ? -Math.PI / 4 : axis === "y" ? Math.PI / 4 : Math.PI / 2) +
          (sign < 0 ? Math.PI : 0);
        radiusPixels = Math.max(radiusPixels, 28);
        tangentX = -Math.sin(fallbackAngle);
        tangentY = Math.cos(fallbackAngle);
        tangentLength = 1;
      }
      tangentX /= tangentLength;
      tangentY /= tangentLength;
      const angle = Math.atan2(tangentY, tangentX) * 180 / Math.PI + 90;
      button.style.display = "grid";
      button.style.left = `${Math.max(20, Math.min(rectangle.width - 20, x))}px`;
      button.style.top = `${Math.max(20, Math.min(rectangle.height - 20, y))}px`;
      button.style.setProperty("--rotation-arrow-angle", `${angle}deg`);
      this.layouts.set(key, { axis, key, center, tangentX, tangentY, radiusPixels });
    }
  }

  dispose(): void {
    if (this.activeDrag) this.finishDrag(this.activeDrag.pointerId);
    this.root.remove();
    this.buttons.clear();
    this.layouts.clear();
  }

  private startDrag(key: RotationHandleKey, event: PointerEvent): void {
    const layout = this.layouts.get(key);
    if (!layout) return;
    event.preventDefault();
    event.stopPropagation();
    this.activeDrag = {
      ...layout,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    this.showAngle(layout.axis, 0);
    try { (event.currentTarget as HTMLButtonElement).setPointerCapture(event.pointerId); } catch { /* Pointer capture is not available in every test browser. */ }
    this.callbacks.onStart();
  }

  private moveDrag(event: PointerEvent): void {
    const drag = this.activeDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const tangentPixels = (event.clientX - drag.startX) * drag.tangentX +
      (event.clientY - drag.startY) * drag.tangentY;
    const deltaDegrees = Math.round(tangentPixels / drag.radiusPixels * 180 / Math.PI);
    this.pendingChange = {
      axis: drag.axis,
      deltaDegrees,
      pivot: [drag.center.x, drag.center.y, drag.center.z],
    };
    if (this.pendingFrame === null && this.pendingTimer === null) {
      if (typeof window.requestAnimationFrame === "function") {
        this.pendingFrame = window.requestAnimationFrame(() => {
          this.pendingFrame = null;
          this.flushPendingChange();
        });
      } else {
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          this.flushPendingChange();
        }, 0);
      }
    }
  }

  private finishDrag(pointerId: number): void {
    if (this.activeDrag?.pointerId !== pointerId) return;
    this.flushPendingChange();
    this.activeDrag = null;
    this.readout.style.display = "none";
    this.callbacks.onEnd();
  }

  private flushPendingChange(): void {
    if (this.pendingFrame !== null) {
      window.cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = null;
    }
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    const pending = this.pendingChange;
    this.pendingChange = null;
    if (pending) {
      this.showAngle(pending.axis, pending.deltaDegrees);
      this.callbacks.onChange(pending.axis, pending.deltaDegrees, pending.pivot);
    }
  }

  private showAngle(axis: RotationAxis, degrees: number): void {
    const amount = this.labels?.formatDegrees?.(Math.abs(degrees)) ?? String(Math.round(Math.abs(degrees)));
    const direction = degrees < 0 ? "−" : "+";
    this.readout.textContent = `${axis.toUpperCase()} ${direction}${amount}°`;
    this.readout.setAttribute("aria-label", this.labels?.angleLabel?.(axis, degrees) ?? this.readout.textContent);
    this.positionReadout();
    this.readout.style.display = "block";
  }

  private positionReadout(): void {
    this.readout.style.left = `${this.readoutAnchor.x}px`;
    this.readout.style.top = `${this.readoutAnchor.y}px`;
  }
}
