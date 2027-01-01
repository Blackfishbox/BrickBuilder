// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { ConnectionOverlay, MARKER_LIMIT } from "./overlay";
import type { Contact } from "./types";
import { PartOutlines } from "../engine/part-outlines";
import { Matrix4 } from "three";

afterEach(() => vi.restoreAllMocks());
// Contour timing is tested with an injected clock in part-outlines.test.ts.
beforeEach(() => { vi.spyOn(PartOutlines.prototype, "canDraw").mockReturnValue(true); });
it("keeps warnings boxed but never replaces selected geometry with a rectangle when the contour budget is exhausted", () => {
  const context = { clearRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(PartOutlines.prototype, "canDraw").mockReturnValue(false);
  const draw = vi.spyOn(PartOutlines.prototype, "draw");
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 600 } as DOMRect);
  const camera = new PerspectiveCamera(42, 400 / 600, .1, 100);
  camera.position.z = 10; camera.lookAt(0, 0, 0);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  for (let i = 0; i < 2_000; i++) overlay.collisions.set(`part-${i}`, box);
  overlay.floating.set("floating", box);
  overlay.selection = new Set(["selected"]); overlay.visible = false;
  const geometry = vi.fn((id: string, boundsOnly?: boolean) => {
    expect(boundsOnly).toBe(id !== "selected");
    return { bounds: box, geometry: id === "selected"
      ? [{ positions: new Float32Array(9), matrix: new Matrix4() }]
      : [] };
  });
  overlay.draw(camera, 0, () => box, geometry);
  expect(draw).not.toHaveBeenCalled();
  expect(geometry).toHaveBeenCalledTimes(2_002);
  const paths = [...host.querySelectorAll("path")];
  expect(paths).toHaveLength(2);
  expect(paths.reduce((n, path) => n + (path.getAttribute("d")?.match(/M/g)?.length ?? 0), 0)).toBe(2_001);
  overlay.collisions.clear(); overlay.floating.clear(); overlay.selection = new Set();
  overlay.draw(camera, 0, () => box, geometry);
  expect(paths.every(path => path.getAttribute("d") === "")).toBe(true);
  overlay.dispose();
});
it.each(["missing", "throwing"] as const)("keeps rectangle markers when the overlay canvas is %s", failure => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    if (failure === "throwing") throw new Error("Canvas allocation failed");
    return null;
  });
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 600 } as DOMRect);
  const camera = new PerspectiveCamera(42, 400 / 600, .1, 100);
  camera.position.z = 10; camera.lookAt(0, 0, 0);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.collisions.set("part", box); overlay.visible = false;
  overlay.draw(camera, 0, () => box);
  expect(host.querySelector("path")?.getAttribute("d")).toMatch(/^M/);
  overlay.dispose();
});
it("isolates a failed part mask, preserves other silhouettes and retries next frame", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect() {} } as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockImplementationOnce(() => {
    throw new Error("Mask lost");
  }).mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 600 } as DOMRect);
  const camera = new PerspectiveCamera(42, 400 / 600, .1, 100);
  camera.position.z = 10; camera.lookAt(0, 0, 0);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.collisions.set("broken", box); overlay.collisions.set("working", box); overlay.visible = false;
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9), matrix: new Matrix4() }] };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    overlay.draw(camera, 0, () => box, () => part);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(host.querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(draw).toHaveBeenCalledTimes(3);
    expect(host.querySelector("path")?.getAttribute("d")).toBe("");
  } finally { vi.useRealTimers(); }
  overlay.dispose();
});
it("draws independent shape contours for warnings and selection without screen rectangles", () => {
  const context = { clearRect: vi.fn(), strokeRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const overlay = new ConnectionOverlay(document.createElement("div"));
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.floating.set("floating", box); overlay.collisions.set("collision", box);
  overlay.collisions.set("selected", box); overlay.selection = new Set(["selected"]);
  overlay.selectionColor = "#00b8d9"; overlay.visible = false;
  const geometry = { positions: new Float32Array(9), matrix: new Matrix4() };
  overlay.draw(new PerspectiveCamera(), 0, () => box, () => ({ bounds: box, geometry: [geometry] }));
  expect(draw.mock.calls.map(call => call[5])).toEqual(["#00b8d9", "#c52236", "#e87918"]);
  expect(context.strokeRect).not.toHaveBeenCalled();
  overlay.dispose();
});
it("distinguishes checked parts from active-step highlights, including their overlap", () => {
  const context = { clearRect: vi.fn(), strokeRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.selection = new Set(["both", "checked-only", "step-only"]);
  overlay.selectionColors = new Map([["both", "#00b8d9"], ["checked-only", "#00b8d9"]]);
  overlay.selectionAccents = new Map([["both", { color: "#e45e32", strokeWidth: 4 }]]);
  overlay.selectionColor = "#e45e32";
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9), matrix: new Matrix4() }] };

  overlay.draw(new PerspectiveCamera(), 0, () => box, () => part);
  expect(draw.mock.calls.map(call => [call[5], call[7]])).toEqual([
    ["#e45e32", 4], ["#00b8d9", 2], ["#00b8d9", 2], ["#e45e32", 2],
  ]);
  expect(context.strokeRect).not.toHaveBeenCalled();
  overlay.dispose();
});
it("does not replace instruction selection marks with rectangles when the overlay canvas is unavailable", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.selection = new Set(["both"]);
  overlay.selectionColors = new Map([["both", "#00b8d9"]]);
  overlay.selectionAccents = new Map([["both", { color: "#e45e32", strokeWidth: 4 }]]);

  const geometry = vi.fn((_id: string, boundsOnly?: boolean) => {
    expect(boundsOnly).toBe(false);
    return { bounds: box, geometry: [] };
  });
  overlay.draw(new PerspectiveCamera(), 0, () => box, geometry);
  expect(geometry).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll("path")).toHaveLength(0);
  overlay.dispose();
});
it("bounds marker work and does not take pointer gestures in either renderer", () => {
  const context = { clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), strokeRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host), camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  overlay.contacts = Array.from({ length: 500 }, (_, i) => ({
    id: String(i), movingId: "a", targetId: "b", movingConnectorId: "a", targetConnectorId: "b",
    family: "cylinder", position: [0, 0, 0], state: "verified",
    orientation: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], evidence: [],
  } satisfies Contact));
  overlay.previews = Array.from({ length: 500 }, (_, i) => ({ ...overlay.contacts[0], id: `suggestion-${i}` }));
  overlay.draw(camera, 0, () => null);
  expect(context.arc).toHaveBeenCalledTimes(MARKER_LIMIT * 2);
  expect(context.setLineDash).toHaveBeenCalledWith([2, 2]);
  expect(overlay.canvas.dataset.testid).toBe("connection-overlay");
  expect(overlay.canvas.style.pointerEvents).toBe("none");
  overlay.visible = false; overlay.draw(camera, 0, () => null);
  expect(context.arc).toHaveBeenCalledTimes(MARKER_LIMIT * 2);
  overlay.dispose();
  expect(host.children).toHaveLength(0); expect(overlay.contacts).toHaveLength(0);
});

