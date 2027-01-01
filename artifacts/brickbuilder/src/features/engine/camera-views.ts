import { DEFAULT_INSTRUCTION_PHI, DEFAULT_INSTRUCTION_THETA } from "./instruction-camera";

export type StandardCameraView = "top" | "front" | "side" | "isometric";

export interface CameraAngles {
  theta: number;
  phi: number;
}

export interface CameraAxisEndpoint {
  axis: "x" | "y" | "z";
  x: number;
  y: number;
  towardCamera: boolean;
}

export interface CameraGroundBasis {
  right: { x: number; z: number };
  up: { x: number; z: number };
}

export function cameraGroundBasis(theta: number, phi: number): CameraGroundBasis {
  const upX = -Math.cos(phi) * Math.sin(theta);
  const upZ = -Math.cos(phi) * Math.cos(theta);
  const upLength = Math.hypot(upX, upZ);
  return {
    right: { x: -Math.cos(theta), z: Math.sin(theta) },
    up: upLength > 1e-10
      ? { x: upX / upLength, z: upZ / upLength }
      : { x: 0, z: 0 },
  };
}

/** Convert the fine panel's horizontal/vertical screen arrows to floor-plane movement. */
export function cameraAlignedNudge(
  delta: { x: number; y: number; z: number },
  basis: CameraGroundBasis,
): { x: number; y: number; z: number } {
  const screenUp = -delta.z;
  return {
    x: delta.x * basis.right.x + screenUp * basis.up.x,
    y: delta.y,
    z: delta.x * basis.right.z + screenUp * basis.up.z,
  };
}

/** The same movement along the stud grid: each screen direction takes the nearest floor axis. */
export function gridAlignedNudge(
  delta: { x: number; y: number; z: number },
  { right }: CameraGroundBasis,
): { x: number; y: number; z: number } {
  // The arrows must never share an axis, so that only the right one is rounded.
  const alongX = Math.abs(right.x) >= Math.abs(right.z);
  const sign = Math.sign(alongX ? right.x : right.z) || 1;
  const snapped = alongX ? { x: sign, z: 0 } : { x: 0, z: sign };
  const screenUp = -delta.z;
  return {
    x: delta.x * snapped.x - screenUp * snapped.z || 0,
    y: delta.y,
    z: delta.x * snapped.z + screenUp * snapped.x || 0,
  };
}

/** Front-right three-quarter view, as in Studio. LDraw models face -Z. */
export const EDITOR_DEFAULT_THETA = Math.PI - DEFAULT_INSTRUCTION_THETA;

/** Instruction steps keep the reference orbit their saved rotations are based on. */
export function initialViewTheta(viewStepId?: string): number {
  return viewStepId === undefined ? EDITOR_DEFAULT_THETA : DEFAULT_INSTRUCTION_THETA;
}

const STANDARD_VIEWS: Record<StandardCameraView, CameraAngles> = {
  // A small offset avoids the singular straight-up lookAt orientation.
  // LDraw models face -Z.
  top: { theta: Math.PI, phi: 0.08 },
  front: { theta: Math.PI, phi: Math.PI / 2 },
  side: { theta: Math.PI / 2, phi: Math.PI / 2 },
  isometric: { theta: EDITOR_DEFAULT_THETA, phi: DEFAULT_INSTRUCTION_PHI },
};

export function standardCameraAngles(view: StandardCameraView): CameraAngles {
  return { ...STANDARD_VIEWS[view] };
}

/** Project the positive world axes into a compact, camera-facing orientation marker. */
export function cameraAxisEndpoints(
  theta: number,
  phi: number,
  center = 40,
  radius = 28,
): CameraAxisEndpoint[] {
  const right = { x: Math.cos(theta), y: 0, z: -Math.sin(theta) };
  const up = {
    x: -Math.cos(phi) * Math.sin(theta),
    y: Math.sin(phi),
    z: -Math.cos(phi) * Math.cos(theta),
  };
  const towardCamera = {
    x: Math.sin(phi) * Math.sin(theta),
    y: Math.cos(phi),
    z: Math.sin(phi) * Math.cos(theta),
  };
  const axes = [
    { axis: "x" as const, x: 1, y: 0, z: 0 },
    { axis: "y" as const, x: 0, y: 1, z: 0 },
    { axis: "z" as const, x: 0, y: 0, z: 1 },
  ];
  return axes.map(({ axis, x, y, z }) => ({
    axis,
    x: center - (x * right.x + y * right.y + z * right.z) * radius,
    y: center - (x * up.x + y * up.y + z * up.z) * radius,
    towardCamera: x * towardCamera.x + y * towardCamera.y + z * towardCamera.z > 0.01,
  }));
}

export function updateCameraAxisIndicator(svg: SVGSVGElement | null, theta: number, phi: number): void {
  if (!svg) return;
  for (const endpoint of cameraAxisEndpoints(theta, phi)) {
    const line = svg.querySelector<SVGLineElement>(`[data-axis-line="${endpoint.axis}"]`);
    const marker = svg.querySelector<SVGCircleElement>(`[data-axis-marker="${endpoint.axis}"]`);
    const label = svg.querySelector<SVGTextElement>(`[data-axis-label="${endpoint.axis}"]`);
    line?.setAttribute("x2", String(endpoint.x));
    line?.setAttribute("y2", String(endpoint.y));
    marker?.setAttribute("cx", String(endpoint.x));
    marker?.setAttribute("cy", String(endpoint.y));
    label?.setAttribute("x", String(endpoint.x));
    label?.setAttribute("y", String(endpoint.y));
    const opacity = endpoint.towardCamera ? "1" : "0.48";
    line?.setAttribute("opacity", opacity);
    marker?.setAttribute("opacity", opacity);
    label?.setAttribute("opacity", opacity);
  }
}
