import { refreshProjection } from "./instruction-camera";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import type { SceneViewport } from "./imported-scene";
import type { SoftwareScene } from "./software-scene";
import type { useI18n } from "@/i18n/I18nProvider";

export type GraphicsProfile = SceneViewport | "software";

export interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
}

export function nextGraphicsProfile(profile: GraphicsProfile): GraphicsProfile {
  if (profile === "standard") return "legacy";
  if (profile === "legacy") return "legacy-faces";
  return "software";
}

export function polygonPath(context: CanvasRenderingContext2D, points: ProjectedPoint[]): void {
  if (!points.length) return;
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
}

export function fillPolygon(
  context: CanvasRenderingContext2D,
  points: ProjectedPoint[],
  fill: string,
  stroke: string,
): void {
  polygonPath(context, points);
  context.fillStyle = fill;
  context.fill();
  context.strokeStyle = stroke;
  context.lineWidth = 0.85;
  context.stroke();
}

export function makeCameraPosition(
  camera: PerspectiveCamera,
  target: Vector3,
  theta: number,
  phi: number,
  distance: number,
): void {
  camera.position.set(
    target.x + distance * Math.sin(phi) * Math.sin(theta),
    target.y + distance * Math.cos(phi),
    target.z + distance * Math.sin(phi) * Math.cos(theta),
  );
  camera.lookAt(target);
}

export function fitBoundsToView(
  camera: PerspectiveCamera,
  bounds: Box3,
  state: { target: Vector3; distance: number; theta: number; phi: number },
): void {
  if (bounds.isEmpty()) return;
  bounds.getCenter(state.target);
  // Fit the bounding sphere against the narrower field of view, including portrait.
  const halfVertical = camera.fov * Math.PI / 360;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
  const radius = bounds.getSize(new Vector3()).length() / 2;
  state.distance = Math.max(8, radius / Math.sin(Math.min(halfVertical, halfHorizontal)) * 1.08);
  camera.far = Math.max(2000, (state.distance + radius) * 8);
  refreshProjection(camera);
  makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
}

export function softwareWarning(
  scene: SoftwareScene,
  locale: "en" | "de",
  t: ReturnType<typeof useI18n>["t"],
): string {
  const samples = scene.triangleCount - scene.free.length;
  return t("canvas.compatibility", {
    shown: samples.toLocaleString(locale),
    total: scene.sourceTriangles.toLocaleString(locale),
  });
}

/** Pixels by which the content must move up so that `bounds` ends above a panel; 0 when nothing is covered. */
export function shiftAbovePanel(
  camera: PerspectiveCamera, bounds: Box3, view: { top: number; height: number }, panelTop: number, margin = 14,
): number {
  let top = Infinity, bottom = -Infinity;
  for (let corner = 0; corner < 8; corner++) {
    const point = new Vector3(
      corner & 1 ? bounds.max.x : bounds.min.x, corner & 2 ? bounds.max.y : bounds.min.y,
      corner & 4 ? bounds.max.z : bounds.min.z,
    ).applyMatrix4(camera.matrixWorldInverse);
    // A part that reaches behind the camera has no meaningful outline.
    if (point.z >= -camera.near) return 0;
    const y = view.top + (1 - point.applyMatrix4(camera.projectionMatrix).y) / 2 * view.height;
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  const covered = bottom - (panelTop - margin);
  // Something too tall for the free space keeps its upper end in sight.
  return covered > 0 ? Math.max(0, Math.min(covered, top - view.top - margin)) : 0;
}
