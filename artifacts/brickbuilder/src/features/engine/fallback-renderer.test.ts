// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import type { Brick } from "../editor/model";
import { FallbackRenderer } from "./fallback-renderer";

let fills: string[] = [];
let fillStyle = "";
let globalAlpha = 1;
const context = {
  setTransform: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  closePath: vi.fn(),
  clip: vi.fn(),
  stroke: vi.fn(),
  fill: vi.fn(() => fills.push(fillStyle)),
  get fillStyle() { return fillStyle; },
  set fillStyle(value: string) { fillStyle = value; },
  get globalAlpha() { return globalAlpha; },
  set globalAlpha(value: number) { globalAlpha = value; },
} as unknown as CanvasRenderingContext2D;

afterEach(() => {
  vi.restoreAllMocks();
  fills = [];
});

it("draws every selected brick past the software limit while capping unselected faces", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "2d" ? context : null) as HTMLCanvasElement["getContext"]);

  const renderer = new FallbackRenderer();
  renderer.setSize(600, 600);
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  camera.position.set(0, 12, 20);
  camera.lookAt(0, 0, 0);
  const template: Brick = {
    id: "limit-template",
    type: "brick-2x2",
    color: "#B40000",
    x: 0,
    y: 0,
    z: 0,
    rotation: 0,
  };
  const countFaceDraws = (bricks: Brick[], selectedId: string | null, selectedIds?: readonly string[]) => {
    fills = [];
    renderer.render(camera, new Vector3(), bricks, selectedId, undefined, 0, true, undefined, undefined,
      undefined, undefined, undefined, undefined, selectedIds);
    return fills.filter(color => color.startsWith("rgb(")).length;
  };
  const faceDrawsPerBrick = countFaceDraws([template], null);
  const unselectedBricks = Array.from({ length: 350 }, (_, index) => ({
    ...template,
    id: `unselected-${index}`,
  }));
  const selectedBrick = { ...template, id: "selected-beyond-limit", z: 1 };
  const secondSelectedBrick = { ...template, id: "second-selected-beyond-limit", z: 2 };

  expect(faceDrawsPerBrick).toBeGreaterThan(0);
  expect(countFaceDraws(unselectedBricks, null)).toBe(faceDrawsPerBrick * 300);
  expect(countFaceDraws([...unselectedBricks, selectedBrick], selectedBrick.id))
    .toBe(faceDrawsPerBrick * 301);
  expect(countFaceDraws([...unselectedBricks, secondSelectedBrick], secondSelectedBrick.id))
    .toBe(faceDrawsPerBrick * 301);
  expect(countFaceDraws([...unselectedBricks, selectedBrick, secondSelectedBrick], selectedBrick.id,
    [selectedBrick.id, secondSelectedBrick.id]))
    .toBe(faceDrawsPerBrick * 302);
});
