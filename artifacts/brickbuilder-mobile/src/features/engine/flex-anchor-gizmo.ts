import { Matrix4, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import type { Affine } from "../formats/types";
import type { FlexAnchor } from "../flex/types";
import { worldMatrix } from "./ldraw-geometry";

export interface FlexGizmoSnapContext {
  camera: PerspectiveCamera;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
}

export interface FlexGizmoSnapResult {
  position: Vector3;
  axisWorldScene?: Vector3;
}

export interface FlexGizmoCallbacks {
  onSelectAnchor(index: number): void;
  onStart(): void;
  onMoveAnchor(index: number, nextLocalLdu: FlexAnchor, endpointTangent?: FlexAnchor | null): void;
  onEnd(): void;
  resolveSnap?(index: number, worldPoint: Vector3, pointer: FlexGizmoSnapContext): FlexGizmoSnapResult | null;
  onSnapCommit?(): void;
}

interface ActiveAnchorDrag {
  index: number;
  pointerId: number;
  plane: Plane;
  inverseWorld: Matrix4;
  offsetY: number;
  moved: boolean;
  snapped: boolean;
  startClientX: number;
  startClientY: number;
  lastSent: FlexAnchor | null;
  pending: FlexAnchor | null;
  pendingTangent: FlexAnchor | null | undefined;
  rafId: number | null;
}

const SNAP_STEP_LDU = 5; // 0.25 studs

function snapLdu(value: number, free: boolean): number {
  if (free) return Math.round(value * 10) / 10;
  return Math.round(value / SNAP_STEP_LDU) * SNAP_STEP_LDU;
}

/**
 * Interactive 3D anchor-point overlay for bending hoses, ropes, and flex axles
 * directly on the canvas. Coalesces pointer drags per animation frame and
 * avoids DOM writes when hidden or unchanged.
 */
export class FlexAnchorGizmo {
  readonly root = document.createElement("div");
  private readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  private buttons: HTMLButtonElement[] = [];
  private activeDrag: ActiveAnchorDrag | null = null;
  private visible = false;
  private lastCamera: PerspectiveCamera | null = null;
  private lastMatrix: Affine | null = null;
  private lastOffsetY = 0;
  private lastAnchors: readonly FlexAnchor[] = [];
  private lastPolyline = "";
  private lastViewBox = "";

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: FlexGizmoCallbacks,
  ) {
    this.root.className = "flex-anchor-gizmo";
    this.root.dataset.testid = "flex-anchor-gizmo";
    this.root.setAttribute("role", "group");
    this.root.style.display = "none";

    this.svg.classList.add("flex-anchor-gizmo-lines");
    this.svg.setAttribute("aria-hidden", "true");
    this.polyline.classList.add("flex-anchor-gizmo-polyline");
    this.polyline.setAttribute("fill", "none");
    this.svg.appendChild(this.polyline);
    this.root.appendChild(this.svg);

    this.host.appendChild(this.root);
  }

  get dragging(): boolean {
    return this.activeDrag !== null;
  }

  hide(): void {
    if (!this.visible && !this.activeDrag) return;
    this.cancelDrag();
    this.visible = false;
    this.root.style.display = "none";
  }

  dispose(): void {
    this.cancelDrag();
    this.root.remove();
  }

  private flushPendingDrag(drag: ActiveAnchorDrag): void {
    if (drag.rafId !== null) {
      window.cancelAnimationFrame(drag.rafId);
      drag.rafId = null;
    }
    const next = drag.pending;
    if (!next) return;
    const tangent = drag.pendingTangent;
    drag.pending = null;
    drag.pendingTangent = undefined;
    if (drag.lastSent &&
      drag.lastSent[0] === next[0] &&
      drag.lastSent[1] === next[1] &&
      drag.lastSent[2] === next[2] &&
      tangent === undefined) {
      return;
    }
    drag.lastSent = next;
    this.callbacks.onMoveAnchor(drag.index, next, tangent);
  }

  private cancelDrag(): void {
    if (!this.activeDrag) return;
    if (this.activeDrag.rafId !== null) {
      window.cancelAnimationFrame(this.activeDrag.rafId);
    }
    this.activeDrag = null;
    this.callbacks.onEnd();
  }

  private ensureButtonCount(count: number, labelPrefix: string): void {
    if (this.buttons.length === count) return;
    while (this.buttons.length > count) {
      this.buttons.pop()?.remove();
    }
    while (this.buttons.length < count) {
      const index = this.buttons.length;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "flex-anchor-handle";
      button.dataset.anchorIndex = String(index);
      button.dataset.testid = `flex-anchor-handle-${index}`;
      button.textContent = String(index + 1);
      button.addEventListener("pointerdown", event => this.onPointerDown(index, event, button));
      button.addEventListener("pointermove", event => this.onPointerMove(event));
      button.addEventListener("pointerup", event => this.onPointerEnd(event, button));
      button.addEventListener("pointercancel", event => this.onPointerEnd(event, button));
      this.root.appendChild(button);
      this.buttons.push(button);
    }
    this.buttons.forEach((button, index) => {
      button.setAttribute("aria-label", `${labelPrefix} ${index + 1}`);
      button.classList.toggle("endpoint", index === 0 || index === count - 1);
    });
  }

  private onPointerDown(index: number, event: PointerEvent, button: HTMLButtonElement): void {
    if (!this.lastCamera || !this.lastMatrix || !this.lastAnchors[index]) return;
    event.stopPropagation();
    event.preventDefault();
    this.callbacks.onSelectAnchor(index);
    const wm = worldMatrix(this.lastMatrix);
    const anchor = this.lastAnchors[index];
    const worldPoint = new Vector3(anchor[0], anchor[1], anchor[2]).applyMatrix4(wm);
    worldPoint.y += this.lastOffsetY;
    const camDir = new Vector3();
    this.lastCamera.getWorldDirection(camDir);
    const plane = new Plane().setFromNormalAndCoplanarPoint(camDir, worldPoint);
    this.activeDrag = {
      index,
      pointerId: event.pointerId,
      plane,
      inverseWorld: wm.clone().invert(),
      offsetY: this.lastOffsetY,
      moved: false,
      snapped: false,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastSent: [...anchor] as FlexAnchor,
      pending: null,
      pendingTangent: undefined,
      rafId: null,
    };
    button.setPointerCapture?.(event.pointerId);
    this.callbacks.onStart();
  }

  private onPointerMove(event: PointerEvent): void {
    const drag = this.activeDrag;
    if (!drag || event.pointerId !== drag.pointerId || !this.lastCamera) return;
    event.stopPropagation();
    event.preventDefault();
    if (!drag.moved && Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < 3) return;
    drag.moved = true;
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ndc = new Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -(((event.clientY - rect.top) / rect.height) * 2 - 1),
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(ndc, this.lastCamera);
    const hit = new Vector3();
    if (!raycaster.ray.intersectPlane(drag.plane, hit)) return;
    const isEndpoint = drag.index === 0 || drag.index === this.lastAnchors.length - 1;
    const snapResult = isEndpoint && !event.shiftKey
      ? this.callbacks.resolveSnap?.(drag.index, hit, {
        camera: this.lastCamera,
        width: rect.width,
        height: rect.height,
        screenX: event.clientX - rect.left,
        screenY: event.clientY - rect.top,
      }) ?? null
      : null;
    const snappedWorld = snapResult?.position ?? null;
    drag.snapped = snappedWorld !== null;
    const activeButton = this.buttons[drag.index];
    activeButton?.classList.toggle("snapped", drag.snapped);
    const targetWorld = (snappedWorld ?? hit).clone();
    // Never allow dragging a flex handle underneath the 3D construction ground plane (y = 0).
    if (targetWorld.y < 0) targetWorld.y = 0;
    targetWorld.y -= drag.offsetY;
    const local = targetWorld.applyMatrix4(drag.inverseWorld);
    if (isEndpoint) {
      if (snapResult?.axisWorldScene) {
        const localDir = snapResult.axisWorldScene.clone().transformDirection(drag.inverseWorld);
        drag.pendingTangent = [localDir.x, localDir.y, localDir.z];
      } else {
        drag.pendingTangent = null;
      }
    } else {
      drag.pendingTangent = undefined;
    }
    drag.pending = snappedWorld || targetWorld.y === -drag.offsetY
      ? [
        Math.round(local.x * 100) / 100,
        Math.round(local.y * 100) / 100,
        Math.round(local.z * 100) / 100,
      ]
      : [
        snapLdu(local.x, event.shiftKey),
        snapLdu(local.y, event.shiftKey),
        snapLdu(local.z, event.shiftKey),
      ];
    if (drag.rafId === null) {
      drag.rafId = window.requestAnimationFrame(() => {
        if (this.activeDrag === drag) this.flushPendingDrag(drag);
      });
    }
  }

  private onPointerEnd(event: PointerEvent, button: HTMLButtonElement): void {
    const drag = this.activeDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    const wasSnapped = drag.snapped;
    this.flushPendingDrag(drag);
    button.classList.remove("snapped");
    if (button.hasPointerCapture?.(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    this.activeDrag = null;
    this.callbacks.onEnd();
    if (wasSnapped) this.callbacks.onSnapCommit?.();
  }

  update(
    camera: PerspectiveCamera,
    width: number,
    height: number,
    matrix: Affine | null,
    anchors: readonly FlexAnchor[] | null,
    selectedAnchorIndex: number,
    offsetY: number,
    groupLabel: string,
    anchorLabelPrefix: string,
  ): void {
    if (!matrix || !anchors || anchors.length < 2 || width <= 0 || height <= 0) {
      this.hide();
      return;
    }
    this.lastCamera = camera;
    this.lastMatrix = matrix;
    this.lastOffsetY = offsetY;
    this.lastAnchors = anchors;

    if (!this.visible) {
      this.visible = true;
      this.root.style.display = "block";
      this.root.setAttribute("aria-label", groupLabel);
    }
    const viewBox = `0 0 ${width} ${height}`;
    if (viewBox !== this.lastViewBox) {
      this.lastViewBox = viewBox;
      this.svg.setAttribute("viewBox", viewBox);
    }
    this.ensureButtonCount(anchors.length, anchorLabelPrefix);

    const wm = worldMatrix(matrix);
    const polylinePoints: string[] = [];
    camera.updateMatrixWorld();

    anchors.forEach((anchor, index) => {
      const world = new Vector3(anchor[0], anchor[1], anchor[2]).applyMatrix4(wm);
      world.y += offsetY;
      const projected = world.project(camera);
      const sx = Math.round((projected.x * 0.5 + 0.5) * width * 2) / 2;
      const sy = Math.round((-projected.y * 0.5 + 0.5) * height * 2) / 2;
      const button = this.buttons[index];
      const inFront = projected.z >= -1 && projected.z <= 1;
      const nextDisplay = inFront ? "flex" : "none";
      if (button.style.display !== nextDisplay) button.style.display = nextDisplay;
      if (inFront) {
        const left = `${sx}px`;
        const top = `${sy}px`;
        if (button.style.left !== left) button.style.left = left;
        if (button.style.top !== top) button.style.top = top;
        polylinePoints.push(`${sx},${sy}`);
      }
      const isSelected = index === selectedAnchorIndex;
      if (button.classList.contains("selected") !== isSelected) {
        button.classList.toggle("selected", isSelected);
        button.setAttribute("aria-pressed", String(isSelected));
      }
    });

    const nextPolyline = polylinePoints.join(" ");
    if (nextPolyline !== this.lastPolyline) {
      this.lastPolyline = nextPolyline;
      this.polyline.setAttribute("points", nextPolyline);
    }
  }
}
