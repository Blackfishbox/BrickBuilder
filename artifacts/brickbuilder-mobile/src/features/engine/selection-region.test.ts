import { Box3, Object3D, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { createSelectionRegionTester, selectionRegionIntersectsBounds, type SelectionPoint } from "./selection-region";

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

const partBounds = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));

describe("spatial selection regions", () => {
  it("selects a projected part when a rectangular marquee crosses its bounds", () => {
    const rectangle: SelectionPoint[] = [
      { x: 280, y: 280 }, { x: 320, y: 280 },
      { x: 320, y: 320 }, { x: 280, y: 320 },
    ];
    expect(selectionRegionIntersectsBounds(partBounds, camera(), 600, 600, rectangle)).toBe(true);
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
