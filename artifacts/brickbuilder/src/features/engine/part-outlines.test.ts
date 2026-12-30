// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box3, Matrix4, PerspectiveCamera, Vector3 } from "three";
import { OUTLINE_TRIANGLE_BUDGET, PartOutlines, type OutlinePart } from "./part-outlines";

const positions = new Float32Array([
  0, 0, 0, 2, 0, 0, 2, 1, 0,
  0, 0, 0, 2, 1, 0, 1, 1, 0,
  0, 0, 0, 1, 1, 0, 1, 2, 0,
  0, 0, 0, 1, 2, 0, 0, 2, 0,
]);
function context() {
  const filters: string[] = [], operations: string[] = [];
  let filter = "none";
  return {
    clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    closePath: vi.fn(), fill: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn(), filters, operations,
    get filter() { return filter; },
    set filter(value: string) { filters.push(value); filter = value; },
    set globalCompositeOperation(value: string) { operations.push(value); },
  };
}
let canvases: { canvas: HTMLCanvasElement; context: ReturnType<typeof context> }[];
beforeEach(() => {
  canvases = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function(this: HTMLCanvasElement) {
    let record = canvases.find(record => record.canvas === this);
    if (!record) { record = { canvas: this, context: context() }; canvases.push(record); }
    return record.context as unknown as CanvasRenderingContext2D;
  } as HTMLCanvasElement["getContext"]);
});
afterEach(() => vi.restoreAllMocks());
const camera = () => {
  const camera = new PerspectiveCamera(60, 1, .1, 100);
  camera.position.set(1, 1, 6); camera.lookAt(1, 1, 0); camera.updateMatrixWorld(true);
  return camera;
};
const part = (matrix = new Matrix4()): OutlinePart => ({
  bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)).applyMatrix4(matrix),
  geometry: [{ positions, matrix }],
});
describe("actual part silhouettes", () => {
  it("traces a concave shape from its triangles, not its enclosing rectangle", () => {
    const target = context(), outlines = new PartOutlines();
    outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#00b8d9");
    const mask = canvases[0];
    expect(mask.context.moveTo).toHaveBeenCalledTimes(4);
    expect(mask.context.lineTo).toHaveBeenCalledTimes(8);
    expect(mask.context.fill).toHaveBeenCalledOnce();
    // The inward corner lies inside the crop, not on its enclosing rectangle.
    const lines = mask.context.lineTo.mock.calls as number[][];
    expect(lines.some(([x, y]) => x > 10 && y > 10 && x < mask.canvas.width - 10 && y < mask.canvas.height - 10)).toBe(true);
    expect(canvases[1].context.filters.some(filter => filter.includes("#00b8d9"))).toBe(true);
    expect(canvases[1].context.operations).toContain("destination-out");
    expect(target.drawImage).toHaveBeenCalledOnce();
    outlines.dispose();
    expect(canvases.every(record => record.canvas.width === 1 && record.canvas.height === 1)).toBe(true);
  });
  it("preserves source buffers and traces indexed, reflected, rotated geometry", () => {
    const target = context(), outlines = new PartOutlines();
    const source = positions.slice();
    const matrix = new Matrix4().makeRotationZ(.4).multiply(new Matrix4().makeScale(-1, 1, 1));
    const entry = part(matrix);
    entry.geometry[0].indices = Uint16Array.from({ length: 12 }, (_, i) => i);
    outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), entry, 200, 200, "#e87918");
    expect(target.drawImage).toHaveBeenCalledOnce();
    expect(positions).toEqual(source);
    expect(canvases[1].context.filters.some(filter => filter.includes("#e87918"))).toBe(true);
    outlines.dispose();
  });
  it("clips a near-plane crossing and never projects non-finite coordinates", () => {
    const target = context(), outlines = new PartOutlines();
    const entry: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 5.99)),
      geometry: [{ matrix: new Matrix4(), positions: new Float32Array([0, 0, 0, 2, 0, 0, 1, 2, 5.99]) }],
    };
    outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), entry, 200, 200, "#c52236");
    expect(target.drawImage).toHaveBeenCalledOnce();
    for (const record of canvases) {
      expect([...record.context.moveTo.mock.calls, ...record.context.lineTo.mock.calls].flat().every(Number.isFinite)).toBe(true);
    }
    outlines.dispose();
  });
  it("skips parts behind the camera without rectangular fallback markers", () => {
    const target = context(), outlines = new PartOutlines();
    outlines.draw(target as unknown as CanvasRenderingContext2D, camera(),
      part(new Matrix4().makeTranslation(0, 0, 30)), 200, 200, "#c52236");
    expect(target.drawImage).not.toHaveBeenCalled();
    outlines.dispose();
  });
  it("reuses two cropped canvases across repeated colors and occurrences", () => {
    const target = context(), outlines = new PartOutlines();
    for (const color of ["#c52236", "#e87918", "#00b8d9"]) {
      outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, color);
    }
    expect(canvases).toHaveLength(2);
    expect(canvases[0].canvas.width).toBeLessThan(200);
    expect(target.drawImage).toHaveBeenCalledTimes(3);
    outlines.dispose();
  });
  it("requests fallback before allocating an oversized part mask or exceeding the triangle budget", () => {
    const target = context(), outlines = new PartOutlines(() => 0);
    outlines.beginFrame();
    const oversized = part();
    oversized.geometry[0].positions = new Float32Array((OUTLINE_TRIANGLE_BUDGET + 1) * 9);
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#fff")).toBe(false);
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 6000, 6000, "#fff")).toBe(false);
    expect(canvases).toHaveLength(0);
    expect(target.drawImage).not.toHaveBeenCalled();
    outlines.dispose();
  });
  it("keeps selected contours above the diagnostic triangle budget", () => {
    const target = context(), outlines = new PartOutlines(() => 0);
    const highPoly = new Float32Array((OUTLINE_TRIANGLE_BUDGET + 1) * 9);
    for (let i = 0; i < highPoly.length; i += 9) highPoly.set([0, 0, 0, 2, 0, 0, 2, 1, 0], i);
    const entry: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: highPoly, matrix: new Matrix4() }],
    };
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), entry, 200, 200, "#e45e32",
      true, 2, true)).toBe(true);
    expect(target.drawImage).toHaveBeenCalledOnce();
    outlines.dispose();
  });
  it("traces one oversized selected silhouette without spending the ordinary selection budget", () => {
    const target = context(), outlines = new PartOutlines(() => 0);
    outlines.beginFrame();
    const highPoly = new Float32Array(40_001 * 9);
    for (let i = 0; i < highPoly.length; i += 9) highPoly.set([0, 0, 0, 2, 0, 0, 2, 1, 0], i);
    const oversized: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: highPoly, matrix: new Matrix4() }],
    };

    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#e45e32",
      true, 2, true)).toBe(true);
    expect(canvases[0].context.moveTo).toHaveBeenCalledTimes(40_001);
    expect(target.drawImage).toHaveBeenCalledOnce();
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#e45e32",
      true, 2, true)).toBe(true);
    expect(outlines.canDraw(true, true)).toBe(true);
    expect(target.drawImage).toHaveBeenCalledTimes(2);
    const ordinaryOverBudget: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: new Float32Array(40_001 * 9), matrix: new Matrix4() }],
    };
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), ordinaryOverBudget, 200, 200, "#e45e32",
      true, 2, true)).toBe(false);
    expect(target.drawImage).toHaveBeenCalledTimes(2);
    outlines.dispose();
  });
  it("allows at most one oversized selected silhouette in each frame", () => {
    const target = context(), outlines = new PartOutlines(() => 0);
    const highPoly = new Float32Array(40_001 * 9);
    for (let i = 0; i < highPoly.length; i += 9) highPoly.set([0, 0, 0, 2, 0, 0, 2, 1, 0], i);
    const oversized: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: highPoly, matrix: new Matrix4() }],
    };
    const tooManyPixels: OutlinePart = {
      ...oversized,
      bounds: new Box3(new Vector3(-100, -100, -1), new Vector3(100, 100, 1)),
    };
    outlines.beginFrame();

    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), tooManyPixels, 2_500, 2_500, "#e45e32",
      true, 2, true)).toBe(false);
    expect(target.drawImage).not.toHaveBeenCalled();
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#e45e32",
      true, 2, true)).toBe(true);
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#00b8d9",
      true, 2, true)).toBe(false);
    expect(target.drawImage).toHaveBeenCalledTimes(1);

    outlines.beginFrame();
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#00b8d9",
      true, 2, true)).toBe(true);
    expect(target.drawImage).toHaveBeenCalledTimes(2);
    outlines.dispose();
  });
  it("stops oversized selected silhouettes at the selection frame deadline", () => {
    let time = 0;
    const target = context(), outlines = new PartOutlines(() => time);
    const highPoly = new Float32Array(40_001 * 9);
    for (let i = 0; i < highPoly.length; i += 9) highPoly.set([0, 0, 0, 2, 0, 0, 2, 1, 0], i);
    const oversized: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: highPoly, matrix: new Matrix4() }],
    };
    outlines.beginFrame();
    time = 33;

    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), oversized, 200, 200, "#e45e32",
      true, 2, true)).toBe(false);
    expect(target.drawImage).not.toHaveBeenCalled();
    outlines.dispose();
  });
  it("requests fallback when the frame deadline is reached and recovers on a fresh frame", () => {
    let time = 0;
    const target = context(), outlines = new PartOutlines(() => time);
    outlines.beginFrame(); time = 17;
    expect(outlines.canDraw(false)).toBe(false);
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#fff", false)).toBe(false);
    expect(outlines.canDraw()).toBe(true);
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#fff")).toBe(true);
    outlines.beginFrame();
    time = 30;
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#fff", false)).toBe(false);
    outlines.dispose();
  });
  it("traces small compact parts (e.g. a 1x1 dome) instead of falling back to a rectangle", () => {
    const target = context(), outlines = new PartOutlines();
    const tiny = new Float32Array([
      0.99, 0.99, 0, 1.01, 0.99, 0, 1.0, 1.01, 0,
    ]);
    const entry: OutlinePart = {
      bounds: new Box3(new Vector3(0.99, 0.99, 0), new Vector3(1.01, 1.01, 0)),
      geometry: [{ positions: tiny, matrix: new Matrix4() }],
    };
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), entry, 200, 200, "#e45e32")).toBe(true);
    expect(canvases[0].canvas.width).toBeLessThan(13);
    expect(target.drawImage).toHaveBeenCalledOnce();
    outlines.dispose();
  });
  it("still traces silhouettes via compositing when the browser ignores canvas filters", () => {
    const target = context(), outlines = new PartOutlines();
    const scratchContext = context();
    Object.defineProperty(scratchContext, "filter", { get: () => "none", set: () => {} });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      scratchContext as unknown as CanvasRenderingContext2D,
    );
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), part(), 200, 200, "#e45e32")).toBe(true);
    expect(scratchContext.operations).toContain("source-in");
    expect(scratchContext.operations).toContain("destination-out");
    expect(scratchContext.fillRect).toHaveBeenCalledOnce();
    expect(target.drawImage).toHaveBeenCalledOnce();
    outlines.dispose();
  });
  it("falls back cleanly when a high-polygon selected part exceeds the priority frame deadline", () => {
    let time = 0;
    const target = context(), outlines = new PartOutlines(() => time);
    outlines.beginFrame();
    const highPoly = new Float32Array(1200 * 9);
    for (let i = 0; i < 1200; i++) {
      highPoly.set([0, 0, 0, 2, 0, 0, 2, 1, 0], i * 9);
    }
    const entry: OutlinePart = {
      bounds: new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 0)),
      geometry: [{ positions: highPoly, matrix: new Matrix4() }],
    };
    time = 25;
    expect(outlines.draw(target as unknown as CanvasRenderingContext2D, camera(), entry, 200, 200, "#e45e32", true)).toBe(false);
    outlines.dispose();
  });
});
