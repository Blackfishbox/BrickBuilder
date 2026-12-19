import { Box3, PerspectiveCamera, Vector3 } from "three";

export interface SelectionPoint {
  x: number;
  y: number;
}

/**
 * Maps a screen point between viewport sizes while preserving its position in
 * the same camera projection. Perspective projection scales with viewport
 * height; width changes move the viewport center but do not stretch the view.
 */
export function remapSelectionPoint(
  point: SelectionPoint,
  previousWidth: number,
  previousHeight: number,
  nextWidth: number,
  nextHeight: number,
): SelectionPoint {
  if (previousWidth <= 0 || previousHeight <= 0 || nextWidth <= 0 || nextHeight <= 0) return point;
  const scale = nextHeight / previousHeight;
  return {
    x: nextWidth / 2 + (point.x - previousWidth / 2) * scale,
    y: nextHeight / 2 + (point.y - previousHeight / 2) * scale,
  };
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

function pointOnSegment(point: SelectionPoint, a: SelectionPoint, b: SelectionPoint): boolean {
  const epsilon = 1e-7;
  return Math.abs(orientation(a, b, point)) <= epsilon &&
    point.x >= Math.min(a.x, b.x) - epsilon && point.x <= Math.max(a.x, b.x) + epsilon &&
    point.y >= Math.min(a.y, b.y) - epsilon && point.y <= Math.max(a.y, b.y) + epsilon;
}

function pointInPolygonOrOnEdge(point: SelectionPoint, polygon: readonly SelectionPoint[]): boolean {
  if (pointInPolygon(point, polygon)) return true;
  return polygon.some((a, index) => pointOnSegment(point, a, polygon[(index + 1) % polygon.length]));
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
  if (
    ((abC > epsilon && abD < -epsilon) || (abC < -epsilon && abD > epsilon)) &&
    ((cdA > epsilon && cdB < -epsilon) || (cdA < -epsilon && cdB > epsilon))
  ) return true;
  return (Math.abs(abC) <= epsilon && pointOnSegment(c, a, b)) ||
    (Math.abs(abD) <= epsilon && pointOnSegment(d, a, b)) ||
    (Math.abs(cdA) <= epsilon && pointOnSegment(a, c, d)) ||
    (Math.abs(cdB) <= epsilon && pointOnSegment(b, c, d));
}

function convexHull(points: readonly SelectionPoint[]): SelectionPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = sorted.filter((point, index) =>
    index === 0 || point.x !== sorted[index - 1].x || point.y !== sorted[index - 1].y,
  );
  if (unique.length <= 2) return unique;
  const lower: SelectionPoint[] = [];
  for (const point of unique) {
    while (lower.length >= 2 && orientation(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: SelectionPoint[] = [];
  for (let index = unique.length - 1; index >= 0; index--) {
    const point = unique[index];
    while (upper.length >= 2 && orientation(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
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

function polygonIntersectsPolygon(
  marquee: readonly SelectionPoint[],
  marqueeBounds: ScreenRect,
  projectedBounds: readonly SelectionPoint[],
): boolean {
  if (marquee.length < 3 || projectedBounds.length < 3) return false;
  const projectedRect = polygonBounds(projectedBounds);
  if (
    projectedRect.maxX < marqueeBounds.minX || projectedRect.minX > marqueeBounds.maxX ||
    projectedRect.maxY < marqueeBounds.minY || projectedRect.minY > marqueeBounds.maxY
  ) return false;
  if (projectedBounds.some(point => pointInPolygonOrOnEdge(point, marquee))) return true;
  if (marquee.some(point => pointInPolygonOrOnEdge(point, projectedBounds))) return true;

  for (let i = 0; i < marquee.length; i++) {
    const start = marquee[i], end = marquee[(i + 1) % marquee.length];
    for (let edge = 0; edge < projectedBounds.length; edge++) {
      if (segmentsIntersect(start, end, projectedBounds[edge], projectedBounds[(edge + 1) % projectedBounds.length])) {
        return true;
      }
    }
  }
  return false;
}

const viewCorners = Array.from({ length: 8 }, () => new Vector3());
const projectedPoint = new Vector3();
const clippedPoint = new Vector3();
const edgeBits = [1, 2, 4] as const;
const projectedPoints: SelectionPoint[] = [];

/** Prepares shared camera and marquee data for testing many part bounds. */
export function createSelectionRegionTester(
  camera: PerspectiveCamera,
  width: number,
  height: number,
  polygon: readonly SelectionPoint[],
): (bounds: Box3) => boolean {
  if (width <= 0 || height <= 0 || polygon.length < 3) return () => false;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  camera.updateWorldMatrix(true, false);
  const marqueeBounds = polygonBounds(polygon);
  const near = -camera.near;
  const far = -camera.far;
  const depthEpsilon = Number.EPSILON * Math.max(1, Math.abs(near), Math.abs(far)) * 8;
  const clipPlanes = [near, far] as const;
  return bounds => {
    if (bounds.isEmpty()) return false;
    const { min, max } = bounds;
    projectedPoints.length = 0;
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
      projectedPoints.push({
        x: (projectedPoint.x + 1) * width / 2,
        y: (1 - projectedPoint.y) * height / 2,
      });
      visibleVertices++;
    };
    for (const point of viewCorners) {
      if (point.z <= near + depthEpsilon && point.z >= far - depthEpsilon) {
        clippedPoint.copy(point);
        if (Math.abs(clippedPoint.z - near) <= depthEpsilon) clippedPoint.z = near;
        else if (Math.abs(clippedPoint.z - far) <= depthEpsilon) clippedPoint.z = far;
        includeProjected(clippedPoint);
      }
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

    return visibleVertices > 0 && polygonIntersectsPolygon(
      polygon, marqueeBounds, convexHull(projectedPoints),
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
