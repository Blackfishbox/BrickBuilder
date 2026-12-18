import { Box3, PerspectiveCamera, Vector3 } from "three";

export interface SelectionPoint {
  x: number;
  y: number;
}

interface ScreenRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function pointInPolygon(point: SelectionPoint, polygon: readonly SelectionPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    const crosses = (a.y > point.y) !== (b.y > point.y) &&
      point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function orientation(a: SelectionPoint, b: SelectionPoint, c: SelectionPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsIntersect(
  a: SelectionPoint, b: SelectionPoint, c: SelectionPoint, d: SelectionPoint,
): boolean {
  const epsilon = 1e-7;
  const abC = orientation(a, b, c), abD = orientation(a, b, d);
  const cdA = orientation(c, d, a), cdB = orientation(c, d, b);
  return ((abC > epsilon && abD < -epsilon) || (abC < -epsilon && abD > epsilon)) &&
    ((cdA > epsilon && cdB < -epsilon) || (cdA < -epsilon && cdB > epsilon));
}

function polygonBounds(polygon: readonly SelectionPoint[]): ScreenRect {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const point of polygon) {
    bounds.minX = Math.min(bounds.minX, point.x);
    bounds.minY = Math.min(bounds.minY, point.y);
    bounds.maxX = Math.max(bounds.maxX, point.x);
    bounds.maxY = Math.max(bounds.maxY, point.y);
  }
  return bounds;
}

function polygonIntersectsRect(
  polygon: readonly SelectionPoint[],
  marqueeBounds: ScreenRect,
  rect: ScreenRect,
): boolean {
  if (
    rect.maxX < marqueeBounds.minX || rect.minX > marqueeBounds.maxX ||
    rect.maxY < marqueeBounds.minY || rect.minY > marqueeBounds.maxY
  ) return false;
  const corners: SelectionPoint[] = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  if (corners.some(corner => pointInPolygon(corner, polygon))) return true;
  if (polygon.some(point =>
    point.x >= rect.minX && point.x <= rect.maxX &&
    point.y >= rect.minY && point.y <= rect.maxY)) return true;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    for (let edge = 0; edge < 4; edge++) {
      if (segmentsIntersect(a, b, corners[edge], corners[(edge + 1) % 4])) return true;
    }
  }
  return false;
}

const viewCorners = Array.from({ length: 8 }, () => new Vector3());
const projectedPoint = new Vector3();
const clippedPoint = new Vector3();
const edgeBits = [1, 2, 4] as const;

/** Prepares shared camera and marquee data for testing many part bounds. */
export function createSelectionRegionTester(
  camera: PerspectiveCamera,
  width: number,
  height: number,
  polygon: readonly SelectionPoint[],
): (bounds: Box3) => boolean {
  if (width <= 0 || height <= 0 || polygon.length < 3) return () => false;
  camera.updateWorldMatrix(true, false);
  const marqueeBounds = polygonBounds(polygon);
  const near = -camera.near;
  const far = -camera.far;
  const clipPlanes = [near, far] as const;
  return bounds => {
    if (bounds.isEmpty()) return false;
    const { min, max } = bounds;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let index = 0; index < 8; index++) {
      viewCorners[index].set(
        index & 1 ? max.x : min.x,
        index & 2 ? max.y : min.y,
        index & 4 ? max.z : min.z,
      ).applyMatrix4(camera.matrixWorldInverse);
    }

    let visibleVertices = 0;
    const includeProjected = (point: Vector3) => {
      projectedPoint.copy(point).applyMatrix4(camera.projectionMatrix);
      if (!Number.isFinite(projectedPoint.x) || !Number.isFinite(projectedPoint.y)) return;
      const x = (projectedPoint.x + 1) * width / 2;
      const y = (1 - projectedPoint.y) * height / 2;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      visibleVertices++;
    };
    for (const point of viewCorners) {
      if (point.z <= near && point.z >= far) includeProjected(point);
    }

    // Clip the box's twelve edges against both depth planes. This keeps the
    // projected bounds of the visible portion when every original corner is
    // outside the camera's depth range.
    for (let index = 0; index < 8; index++) {
      for (const bit of edgeBits) {
        if (index & bit) continue;
        const start = viewCorners[index];
        const end = viewCorners[index | bit];
        for (const plane of clipPlanes) {
          if ((start.z < plane && end.z > plane) || (start.z > plane && end.z < plane)) {
            const amount = (plane - start.z) / (end.z - start.z);
            includeProjected(clippedPoint.copy(start).lerp(end, amount));
          }
        }
      }
    }

    return visibleVertices > 0 && polygonIntersectsRect(
      polygon, marqueeBounds, { minX, minY, maxX, maxY },
    );
  };
}

/** Tests a screen-space marquee against the projected bounds of one visible part. */
export function selectionRegionIntersectsBounds(
  bounds: Box3,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  polygon: readonly SelectionPoint[],
): boolean {
  return createSelectionRegionTester(camera, width, height, polygon)(bounds);
}