it("fans out overlapping suggestions and keeps them distinct from snapped and verified contacts", () => {
  const context = {
    clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), strokeRect: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 400 } as DOMRect);
  const camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  const contact = (id: string, state: Contact["state"]): Contact => ({
    id, movingId: "moving", targetId: "target", movingConnectorId: `moving-${id}`, targetConnectorId: `target-${id}`,
    family: "cylinder", position: [0, 0, 0], state,
    orientation: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], evidence: [],
  });
  overlay.contacts = [contact("snapped", "candidate"), contact("confirmed", "verified")];
  overlay.previews = [contact("nearby-1", "candidate"), contact("nearby-2", "candidate"), contact("nearby-3", "candidate")];
  overlay.draw(camera, 0, () => null);

  const markers = context.arc.mock.calls.map(([x, y, radius]) => ({ x, y, radius }));
  const suggestions = markers.filter(marker => marker.radius === 7);
  const committed = markers.filter(marker => marker.radius === 5);
  expect(suggestions).toHaveLength(3);
  expect(committed).toHaveLength(2);
  expect(context.setLineDash).toHaveBeenCalledWith([2, 2]);
  expect(context.lineTo.mock.calls.length).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < suggestions.length; i++) {
    for (let j = i + 1; j < suggestions.length; j++) {
      expect(Math.hypot(suggestions[i].x - suggestions[j].x, suggestions[i].y - suggestions[j].y)).toBeGreaterThanOrEqual(16);
    }
    for (const contactMarker of committed) {
      expect(Math.hypot(suggestions[i].x - contactMarker.x, suggestions[i].y - contactMarker.y)).toBeGreaterThanOrEqual(16);
    }
  }
  overlay.dispose();
});

it("traces every connected neighbor once the view rests, below the contact markers", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  const context = { clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), stroke: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 400 } as DOMRect);
  const camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  // Bricks with many studs: together far more than one frame can trace.
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9 * 5_000).map((_, i) => Math.sin(i)), matrix: new Matrix4() }] };
  overlay.contacts = Array.from({ length: 12 }, (_, i) => ({
    id: String(i), movingId: "selected", targetId: `neighbor-${i % 6}`, movingConnectorId: "a", targetConnectorId: "b",
    family: "cylinder", position: [0, 0, 0], state: "verified",
    orientation: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], evidence: [],
  } satisfies Contact));
  const shapes = () => [...host.querySelectorAll("path")].map(path => path.getAttribute("d")).join("");
  overlay.draw(camera, 0, () => box, () => part);
  expect(draw).not.toHaveBeenCalled();
  expect(shapes().match(/M/g)).toHaveLength(6);
  expect(shapes()).not.toMatch(/[HV]/);

  // No further frame is requested while nothing moves.
  vi.advanceTimersByTime(1_000);
  expect(draw.mock.calls.map(call => call[5])).toEqual(Array(6).fill("#087b61"));
  expect(shapes()).toBe("");
  const order = [...host.children].map(element => (element as HTMLElement).dataset.testid);
  expect(order.indexOf("neighbor-outlines")).toBeLessThan(order.indexOf("connection-overlay"));

  overlay.visible = false;
  overlay.draw(camera, 0, () => box, () => part);
  vi.advanceTimersByTime(1_000);
  expect(draw).toHaveBeenCalledTimes(6);
  overlay.dispose();
  expect(host.children).toHaveLength(0);
  vi.useRealTimers();
});

