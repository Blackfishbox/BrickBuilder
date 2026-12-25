import { Box3, Object3D, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import {
  createSelectionRegionTester,
  remapSelectionPoint,
  selectionRegionIntersectsBounds,
  type SelectionPoint,
} from "./selection-region";

const camera = () => {
  const result = new PerspectiveCamera(50, 1, 0.1, 100);
  result.position.set(0, 0, 10);
  result.lookAt(new Vector3(0, 0, 0));
  result.updateProjectionMatrix();
  result.updateMatrixWorld(true);
  return result;
};

const rotatedCamera = () => {
  const result = new PerspectiveCamera(50, 1, 0.1, 100);
  result.position.set(10, 0, 10);
  result.lookAt(new Vector3(0, 0, 0));
  result.updateProjectionMatrix();
  result.updateMatrixWorld(true);
  return result;
};

const rolledCamera = () => {
  const result = camera();
  result.rotateZ(Math.PI / 4);
  result.updateMatrixWorld(true);
  return result;
};

const partBounds = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));

const screenConvexHull = (points: readonly SelectionPoint[]): SelectionPoint[] => {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (a: SelectionPoint, b: SelectionPoint, c: SelectionPoint) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const lower: SelectionPoint[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && turn(lower.at(-2)!, lower.at(-1)!, point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: SelectionPoint[] = [];
  for (const point of sorted.slice().reverse()) {
    while (upper.length >= 2 && turn(upper.at(-2)!, upper.at(-1)!, point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
};

describe("spatial selection regions", () => {
  it("selects a projected part when a rectangular marquee crosses its bounds", () => {
    const rectangle: SelectionPoint[] = [
      { x: 280, y: 280 }, { x: 320, y: 280 },
      { x: 320, y: 320 }, { x: 280, y: 320 },
    ];
    expect(selectionRegionIntersectsBounds(partBounds, camera(), 600, 600, rectangle)).toBe(true);
  });

  it("uses the current projection for a new marquee after camera zoom changes", () => {
    const view = camera();
    const candidate = new Box3(
      new Vector3(0.95, -0.05, -0.05),
      new Vector3(1.05, 0.05, 0.05),
    );
    const projectCenter = (projectionCamera: PerspectiveCamera) => {
      const projected = new Vector3(1, 0, 0).project(projectionCamera);
      return {
        x: (projected.x + 1) * 300,
        y: (1 - projected.y) * 300,
      };
    };
    const oldCenter = projectCenter(view);
    const marqueeAround = (center: { x: number; y: number }): SelectionPoint[] => [
      { x: center.x - 6, y: center.y - 6 }, { x: center.x + 6, y: center.y - 6 },
      { x: center.x + 6, y: center.y + 6 }, { x: center.x - 6, y: center.y + 6 },
    ];
    const firstMarquee = createSelectionRegionTester(view, 600, 600, marqueeAround(oldCenter));
    expect(firstMarquee(candidate)).toBe(true);

    view.zoom = 2;
    const updatedView = camera();
    updatedView.zoom = view.zoom;
    updatedView.updateProjectionMatrix();
    const updatedCenter = projectCenter(updatedView);
    const nextMarquee = createSelectionRegionTester(view, 600, 600, marqueeAround(updatedCenter));
    const stalePositionMarquee = createSelectionRegionTester(view, 600, 600, marqueeAround(oldCenter));

    expect(nextMarquee(candidate)).toBe(true);
    expect(stalePositionMarquee(candidate)).toBe(false);
  });

  it("uses updated near and far clipping limits for a new marquee", () => {
    const view = camera();
    const rectangle: SelectionPoint[] = [
      { x: 280, y: 280 }, { x: 320, y: 280 },
      { x: 320, y: 320 }, { x: 280, y: 320 },
    ];
    const atDistance = (distance: number) => new Box3(
      new Vector3(-0.01, -0.01, 10 - distance - 0.01),
      new Vector3(0.01, 0.01, 10 - distance + 0.01),
    );
    const beforeUpdatedLimits = createSelectionRegionTester(view, 600, 600, rectangle);
    const beforeNear = atDistance(1);
    const withinUpdatedLimits = atDistance(3);
    const beyondUpdatedFar = atDistance(6);

    expect(beforeUpdatedLimits(beforeNear)).toBe(true);
    expect(beforeUpdatedLimits(withinUpdatedLimits)).toBe(true);
    expect(beforeUpdatedLimits(beyondUpdatedFar)).toBe(true);

    const oldProjection = view.projectionMatrix.clone();
    view.near = 2;
    view.far = 5;
    const afterUpdatedLimits = createSelectionRegionTester(view, 600, 600, rectangle);

    expect(view.projectionMatrix.equals(oldProjection)).toBe(false);
    expect(afterUpdatedLimits(withinUpdatedLimits)).toBe(true);
    expect(afterUpdatedLimits(beforeNear)).toBe(false);
    expect(afterUpdatedLimits(beyondUpdatedFar)).toBe(false);
  });

  it("uses the resized canvas aspect for a new marquee", () => {
    const view = camera();
    const candidate = new Box3(
      new Vector3(1.95, -0.05, -0.05),
      new Vector3(2.05, 0.05, 0.05),
    );
    const resizedWidth = 900;
    const resizedHeight = 600;
    const projectCenter = (projectionCamera: PerspectiveCamera) => {
      const projected = new Vector3(2, 0, 0).project(projectionCamera);
      return {
        x: (projected.x + 1) * resizedWidth / 2,
        y: (1 - projected.y) * resizedHeight / 2,
      };
    };
    const marqueeAround = (center: { x: number; y: number }): SelectionPoint[] => [
      { x: center.x - 4, y: center.y - 4 }, { x: center.x + 4, y: center.y - 4 },
      { x: center.x + 4, y: center.y + 4 }, { x: center.x - 4, y: center.y + 4 },
    ];
    const staleAspectCamera = view.clone();
    const stalePosition = projectCenter(staleAspectCamera);
    const updatedAspectCamera = view.clone();
    updatedAspectCamera.aspect = resizedWidth / resizedHeight;
    updatedAspectCamera.updateProjectionMatrix();
    const updatedPosition = projectCenter(updatedAspectCamera);

    const nextMarquee = createSelectionRegionTester(
      view, resizedWidth, resizedHeight, marqueeAround(updatedPosition),
    );
    const stalePositionMarquee = createSelectionRegionTester(
      view, resizedWidth, resizedHeight, marqueeAround(stalePosition),
    );

    expect(updatedPosition.x).not.toBeCloseTo(stalePosition.x);
    expect(nextMarquee(candidate)).toBe(true);
    expect(stalePositionMarquee(candidate)).toBe(false);
  });

  it("remaps in-progress marquee points to keep their projected location after resizing", () => {
    const view = camera();
    const previousWidth = 600, previousHeight = 600, nextWidth = 900, nextHeight = 600;
    const point = new Vector3(2, 1, 0);
    const project = (width: number, height: number) => {
      const projected = point.clone().project(view);
      return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2 };
    };
    const before = project(previousWidth, previousHeight);
    const resizedCamera = view.clone();
    resizedCamera.aspect = nextWidth / nextHeight;
    resizedCamera.updateProjectionMatrix();
    const afterProjection = point.clone().project(resizedCamera);
    const expected = {
      x: (afterProjection.x + 1) * nextWidth / 2,
      y: (1 - afterProjection.y) * nextHeight / 2,
    };

    expect(remapSelectionPoint(before, previousWidth, previousHeight, nextWidth, nextHeight))
      .toEqual(expect.objectContaining({
        x: expect.closeTo(expected.x),
        y: expect.closeTo(expected.y),
      }));
  });

  it("uses a moved camera rig when starting a new marquee", () => {
    const oldView = camera();
    const rig = new Object3D();
    const movedView = camera();
    movedView.position.set(0, 0, 10);
    rig.add(movedView);
    rig.updateMatrixWorld(true);

    const candidate = new Box3(
      new Vector3(2.9, -0.1, -0.1),
      new Vector3(3.1, 0.1, 0.1),
    );
    const centerMarquee: SelectionPoint[] = [
      { x: 290, y: 290 }, { x: 310, y: 290 },
      { x: 310, y: 310 }, { x: 290, y: 310 },
    ];

    expect(selectionRegionIntersectsBounds(candidate, oldView, 600, 600, centerMarquee)).toBe(false);

    rig.position.x = 3;
    expect(selectionRegionIntersectsBounds(candidate, movedView, 600, 600, centerMarquee)).toBe(true);
  });

  it("uses the lasso outline rather than only its enclosing rectangle", () => {
    const lasso: SelectionPoint[] = [
      { x: 285, y: 285 }, { x: 315, y: 285 },
      { x: 285, y: 315 },
    ];
    const outsideCorner = new Box3(new Vector3(0.7, -0.9, -0.2), new Vector3(0.9, -0.7, 0.2));
    expect(selectionRegionIntersectsBounds(outsideCorner, camera(), 600, 600, lasso)).toBe(false);
    expect(selectionRegionIntersectsBounds(partBounds, camera(), 600, 600, lasso)).toBe(true);
  });

  it("selects a single-point lasso touch despite subpixel rounding but rejects a nearby miss", () => {
    const view = rotatedCamera();
    const bounds = new Box3(
      new Vector3(-2, -0.2, -0.1),
      new Vector3(2, 0.2, 0.1),
    );
    const projectedCorners: SelectionPoint[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const projected = new Vector3(x, y, z).project(view);
          projectedCorners.push({
            x: (projected.x + 1) * 300,
            y: (1 - projected.y) * 300,
          });
        }
      }
    }
    const projectedVertex = projectedCorners.reduce((smallest, point) =>
      point.x <= smallest.x && point.y <= smallest.y ? point : smallest,
    );
    const touch = {
      x: Number(projectedVertex.x.toFixed(6)),
      y: Number(projectedVertex.y.toFixed(6)),
    };
    const lassoAtTouch: SelectionPoint[] = [
      { x: touch.x - 4, y: touch.y },
      touch,
      { x: touch.x, y: touch.y - 4 },
    ];
    const nearbyMiss = lassoAtTouch.map(point => ({
      x: point.x - 0.01,
      y: point.y - 0.01,
    }));

    expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, lassoAtTouch)).toBe(true);
    expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, nearbyMiss)).toBe(false);
  });

  it.each([0.5, 1, 2, 4])(
    "selects a lasso edge touching a rotated projected part edge at zoom %s but rejects a nearby miss",
    zoom => {
      const view = new PerspectiveCamera(50, 1, 0.1, 100);
      view.zoom = zoom;
      view.position.set(8, 3, 10);
      view.lookAt(new Vector3(0, 0, 0));
      view.updateProjectionMatrix();
      view.updateMatrixWorld(true);
      const bounds = new Box3(
        new Vector3(-2, -0.2, -0.1),
        new Vector3(2, 0.2, 0.1),
      );
      const projectedCorners = Array.from({ length: 8 }, (_, index) => {
        const projected = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(view);
        return {
          x: (projected.x + 1) * 300,
          y: (1 - projected.y) * 300,
        };
      });
      const hull = screenConvexHull(projectedCorners);
      const center = hull.reduce(
        (sum, point) => ({ x: sum.x + point.x / hull.length, y: sum.y + point.y / hull.length }),
        { x: 0, y: 0 },
      );
      const start = hull[0], end = hull[1];
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      let normal = { x: -(end.y - start.y), y: end.x - start.x };
      const normalLength = Math.hypot(normal.x, normal.y);
      normal = { x: normal.x / normalLength, y: normal.y / normalLength };
      if (
        normal.x * (center.x - midpoint.x) +
        normal.y * (center.y - midpoint.y) > 0
      ) normal = { x: -normal.x, y: -normal.y };
      const rounded = (point: SelectionPoint) => ({
        x: Number(point.x.toFixed(3)),
        y: Number(point.y.toFixed(3)),
      });
      const projectedEdgeTouch = (point: SelectionPoint) => ({
        x: point.x + normal.x * 0.0008,
        y: point.y + normal.y * 0.0008,
      });
      const touchingLasso = [
        projectedEdgeTouch(rounded(start)),
        projectedEdgeTouch(rounded(end)),
        {
          x: midpoint.x + normal.x * 8,
          y: midpoint.y + normal.y * 8,
        },
      ];
      const nearbyMiss = touchingLasso.map(point => ({
        x: point.x + normal.x * 0.02,
        y: point.y + normal.y * 0.02,
      }));

      expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, touchingLasso)).toBe(true);
      expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, nearbyMiss)).toBe(false);
    },
  );

  it.each([
    { hiddenWidth: 0, hiddenHeight: 420, label: "width" },
    { hiddenWidth: 960, hiddenHeight: 0, label: "height" },
    { hiddenWidth: 0, hiddenHeight: 0, label: "both dimensions" },
  ])("keeps a vertex touch and nearby miss distinct after a zero-$label lasso resize", ({
    hiddenWidth,
    hiddenHeight,
  }) => {
    const view = rotatedCamera();
    const width = 600, height = 600, resizedWidth = 960, resizedHeight = 420;
    const bounds = new Box3(
      new Vector3(-2, -0.2, -0.1),
      new Vector3(2, 0.2, 0.1),
    );
    const projectedCorners: SelectionPoint[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const projected = new Vector3(x, y, z).project(view);
          projectedCorners.push({
            x: (projected.x + 1) * width / 2,
            y: (1 - projected.y) * height / 2,
          });
        }
      }
    }
    const projectedVertex = projectedCorners.reduce((smallest, point) =>
      point.x <= smallest.x && point.y <= smallest.y ? point : smallest,
    );
    const touch = {
      x: Number(projectedVertex.x.toFixed(6)),
      y: Number(projectedVertex.y.toFixed(6)),
    };
    const lassoAtTouch: SelectionPoint[] = [
      { x: touch.x - 4, y: touch.y },
      touch,
      { x: touch.x, y: touch.y - 4 },
    ];
    const nearbyMiss = lassoAtTouch.map(point => ({
      x: point.x - 0.01,
      y: point.y - 0.01,
    }));
    const resize = (polygon: readonly SelectionPoint[]) => polygon.map(point =>
      remapSelectionPoint(point, width, height, resizedWidth, resizedHeight),
    );
    const throughUnusableViewport = (polygon: readonly SelectionPoint[]) => {
      const hidden = polygon.map(point =>
        remapSelectionPoint(point, width, height, hiddenWidth, hiddenHeight),
      );
      expect(hidden).toEqual(polygon);
      // The gesture retains its previous non-zero viewport dimensions while
      // hidden, so the restored size remaps from the original dimensions.
      return hidden.map(point =>
        remapSelectionPoint(point, width, height, resizedWidth, resizedHeight),
      );
    };

    expect(selectionRegionIntersectsBounds(bounds, view, width, height, lassoAtTouch)).toBe(true);
    expect(selectionRegionIntersectsBounds(bounds, view, resizedWidth, resizedHeight, resize(lassoAtTouch)))
      .toBe(true);
    expect(selectionRegionIntersectsBounds(bounds, view, resizedWidth, resizedHeight, resize(nearbyMiss)))
      .toBe(false);
    expect(selectionRegionIntersectsBounds(
      bounds, view, resizedWidth, resizedHeight, throughUnusableViewport(lassoAtTouch),
    )).toBe(true);
    expect(selectionRegionIntersectsBounds(
      bounds, view, resizedWidth, resizedHeight, throughUnusableViewport(nearbyMiss),
    )).toBe(false);
  });

  it.each([
    {
      plane: "near",
      bounds: new Box3(new Vector3(0.02, -0.01, 9.7), new Vector3(0.03, 0.01, 10.2)),
      clippedVertex: new Vector3(0.02, 0.01, 9.9),
    },
    {
      plane: "far",
      bounds: new Box3(new Vector3(40, -1, -91), new Vector3(50, 1, -89)),
      clippedVertex: new Vector3(40, 1, -90),
    },
  ])("selects a lasso touching a newly clipped $plane-plane hull vertex", ({
    bounds,
    clippedVertex,
  }) => {
    const view = camera();
    const projected = clippedVertex.clone().project(view);
    const touch = {
      x: Number(((projected.x + 1) * 300).toFixed(6)),
      y: Number(((1 - projected.y) * 300).toFixed(6)),
    };
    const lassoAtTouch: SelectionPoint[] = [
      { x: touch.x - 4, y: touch.y },
      touch,
      { x: touch.x, y: touch.y - 4 },
    ];
    const nearbyMiss = lassoAtTouch.map(point => ({
      x: point.x - 0.01,
      y: point.y - 0.01,
    }));

    expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, lassoAtTouch)).toBe(true);
    expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, nearbyMiss)).toBe(false);
  });

  it("rejects a part in a concave lasso notch while selecting a part in a lobe", () => {
    const view = camera();
    const lasso: SelectionPoint[] = [
      { x: 250, y: 250 }, { x: 350, y: 250 }, { x: 350, y: 350 },
      { x: 320, y: 350 }, { x: 300, y: 300 }, { x: 280, y: 350 },
      { x: 250, y: 350 },
    ];
    const worldUnitsPerPixel = 2 * 10 * Math.tan((view.fov * Math.PI) / 360) / 600;
    const boundsAtScreenPoint = (x: number, y: number) => {
      const centerX = (x - 300) * worldUnitsPerPixel;
      const centerY = (300 - y) * worldUnitsPerPixel;
      return new Box3(
        new Vector3(centerX - 0.02, centerY - 0.02, -0.02),
        new Vector3(centerX + 0.02, centerY + 0.02, 0.02),
      );
    };

    expect(selectionRegionIntersectsBounds(
      boundsAtScreenPoint(300, 330), view, 600, 600, lasso,
    )).toBe(false);
    expect(selectionRegionIntersectsBounds(
      boundsAtScreenPoint(270, 330), view, 600, 600, lasso,
    )).toBe(true);
  });

  it("selects visible lasso bounds and rejects an empty corner when the camera is rolled", () => {
    const view = rolledCamera();
    const elongatedBounds = new Box3(
      new Vector3(-2, -0.2, -0.1),
      new Vector3(2, 0.2, 0.1),
    );
    const lassoAroundVisibleBounds: SelectionPoint[] = [
      { x: 204, y: 204 }, { x: 216, y: 204 }, { x: 210, y: 216 },
    ];
    // This lasso is inside the projected bounds' enclosing rectangle, but the
    // rolled part outline does not reach this empty corner.
    const lassoAroundEmptyCorner: SelectionPoint[] = [
      { x: 384, y: 204 }, { x: 396, y: 204 }, { x: 390, y: 216 },
    ];

    expect(selectionRegionIntersectsBounds(
      elongatedBounds, view, 600, 600, lassoAroundVisibleBounds,
    )).toBe(true);
    expect(selectionRegionIntersectsBounds(
      elongatedBounds, view, 600, 600, lassoAroundEmptyCorner,
    )).toBe(false);
  });

  it("selects visible bounds and rejects a nearby miss when the camera is rolled", () => {
    const view = rolledCamera();
    const elongatedBounds = new Box3(
      new Vector3(-2, -0.2, -0.1),
      new Vector3(2, 0.2, 0.1),
    );
    const projectedCenter = new Vector3(0, 0, 0).project(view);
    const centerX = (projectedCenter.x + 1) * 300;
    const centerY = (1 - projectedCenter.y) * 300;
    const visibleBounds: SelectionPoint[] = [
      { x: centerX - 20, y: centerY - 10 }, { x: centerX + 20, y: centerY - 10 },
      { x: centerX + 20, y: centerY + 10 }, { x: centerX - 20, y: centerY + 10 },
    ];
    const nearbyMiss: SelectionPoint[] = [
      { x: centerX + 94, y: centerY - 98 }, { x: centerX + 98, y: centerY - 98 },
      { x: centerX + 98, y: centerY - 94 }, { x: centerX + 94, y: centerY - 94 },
    ];

    expect(selectionRegionIntersectsBounds(elongatedBounds, view, 600, 600, visibleBounds)).toBe(true);
    expect(selectionRegionIntersectsBounds(elongatedBounds, view, 600, 600, nearbyMiss)).toBe(false);
  });

  it("does not select parts outside the marquee or behind the camera", () => {
    const rectangle: SelectionPoint[] = [
      { x: 20, y: 20 }, { x: 80, y: 20 },
      { x: 80, y: 80 }, { x: 20, y: 80 },
    ];
    const behind = new Box3(new Vector3(-1, -1, 11), new Vector3(1, 1, 12));
    expect(selectionRegionIntersectsBounds(partBounds, camera(), 600, 600, rectangle)).toBe(false);
    expect(selectionRegionIntersectsBounds(behind, camera(), 600, 600, rectangle)).toBe(false);
  });

  it("does not select bounds behind a rotated camera at their projected screen position", () => {
    const view = rotatedCamera();
    const direction = view.getWorldDirection(new Vector3());
    const behindCenter = view.position.clone().addScaledVector(direction, -5);
    const behind = new Box3(
      behindCenter.clone().add(new Vector3(-0.5, -0.5, -0.5)),
      behindCenter.clone().add(new Vector3(0.5, 0.5, 0.5)),
    );
    const projectedCenter = behindCenter.clone().project(view);
    const screenX = (projectedCenter.x + 1) * 300;
    const screenY = (1 - projectedCenter.y) * 300;
    const rectangle: SelectionPoint[] = [
      { x: screenX - 5, y: screenY - 5 }, { x: screenX + 5, y: screenY - 5 },
      { x: screenX + 5, y: screenY + 5 }, { x: screenX - 5, y: screenY + 5 },
    ];

    expect(selectionRegionIntersectsBounds(behind, view, 600, 600, rectangle)).toBe(false);
  });

  it("selects the visible projection of bounds crossing the near plane", () => {
    const rectangle: SelectionPoint[] = [
      { x: 430, y: 295 }, { x: 440, y: 295 },
      { x: 440, y: 305 }, { x: 430, y: 305 },
    ];
    const crossingNear = new Box3(
      new Vector3(0.02, -0.01, 9.7),
      new Vector3(0.03, 0.01, 10.2),
    );
    const fullyBeforeNear = new Box3(
      new Vector3(0.02, -0.01, 9.92),
      new Vector3(0.03, 0.01, 9.98),
    );

    expect(selectionRegionIntersectsBounds(crossingNear, camera(), 600, 600, rectangle)).toBe(true);
    expect(selectionRegionIntersectsBounds(fullyBeforeNear, camera(), 600, 600, rectangle)).toBe(false);
  });

  it("selects the visible projected edge of bounds crossing the near plane after camera rotation", () => {
    const rectangle: SelectionPoint[] = [
      { x: 15, y: 295 }, { x: 25, y: 295 },
      { x: 25, y: 305 }, { x: 15, y: 305 },
    ];
    const crossingNear = new Box3(
      new Vector3(9.82, -0.03, 9.82),
      new Vector3(10.08, 0.03, 10.08),
    );

    expect(selectionRegionIntersectsBounds(crossingNear, rotatedCamera(), 600, 600, rectangle)).toBe(true);
  });

  it("selects the visible projection of bounds crossing the far plane", () => {
    const rectangle: SelectionPoint[] = [
      { x: 557.4, y: 299 }, { x: 558.4, y: 299 },
      { x: 558.4, y: 301 }, { x: 557.4, y: 301 },
    ];
    const crossingFar = new Box3(
      new Vector3(40, -1, -91),
      new Vector3(50, 1, -89),
    );
    const fullyBeyondFar = new Box3(
      new Vector3(40, -1, -91),
      new Vector3(50, 1, -90.5),
    );

    expect(selectionRegionIntersectsBounds(crossingFar, camera(), 600, 600, rectangle)).toBe(true);
    expect(selectionRegionIntersectsBounds(fullyBeyondFar, camera(), 600, 600, rectangle)).toBe(false);
  });

  it("selects bounds that touch either clipping plane exactly", () => {
    const view = camera();
    const rectangle: SelectionPoint[] = [
      { x: 280, y: 280 }, { x: 320, y: 280 },
      { x: 320, y: 320 }, { x: 280, y: 320 },
    ];
    const touchingNear = new Box3(
      new Vector3(-0.01, -0.01, 9.9),
      new Vector3(0.01, 0.01, 9.9),
    );
    const touchingFar = new Box3(
      new Vector3(-1, -1, -90),
      new Vector3(1, 1, -90),
    );

    expect(selectionRegionIntersectsBounds(touchingNear, view, 600, 600, rectangle)).toBe(true);
    expect(selectionRegionIntersectsBounds(touchingFar, view, 600, 600, rectangle)).toBe(true);
  });

  it("rejects lasso regions outside exact clipping-plane outlines with a rolled camera", () => {
    const view = rolledCamera();
    const nearContact = new Box3(
      new Vector3(-0.01, -0.01, 9.9),
      new Vector3(0.01, 0.01, 9.9),
    );
    const farContact = new Box3(
      new Vector3(-1, -1, -90),
      new Vector3(1, 1, -90),
    );
    const centerLasso: SelectionPoint[] = [
      { x: 295, y: 295 }, { x: 305, y: 295 },
      { x: 305, y: 305 }, { x: 295, y: 305 },
    ];
    // These lassos lie inside the projected bounds' enclosing rectangles,
    // but outside the diamond-shaped outlines produced by the camera roll.
    const outsideNearOutline: SelectionPoint[] = [
      { x: 360, y: 230 }, { x: 370, y: 230 },
      { x: 370, y: 240 }, { x: 360, y: 240 },
    ];
    const outsideFarOutline: SelectionPoint[] = [
      { x: 308, y: 290 }, { x: 310, y: 290 },
      { x: 310, y: 292 }, { x: 308, y: 292 },
    ];

    expect(selectionRegionIntersectsBounds(nearContact, view, 600, 600, centerLasso)).toBe(true);
    expect(selectionRegionIntersectsBounds(
      nearContact, view, 600, 600, outsideNearOutline,
    )).toBe(false);
    expect(selectionRegionIntersectsBounds(farContact, view, 600, 600, centerLasso)).toBe(true);
    expect(selectionRegionIntersectsBounds(
      farContact, view, 600, 600, outsideFarOutline,
    )).toBe(false);
  });

  it("selects the rolled visible outline crossing the near plane and rejects a nearby miss", () => {
    const view = rolledCamera();
    const direction = view.getWorldDirection(new Vector3());
    const center = view.position.clone().addScaledVector(direction, 0.2);
    const crossingNear = new Box3(
      center.clone().add(new Vector3(-0.02, -0.01, -0.15)),
      center.clone().add(new Vector3(0.02, 0.01, 0.15)),
    );
    const visibleOutline: SelectionPoint[] = [
      { x: 205, y: 205 }, { x: 210, y: 205 },
      { x: 210, y: 210 }, { x: 205, y: 210 },
    ];
    // This nearby lasso lies inside the projected bounds' enclosing rectangle,
    // but outside the visible outline after the near-plane cut.
    const outsideClippedOutline: SelectionPoint[] = [
      { x: 195, y: 195 }, { x: 200, y: 195 },
      { x: 200, y: 200 }, { x: 195, y: 200 },
    ];

    expect(selectionRegionIntersectsBounds(
      crossingNear, view, 600, 600, visibleOutline,
    )).toBe(true);
    expect(selectionRegionIntersectsBounds(
      crossingNear, view, 600, 600, outsideClippedOutline,
    )).toBe(false);
  });

  it("selects the rolled visible outline crossing the far plane and rejects a nearby miss", () => {
    const view = rotatedCamera();
    view.rotateZ(Math.PI / 4);
    view.updateMatrixWorld(true);
    const direction = view.getWorldDirection(new Vector3());
    const center = view.position.clone().addScaledVector(direction, 99.9);
    const crossingFar = new Box3(
      center.clone().add(new Vector3(-0.5, -0.2, -0.5)),
      center.clone().add(new Vector3(0.5, 0.2, 0.5)),
    );
    const visibleOutline: SelectionPoint[] = [
      { x: 300, y: 300 }, { x: 303, y: 300 },
      { x: 303, y: 303 }, { x: 300, y: 303 },
    ];
    // This nearby lasso sits inside the enclosing rectangle but outside the
    // rolled outline of the part visible before it reaches the far plane.
    const outsideClippedOutline: SelectionPoint[] = [
      { x: 295, y: 299 }, { x: 297, y: 299 },
      { x: 297, y: 301 }, { x: 295, y: 301 },
    ];

    expect(selectionRegionIntersectsBounds(
      crossingFar, view, 600, 600, visibleOutline,
    )).toBe(true);
    expect(selectionRegionIntersectsBounds(
      crossingFar, view, 600, 600, outsideClippedOutline,
    )).toBe(false);
  });

  it.each(["near", "far"] as const)(
    "selects a rotated lasso edge touch on the clipped %s-plane edge but rejects a nearby miss",
    plane => {
      const view = rotatedCamera();
      const direction = view.getWorldDirection(new Vector3());
      const distance = plane === "near" ? 0.12 : 100.02;
      const center = view.position.clone().addScaledVector(direction, distance);
      const bounds = new Box3(
        center.clone().add(new Vector3(-0.025, -0.02, -0.015)),
        center.clone().add(new Vector3(0.025, 0.02, 0.015)),
      );
      const nearZ = -view.near;
      const farZ = -view.far;
      const clipZ = plane === "near" ? nearZ : farZ;
      const cameraCorners = Array.from({ length: 8 }, (_, index) =>
        new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).applyMatrix4(view.matrixWorldInverse),
      );
      const clippedScreenPoints: SelectionPoint[] = [];
      const visibleScreenPoints: SelectionPoint[] = [];
      const addProjectedPoint = (point: Vector3, target: SelectionPoint[]) => {
        const projected = point.clone().applyMatrix4(view.projectionMatrix);
        target.push({
          x: (projected.x + 1) * 300,
          y: (1 - projected.y) * 300,
        });
      };

      for (let index = 0; index < cameraCorners.length; index++) {
        const corner = cameraCorners[index];
        if (corner.z <= nearZ && corner.z >= farZ) {
          addProjectedPoint(corner, visibleScreenPoints);
          if (Math.abs(corner.z - clipZ) < 1e-10) addProjectedPoint(corner, clippedScreenPoints);
        }
        for (const bit of [1, 2, 4]) {
          if (index & bit) continue;
          const other = cameraCorners[index | bit];
          if ((corner.z - clipZ) * (other.z - clipZ) < 0) {
            const amount = (clipZ - corner.z) / (other.z - corner.z);
            const intersection = corner.clone().lerp(other, amount);
            addProjectedPoint(intersection, visibleScreenPoints);
            addProjectedPoint(intersection, clippedScreenPoints);
          }
        }
      }
      const projectedHull = screenConvexHull(visibleScreenPoints);
      const isClippedPoint = (point: SelectionPoint) => clippedScreenPoints.some(clipped =>
        Math.hypot(point.x - clipped.x, point.y - clipped.y) < 1e-7,
      );
      const clippedEdgeIndex = projectedHull.findIndex((point, index) =>
        isClippedPoint(point) && isClippedPoint(projectedHull[(index + 1) % projectedHull.length]),
      );
      expect(clippedEdgeIndex).toBeGreaterThanOrEqual(0);
      const start = projectedHull[clippedEdgeIndex];
      const end = projectedHull[(clippedEdgeIndex + 1) % projectedHull.length];
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      const centerOnScreen = visibleScreenPoints.reduce(
        (sum, point) => ({ x: sum.x + point.x / visibleScreenPoints.length, y: sum.y + point.y / visibleScreenPoints.length }),
        { x: 0, y: 0 },
      );
      let outward = { x: end.y - start.y, y: start.x - end.x };
      const outwardLength = Math.hypot(outward.x, outward.y);
      outward = { x: outward.x / outwardLength, y: outward.y / outwardLength };
      if (
        outward.x * (centerOnScreen.x - midpoint.x) +
        outward.y * (centerOnScreen.y - midpoint.y) > 0
      ) outward = { x: -outward.x, y: -outward.y };
      const tangent = { x: -outward.y, y: outward.x };
      const touchingLasso: SelectionPoint[] = [
        midpoint,
        {
          x: midpoint.x + outward.x * 5 + tangent.x * 5,
          y: midpoint.y + outward.y * 5 + tangent.y * 5,
        },
        {
          x: midpoint.x + outward.x * 5 - tangent.x * 5,
          y: midpoint.y + outward.y * 5 - tangent.y * 5,
        },
      ];
      const nearbyMiss = touchingLasso.map(point => ({
        x: point.x + outward.x * 0.2,
        y: point.y + outward.y * 0.2,
      }));

      expect(clippedScreenPoints.length).toBeGreaterThanOrEqual(3);
      expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, touchingLasso)).toBe(true);
      expect(selectionRegionIntersectsBounds(bounds, view, 600, 600, nearbyMiss)).toBe(false);
    },
  );

  it("keeps bounds beyond the far plane unselected after camera rotation", () => {
    const view = rotatedCamera();
    const direction = view.getWorldDirection(new Vector3());
    const crossingFarCenter = view.position.clone().addScaledVector(direction, 99.5);
    const fullyBeyondFarCenter = view.position.clone().addScaledVector(direction, 102);
    const crossingFar = new Box3(
      crossingFarCenter.clone().add(new Vector3(-1, -1, -1)),
      crossingFarCenter.clone().add(new Vector3(1, 1, 1)),
    );
    const fullyBeyondFar = new Box3(
      fullyBeyondFarCenter.clone().add(new Vector3(-1, -1, -1)),
      fullyBeyondFarCenter.clone().add(new Vector3(1, 1, 1)),
    );
    const rectangle: SelectionPoint[] = [
      { x: 305, y: 300 }, { x: 310, y: 300 },
      { x: 310, y: 307 }, { x: 305, y: 307 },
    ];

    expect(selectionRegionIntersectsBounds(crossingFar, view, 600, 600, rectangle)).toBe(true);
    expect(selectionRegionIntersectsBounds(fullyBeyondFar, view, 600, 600, rectangle)).toBe(false);
  });

  it("selects the visible portion of bounds spanning both depth planes", () => {
    const crossingBoth = new Box3(
      new Vector3(0.005, -0.001, -91),
      new Vector3(0.01, 0.001, 11),
    );
    const visibleOverlap: SelectionPoint[] = [
      { x: 340, y: 295 }, { x: 345, y: 295 },
      { x: 345, y: 305 }, { x: 340, y: 305 },
    ];
    const visibleMiss: SelectionPoint[] = [
      { x: 450, y: 295 }, { x: 455, y: 295 },
      { x: 455, y: 305 }, { x: 450, y: 305 },
    ];

    expect(selectionRegionIntersectsBounds(crossingBoth, camera(), 600, 600, visibleOverlap)).toBe(true);
    expect(selectionRegionIntersectsBounds(crossingBoth, camera(), 600, 600, visibleMiss)).toBe(false);
  });

  it.each([{ width: 360, height: 640 }, { width: 1280, height: 480 }])(
    "keeps rectangle and lasso results correct at $width×$height",
    ({ width, height }) => {
      const view = new PerspectiveCamera(50, width / height, 0.1, 100);
      view.position.set(0, 0, 10);
      view.lookAt(new Vector3(0, 0, 0));
      view.updateProjectionMatrix();
      view.updateMatrixWorld(true);
      const center = { x: width / 2, y: height / 2 };
      const rectangle = [
        { x: center.x - 40, y: center.y - 40 },
        { x: center.x + 40, y: center.y - 40 },
        { x: center.x + 40, y: center.y + 40 },
        { x: center.x - 40, y: center.y + 40 },
      ];
      const lasso = [
        { x: center.x - 40, y: center.y - 40 },
        { x: center.x + 40, y: center.y },
        { x: center.x - 40, y: center.y + 40 },
      ];
      const outside = new Box3(new Vector3(2.5, -0.2, -0.2), new Vector3(2.8, 0.2, 0.2));
      expect(selectionRegionIntersectsBounds(partBounds, view, width, height, rectangle)).toBe(true);
      expect(selectionRegionIntersectsBounds(partBounds, view, width, height, lasso)).toBe(true);
      expect(selectionRegionIntersectsBounds(outside, view, width, height, rectangle)).toBe(false);
      expect(selectionRegionIntersectsBounds(outside, view, width, height, lasso)).toBe(false);
    },
  );

  it.each([{ width: 360, height: 640 }, { width: 1280, height: 480 }])(
    "matches rotated-camera projections at $width×$height",
    ({ width, height }) => {
      const view = new PerspectiveCamera(50, width / height, 0.1, 100);
      view.position.set(8, 3, 10);
      view.lookAt(new Vector3(0, 0, 0));
      view.updateProjectionMatrix();
      view.updateMatrixWorld(true);

      const candidate = new Box3(
        new Vector3(-1, -1, -1),
        new Vector3(1, 1, 1),
      );
      const projectedCorners = Array.from({ length: 8 }, (_, index) => {
        const corner = new Vector3(
          index & 1 ? candidate.max.x : candidate.min.x,
          index & 2 ? candidate.max.y : candidate.min.y,
          index & 4 ? candidate.max.z : candidate.min.z,
        ).project(view);
        return {
          x: (corner.x + 1) * width / 2,
          y: (1 - corner.y) * height / 2,
        };
      });
      const projectedBounds = {
        minX: Math.min(...projectedCorners.map(point => point.x)),
        maxX: Math.max(...projectedCorners.map(point => point.x)),
        minY: Math.min(...projectedCorners.map(point => point.y)),
        maxY: Math.max(...projectedCorners.map(point => point.y)),
      };
      const projectedCenter = new Vector3(0, 0, 0).project(view);
      const center = {
        x: (projectedCenter.x + 1) * width / 2,
        y: (1 - projectedCenter.y) * height / 2,
      };
      const hit: SelectionPoint[] = [
        { x: center.x - 8, y: center.y - 8 },
        { x: center.x + 8, y: center.y - 8 },
        { x: center.x + 8, y: center.y + 8 },
        { x: center.x - 8, y: center.y + 8 },
      ];
      const missLeft = projectedBounds.maxX + 28 > width;
      const missX = missLeft ? projectedBounds.minX - 28 : projectedBounds.maxX + 12;
      const miss: SelectionPoint[] = [
        { x: missX, y: center.y - 8 },
        { x: missX + 16, y: center.y - 8 },
        { x: missX + 16, y: center.y + 8 },
        { x: missX, y: center.y + 8 },
      ];

      expect(center.x).toBeGreaterThan(projectedBounds.minX);
      expect(center.x).toBeLessThan(projectedBounds.maxX);
      expect(selectionRegionIntersectsBounds(candidate, view, width, height, hit)).toBe(true);
      expect(selectionRegionIntersectsBounds(candidate, view, width, height, miss)).toBe(false);
    },
  );

  it("transforms each candidate corner and updates the camera once for a large selection", () => {
    const view = camera();
    const updateWorldMatrix = vi.spyOn(view, "updateWorldMatrix");
    const applyMatrix4 = vi.spyOn(Vector3.prototype, "applyMatrix4");
    const polygon: SelectionPoint[] = [
      { x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 600 }, { x: 0, y: 600 },
    ];
    const testBounds = createSelectionRegionTester(view, 600, 600, polygon);
    const candidates = Array.from({ length: 2_000 }, (_, index) => {
      const x = (index % 40) / 20 - 1;
      const y = (Math.floor(index / 40) % 40) / 20 - 1;
      return new Box3(new Vector3(x, y, -0.1), new Vector3(x + 0.02, y + 0.02, 0.1));
    });

    expect(candidates.filter(testBounds)).toHaveLength(candidates.length);
    expect(applyMatrix4).toHaveBeenCalledTimes(candidates.length * 16);
    expect(updateWorldMatrix).toHaveBeenCalledOnce();
  });
});
