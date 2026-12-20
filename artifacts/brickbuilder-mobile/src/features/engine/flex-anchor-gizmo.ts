import { Matrix4, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import type { Affine } from "../formats/types";
import type { FlexAnchor } from "../flex/types";
import { worldMatrix } from "./ldraw-geometry";

export interface FlexGizmoCallbacks {
  onSelectAnchor(index: number): void;
  onStart(): void;
  onMoveAnchor(index: number, nextLocalLdu: FlexAnchor): void;
  onEnd(): void;
}

interface ActiveAnchorDrag {
  index: number;
  pointerId: number;
  plane: Plane;
  inverseWorld: Matrix4;
  offsetY: number;
  moved: boolean;
  startClientX: number;
  startClientY: number;
}

const SNAP_STEP_LDU = 5; // 0.25 studs

function snapLdu(value: number, free: boolean): number {
  if (free) return Math.round(value * 10) / 10;
  return Math.round(value / SNAP_STEP_LDU) * SNAP_STEP_LDU;
}

/**
 * Interactive 3D anchor-point overlay for bending hoses, ropes, and flex axles
 * directly on the canvas. Mirrors SelectionRotationGizmo's DOM projection model.
 */
export class FlexAnchorGizmo {
  readonly root = document.createElement("div");
  private readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  private buttons: HTMLButtonElement[] = [];
  private activeDrag: ActiveAnchorDrag | null = null;
  private lastCamera: PerspectiveCamera | null = null;
  private lastWidth = 0;
  private lastHeight = 0;
  private lastMatrix: Affine | null = null;
  private lastOffsetY = 0;
  private lastAnchors: readonly FlexAnchor[] = [];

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
    this.cancelDrag();
    this.root.style.display = "none";
  }

  dispose(): void {
    this.cancelDrag();
    this.root.remove();
  }

  private cancelDrag(): void {
    if (!this.activeDrag) return;
    this.activeDrag = null;
    this.callbacks.onEnd();
  }

  private ensureButtonCount(count: number, labelPrefix: string): void {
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
      startClientX: event.clientX,
      startClientY: event.clientY,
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
    hit.y -= drag.offsetY;
    const local = hit.applyMatrix4(drag.inverseWorld);
    const next: FlexAnchor = [
      snapLdu(local.x, event.shiftKey),
      snapLdu(local.y, event.shiftKey),
      snapLdu(local.z, event.shiftKey),
    ];
    this.callbacks.onMoveAnchor(drag.index, next);
  }

  private onPointerEnd(event: PointerEvent, button: HTMLButtonElement): void {
    const drag = this.activeDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    if (button.hasPointerCapture?.(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    this.activeDrag = null;
    this.callbacks.onEnd();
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
    this.lastWidth = width;
    this.lastHeight = height;
    this.lastMatrix = matrix;
    this.lastOffsetY = offsetY;
    this.lastAnchors = anchors;

    this.root.style.display = "block";
    this.root.setAttribute("aria-label", groupLabel);
    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.ensureButtonCount(anchors.length, anchorLabelPrefix);

    const wm = worldMatrix(matrix);
    const polylinePoints: string[] = [];
    camera.updateMatrixWorld();

    anchors.forEach((anchor, index) => {
      const world = new Vector3(anchor[0], anchor[1], anchor[2]).applyMatrix4(wm);
      world.y += offsetY;
      const projected = world.project(camera);
      const sx = (projected.x * 0.5 + 0.5) * width;
      const sy = (-projected.y * 0.5 + 0.5) * height;
      const button = this.buttons[index];
      const visible = projected.z >= -1 && projected.z <= 1;
      button.style.display = visible ? "flex" : "none";
      button.style.left = `${sx}px`;
      button.style.top = `${sy}px`;
      button.classList.toggle("selected", index === selectedAnchorIndex);
      button.setAttribute("aria-pressed", String(index === selectedAnchorIndex));
      if (visible) polylinePoints.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
    });

    this.polyline.setAttribute("points", polylinePoints.join(" "));
  }
}