it("marks floating parts even with connection markers disabled and clears them after support returns", () => {
  const context = { clearRect: vi.fn(), strokeRect: vi.fn(), fillRect: vi.fn(), fillText: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 400, height: 600 } as DOMRect);
  const camera = new PerspectiveCamera(42, 400 / 600, 0.1, 100);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  overlay.visible = false;
  overlay.floating.set("air", new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)));
  const part = { bounds: overlay.floating.get("air")!, geometry: [{ positions: new Float32Array(9), matrix: new Matrix4() }] };
  overlay.draw(camera, 0, () => null, () => part);
  expect(draw).toHaveBeenCalledTimes(1);
  expect(draw.mock.calls[0][5]).toBe("#c52236");
  expect(context.strokeRect).not.toHaveBeenCalled();
  overlay.floating.clear();
  context.clearRect.mockClear();
  overlay.draw(camera, 0, () => null, () => part);
  expect(context.clearRect).toHaveBeenCalledTimes(2); // Markers and warning contours.
  expect(draw).toHaveBeenCalledTimes(1);
  overlay.dispose();
});

it("gives selected parts and warnings separate silhouette budgets", () => {
  const context = { clearRect: vi.fn(), strokeRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const begin = vi.spyOn(PartOutlines.prototype, "beginFrame");
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.collisions.set("warning-part", box);
  overlay.selection = new Set(["selected-part"]);
  overlay.selectionColor = "#00b8d9"; overlay.visible = false;
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9), matrix: new Matrix4() }] };
  overlay.draw(new PerspectiveCamera(), 0, () => box, () => part);
  expect(draw.mock.calls.map(call => call[5])).toEqual(["#00b8d9", "#e87918"]);
  expect(new Set(begin.mock.contexts).size).toBe(2);
  expect(draw.mock.contexts[0]).not.toBe(draw.mock.contexts[1]);
  overlay.dispose();
});

it("outlines every selected part: by its hull while moving, exactly once the view rests", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect: vi.fn() } as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9 * 5_000).map((_, i) => Math.sin(i)), matrix: new Matrix4() }] };
  overlay.selection = new Set(["first", "second", "third", "without-geometry"]);
  overlay.selectionColors = new Map([["second", "#00b8d9"]]);
  overlay.selectionAccents = new Map([["second", { color: "#e45e32", strokeWidth: 4 }]]);
  const shapes = () => [...host.querySelectorAll("path")].map(path => path.getAttribute("d")).join("");
  const frame = () => overlay.draw(camera, 0, () => box, id => id === "without-geometry" ? { bounds: box, geometry: [] } : part);

  for (let moved = 1; moved <= 3; moved++) {
    camera.position.x = moved / 10;
    frame();
    expect(draw).toHaveBeenCalledTimes(moved); // Only the first part, in every frame.
    expect(shapes().match(/M/g)).toHaveLength(3); // The second with its accent, and the third.
    expect(shapes()).not.toMatch(/[HV]/);
  }
  draw.mockClear();
  vi.advanceTimersByTime(1_000);
  expect(draw.mock.calls.map(call => [call[5], call[7]])).toEqual([["#e45e32", 4], ["#00b8d9", 2], ["#e45e32", 2]]);
  expect(shapes()).toBe("");
  frame(); // Another frame without any movement keeps the contours.
  expect(draw).toHaveBeenCalledTimes(3);
  overlay.dispose();
  vi.useRealTimers();
});

it("highlights a focused collision pair first and in a distinct color from other collision warnings", () => {
  const context = { clearRect: vi.fn(), strokeRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const draw = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const host = document.createElement("div"), overlay = new ConnectionOverlay(host);
  vi.spyOn(overlay.canvas, "getBoundingClientRect").mockReturnValue({ width: 300, height: 300 } as DOMRect);
  const box = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
  overlay.collisions.set("other-warning", box);
  overlay.collisions.set("pair-a", box);
  overlay.collisions.set("pair-b", box);
  overlay.focusedCollisions = new Set(["pair-a", "pair-b", "stale-id"]);
  overlay.visible = false;
  const part = { bounds: box, geometry: [{ positions: new Float32Array(9), matrix: new Matrix4() }] };
  overlay.draw(new PerspectiveCamera(), 0, () => box, () => part);
  expect(draw.mock.calls.map(call => call[5])).toEqual(["#00b8d9", "#00b8d9", "#e87918"]);
  overlay.dispose();
});
