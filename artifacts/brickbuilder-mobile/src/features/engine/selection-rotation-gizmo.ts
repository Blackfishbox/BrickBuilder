import { Box3, PerspectiveCamera, Vector3 } from "three";

export type RotationAxis = "x" | "y" | "z";
export type RotationAngles = Record<RotationAxis, number>;
export type RotationHandleKey = `${RotationAxis}:${1 | -1}`;
export type RotationHandleLabels = {
  group: string;
  handles: Record<RotationHandleKey, string>;
  angleInput: string;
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
  startDegrees: number;
  selectionKey: string;
};

type PendingChange = {
  axis: RotationAxis;
  deltaDegrees: number;
  displayDegrees: number;
  pivot: [number, number, number];
  selectionKey: string;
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
  { axis: "x", sign: 1 },
  { axis: "y", sign: 1 },
  { axis: "z", sign: 1 },
];

function normalizedInitialAngle(axis: RotationAxis, degrees: number): number {
  const rounded = Math.round(degrees);
  return axis === "y" ? ((rounded % 360) + 360) % 360 : rounded;
}

export class SelectionRotationGizmo {
  readonly root = document.createElement("div");
  readonly readout = document.createElement("div");
  readonly angleInput = document.createElement("input");
  private readonly readoutAxis = document.createElement("span");
  private readonly buttons = new Map<RotationHandleKey, HTMLButtonElement>();
  private readonly layouts = new Map<RotationHandleKey, HandleLayout>();
  private activeDrag: ActiveDrag | null = null;
  private labels?: RotationHandleLabels;
  private readoutAnchor = { x: 0, y: 0 };
  private readoutState: {
    axis: RotationAxis;
    pivot: [number, number, number];
    degrees: number;
    selectionKey: string;
  } | null = null;
  private readonly accumulatedAngles = new Map<string, number>();
  private selectionKey = "";
  private selectionInitialized = false;
  private pendingChange: PendingChange | null = null;
  private pendingFrame: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly outsidePointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (document.activeElement === this.angleInput && target !== this.angleInput) {
      this.commitReadoutAngle();
    }
    if (!(target instanceof Node) || this.readout.contains(target) ||
      (target instanceof Element && target.closest(".selection-rotation-handle"))) return;
    this.hideReadout();
  };

  constructor(
    host: HTMLElement,
    private readonly callbacks: {
      onStart(): void;
      onChange(axis: RotationAxis, deltaDegrees: number, pivot: [number, number, number]): void;
      onEnd(): void;
      onSetAngle?(axis: RotationAxis, degrees: number, pivot: [number, number, number]): void;
    },
  ) {
    this.root.className = "selection-rotation-gizmo";
    this.root.dataset.testid = "selection-rotation-gizmo";
    this.root.setAttribute("role", "group");
    this.root.style.display = "none";
    this.readout.className = "selection-rotation-readout";
    this.readout.dataset.testid = "selection-rotation-readout";
    this.readout.style.display = "none";
    this.readout.setAttribute("role", "group");
    this.readoutAxis.className = "selection-rotation-readout-axis";
    this.angleInput.className = "selection-rotation-angle-input";
    const degreeSign = document.createElement("span");
    degreeSign.className = "selection-rotation-degree";
    degreeSign.textContent = "°";
    this.angleInput.type = "number";
    this.angleInput.step = "1";
    this.angleInput.inputMode = "numeric";
    this.angleInput.dataset.testid = "selection-rotation-angle-input";
    this.angleInput.addEventListener("change", () => this.commitReadoutAngle());
    this.readout.append(this.readoutAxis, this.angleInput, degreeSign);
    this.root.appendChild(this.readout);
    document.addEventListener("pointerdown", this.outsidePointerDown, true);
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
    selectionKey = "",
    initialAngles?: Partial<RotationAngles>,
  ): void {
    this.labels = labels;
    const selectionChanged = !this.selectionInitialized || selectionKey !== this.selectionKey;
    if (selectionChanged) {
      this.hideReadout();
      this.selectionInitialized = true;
    }
    this.selectionKey = selectionKey;
    if (initialAngles && (selectionChanged || !this.activeDrag)) {
      for (const axis of ["x", "y", "z"] as const) {
        const angle = initialAngles[axis];
        if (angle === undefined || !Number.isFinite(angle)) continue;
        const normalized = normalizedInitialAngle(axis, angle);
        if (!selectionChanged && this.readoutState?.axis === axis &&
          document.activeElement === this.angleInput) continue;
        this.accumulatedAngles.set(`${selectionKey}:${axis}`, normalized);
        if (!selectionChanged && this.readoutState?.selectionKey === selectionKey &&
          this.readoutState.axis === axis && this.readoutState.degrees !== normalized) {
          this.readoutState.degrees = normalized;
          this.showAngle(axis, normalized);
        }
      }
    }
    this.root.setAttribute("aria-label", labels.group);
    const host = this.root.parentElement;
    const rectangle = host?.getBoundingClientRect();
    if (!enabled || bounds.isEmpty() || !rectangle?.width || !rectangle.height) {
      this.root.style.display = "none";
      for (const button of this.buttons.values()) button.style.display = "none";
      this.hideReadout();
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
    const radius = Math.max(size.length() * 0.9, camera.position.distanceTo(center) * 0.14, 1);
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
    document.removeEventListener("pointerdown", this.outsidePointerDown, true);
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
      startDegrees: this.accumulatedAngles.get(`${this.selectionKey}:${layout.axis}`) ?? 0,
      selectionKey: this.selectionKey,
    };
    this.readoutState = {
      axis: layout.axis,
      pivot: [layout.center.x, layout.center.y, layout.center.z],
      degrees: this.activeDrag.startDegrees,
      selectionKey: this.selectionKey,
    };
    this.showAngle(layout.axis, this.activeDrag.startDegrees);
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
      displayDegrees: drag.startDegrees + deltaDegrees,
      pivot: [drag.center.x, drag.center.y, drag.center.z],
      selectionKey: drag.selectionKey,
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
      this.readoutState = {
        axis: pending.axis,
        pivot: pending.pivot,
        degrees: pending.displayDegrees,
        selectionKey: pending.selectionKey,
      };
      this.accumulatedAngles.set(`${pending.selectionKey}:${pending.axis}`, pending.displayDegrees);
      this.showAngle(pending.axis, pending.displayDegrees);
      this.callbacks.onChange(pending.axis, pending.deltaDegrees, pending.pivot);
    }
  }

  private showAngle(axis: RotationAxis, degrees: number): void {
    const amount = this.labels?.formatDegrees?.(Math.abs(degrees)) ?? String(Math.round(Math.abs(degrees)));
    const direction = degrees < 0 ? "−" : "+";
    this.readoutAxis.textContent = axis.toUpperCase();
    this.angleInput.value = `${degrees < 0 ? "-" : ""}${amount}`;
    this.angleInput.setAttribute("aria-label", this.labels?.angleInput ?? "Rotation angle in degrees");
    this.readout.setAttribute("aria-label", this.labels?.angleLabel?.(axis, degrees) ?? this.readout.textContent);
    this.positionReadout();
    this.readout.style.display = "flex";
  }

  private commitReadoutAngle(): void {
    const state = this.readoutState;
    if (!state) return;
    const parsed = Number(this.angleInput.value);
    if (!Number.isFinite(parsed)) {
      this.showAngle(state.axis, state.degrees);
      return;
    }
    const degrees = Math.round(parsed);
    const delta = degrees - state.degrees;
    if (delta) {
      if (this.callbacks.onSetAngle) {
        this.callbacks.onSetAngle(state.axis, degrees, state.pivot);
      } else {
        this.callbacks.onStart();
        this.callbacks.onChange(state.axis, delta, state.pivot);
        this.callbacks.onEnd();
      }
    }
    state.degrees = degrees;
    this.accumulatedAngles.set(`${state.selectionKey}:${state.axis}`, degrees);
    this.showAngle(state.axis, degrees);
  }

  private hideReadout(): void {
    this.readout.style.display = "none";
    this.readoutState = null;
  }

  private positionReadout(): void {
    this.readout.style.left = `${this.readoutAnchor.x}px`;
    this.readout.style.top = `${this.readoutAnchor.y}px`;
  }
}
