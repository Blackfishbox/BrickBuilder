// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box3, BoxGeometry, Matrix4, PerspectiveCamera, Vector3 } from "three";
import { PartOutlines } from "./part-outlines";
import { extremePoints, LIVE_TRIANGLES, screenHull, SETTLE_MS, WarningOutlines, type WarningMark } from "./warning-outlines";

const cube = new BoxGeometry(1, 1, 1).toNonIndexed().getAttribute("position").array;
/** A cube whose triangle count exceeds what one moving frame may trace. */
const heavy = Float32Array.from({ length: cube.length * 200 }, (_, i) => cube[i % cube.length]);
const mark = (id: string, x = 0, positions: ArrayLike<number> = heavy, more: Partial<WarningMark> = {}): WarningMark => ({
  id, color: "#e87918", part: {
    bounds: new Box3(new Vector3(x - .5, -.5, -.5), new Vector3(x + .5, .5, .5)),
    geometry: [{ positions, matrix: new Matrix4().makeTranslation(x, 0, 0) }],
  }, ...more,
});
const camera = (z = 8) => {
  const view = new PerspectiveCamera(42, 1, .1, 100);
  view.position.set(3, 3, z); view.lookAt(0, 0, 0); view.updateMatrixWorld(true);
  return view;
};
let host: HTMLElement, warnings: WarningOutlines;
let draw: ReturnType<typeof vi.spyOn<PartOutlines, "draw">>;
const shapes = () => [...host.querySelectorAll("path")].map(path => path.getAttribute("d")).join("");
const count = () => shapes().match(/M/g)?.length ?? 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(PartOutlines.prototype, "canDraw").mockReturnValue(true);
  draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  host = document.createElement("div"); warnings = new WarningOutlines(host);
});
afterEach(() => { warnings.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("contours of parts with warnings", () => {
  it("traces a small set at once, without any substitute shape", () => {
    warnings.draw(camera(), 300, 300, [mark("a", 0, cube), mark("b", 2, cube)]);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(shapes()).toBe("");
  });
  it("marks a large set by its own hull while moving and traces every part at rest", () => {
    const marks = Array.from({ length: 30 }, (_, i) => mark(`part-${i}`, i % 5));
    expect(heavy.length / 9 * marks.length).toBeGreaterThan(LIVE_TRIANGLES);
    for (let step = 0; step < 5; step++) {
      warnings.draw(camera(8 + step), 300, 300, marks);
      vi.advanceTimersByTime(SETTLE_MS / 2);
    }
    expect(draw).not.toHaveBeenCalled();
    expect(count()).toBe(30);
    // Six corners outline a cube seen from its corner; a rectangle has only H and V.
    expect(shapes()).not.toMatch(/[HV]/);
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(draw).toHaveBeenCalledTimes(30);
    expect(shapes()).toBe("");
    // Further frames of the same view keep the finished contours.
    warnings.draw(camera(12), 300, 300, marks);
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(draw).toHaveBeenCalledTimes(30);
  });
  it("finishes detailed parts one per frame instead of giving up on them", () => {
    // Each contour takes longer than a whole frame may.
    let time = 0;
    vi.spyOn(performance, "now").mockImplementation(() => time);
    const limits: unknown[] = [];
    vi.spyOn(PartOutlines.prototype, "beginFrame").mockImplementation(limit => { limits.push(limit); });
    draw.mockImplementation(() => { time += 40; return limits.at(-1) === Infinity; });
    warnings.draw(camera(), 300, 300, Array.from({ length: 4 }, (_, i) => mark(`part-${i}`, i % 3)));
    vi.advanceTimersByTime(SETTLE_MS);
    for (const left of [3, 2, 1, 0]) {
      vi.advanceTimersToNextFrame();
      expect(count()).toBe(left);
    }
    expect(draw).toHaveBeenCalledTimes(4);
  });
  it("starts over when a part moves or the marks change, but not otherwise", () => {
    warnings.draw(camera(), 300, 300, [mark("a", 0, cube)]);
    warnings.draw(camera(), 300, 300, [mark("a", 0, cube)]);
    expect(draw).toHaveBeenCalledTimes(1);
    warnings.draw(camera(), 300, 300, [mark("a", 1, cube)]);
    expect(draw).toHaveBeenCalledTimes(2);
    warnings.draw(camera(), 300, 300, [mark("a", 1, cube, { color: "#00b8d9" })]);
    expect(draw).toHaveBeenCalledTimes(3);
    warnings.draw(camera(), 300, 300, []);
    expect(shapes()).toBe("");
  });
  it("traces the inspected pair even while the view moves", () => {
    warnings.draw(camera(), 300, 300, [mark("pair", 0, heavy, { priority: true, color: "#00b8d9" }),
      ...Array.from({ length: 9 }, (_, i) => mark(`part-${i}`, i % 3))]);
    expect(draw.mock.calls.map(call => call[5])).toEqual(["#00b8d9"]);
    expect(count()).toBe(9);
  });
  it("stops retrying a contour that can never be traced and keeps its hull", () => {
    draw.mockReturnValue(false);
    warnings.draw(camera(), 300, 300, [mark("a"), mark("b", 2)]);
    vi.advanceTimersByTime(5_000);
    const attempts = draw.mock.calls.length;
    vi.advanceTimersByTime(5_000);
    expect(draw).toHaveBeenCalledTimes(attempts);
    expect(count()).toBe(2);
    expect(shapes()).not.toMatch(/[HV]/);
  });
  it("uses the known extent only for parts without geometry", () => {
    const box = new Box3(new Vector3(-.5, -.5, -.5), new Vector3(.5, .5, .5));
    warnings.draw(camera(), 300, 300, [{ id: "missing", color: "#e87918", part: null, box }]);
    expect(shapes()).toMatch(/H.*V/);
    expect(draw).not.toHaveBeenCalled();
  });
  it("cancels pending work and removes its elements", () => {
    warnings.draw(camera(), 300, 300, [mark("a"), mark("b", 2)]);
    warnings.dispose();
    vi.advanceTimersByTime(5_000);
    expect(draw).not.toHaveBeenCalled();
    expect(host.children).toHaveLength(0);
  });
});

describe("hulls", () => {
  it("keeps every corner of a box and finds them only once per mesh", () => {
    const points = extremePoints(cube);
    const corners = new Set(Array.from({ length: points.length / 3 }, (_, i) => points.slice(i * 3, i * 3 + 3).join()));
    expect(corners.size).toBe(8);
    expect(extremePoints(cube)).toBe(points);
  });
  it("orders the outer screen points and drops inner ones", () => {
    const hull = screenHull([[0, 0], [2, 2], [1, 1], [2, 0], [0, 2], [1, 0]]);
    expect(hull.map(p => p.join()).sort()).toEqual(["0,0", "0,2", "2,0", "2,2"]);
  });
});
