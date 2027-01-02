// @vitest-environment jsdom
import { readProjectView, saveProjectView } from "../editor/project-view";
import { setInstructionCameraMirrorX } from "./instruction-camera";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box3, Color, DoubleSide, Euler, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, PerspectiveCamera, Plane, Raycaster, Scene, ShaderMaterial, SRGBColorSpace, Vector2, Vector3, WebGLRenderer } from "three";
import { engineFixture } from "./engine-fixtures";
import type { SoftwareScene } from "./software-scene";
import * as softwareRendering from "./software-scene";
import * as cameraGestures from "./camera-gesture";
import { CAMERA_GESTURE_GUIDE, GESTURE_GUIDE_SECTIONS, SELECT_LONG_PRESS_DELAY_MS } from "./gesture-guide";
import { NORMAL_EDGE_CONTRAST, NORMAL_EDGE_WIDTH_PX } from "./wide-lines";
import BuilderCanvas, { FallbackRenderer, fitBoundsToView } from "./BuilderCanvas";
import { constructionArea, createStudGridGeometry, brickConstructionBounds, MAX_STUD_GRID_LINES } from "./construction-floor";
import { instanceIndex } from "./instance-index";
import { compilePart, worldMatrix } from "./ldraw-geometry";
import * as importedScenes from "./imported-scene";
import { DEFAULT_INSTRUCTION_PHI, DEFAULT_INSTRUCTION_THETA } from "./instruction-camera";
import { cameraAxisEndpoints, EDITOR_DEFAULT_THETA } from "./camera-views";
import { LANGUAGE_STORAGE_KEY } from "@/i18n/I18nProvider";
import * as snapping from "../connections/engine";
import type { Contact } from "../connections/types";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "fflate";
import { parseLDraw } from "../formats/ldraw/parser";
import type { ImportedModel } from "../formats/types";
import { createEmptyDocument, type Brick, type ToolMode } from "../editor/model";
import type { InstructionCamera } from "../instructions/types";
import { moveImported, tiltImported, setImportedRotation, placePreparedPart } from "../editor/ldraw-editing";
import { brickTransformMatrix } from "../editor/brick-transform";
import type { PreparedPart } from "../editor/ldraw-editing";
import { localPartBounds, stackingBounds } from "./stacking";
import { contactStack } from "./collision-contact-fixtures";
import { commit, createHistory, redo, undo } from "../editor/history";
import type { Affine } from "../formats/types";
import { createDefaultFlexSpec } from "../flex/presets";
import { connectionFixture, partLine } from "../connections/fixtures";
import { affine, describeConnections, matrix4, transformConnector } from "../connections/description";
import { axes, intervals, potentialPair, profileOverlap } from "../connections/profiles";
import { ConnectionOverlay } from "../connections/overlay";
import { applySelectionOperation, type SelectionOperation } from "./selection-state";
import { PartOutlines } from "./part-outlines";
import {
  MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT,
  MODEL_SOUND_AUTOPLAY_CLEARED_EVENT,
  cancelPendingModelSound,
  playSoundEffect,
} from "@/platform/sound-effects";

const observed = vi.hoisted(() => ({
  scene: undefined as SoftwareScene | undefined,
  scene3d: undefined as Scene | undefined,
  camera: undefined as PerspectiveCamera | undefined,
  cameraPose: undefined as { target: number[]; distance: number } | undefined,
  webglEnabled: false,
  preparations: 0,
  prepareGeometry: undefined as (() => Promise<void>) | undefined,
  prepareGeometryStarted: false,
}));
vi.mock("three", async importOriginal => {
  const actual = await importOriginal<typeof import("three")>();
  class TestWebGLRenderer {
    readonly domElement: HTMLCanvasElement;
    shadowMap = { enabled: false, type: undefined as unknown };
    outputColorSpace: unknown;
    constructor(options: { canvas: HTMLCanvasElement }) { this.domElement = options.canvas; }
    setPixelRatio() {}
    setSize() {}
    render(scene: Scene, camera: PerspectiveCamera) { observed.scene3d = scene; observed.camera = camera; }
    dispose() {}
    forceContextLoss() {}
  }
  return { ...actual, WebGLRenderer: TestWebGLRenderer };
});
vi.mock("./software-scene", async importOriginal => {
  const actual = await importOriginal<typeof import("./software-scene")>();
  return { ...actual, createSoftwareScene: async (...args: Parameters<typeof actual.createSoftwareScene>) => {
    observed.preparations++;
    observed.scene = await actual.createSoftwareScene(...args);
    return observed.scene;
  } };
});
vi.mock("./prepare-geometry", async importOriginal => {
  const actual = await importOriginal<typeof import("./prepare-geometry")>();
  return {
    ...actual,
    prepareGeometry: async (...args: Parameters<typeof actual.prepareGeometry>) => {
      if (observed.prepareGeometry) {
        observed.prepareGeometryStarted = true;
        await observed.prepareGeometry();
      }
      return actual.prepareGeometry(...args);
    },
  };
});
vi.mock("@/platform/sound-effects", () => ({
  playSoundEffect: vi.fn(),
  preloadSoundEffect: vi.fn(),
  cancelPendingModelSound: vi.fn(),
  MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT: "brickbuilder:model-sound-autoplay-blocked",
  MODEL_SOUND_AUTOPLAY_CLEARED_EVENT: "brickbuilder:model-sound-autoplay-cleared",
}));
let root: Root, element: HTMLDivElement, host: HTMLElement;
let localeToRestore: string | null | undefined;
let frames: Map<number, FrameRequestCallback>, nextFrame: number;
let resizeCallbacks: ResizeObserverCallback[], resizeObservedElements: Element[][], canvasWidth: number, canvasHeight: number, canvasLeft: number, canvasTop: number;
let observedLineWidths: number[];
let observedStrokes: { width: number; color: string }[], contextLineWidth: number, contextStrokeStyle: string;
let observedPaints: { fillStyle: string; globalAlpha: number }[], contextFillStyle: string, contextGlobalAlpha: number;
const context = new Proxy({}, {
  get: (_target, key) => key === "fill"
    ? vi.fn(() => observedPaints.push({ fillStyle: contextFillStyle, globalAlpha: contextGlobalAlpha }))
    : key === "stroke"
      ? vi.fn(() => observedStrokes.push({ width: contextLineWidth, color: contextStrokeStyle }))
    : vi.fn(),
  set: (_target, key, value) => {
    if (key === "lineWidth") { observedLineWidths.push(value as number); contextLineWidth = value as number; }
    if (key === "strokeStyle") contextStrokeStyle = value as string;
    if (key === "fillStyle") contextFillStyle = value as string;
    if (key === "globalAlpha") contextGlobalAlpha = value as number;
    return true;
  },
});
const contact: Contact = {
  id: "moving:socket|target:stud", movingId: "moving", movingConnectorId: "socket", targetId: "target", targetConnectorId: "stud",
  family: "cylinder", position: [0, 0, 0], orientation: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], state: "candidate",
  evidence: [{ path: "p/stud.dat", line: 8, sha256: "a".repeat(64) }],
};
function flushFrame(): void {
  const callbacks = [...frames.values()]; frames.clear();
  act(() => { callbacks.forEach(callback => callback(performance.now())); });
}
type PointerModifiers = Pick<MouseEventInit, "altKey" | "ctrlKey" | "metaKey" | "shiftKey"> & { pointerType?: string };
function pointer(type: string, x: number, y: number, id = 1, modifiers: PointerModifiers = {}): void {
  pointerOn(host, type, x, y, id, modifiers);
}
function pointerOn(
  target: HTMLElement,
  type: string,
  x: number,
  y: number,
  id = 1,
  modifiers: PointerModifiers = {},
): void {
  act(() => {
    const event = new MouseEvent(type, {
      clientX: x, clientY: y, bubbles: true, cancelable: true, ...modifiers,
    });
    Object.defineProperty(event, "pointerId", { value: id });
    if (modifiers.pointerType) Object.defineProperty(event, "pointerType", { value: modifiers.pointerType });
    target.dispatchEvent(event);
  });
}
function wheel(deltaY: number, x = 420, y = 300): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true });
  act(() => { host.dispatchEvent(event); });
  return event;
}
function pickPoint(): { x: number; y: number } {
  // Reproduce the initial fit used by the canvas, then project the source triangle center.
  const bounds = observed.scene!.bounds.clone();
  const offset = Math.max(0, -bounds.min.y); bounds.min.y += offset; bounds.max.y += offset;
  const target = bounds.getCenter(new Vector3()), radius = bounds.getSize(new Vector3()).length() / 2;
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000), phi = 0.93, theta = EDITOR_DEFAULT_THETA;
  const distance = Math.max(8, radius / Math.sin(camera.fov * Math.PI / 360) * 1.08);
  camera.position.set(target.x + distance * Math.sin(phi) * Math.sin(theta), target.y + distance * Math.cos(phi), target.z + distance * Math.sin(phi) * Math.cos(theta));
  camera.lookAt(target); camera.updateMatrixWorld(true);
  setInstructionCameraMirrorX(camera, true);
  const point = new Vector3(0.25, -0.25 + offset, 0).project(camera);
  return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
}
/** Drag fixtures authored for the reference orbit mount with a viewStepId and pass its theta. */
function catalogProjection(orbit = EDITOR_DEFAULT_THETA) {
  const bounds = observed.scene!.bounds.clone(), offset = Math.max(0, -bounds.min.y);
  bounds.translate(new Vector3(0, offset, 0));
  const target = bounds.getCenter(new Vector3()), radius = bounds.getSize(new Vector3()).length() / 2;
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000), phi = 0.93, theta = orbit;
  const distance = Math.max(8, radius / Math.sin(camera.fov * Math.PI / 360) * 1.08);
  camera.position.set(target.x + distance * Math.sin(phi) * Math.sin(theta), target.y + distance * Math.cos(phi), target.z + distance * Math.sin(phi) * Math.cos(theta));
  camera.lookAt(target); camera.updateMatrixWorld(true);
  setInstructionCameraMirrorX(camera, true);
  return (x: number, y: number, z: number) => {
    const p = new Vector3(x, y + offset, z).project(camera);
    return { x: (p.x + 1) * 300, y: (1 - p.y) * 300 };
  };
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(playSoundEffect).mockClear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  frames = new Map(); nextFrame = 0; observed.scene = undefined; observed.scene3d = undefined;
  observed.camera = undefined; observed.cameraPose = undefined; observed.webglEnabled = false; observed.preparations = 0;
  observed.prepareGeometry = undefined; observed.prepareGeometryStarted = false;
  resizeCallbacks = []; resizeObservedElements = []; canvasWidth = 600; canvasHeight = 600; canvasLeft = 0; canvasTop = 0;
  observedLineWidths = [];
  observedStrokes = []; contextLineWidth = 1; contextStrokeStyle = "";
  observedPaints = []; contextFillStyle = ""; contextGlobalAlpha = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class {
    private readonly observedElements: Element[];
    constructor(callback: ResizeObserverCallback) {
      resizeCallbacks.push(callback);
      this.observedElements = [];
      resizeObservedElements.push(this.observedElements);
    }
    observe(target: Element) { this.observedElements.push(target); }
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "2d" ? context : observed.webglEnabled && kind === "webgl2" ? {} : null) as HTMLCanvasElement["getContext"]);
  const sceneAdd = Scene.prototype.add;
  vi.spyOn(Scene.prototype, "add").mockImplementation(function (...objects) {
    observed.scene3d = this;
    return sceneAdd.apply(this, objects);
  });
  const cameraLookAt = PerspectiveCamera.prototype.lookAt;
  vi.spyOn(PerspectiveCamera.prototype, "lookAt").mockImplementation(function (target: Vector3 | number, y?: number, z?: number) {
    observed.camera = this;
    if (target instanceof Vector3) observed.cameraPose = {
      target: target.toArray(), distance: this.position.distanceTo(target),
    };
    return cameraLookAt.call(this, target as Vector3, y, z);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    x: canvasLeft, y: canvasTop, left: canvasLeft, top: canvasTop,
    right: canvasLeft + canvasWidth, bottom: canvasTop + canvasHeight,
    width: canvasWidth, height: canvasHeight, toJSON() {},
  }));
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  element = document.createElement("div"); document.body.appendChild(element); root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
  if (localeToRestore !== undefined) {
    if (localeToRestore === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else localStorage.setItem(LANGUAGE_STORAGE_KEY, localeToRestore);
    localeToRestore = undefined;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("shows the restart notice instead of a visible software view when WebGL is unavailable", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
  const props = {
    projectId: "software-density-change",
    bricks: [],
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  flushFrame();

  const canvas = element.querySelector<HTMLCanvasElement>("[data-renderer='canvas-fallback']")!;
  const notice = element.querySelector<HTMLElement>("[data-testid='webgl-restart-notice']")!;
  expect(canvas.width).toBe(600);
  expect(canvas.height).toBe(600);
  expect(canvas.style.visibility).toBe("hidden");
  expect(notice.textContent).toContain("3D-Ansicht ausgefallen");
  expect(notice.textContent).toContain("Grafikspeicher kann überlastet sein");
  expect(notice.textContent?.toLowerCase()).toContain("manuell neu");
  expect(notice.style.pointerEvents).not.toBe("none");
  const previousRenderCount = fallbackRender.mock.calls.length;

  vi.stubGlobal("devicePixelRatio", 2);
  const hostResizeIndex = resizeObservedElements.findIndex(targets => targets.includes(host));
  expect(hostResizeIndex).toBeGreaterThanOrEqual(0);
  act(() => resizeCallbacks[hostResizeIndex]([], {} as ResizeObserver));
  flushFrame();

  expect(canvas.width).toBe(750);
  expect(canvas.height).toBe(750);
  expect(canvas.style.width).toBe("600px");
  expect(canvas.style.height).toBe("600px");
  expect(canvas.isConnected).toBe(true);
  expect(canvas.style.visibility).toBe("hidden");
  expect(fallbackRender.mock.calls.length).toBeGreaterThan(previousRenderCount);
});

it("does not show the blocked startup sound prompt in the PWA", () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  const props = {
    projectId: "sound-prompt", bricks: [], selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  act(() => window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT)));

  expect(element.querySelector('[data-testid="model-sound-prompt"]')).toBeNull();

  act(() => window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT)));
});

it("keeps the blocked startup sound prompt in the Android app", () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  const props = {
    projectId: "sound-prompt-android", bricks: [], selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  act(() => window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT)));

  expect(element.querySelector('[data-testid="model-sound-prompt"]')?.textContent).toMatch(/Enable sound|Ton aktivieren/);

  act(() => window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT)));
  expect(element.querySelector('[data-testid="model-sound-prompt"]')).toBeNull();
});
it.each(["thin", "thin-white"] as const)("keeps tilted placed bricks visible through graphics recovery (%s edges)", async (edgeMode) => {
  localeToRestore = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  observed.webglEnabled = true;
  const model = engineFixture(1, 3);
  const initialBricks: Brick[] = [
    { id: "placed-before-context-loss-a", type: "brick-2x2", color: "#00ff00",
      x: 0, y: 0, z: 0, rotation: 0, tiltX: 0, tiltZ: 0 },
    { id: "placed-before-context-loss-b", type: "brick-2x2", color: "#00ff00",
      x: 2, y: 0, z: 0, rotation: 0, tiltX: 0, tiltZ: 0 },
  ];
  const committedBricks: Brick[] = [
    { ...initialBricks[0], x: 1, y: 1, z: -1, tiltX: 24, tiltZ: -17 },
    { ...initialBricks[1], x: -3, y: 2, z: 4, rotation: 90, tiltX: -31, tiltZ: 42 },
  ];
  const props = { projectId: "graphics-recovery", bricks: initialBricks, imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
  const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
  const gpuCanvas = () => element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
  const edges = () => observed.scene3d?.getObjectByName("ldraw:instanced-edges");
  const expectNativeBrickTransforms = (expectedBricks: Brick[]) => {
    const group = observed.scene3d?.getObjectByName("brick-group-brick-2x2") as InstancedMesh | undefined;
    expect(group).toBeDefined();
    expect(group!.count).toBe(expectedBricks.length);
    expect(group!.userData.brickIds).toEqual(expectedBricks.map(brick => brick.id));
    expectedBricks.forEach((brick, index) => {
      const actual = new Matrix4();
      group!.getMatrixAt(index, actual);
      const expected = brickTransformMatrix(brick);
      actual.elements.forEach((value, element) => expect(value).toBeCloseTo(expected.elements[element], 5));
    });
  };
  const waitForModel = async () => {
    await act(async () => {
      await vi.waitFor(
        () => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true),
        { timeout: 5_000 },
      );
    });
    flushFrame();
  };
  act(() => root.render(<BuilderCanvas {...props} edgeMode="off" />));
  await waitForModel();
  act(() => root.render(<BuilderCanvas {...props} bricks={committedBricks} edgeMode="off" />));
  flushFrame();
  expectNativeBrickTransforms(committedBricks);
  act(() => root.render(<BuilderCanvas {...props} bricks={committedBricks} edgeMode={edgeMode} />));
  flushFrame();
  expect((edges() as Mesh<never, ShaderMaterial>).material.uniforms.edgeContrast.value)
    .toBe(NORMAL_EDGE_CONTRAST);
  expect((edges() as Mesh<never, ShaderMaterial>).material.uniforms.whiteEdges.value)
    .toBe(edgeMode === "thin-white");
  const initialCamera = observed.cameraPose;
  const first = gpuCanvas();
  act(() => { first.dispatchEvent(new Event("webglcontextlost", { cancelable: true })); });
  await waitForModel();
  const second = gpuCanvas();
  expect(second).not.toBe(first);
  expect(first.isConnected).toBe(false);
  expect(observed.preparations).toBe(0);
  expectNativeBrickTransforms(committedBricks);
  expect(observed.cameraPose).toEqual(initialCamera);
  expect(second.dataset.webglProfile).toBe("legacy");
  expect(edges()?.userData.legacyEdges).toBe(true);
  expect((edges() as Mesh<never, ShaderMaterial>).material.uniforms.lineWidth.value)
    .toBe(NORMAL_EDGE_WIDTH_PX);
  expect((edges() as Mesh<never, ShaderMaterial>).material.uniforms.edgeColor.value.getHexString())
    .toBe(edgeMode === "thin-white" ? "ffffff" : "000000");
  expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls.filter(([kind]) => kind === "webgl2").at(-1))
    .toEqual(["webgl2", expect.objectContaining({ antialias: false })]);

  act(() => { second.dispatchEvent(new Event("webglcontextlost", { cancelable: true })); });
  await waitForModel();
  const third = gpuCanvas();
  expect(third).not.toBe(second);
  expect(third.dataset.webglProfile).toBe("legacy-faces");
  expect(edges()).toBeUndefined();
  expect(observed.preparations).toBe(0);
  expectNativeBrickTransforms(committedBricks);

  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  act(() => root.render(<BuilderCanvas {...props} bricks={committedBricks} edgeMode={edgeMode} />));
  act(() => { third.dispatchEvent(new Event("webglcontextlost", { cancelable: true })); });
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene).toBeDefined());
  });
  flushFrame();
  const fallbackCanvas = element.querySelector<HTMLCanvasElement>("[data-renderer='canvas-fallback']");
  expect(fallbackCanvas).not.toBeNull();
  expect(fallbackCanvas!.isConnected).toBe(true);
  expect(fallbackCanvas!.getAttribute("role")).toBe("application");
  expect(fallbackCanvas!.getAttribute("aria-label")).toBe("Vereinfachte 3D-Ansicht");
  expect(fallbackCanvas!.width).toBeGreaterThan(0);
  expect(fallbackCanvas!.height).toBeGreaterThan(0);
  expect(fallbackCanvas!.style.width).toBe("600px");
  expect(fallbackCanvas!.style.height).toBe("600px");
  expect(fallbackCanvas!.style.visibility).toBe("hidden");
  expect(element.querySelector("[data-testid='webgl-restart-notice']")?.textContent)
    .toMatch(/manuell neu/i);
  expect(fallbackRender).toHaveBeenCalled();
  const fallbackArgs = fallbackRender.mock.lastCall!;
  expect(fallbackArgs[2]).toEqual(expect.arrayContaining(committedBricks));
  expect(fallbackArgs[2]).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: committedBricks[0].id, x: 1, y: 1, z: -1, tiltX: 24, tiltZ: -17 }),
    expect.objectContaining({ id: committedBricks[1].id, x: -3, y: 2, z: 4, rotation: 90, tiltX: -31, tiltZ: 42 }),
  ]));
  const fallbackRenderer = fallbackRender.mock.contexts.at(-1)!;
  const withoutBricks = [...fallbackArgs] as Parameters<FallbackRenderer["render"]>;
  withoutBricks[2] = [];
  observedPaints = [];
  fallbackRenderer.render(...withoutBricks);
  const paintsWithoutBrick = observedPaints.length;
  observedPaints = [];
  fallbackRenderer.render(...fallbackArgs);
  const faceDrawsWithBrick = observedPaints.length - paintsWithoutBrick;
  expect(faceDrawsWithBrick).toBeGreaterThan(0);

  const rendersBeforeResize = fallbackRender.mock.calls.length;
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  canvasWidth = 840;
  canvasHeight = 460;
  const hostResizeIndex = resizeObservedElements.findIndex(targets => targets.includes(host));
  expect(hostResizeIndex).toBeGreaterThanOrEqual(0);
  act(() => resizeCallbacks[hostResizeIndex]([], {} as ResizeObserver));
  flushFrame();
  expect(fallbackRender.mock.lastCall?.[2]).toEqual(expect.arrayContaining(committedBricks));
  expect(fallbackCanvas!.width).toBe(840);
  expect(fallbackCanvas!.height).toBe(460);
  expect(fallbackCanvas!.style.width).toBe("840px");
  expect(fallbackCanvas!.style.height).toBe("460px");
  expect(fallbackRender.mock.calls.length).toBeGreaterThan(rendersBeforeResize);
  expect([...element.querySelectorAll("button")].some(button => /Darstellung neu aufbauen|Rebuild display/.test(button.textContent ?? "")))
    .toBe(false);
  expect(element.querySelector("[data-renderer='webgl']")).toBeNull();
  expect(observed.cameraPose).toEqual(initialCamera);
});

it("shows the manual-restart notice when WebGL is unavailable at startup", async () => {
  localeToRestore = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const model = engineFixture(1, 3);
  const initialBrick: Brick = {
    id: "software-edited-native-brick", type: "brick-2x2", color: "#00ff00",
    x: 1, y: 1, z: -1, rotation: 0, tiltX: 24, tiltZ: -17,
  };
  const props = {
    projectId: "software-edit-webgl-retry", bricks: [initialBrick], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
  const waitForSoftwareScene = async () => {
    await act(async () => {
      await vi.waitFor(() => {
        expect(observed.scene).toBeDefined();
        expect(element.querySelector("[data-testid='webgl-restart-notice']")).not.toBeNull();
      }, { timeout: 5_000 });
    });
    flushFrame();
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await waitForSoftwareScene();
  expect(element.querySelector("[data-renderer='webgl']")).toBeNull();
  expect(element.querySelector<HTMLCanvasElement>("[data-renderer='canvas-fallback']")?.style.visibility)
    .toBe("hidden");
  expect(element.querySelector("[data-testid='webgl-restart-notice']")?.textContent)
    .toMatch(/manuell neu|restart the app/i);
  expect(fallbackRender.mock.lastCall?.[2]).toContainEqual(initialBrick);
  expect([...element.querySelectorAll("button")].some(button => /Rebuild display|Darstellung neu aufbauen/.test(button.textContent ?? "")))
    .toBe(false);
});

it("cancels an active part drag and releases capture before renderer recovery", async () => {
  observed.webglEnabled = true;
  const brick: Brick = {
    id: "drag-during-recovery", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
  };
  const onMove = vi.fn();
  const props = {
    projectId: "drag-during-recovery",
    bricks: [brick],
    selectedId: brick.id,
    selectedType: "brick-2x2" as const,
    selectedColor: "#B40000",
    toolMode: "select" as const,
    onMove,
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector("[data-testid='canvas-3d']")!;
  flushFrame();
  observed.camera!.updateMatrixWorld(true);
  const project = (x: number, y: number, z: number) => {
    const point = new Vector3(x, y, z).project(observed.camera!);
    return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
  };
  const start = project(0, 1.11, 0);
  const end = project(-50, 0, 0);
  const canvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
  const releaseCapture = vi.mocked(host.releasePointerCapture);
  vi.spyOn(host, "hasPointerCapture").mockReturnValue(true);

  pointer("pointerdown", start.x, start.y, 41);
  pointer("pointermove", end.x, end.y, 41);
  flushFrame();
  expect(host.setPointerCapture).toHaveBeenCalledWith(41);
  expect(onMove).not.toHaveBeenCalled();

  act(() => canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => {
    await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
      "[data-renderer='webgl']",
    )?.dataset.webglProfile).toBe("legacy"));
  });
  flushFrame();

  expect(releaseCapture).toHaveBeenCalledWith(41);
  pointer("pointerup", end.x, end.y, 41);
  expect(onMove).not.toHaveBeenCalled();

  const replacementCanvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
  pointer("pointerdown", start.x, start.y, 42);
  pointer("pointermove", end.x, end.y, 42);
  pointer("pointerup", end.x, end.y, 42);
  expect(onMove).toHaveBeenCalledOnce();
  expect(onMove.mock.calls[0][0]).toBe(brick.id);
  expect(replacementCanvas.isConnected).toBe(true);
});

it("clears an active two-finger camera gesture before renderer recovery", async () => {
  observed.webglEnabled = true;
  const props = {
    projectId: "camera-gesture-during-recovery",
    bricks: [],
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };
  const gesture = vi.spyOn(cameraGestures, "cameraGesture");
  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  flushFrame();
  const releaseCapture = vi.mocked(host.releasePointerCapture);
  vi.spyOn(host, "hasPointerCapture").mockReturnValue(true);

  pointer("pointerdown", 240, 300, 51);
  pointer("pointerdown", 290, 300, 52);
  pointer("pointermove", 340, 300, 52);
  flushFrame();
  expect(gesture).toHaveBeenCalledOnce();
  const cameraDuringGesture = { ...observed.cameraPose! };
  expect(cameraDuringGesture.distance).toBeLessThan(gesture.mock.calls[0][0].camera.distance);

  const failedCanvas = element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']")!;
  act(() => failedCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => {
    await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
      "canvas[data-renderer='webgl']",
    )?.dataset.webglProfile).toBe("legacy"));
  });
  flushFrame();

  expect(releaseCapture).toHaveBeenCalledWith(51);
  expect(releaseCapture).toHaveBeenCalledWith(52);
  expect(observed.cameraPose).toEqual(cameraDuringGesture);

  // Delayed events from the recovered gesture cannot recreate its camera state.
  pointer("pointermove", 500, 500, 51);
  pointer("pointermove", 600, 600, 52);
  pointer("pointerup", 500, 500, 51);
  pointer("pointerup", 600, 600, 52);
  expect(gesture).toHaveBeenCalledOnce();
  expect(observed.cameraPose).toEqual(cameraDuringGesture);

  // Late events from the old pair must not interfere with a new gesture either.
  pointer("pointerdown", 240, 300, 61);
  pointer("pointerdown", 290, 300, 62);
  pointer("pointermove", 510, 510, 51);
  pointer("pointerup", 510, 510, 51);
  expect(gesture).toHaveBeenCalledOnce();

  pointer("pointermove", 340, 300, 62);
  flushFrame();
  expect(gesture).toHaveBeenCalledTimes(2);
  expect(gesture.mock.calls[1][0].camera.distance).toBeCloseTo(cameraDuringGesture.distance);
  expect(gesture.mock.results[1].value.distance).toBeLessThan(cameraDuringGesture.distance);
});

it("cancels two-finger camera gestures when rendering throws and recovers", async () => {
  observed.webglEnabled = true;
  const props = {
    projectId: "camera-gesture-render-exception",
    bricks: [],
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };
  const gesture = vi.spyOn(cameraGestures, "cameraGesture");
  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  flushFrame();
  const releaseCapture = vi.mocked(host.releasePointerCapture);
  vi.spyOn(host, "hasPointerCapture").mockReturnValue(true);

  pointer("pointerdown", 240, 300, 91);
  pointer("pointerdown", 290, 300, 92);
  pointer("pointermove", 340, 300, 92);
  flushFrame();
  expect(gesture).toHaveBeenCalledOnce();

  const failedRender = vi.spyOn(WebGLRenderer.prototype, "render")
    .mockImplementationOnce(() => { throw new Error("simulated render failure"); });
  pointer("pointermove", 390, 300, 92);
  flushFrame();
  expect(failedRender).toHaveBeenCalledOnce();
  const gestureCallsAtFailure = gesture.mock.calls.length;
  const cameraAfterFailure = { ...observed.cameraPose! };

  await act(async () => {
    await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
      "canvas[data-renderer='webgl']",
    )?.dataset.webglProfile).toBe("legacy"));
  });
  flushFrame();
  expect(releaseCapture).toHaveBeenCalledWith(91);
  expect(releaseCapture).toHaveBeenCalledWith(92);

  pointer("pointermove", 500, 500, 91);
  pointer("pointermove", 600, 600, 92);
  pointer("pointerup", 500, 500, 91);
  pointer("pointerup", 600, 600, 92);
  flushFrame();
  expect(gesture).toHaveBeenCalledTimes(gestureCallsAtFailure);
  expect(observed.cameraPose).toEqual(cameraAfterFailure);

  pointer("pointerdown", 240, 300, 93);
  pointer("pointerdown", 290, 300, 94);
  pointer("pointermove", 340, 300, 94);
  flushFrame();
  expect(gesture).toHaveBeenCalledTimes(gestureCallsAtFailure + 1);
  expect(gesture.mock.calls.at(-1)![0].camera.distance).toBeCloseTo(cameraAfterFailure.distance);
  expect(gesture.mock.results.at(-1)!.value.distance).toBeLessThan(cameraAfterFailure.distance);
});

it("requires a manual restart after all WebGL recovery profiles fail", async () => {
  observed.webglEnabled = true;
  const props = {
    projectId: "camera-gesture-software-fallback",
    bricks: [],
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };
  const gesture = vi.spyOn(cameraGestures, "cameraGesture");
  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  flushFrame();

  pointer("pointerdown", 240, 300, 71);
  pointer("pointerdown", 290, 300, 72);
  pointer("pointermove", 340, 300, 72);
  flushFrame();
  expect(gesture).toHaveBeenCalledOnce();
  const cameraBeforeRecovery = { ...observed.cameraPose! };
  expect(cameraBeforeRecovery.distance).toBeLessThan(gesture.mock.calls[0][0].camera.distance);

  for (const profile of ["legacy", "legacy-faces"] as const) {
    const failedCanvas = element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']")!;
    act(() => failedCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
        "canvas[data-renderer='webgl']",
      )?.dataset.webglProfile).toBe(profile));
    });
    flushFrame();
    expect(observed.cameraPose).toEqual(cameraBeforeRecovery);
  }

  const finalFailedCanvas = element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']")!;
  act(() => finalFailedCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => {
    await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
      "canvas[data-renderer='canvas-fallback']",
    )).not.toBeNull());
  });
  flushFrame();
  expect(observed.cameraPose).toEqual(cameraBeforeRecovery);
  const notice = element.querySelector<HTMLElement>("[data-testid='webgl-restart-notice']")!;
  expect(notice.textContent).toMatch(/manuell neu|restart the app/i);
  expect(element.querySelector<HTMLCanvasElement>("canvas[data-renderer='canvas-fallback']")?.style.visibility)
    .toBe("hidden");

  pointerOn(notice, "pointerdown", 240, 300, 81);
  pointerOn(notice, "pointerdown", 290, 300, 82);
  pointerOn(notice, "pointermove", 340, 300, 82);
  flushFrame();
  expect(gesture).toHaveBeenCalledOnce();
  expect(observed.cameraPose).toEqual(cameraBeforeRecovery);
});

it("keeps canvas gesture listeners singular across renderer changes and removes them on unmount", async () => {
  observed.webglEnabled = true;
  const model = engineFixture(1, 3);
  const props = {
    projectId: "renderer-gesture-listeners",
    bricks: [],
    imported: model,
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
  };
  const pointerTypes = [
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel",
    "lostpointercapture",
    "wheel",
  ];
  const addHostListener = vi.spyOn(HTMLElement.prototype, "addEventListener");
  const removeHostListener = vi.spyOn(HTMLElement.prototype, "removeEventListener");
  const addWindowListener = vi.spyOn(window, "addEventListener");
  const removeWindowListener = vi.spyOn(window, "removeEventListener");

  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  const rendererCanvases = [element.querySelector<HTMLCanvasElement>("canvas[data-renderer]")!];
  const countHostCalls = (spy: typeof addHostListener | typeof removeHostListener, type: string) =>
    spy.mock.calls.filter(([eventType], index) =>
      spy.mock.contexts[index] === host && eventType === type).length;
  const countTargetCalls = (spy: typeof addHostListener | typeof removeHostListener, target: EventTarget, type: string) =>
    spy.mock.calls.filter(([eventType], index) =>
      spy.mock.contexts[index] === target && eventType === type).length;
  const countWindowCalls = (spy: typeof addWindowListener | typeof removeWindowListener, type: string) =>
    spy.mock.calls.filter(([eventType], index) =>
      spy.mock.contexts[index] === window && eventType === type).length;
  const canvas = () => element.querySelector<HTMLCanvasElement>("canvas[data-renderer]");

  for (const [profile, pointerId] of [["legacy", 11], ["legacy-faces", 12]] as const) {
    const current = canvas();
    expect(current).not.toBeNull();
    act(() => current!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => expect(canvas()?.dataset.webglProfile).toBe(profile));
    });
    rendererCanvases.push(canvas()!);

    host.setPointerCapture = vi.fn();
    pointerOn(canvas()!, "pointerdown", 20 + pointerId, 24, pointerId);
    expect(host.setPointerCapture).toHaveBeenCalledOnce();
    pointerOn(canvas()!, "pointercancel", 20 + pointerId, 24, pointerId);
  }

  for (const type of pointerTypes) expect(countHostCalls(addHostListener, type)).toBe(1);
  expect(countWindowCalls(addWindowListener, "keydown")).toBe(1);
  expect(countWindowCalls(addWindowListener, "blur")).toBe(1);

  act(() => root.render(null));

  for (const type of pointerTypes) expect(countHostCalls(removeHostListener, type)).toBe(1);
  expect(countWindowCalls(removeWindowListener, "keydown")).toBe(1);
  expect(countWindowCalls(removeWindowListener, "blur")).toBe(1);
  for (const rendererCanvas of rendererCanvases) {
    expect(countTargetCalls(addHostListener, rendererCanvas, "webglcontextlost")).toBe(1);
    expect(countTargetCalls(removeHostListener, rendererCanvas, "webglcontextlost")).toBe(1);
  }
});

it("cancels marquee selections with Escape after repeated renderer recovery", async () => {
  observed.webglEnabled = true;
  const model = engineFixture(1, 3);
  const props = {
    projectId: "renderer-recovery-escape",
    bricks: [],
    imported: model,
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "select" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onSelectParts: vi.fn(),
    onPlace: vi.fn(),
  };
  const addWindowListener = vi.spyOn(window, "addEventListener");
  const removeWindowListener = vi.spyOn(window, "removeEventListener");
  const canvas = () => element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']");
  const marquee = () => element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
  const waitForProfile = async (profile: string) => {
    await act(async () => {
      await vi.waitFor(() => expect(canvas()?.dataset.webglProfile).toBe(profile));
    });
    flushFrame();
  };
  const startMarquee = (pointerId: number) => {
    pointer("pointerdown", 5, 5, pointerId);
    pointer("pointermove", 595, 595, pointerId);
    expect(marquee().style.display).toBe("block");
  };
  const cancelMarqueeWithEscape = (pointerId: number) => {
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => window.dispatchEvent(escape));

    expect(escape.defaultPrevented).toBe(true);
    expect(marquee().style.display).toBe("none");

    const repeatedEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => window.dispatchEvent(repeatedEscape));
    expect(repeatedEscape.defaultPrevented).toBe(false);

    pointer("pointerup", 595, 595, pointerId);
    expect(props.onSelectParts).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  const capturedPointers = new Set<number>();
  const releaseCapture = vi.spyOn(host, "releasePointerCapture").mockImplementation(pointerId => {
    capturedPointers.delete(pointerId);
  });
  vi.spyOn(host, "hasPointerCapture").mockImplementation(pointerId => capturedPointers.has(pointerId));
  vi.spyOn(host, "setPointerCapture").mockImplementation(pointerId => {
    capturedPointers.add(pointerId);
  });
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
  });
  flushFrame();
  act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());

  startMarquee(51);
  expect(capturedPointers.has(51)).toBe(true);
  act(() => canvas()!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  expect(marquee().style.display).toBe("none");
  await waitForProfile("legacy");
  expect(releaseCapture.mock.calls.filter(([pointerId]) => pointerId === 51)).toHaveLength(1);
  expect(capturedPointers.has(51)).toBe(false);

  startMarquee(52);
  expect(capturedPointers.has(52)).toBe(true);
  cancelMarqueeWithEscape(52);
  expect(releaseCapture.mock.calls.filter(([pointerId]) => pointerId === 52)).toHaveLength(1);
  expect(capturedPointers.has(52)).toBe(false);

  startMarquee(53);
  act(() => canvas()!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  expect(marquee().style.display).toBe("none");
  await waitForProfile("legacy-faces");
  startMarquee(54);
  cancelMarqueeWithEscape(54);

  expect(addWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  act(() => root.render(null));
  expect(removeWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
});

it("cancels lasso selections with Escape after repeated renderer recovery", async () => {
  observed.webglEnabled = true;
  const imported = engineFixture(2, 3);
  imported.instances[1].matrix[3] = 240;
  const props = {
    projectId: "renderer-recovery-lasso-escape",
    bricks: [],
    imported,
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "select" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onSelectParts: vi.fn(),
    onPlace: vi.fn(),
  };
  const addWindowListener = vi.spyOn(window, "addEventListener");
  const removeWindowListener = vi.spyOn(window, "removeEventListener");
  const canvas = () => element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']");
  const lasso = () => element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
  const waitForProfile = async (profile: string) => {
    await act(async () => {
      await vi.waitFor(() => expect(canvas()?.dataset.webglProfile).toBe(profile));
    });
    flushFrame();
  };
  const startLasso = (pointerId: number) => {
    pointer("pointerdown", 5, 5, pointerId);
    pointer("pointermove", 595, 5, pointerId);
    pointer("pointermove", 595, 595, pointerId);
    pointer("pointermove", 5, 595, pointerId);
    expect(lasso().style.display).toBe("block");
    expect(lasso().getAttribute("d")?.match(/L/g)?.length).toBeGreaterThan(1);
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  const capturedPointers = new Set<number>();
  const releaseCapture = vi.spyOn(host, "releasePointerCapture").mockImplementation(pointerId => {
    capturedPointers.delete(pointerId);
  });
  vi.spyOn(host, "hasPointerCapture").mockImplementation(pointerId => capturedPointers.has(pointerId));
  vi.spyOn(host, "setPointerCapture").mockImplementation(pointerId => {
    capturedPointers.add(pointerId);
  });
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
  });
  flushFrame();
  const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
  act(() => regionMode.click());
  act(() => regionMode.click());
  expect(regionMode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

  startLasso(61);
  expect(capturedPointers.has(61)).toBe(true);
  act(() => canvas()!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  expect(lasso().style.display).toBe("none");
  await waitForProfile("legacy");
  expect(releaseCapture.mock.calls.filter(([pointerId]) => pointerId === 61)).toHaveLength(1);
  expect(capturedPointers.has(61)).toBe(false);

  startLasso(62);
  expect(capturedPointers.has(62)).toBe(true);
  act(() => canvas()!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  expect(lasso().style.display).toBe("none");
  await waitForProfile("legacy-faces");

  startLasso(63);
  expect(capturedPointers.has(63)).toBe(true);
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(escape));
  expect(escape.defaultPrevented).toBe(true);
  expect(lasso().style.display).toBe("none");
  expect(releaseCapture.mock.calls.filter(([pointerId]) => pointerId === 63)).toHaveLength(1);
  expect(capturedPointers.has(63)).toBe(false);

  const repeatedEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(repeatedEscape));
  expect(repeatedEscape.defaultPrevented).toBe(false);

  // A delayed release from the canceled pointer must not commit the lasso.
  pointer("pointerup", 5, 595, 63);
  expect(props.onSelectParts).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();

  const targetId = imported.instances[0].id;
  const modelRoot = observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group;
  const targetBounds = instanceIndex(modelRoot)!.bounds(targetId)!;
  observed.camera!.updateMatrixWorld(true);
  const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
    index & 1 ? targetBounds.max.x : targetBounds.min.x,
    index & 2 ? targetBounds.max.y : targetBounds.min.y,
    index & 4 ? targetBounds.max.z : targetBounds.min.z,
  ).project(observed.camera!));
  const region = {
    minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 6,
    maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 6,
    minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 6,
    maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 6,
  };
  pointer("pointerdown", region.minX, region.minY, 64);
  const freshPathStart = lasso().getAttribute("d")!.match(/^M ([\d.-]+) ([\d.-]+)(?: |$)/);
  expect(freshPathStart).not.toBeNull();
  expect(Number(freshPathStart![1])).toBeCloseTo(region.minX);
  expect(Number(freshPathStart![2])).toBeCloseTo(region.minY);
  expect(lasso().getAttribute("d")?.match(/L/g)).toBeNull();
  pointer("pointermove", region.maxX, region.minY, 64);
  pointer("pointermove", region.maxX, region.maxY, 64);
  pointer("pointermove", region.minX, region.maxY, 64);
  pointer("pointerup", region.minX, region.minY, 64);
  expect(props.onSelectParts).toHaveBeenCalledOnce();
  expect(props.onSelectParts).toHaveBeenCalledWith([targetId], "replace");
  expect(props.onSelect).not.toHaveBeenCalled();

  expect(addWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  act(() => root.render(null));
  expect(removeWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
});

it("blocks canvas gestures behind the manual-restart notice after WebGL recovery fails", async () => {
  observed.webglEnabled = true;
  const props = {
    projectId: "renderer-recovery-lasso-software-escape",
    bricks: [],
    imported: engineFixture(1, 3),
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "select" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onSelectParts: vi.fn(),
    onPlace: vi.fn(),
  };
  const addWindowListener = vi.spyOn(window, "addEventListener");
  const removeWindowListener = vi.spyOn(window, "removeEventListener");
  const lasso = () => element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;

  act(() => root.render(<BuilderCanvas {...props} />));
  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
  });
  flushFrame();

  const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
  act(() => regionMode.click());
  act(() => regionMode.click());
  expect(regionMode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

  for (const profile of ["legacy", "legacy-faces"] as const) {
    const failedCanvas = element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']")!;
    act(() => failedCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
        "canvas[data-renderer='webgl']",
      )?.dataset.webglProfile).toBe(profile));
    });
    flushFrame();
  }

  const finalFailedCanvas = element.querySelector<HTMLCanvasElement>("canvas[data-renderer='webgl']")!;
  act(() => finalFailedCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => {
    await vi.waitFor(() => expect(element.querySelector<HTMLCanvasElement>(
      "canvas[data-renderer='canvas-fallback']",
    )).not.toBeNull());
  });
  flushFrame();
  expect(element.querySelector("canvas[data-renderer='webgl']")).toBeNull();

  const notice = element.querySelector<HTMLElement>("[data-testid='webgl-restart-notice']")!;
  expect(notice.textContent).toMatch(/manuell neu|restart the app/i);
  pointerOn(notice, "pointerdown", 5, 5, 71);
  pointerOn(notice, "pointermove", 595, 5, 71);
  pointerOn(notice, "pointermove", 595, 595, 71);
  pointerOn(notice, "pointermove", 5, 595, 71);
  expect(lasso().style.display).toBe("none");

  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(escape));
  expect(escape.defaultPrevented).toBe(false);
  expect(lasso().style.display).toBe("none");

  const repeatedEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(repeatedEscape));
  expect(repeatedEscape.defaultPrevented).toBe(false);

  pointerOn(notice, "pointerup", 5, 595, 71);
  expect(props.onSelectParts).not.toHaveBeenCalled();
  expect(props.onSelect).not.toHaveBeenCalled();

  expect(addWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  act(() => root.render(null));
  expect(removeWindowListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
});

it("animates a newly loaded model and restores it before the first canvas gesture", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const model = engineFixture(21, 3);
  const props = {
    projectId: "assembly-animation-test", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBeGreaterThan(0));
  });
  const instance = model.instances[0];
  const record = observed.scene!.records.get(instance.id)!;
  expect(record.currentMatrix[7]).toBeLessThan(instance.matrix[7] - 100_000);
  expect(playSoundEffect).not.toHaveBeenCalled();
  flushFrame();
  expect(record.currentMatrix[7]).toBeLessThan(instance.matrix[7]);
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("modelLoaded");

  host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
  pointer("pointerdown", 300, 300);
  expect(record.currentMatrix[7]).toBe(instance.matrix[7]);
});

it("waits for geometry and a rendered model before starting its sound and animation", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  let releaseGeometry!: () => void;
  observed.prepareGeometry = () => new Promise<void>(resolve => { releaseGeometry = resolve; });
  const model = engineFixture(21, 3);
  const props = {
    projectId: "delayed-geometry-animation", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.prepareGeometryStarted).toBe(true));
  });
  expect(playSoundEffect).not.toHaveBeenCalled();
  expect(observed.scene).toBeUndefined();

  await act(async () => {
    releaseGeometry();
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(21));
  });
  expect(playSoundEffect).not.toHaveBeenCalled();
  const record = observed.scene!.records.get(model.instances[0].id)!;
  expect(record.currentMatrix[7]).toBeLessThan(model.instances[0].matrix[7] - 100_000);

  flushFrame();
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("modelLoaded");
});

it("stops an active drop when animation suppression is enabled and animates later regular loads", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const firstModel = engineFixture(21, 3);
  const props = {
    projectId: "toggle-assembly-animation", bricks: [], imported: firstModel, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(21));
  });
  const firstInstance = firstModel.instances[0];
  const firstRecord = observed.scene!.records.get(firstInstance.id)!;
  expect(firstRecord.currentMatrix[7]).toBeLessThan(firstInstance.matrix[7] - 100_000);

  act(() => root.render(<BuilderCanvas {...props} suppressModelLoadAnimation />));
  for (const instance of firstModel.instances) {
    expect(observed.scene!.records.get(instance.id)!.currentMatrix).toEqual(instance.matrix);
  }
  flushFrame();
  for (const instance of firstModel.instances) {
    expect(observed.scene!.records.get(instance.id)!.currentMatrix).toEqual(instance.matrix);
  }

  const nextModel = engineFixture(22, 3);
  act(() => root.render(<BuilderCanvas {...props} suppressModelLoadAnimation={false} imported={nextModel} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(22));
  });
  const nextInstance = nextModel.instances[0];
  const nextRecord = observed.scene!.records.get(nextInstance.id)!;
  expect(nextRecord.currentMatrix[7]).toBeLessThan(nextInstance.matrix[7] - 100_000);
  flushFrame();
  expect(nextRecord.currentMatrix[7]).toBeLessThan(nextInstance.matrix[7]);
});

it("cancels an active model drop when the canvas unmounts", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const model = engineFixture(21, 3);
  const props = {
    projectId: "unmount-active-assembly-drop", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  const translatePart = vi.spyOn(softwareRendering, "previewSoftwareTranslation");

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(21));
  });
  expect(translatePart).toHaveBeenCalled();
  const firstInstance = model.instances[0];
  expect(observed.scene!.records.get(firstInstance.id)!.currentMatrix[7]).toBeLessThan(firstInstance.matrix[7] - 100_000);

  const [animationFrame, animationCallback] = [...frames.entries()].at(-1)!;
  expect(frames.has(animationFrame)).toBe(true);
  act(() => root.render(null));
  expect(frames.has(animationFrame)).toBe(false);

  const transformsAfterUnmount = translatePart.mock.calls.length;
  animationCallback(performance.now() + 1000);
  expect(translatePart).toHaveBeenCalledTimes(transformsAfterUnmount);
});

it("keeps imported models stationary during instruction-preview loads and refreshes", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const firstModel = engineFixture(21, 3);
  const props = {
    projectId: "stationary-instruction-preview", bricks: [], imported: firstModel, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    muteModelLoadSound: true, suppressModelLoadAnimation: true,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(21));
  });
  for (const instance of firstModel.instances) {
    expect(observed.scene!.records.get(instance.id)!.currentMatrix).toEqual(instance.matrix);
  }

  const refreshedModel = engineFixture(22, 3);
  act(() => root.render(<BuilderCanvas {...props} imported={refreshedModel} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(22));
  });
  for (const instance of refreshedModel.instances) {
    expect(observed.scene!.records.get(instance.id)!.currentMatrix).toEqual(instance.matrix);
  }
});

it("skips loading animation for models with 20 parts and plays the placement sound", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const model = engineFixture(20, 3);
  const props = {
    projectId: "small-model-load", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBe(20));
  });

  for (const instance of model.instances) {
    expect(observed.scene!.records.get(instance.id)!.currentMatrix).toEqual(instance.matrix);
  }
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("brickPlacement");
});

it("plays the loading sound when system reduced-motion skips the animation", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const model = engineFixture(21, 3);
  const props = {
    projectId: "reduced-motion-load-sound", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBeGreaterThan(0));
  });

  expect(observed.scene!.records.get(model.instances[0].id)!.currentMatrix).toEqual(model.instances[0].matrix);
  expect(playSoundEffect).toHaveBeenCalledExactlyOnceWith("modelLoaded");
});

it.each([false, true])("keeps model loading silent in the instruction canvas with reduced motion=%s", async reduceMotion => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" && reduceMotion,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const model = engineFixture(1, 3);
  const props = {
    projectId: "silent-instruction-canvas", bricks: [], imported: model, selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    muteModelLoadSound: true,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };

  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene?.records.size).toBeGreaterThan(0));
  });
  if (!reduceMotion) flushFrame();

  act(() => window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT)));
  expect(playSoundEffect).not.toHaveBeenCalled();
  expect(cancelPendingModelSound).toHaveBeenCalled();
  expect(element.querySelector('[data-testid="model-sound-prompt"]')).toBeNull();
});

it("keeps new local projects silent when the first brick is placed", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const brick = { id: "local-loaded-brick", type: "brick-2x4" as const, color: "#B40000",
    x: 0, y: 0, z: 0, rotation: 0 };
  const props = {
    projectId: "new-local-project", bricks: [], selectedId: null,
    selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
  };
  act(() => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d).toBeDefined());
  });
  act(() => root.render(<BuilderCanvas {...props} bricks={[brick]} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.getObjectByName("brick-group-brick-2x4")).toBeDefined());
  });
  const draw = observed.scene3d!.getObjectByName("brick-group-brick-2x4") as InstancedMesh;
  const source = brickTransformMatrix(brick);
  const transform = new Matrix4();
  draw.getMatrixAt(0, transform);
  expect(playSoundEffect).not.toHaveBeenCalled();
  flushFrame();
  draw.getMatrixAt(0, transform);
  transform.elements.forEach((value, index) => expect(value).toBeCloseTo(source.elements[index], 5));
  expect(playSoundEffect).not.toHaveBeenCalled();
});

it("hides the previous project's model until the next WebGL scene is ready", async () => {
  observed.webglEnabled = true;
  const previousModel = engineFixture(1, 3);
  const nextModel = engineFixture(2, 3);
  const props = { bricks: [], selectedId: null, selectedType: "brick-2x4" as const, selectedColor: "#B40000",
    toolMode: "view" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
  const newProjectBrick = { id: "next-local-brick", type: "brick-2x4" as const, color: "#B40000",
    x: 0, y: 0, z: 0, rotation: 0 };
  const originalBuild = importedScenes.createImportedGroupAsync;
  let finishNextBuild!: (group: Group) => void;
  const waitingForNext = new Promise<Group>(resolve => { finishNextBuild = resolve; });
  vi.spyOn(importedScenes, "createImportedGroupAsync").mockImplementation((model, options) =>
    model === nextModel ? waitingForNext : originalBuild(model, options));

  act(() => root.render(<BuilderCanvas {...props} projectId="previous-project" imported={previousModel} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
  });
  const oldRoot = observed.scene3d!.children.find(child => instanceIndex(child as Group))!;
  expect(oldRoot.visible).toBe(true);

  await act(async () => {
    root.render(<BuilderCanvas {...props} projectId="next-project" bricks={[newProjectBrick]} imported={nextModel} />);
  });
  flushFrame();
  expect(oldRoot.visible).toBe(false);
  expect(observed.scene3d?.getObjectByName("construction-floor")?.visible).toBe(true);
  expect(observed.scene3d!.children.filter(child => instanceIndex(child as Group)).every(child => !child.visible)).toBe(true);
  expect(observed.scene3d?.getObjectByName("brick-group-brick-2x4")?.parent?.visible).toBe(false);

  const completedRoot = await originalBuild(nextModel, { viewport: "standard" });
  await act(async () => {
    finishNextBuild(completedRoot);
    await vi.waitFor(() =>
      expect(observed.scene3d?.children.some(child => instanceIndex(child as Group) && child.visible)).toBe(true));
  });
  expect(observed.scene3d!.children).not.toContain(oldRoot);
  expect(observed.scene3d?.getObjectByName("brick-group-brick-2x4")?.parent?.visible).toBe(true);
});

it("tries the historical WebGL scene when the modern scene exceeds its GPU budget", async () => {
  observed.webglEnabled = true;
  const original = importedScenes.createImportedGroupAsync;
  const build = vi.spyOn(importedScenes, "createImportedGroupAsync").mockImplementation((model, options) =>
    options?.viewport === "standard" ? Promise.reject(new importedScenes.SceneBudgetExceeded()) : original(model, options));
  const model = engineFixture(1, 3);
  act(() => root.render(<BuilderCanvas projectId="gpu-budget-test" imported={model} bricks={[]} selectedId={null}
    selectedType="brick-2x4" selectedColor="#B40000" toolMode="view" onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
  for (const profile of ["standard", "legacy"]) {
    await act(async () => {
      await vi.waitFor(() => expect(build.mock.calls.some(([, options]) => options?.viewport === profile)).toBe(true));
    });
  }
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.getObjectByName("ldraw:instanced-edges")?.userData.legacyEdges).toBe(true));
  });
  expect(element.querySelector("[data-webgl-profile='legacy']")).not.toBeNull();
  expect(observed.preparations).toBe(0);
});

describe("temporary rotation anchor marker", () => {
  for (const webgl of [true, false]) {
    it(`tracks selection and stays outside model geometry in ${webgl ? "WebGL" : "compatibility"} mode`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 3);
      const anchor: [number, number, number] = [1, 0, 0];
      const props = {
        projectId: `rotation-anchor-marker-${webgl}`,
        bricks: [], imported: model, selectedId: model.instances[0].id, selectedRotationAnchor: anchor,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      await act(async () => {
        await vi.waitFor(() => expect(webgl
          ? observed.scene3d?.children.some(child => instanceIndex(child as Group))
          : observed.scene).toBeTruthy());
      });
      flushFrame();

      const marker = element.querySelector<HTMLElement>("[data-testid='rotation-anchor-marker']")!;
      expect(marker.style.display).toBe("grid");
      expect(Number.isFinite(Number.parseFloat(marker.style.left))).toBe(true);
      expect(Number.isFinite(Number.parseFloat(marker.style.top))).toBe(true);
      expect(marker.style.pointerEvents).toBe("none");
      const modelRoot = webgl ? observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group : null;
      const importOffset = modelRoot?.position.y ?? Math.max(0, -observed.scene!.bounds.min.y);
      const expectedPoint = new Vector3(...anchor)
        .applyMatrix4(worldMatrix(model.instances[0].matrix));
      expectedPoint.y += importOffset;
      expectedPoint.project(observed.camera!);
      expect(Number.parseFloat(marker.style.left)).toBeCloseTo((expectedPoint.x + 1) * 300, 3);
      expect(Number.parseFloat(marker.style.top)).toBeCloseTo((1 - expectedPoint.y) * 300, 3);
      const initialPosition = { left: marker.style.left, top: marker.style.top };
      if (webgl) {
        expect(observed.scene3d!.children.some(child => child.name === "rotation-anchor-marker")).toBe(false);
      }

      act(() => root.render(<BuilderCanvas {...props} selectedRotationAnchor={[2, 0, 0]} />));
      flushFrame();
      const changedPosition = { left: marker.style.left, top: marker.style.top };
      expect(changedPosition).not.toEqual(initialPosition);
      act(() => root.render(<BuilderCanvas {...props} selectedRotationAnchor={null} />));
      flushFrame();
      expect(marker.style.display).toBe("none");

      act(() => root.render(<BuilderCanvas {...props} selectedRotationAnchor={anchor} selectedId={null} />));
      flushFrame();
      expect(marker.style.display).toBe("none");
      expect(changedPosition.left).not.toBe("");
      expect(changedPosition.top).not.toBe("");
    });
  }
});

describe("selection rotation gizmo", () => {
  for (const webgl of [true, false]) {
    it(`shows one draggable handle per axis only in Select mode with a callback in ${webgl ? "WebGL" : "compatibility"} mode`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 3);
      const onChangeSelectionRotation = vi.fn();
      const props = {
        projectId: `selection-rotation-gizmo-${webgl}`,
        bricks: [], imported: model, selectedId: model.instances[0].id,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onChangeSelectionRotation, showRotationHandles: true,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(webgl ? observed.scene3d?.children.some(child => instanceIndex(child as Group)) : observed.scene).toBeTruthy());
      });
      flushFrame();

      const handles = [...element.querySelectorAll<HTMLButtonElement>('[data-testid^="rotation-handle-"]')];
      expect(handles).toHaveLength(3);
      expect(handles.every(handle => handle.style.display === "grid")).toBe(true);
      expect(handles.map(handle => handle.dataset.axis)).toEqual(["x", "y", "z"]);

      act(() => root.render(<BuilderCanvas {...props} toolMode="build" />));
      flushFrame();
      expect(handles.every(handle => handle.style.display === "none")).toBe(true);
    });
  }

  it("shows stored rotation angles when reopening and selecting a rotated local part", async () => {
    observed.webglEnabled = false;
    const brick: Brick = {
      id: "saved-rotated-brick", type: "brick-2x4", color: "#B40000",
      x: 0, y: 0, z: 0, rotation: 90, tiltX: 32, tiltZ: -17,
    };
    act(() => root.render(<BuilderCanvas projectId="saved-rotation" bricks={[brick]}
      selectedId={brick.id} selectedType={brick.type} selectedColor={brick.color} toolMode="select"
      showRotationHandles onChangeSelectionRotation={vi.fn()} onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
    act(() => flushFrame());

    const button = element.querySelector<HTMLButtonElement>('[data-testid="rotation-handle-x-positive"]')!;
    expect(button.style.display).toBe("grid");
    const pointerDown = new Event("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperties(pointerDown, {
      pointerId: { value: 71 }, clientX: { value: 100 }, clientY: { value: 100 },
    });
    button.dispatchEvent(pointerDown);
    expect(element.querySelector<HTMLInputElement>('[data-testid="selection-rotation-angle-input"]')?.value)
      .toBe("32");
  });

  it("shows stored rotation angles for an imported part when reopening a project", async () => {
    observed.webglEnabled = true;
    const sourceModel = engineFixture(1, 3);
    const id = sourceModel.instances[0].id;
    const document = setImportedRotation({
      ...createEmptyDocument("Saved imported rotation"),
      imported: sourceModel,
    }, id, 63);
    const imported = document.imported!;
    act(() => root.render(<BuilderCanvas projectId="saved-imported-rotation" bricks={[]} imported={imported}
      selectedId={id} selectedType="brick-2x4" selectedColor="#B40000" toolMode="select"
      showRotationHandles onChangeSelectionRotation={vi.fn()} onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
    });
    flushFrame();

    const button = element.querySelector<HTMLButtonElement>('[data-testid="rotation-handle-y-positive"]')!;
    const pointerDown = new Event("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperties(pointerDown, {
      pointerId: { value: 72 }, clientX: { value: 100 }, clientY: { value: 100 },
    });
    button.dispatchEvent(pointerDown);
    expect(element.querySelector<HTMLInputElement>('[data-testid="selection-rotation-angle-input"]')?.value)
      .toBe("63");
  });

  it("previews an imported rotation in the GPU scene without replacing document matrices", async () => {
    observed.webglEnabled = true;
    const model = engineFixture(1, 3);
    const id = model.instances[0].id;
    const onStartSelectionRotation = vi.fn();
    const onChangeSelectionRotation = vi.fn();
    const onEndSelectionRotation = vi.fn();
    act(() => root.render(<BuilderCanvas projectId="rotation-preview-only" bricks={[]} imported={model}
      selectedId={id} selectedType="brick-2x4" selectedColor="#B40000" toolMode="select"
      onStartSelectionRotation={onStartSelectionRotation}
      showRotationHandles onChangeSelectionRotation={onChangeSelectionRotation}
      onEndSelectionRotation={onEndSelectionRotation}
      onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
    });
    flushFrame();

    const modelRoot = observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group;
    const index = instanceIndex(modelRoot)!;
    const entry = index.records.get(id)!;
    const faceSlot = entry.slots.find(slot => slot.draw instanceof InstancedMesh)!;
    const before = new Matrix4();
    faceSlot.draw.getMatrixAt(faceSlot.index, before);
    const button = element.querySelector<HTMLButtonElement>('[data-testid="rotation-handle-z-positive"]')!;
    const direction = Number.parseFloat(button.style.getPropertyValue("--rotation-arrow-angle")) - 90;
    const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        pointerId: { value: pointerId }, clientX: { value: clientX }, clientY: { value: clientY },
      });
      return event;
    };
    button.dispatchEvent(pointer("pointerdown", 21, 100, 100));
    button.dispatchEvent(pointer("pointermove", 21,
      100 + Math.cos(direction * Math.PI / 180) * 28,
      100 + Math.sin(direction * Math.PI / 180) * 28));
    button.dispatchEvent(pointer("pointerup", 21, 100, 100));

    const after = new Matrix4();
    faceSlot.draw.getMatrixAt(faceSlot.index, after);
    expect(after.equals(before)).toBe(false);
    expect(entry.instance.matrix).toEqual(model.instances[0].matrix);
    expect(onStartSelectionRotation).toHaveBeenCalledOnce();
    expect(onChangeSelectionRotation).toHaveBeenCalledOnce();
    expect(onEndSelectionRotation).toHaveBeenCalledOnce();
  });
});

function currentImportedBounds(webgl: boolean): Box3 {
  const bounds = new Box3();
  if (webgl) {
    const scene = observed.scene3d!;
    const modelRoot = scene.children.find(child => instanceIndex(child as Group)) as Group | undefined;
    for (const entry of instanceIndex(modelRoot!)?.records.values() ?? []) {
      if (!entry.bounds.isEmpty()) bounds.union(entry.bounds);
    }
  } else {
    for (const instanceBounds of observed.scene!.instanceBounds.values()) bounds.union(instanceBounds);
  }
  return bounds;
}

function currentImportedInstanceBounds(id: string, webgl: boolean): Box3 {
  if (webgl) {
    const modelRoot = observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group;
    return instanceIndex(modelRoot)!.records.get(id)!.bounds.clone();
  }
  return observed.scene!.instanceBounds.get(id)!.clone();
}

function transformedPartBounds(model: ImportedModel, instance: ImportedModel["instances"][number]): Box3 {
  const bounds = new Box3(), matrix = worldMatrix(instance.matrix), point = new Vector3();
  for (const surface of compilePart(model, instance.reference, "16")) {
    for (const positions of [surface.positions, surface.edges]) {
      for (let index = 0; index < positions.length; index += 3) {
        bounds.expandByPoint(point.fromArray(positions, index).applyMatrix4(matrix));
      }
    }
  }
  return bounds;
}

function transformedPartBoxBounds(model: ImportedModel, instance: ImportedModel["instances"][number]): Box3 {
  const bounds = new Box3(), point = new Vector3();
  for (const surface of compilePart(model, instance.reference, "16")) {
    for (const positions of [surface.positions, surface.edges]) {
      for (let index = 0; index < positions.length; index += 3) {
        bounds.expandByPoint(point.fromArray(positions, index));
      }
    }
  }
  return bounds.applyMatrix4(worldMatrix(instance.matrix));
}

function importedTiltTransform(
  position: Vector3,
  angles: readonly [number, number, number],
  mirrored: boolean,
): Affine {
  const world = new Matrix4().makeRotationFromEuler(new Euler(
    angles[0] * Math.PI / 180, angles[1] * Math.PI / 180, angles[2] * Math.PI / 180, "XYZ",
  ));
  if (mirrored) world.multiply(new Matrix4().makeScale(-1, 1, 1));
  world.setPosition(position);
  // Imported matrices use LDraw's Y-down coordinates and LDU translations.
  const yFlip = new Matrix4().makeScale(1, -1, 1);
  const source = yFlip.clone().multiply(world).multiply(yFlip);
  const matrix = affine(source);
  matrix[3] *= 20; matrix[7] *= 20; matrix[11] *= 20;
  return matrix;
}

const basis = (matrix: Affine) => matrix.filter((_, index) => ![3, 7, 11].includes(index));

function licensedTiltedMechanicalPair(targetPart: string, movingPart: string) {
  const document = { ...createEmptyDocument(), imported: connectionFixture([
    partLine(targetPart), partLine(movingPart, 160),
  ].join("\n")) };
  const [target, moving] = document.imported.instances;
  const approaches: Record<string, { x: number; y: number; z: number }> = {
    "3700/2780": { x: 0.03, y: -0.5, z: 0.5 },
    "32064/3705": { x: 0.02, y: -0.5, z: 0.02 },
    "4085a/30374": { x: 0.02, y: -0.2, z: -1.02 },
  };
  const snap = snapping.snapConnection(document.imported, moving.id, approaches[`${targetPart}/${movingPart}`]);
  if (!snap) throw new Error(`Could not orient licensed example ${movingPart}/${targetPart}`);

  const tilts = { target: [30, -12] as const, moving: [-15, 24] as const };
  const aligned = matrix4(snap.matrix).setPosition(0, 0, 0);
  const targetTilt = new Matrix4().makeRotationFromEuler(new Euler(
    tilts.target[0] * Math.PI / 180, 0, tilts.target[1] * Math.PI / 180, "XYZ",
  ));
  const movingTilt = new Matrix4().makeRotationFromEuler(new Euler(
    tilts.moving[0] * Math.PI / 180, 0, tilts.moving[1] * Math.PI / 180, "XYZ",
  ));
  const ldrawToWorld = new Matrix4().makeScale(1, -1, 1);
  aligned.premultiply(ldrawToWorld.clone()
    .multiply(movingTilt.invert().multiply(targetTilt))
    .multiply(ldrawToWorld));
  const instances = [target, {
    ...moving,
    matrix: affine(aligned.setPosition(moving.matrix[3], moving.matrix[7], moving.matrix[11])),
  }];
  let tilted = { ...document, imported: { ...document.imported, instances } };
  tilted = tiltImported(tilted, target.id, ...tilts.target) as typeof tilted;
  tilted = tiltImported(tilted, moving.id, ...tilts.moving) as typeof tilted;
  const model = tilted.imported!;
  const targets = describeConnections(`${targetPart}.dat`, model).connectors
    .map(connector => transformConnector(connector, model.instances[0].matrix))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  const movers = describeConnections(`${movingPart}.dat`, model).connectors
    .map(connector => transformConnector(connector, model.instances[1].matrix))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  for (const a of movers) for (const b of targets) {
    if (!potentialPair(a, b)) continue;
    const aa = axes(a), bb = axes(b), direction = aa.y.dot(bb.y) > 0 ? 1 : -1;
    if (Math.abs(Math.abs(aa.y.dot(bb.y)) - 1) > 1e-4) continue;
    const offsets = intervals(a).flatMap(section => [section.lo * direction, section.hi * direction])
      .flatMap(movingEnd => intervals(b).flatMap(section => [section.lo - movingEnd, section.hi - movingEnd]));
    for (const offset of offsets) {
      if (!profileOverlap(a, b, offset, direction, aa.x.dot(bb.x))) continue;
      const delta = bb.position.clone().addScaledVector(bb.y, offset).sub(aa.position);
      return {
        document: tilted, id: model.instances[1].id, targetId: model.instances[0].id,
        movingConnectorId: a.id, targetConnectorId: b.id,
        desired: {
          x: (model.instances[1].matrix[3] + delta.x) / 20,
          y: -(model.instances[1].matrix[7] + delta.y) / 20,
          z: (model.instances[1].matrix[11] + delta.z) / 20,
        },
      };
    }
  }
  throw new Error(`No aligned licensed profile pair found for ${movingPart}/${targetPart}`);
}

function expectConstructionArea(bounds: Box3): void {
  const expected = constructionArea(bounds);
  const board = observed.scene3d!.getObjectByName("construction-floor") as import("three").Mesh;
  const grid = observed.scene3d!.getObjectByName("construction-grid") as import("three").LineSegments;
  expect(board.position.x).toBe(expected.centerX);
  expect(board.position.z).toBe(expected.centerZ);
  expect(board.geometry.parameters.width).toBe(expected.width);
  expect(board.geometry.parameters.depth).toBe(expected.depth);
  expect(grid.position.x).toBe(expected.centerX);
  expect(grid.position.z).toBe(expected.centerZ);
  expect(Array.from(grid.geometry.getAttribute("position").array)).toEqual(
    Array.from(createStudGridGeometry(expected).getAttribute("position").array),
  );
}

function expectCameraPose(expected: { target: number[]; distance: number }): void {
  expect(observed.cameraPose!.target).toEqual(expected.target);
  expect(observed.cameraPose!.distance).toBeCloseTo(expected.distance, 8);
}

it("restores the fitted instruction camera after switching steps and returning", async () => {
  const imported = engineFixture(2, 3);
  const onViewCameraChange = vi.fn<(camera: InstructionCamera) => void>();
  const props = {
    projectId: "fitted-instruction-camera",
    bricks: [] as Brick[],
    imported,
    selectedId: null,
    selectedType: "brick-2x4" as const,
    selectedColor: "#B40000",
    toolMode: "view" as const,
    onMove: vi.fn(),
    onSelect: vi.fn(),
    onPlace: vi.fn(),
    onViewCameraChange,
  };
  const renderStep = (
    viewStepId: string,
    viewCamera?: InstructionCamera,
    viewStudioCameraScale?: number,
    viewStudioCameraTarget?: readonly [number, number, number],
    hideConstructionGround = false,
    darkMode = false,
    viewRotation?: readonly [number, number, number],
  ) => {
    act(() => root.render(<BuilderCanvas {...props} viewStepId={viewStepId} viewCamera={viewCamera}
      viewStudioCameraScale={viewStudioCameraScale} viewStudioCameraTarget={viewStudioCameraTarget}
      hideConstructionGround={hideConstructionGround} darkMode={darkMode}
      viewRotation={viewRotation} />));
    flushFrame();
  };

  renderStep("first");
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene ||
      observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBeTruthy());
  });
  flushFrame();

  act(() => element.querySelector<HTMLButtonElement>('[data-testid="button-fit-model"]')!.click());
  flushFrame();
  expect(onViewCameraChange).toHaveBeenCalledTimes(1);
  const fittedCamera = onViewCameraChange.mock.calls[0][0];
  expect(fittedCamera.target).toEqual(observed.cameraPose!.target);
  expect(fittedCamera.distance).toBeCloseTo(observed.cameraPose!.distance, 8);

  const otherStepCamera: InstructionCamera = {
    theta: 1.2,
    phi: 0.8,
    distance: 43,
    target: [7, 8, 9],
    referenceDistance: 43,
    referenceTarget: [7, 8, 9],
  };
  renderStep("second", otherStepCamera);
  expectCameraPose({ target: otherStepCamera.target, distance: otherStepCamera.distance });

  const studioCameraScale = 125;
  renderStep("studio-zoom", undefined, studioCameraScale);
  expectCameraPose({
    target: fittedCamera.target,
    distance: (studioCameraScale / 20) / Math.tan(42 * Math.PI / 360),
  });

  renderStep("studio-target-and-zoom", undefined, studioCameraScale, [2, -1, 3]);
  expectCameraPose({
    target: [2, -1, 3],
    distance: (studioCameraScale / 20) / Math.tan(42 * Math.PI / 360),
  });
  renderStep("studio-callout", undefined, studioCameraScale, undefined, true);
  expect(observed.scene3d?.getObjectByName("construction-floor")?.visible).toBe(false);
  expect(observed.scene3d?.getObjectByName("construction-grid")?.visible).toBe(false);
  renderStep("studio-dark-callout", undefined, studioCameraScale, undefined, true, true);
  expect((observed.scene3d?.background as Color).getHexString()).toBe("4b5158");
  renderStep("ordinary-step");
  // Screen coordinates always use the reflected projection.
  expect(observed.camera!.projectionMatrix.elements[0]).toBeLessThan(0);
  expect(observed.scene3d?.getObjectByName("construction-floor")?.visible).toBe(true);
  expect(observed.scene3d?.getObjectByName("construction-grid")?.visible).toBe(true);

  renderStep("first", fittedCamera);
  expectCameraPose({ target: fittedCamera.target, distance: fittedCamera.distance });
});

for (const webgl of [true, false]) {
  it(`frames each automatic step independently in ${webgl ? "WebGL" : "software"} without highlights`, async () => {
    observed.webglEnabled = webgl;
    const model = engineFixture(8, 1);
    const props = { bricks: [], imported: model, showConstructionControls: false, hideConstructionGround: true,
      selectedId: null, selectedType: "brick-2x2" as const, selectedColor: "#ff0000", toolMode: "view" as const,
      onPlace: vi.fn(), onSelect: vi.fn(), onMove: vi.fn() };
    const show = (index: number) => <BuilderCanvas {...props} viewStepId={`auto-step-${index + 1}`}
      automaticStepIds={[model.instances[index].id]} />;
    await act(async () => root.render(show(0)));
    await act(async () => {
      await vi.waitFor(() => expect(webgl
        ? observed.scene3d?.children.some(child => instanceIndex(child as Group))
        : observed.scene).toBeTruthy());
    });
    flushFrame();
    expect(observed.cameraPose!.target[0]).toBeCloseTo(6.5);
    expect(observed.scene3d?.getObjectByName("construction-floor")?.visible).toBe(false);
    act(() => root.render(show(7)));
    flushFrame();
    expect(observed.cameraPose!.target[0]).toBeCloseTo(8.5);
    const distance = observed.cameraPose!.distance;
    canvasWidth = 100;
    act(() => resizeCallbacks.forEach(resize => resize([], {} as ResizeObserver)));
    flushFrame();
    expect(observed.cameraPose!.distance).toBeGreaterThan(distance);
  });

  it(`highlights instruction parts with their concrete geometry in ${webgl ? "WebGL" : "software"} preview`, async () => {
    observed.webglEnabled = webgl;
    const imported = engineFixture(2, 1);
    const brick: Brick = { id: "instruction-highlight-local", type: "brick-2x2", color: "#ff0000", x: 6, y: 0, z: 6, rotation: 0 };
    const focus = new Set([imported.instances[0].id, brick.id]);
    const drawing = vi.spyOn(ConnectionOverlay.prototype, "draw");
    const props = { bricks: [brick], imported, instructionFocusIds: focus, showConstructionControls: false,
      selectedId: null, selectedType: "brick-2x2" as const, selectedColor: "#ff0000", toolMode: "view" as const,
      onPlace: vi.fn(), onSelect: vi.fn(), onMove: vi.fn() };
    await act(async () => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(webgl
        ? observed.scene3d?.children.some(child => instanceIndex(child as Group))
        : observed.scene).toBeTruthy());
    });
    flushFrame();
    const overlay = drawing.mock.contexts.at(-1)!;
    expect([...overlay.selection].sort()).toEqual([...focus].sort());
    expect(overlay.selectionColor).toBe("#e32620");
    const partGeometry = drawing.mock.lastCall![3]!;
    expect(partGeometry(imported.instances[0].id)?.geometry.length).toBeGreaterThan(0);
    expect(partGeometry(brick.id)?.geometry.length).toBeGreaterThan(0);

    act(() => root.render(<BuilderCanvas {...props} instructionHighlightEnabled={false} />));
    flushFrame();
    expect([...drawing.mock.contexts.at(-1)!.selection]).toEqual([]);
  });

  it(`draws instruction-list checks as geometry-only outlines in ${webgl ? "WebGL" : "software"} preview`, async () => {
    observed.webglEnabled = webgl;
    const imported = engineFixture(2, 1);
    const brick: Brick = { id: "instruction-list-local", type: "brick-2x2", color: "#ff0000", x: 6, y: 0, z: 6, rotation: 0 };
    const selected = new Set([imported.instances[0]!.id, brick.id]);
    const activeStep = new Set([imported.instances[0]!.id]);
    const drawing = vi.spyOn(ConnectionOverlay.prototype, "draw");
    const onSelect = vi.fn();
    const props = { bricks: [brick], imported, instructionSelectionIds: selected, instructionFocusIds: activeStep,
      showConstructionControls: false, hideConnections: true, viewPartSelectionEnabled: false,
      selectedId: null, selectedType: "brick-2x2" as const, selectedColor: "#ff0000", toolMode: "view" as const,
      onPlace: vi.fn(), onSelect, onMove: vi.fn() };
    await act(async () => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(webgl
        ? observed.scene3d?.children.some(child => instanceIndex(child as Group))
        : observed.scene).toBeTruthy());
    });
    flushFrame();
    const overlay = drawing.mock.contexts.at(-1)!;
    expect([...overlay.selection].sort()).toEqual([...selected].sort());
    expect(overlay.selectionColor).toBe("#e32620");
    expect(overlay.selectionColors).toEqual(new Map([
      [imported.instances[0]!.id, "#00b8d9"], [brick.id, "#00b8d9"],
    ]));
    expect(overlay.selectionAccents).toEqual(new Map([
      [imported.instances[0]!.id, { color: "#e32620", strokeWidth: 4 }],
    ]));
    expect(overlay.contacts).toEqual([]);
    expect(overlay.previews).toEqual([]);
    const partGeometry = drawing.mock.lastCall![3]!;
    expect(partGeometry(imported.instances[0]!.id)?.geometry.length).toBeGreaterThan(0);
    expect(partGeometry(brick.id)?.geometry.length).toBeGreaterThan(0);
    expect(onSelect).not.toHaveBeenCalled();

    await act(async () => root.render(<BuilderCanvas {...props} instructionSelectionIds={new Set()} />));
    flushFrame();
    expect([...drawing.mock.contexts.at(-1)!.selection]).toEqual([imported.instances[0]!.id]);
    expect(drawing.mock.contexts.at(-1)!.selectionColors).toEqual(new Map());
    expect(drawing.mock.contexts.at(-1)!.selectionAccents).toEqual(new Map());
  });
}

it("hides compact large-model edges when off, including after rebuilding and switching projects", async () => {
  observed.webglEnabled = true;
  vi.spyOn(importedScenes, "createImportedGroupAsync").mockImplementation(async model =>
    importedScenes.createImportedGroup(model, { compactFaces: true, edges: "thin" }));
  const imported = engineFixture(1, 3);
  const props = { projectId: "compact-edges", bricks: [], imported, selectedId: null,
    selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
  await act(async () => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
  });
  flushFrame();
  const edges = observed.scene3d!.getObjectByName("ldraw:instanced-edges")!;
  expect(edges.type).toBe("LineSegments");
  expect(edges.visible).toBe(false);
  const geometry = (edges as import("three").LineSegments).geometry;
  for (const edgeMode of ["thin", "thin-white", "off"] as const) {
    await act(async () => root.render(<BuilderCanvas {...props} edgeMode={edgeMode} />));
    flushFrame();
    expect(edges.visible).toBe(edgeMode !== "off");
    expect(((edges as import("three").LineSegments).material as ShaderMaterial).uniforms.whiteEdges.value)
      .toBe(edgeMode === "thin-white");
    expect((edges as import("three").LineSegments).geometry).toBe(geometry);
  }
  const canvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
  await act(async () => {
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  });
  flushFrame();
  expect(observed.scene3d!.getObjectByName("ldraw:instanced-edges")!.visible).toBe(false);
  const previousEdges = observed.scene3d!.getObjectByName("ldraw:instanced-edges");
  await act(async () => root.render(<BuilderCanvas {...props} projectId="next-compact-project"
    imported={engineFixture(1, 2)} />));
  await act(async () => {
    await vi.waitFor(() => expect(observed.scene3d!.getObjectByName("ldraw:instanced-edges")).not.toBe(previousEdges));
  });
  flushFrame();
  expect(observed.scene3d!.getObjectByName("ldraw:instanced-edges")!.visible).toBe(false);
});

it("switches thin edge colors without rebuilding imported or local model geometry", async () => {
  observed.webglEnabled = true;
  const imported = engineFixture(1, 1);
  const brick: Brick = { id: "local-edge", type: "brick-2x2", color: "#B40000", x: 3, y: 0, z: 0, rotation: 0 };
  const props = { projectId: "edge-color-toggle", bricks: [brick], imported, selectedId: null,
    selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "view" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(), edgeMode: "off" as const };
  await act(async () => root.render(<BuilderCanvas {...props} />));
  await act(async () => {
    await vi.waitFor(() => {
      const modelRoot = observed.scene3d?.children.find(child => instanceIndex(child as Group)) as Group | undefined;
      expect(modelRoot?.getObjectByName("ldraw:instanced-edges")).toBeDefined();
    });
  });
  flushFrame();

  const modelRoot = observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group;
  const importedEdge = modelRoot.getObjectByName("ldraw:instanced-edges") as Mesh;
  const localEdge = observed.scene3d!.getObjectByName("brick-edges-brick-2x2") as Mesh;
  const importedGeometry = importedEdge.geometry;
  const localGeometry = localEdge.geometry;
  const edgeMaterial = importedEdge.material as ShaderMaterial;
  expect(importedEdge.geometry.getAttribute("lineEnd").count).toBeGreaterThan(0);
  expect(edgeMaterial.side).toBe(DoubleSide);
  expect(edgeMaterial.depthTest).toBe(true);
  expect(edgeMaterial.transparent).toBe(true);
  expect(importedEdge.renderOrder).toBeGreaterThan(0);
  expect(edgeMaterial.uniforms.lineWidth.value).toBe(NORMAL_EDGE_WIDTH_PX);
  expect(importedEdge.geometry.getAttribute("instanceEdgeColor").count).toBe(imported.instances.length);
  expect(importedEdge.geometry.getAttribute("edgeNormal").count).toBe(
    importedEdge.geometry.getAttribute("position").count,
  );
  expect(importedEdge.geometry.getAttribute("edgeAlternateNormal").count).toBe(
    importedEdge.geometry.getAttribute("position").count,
  );
  expect(importedEdge.geometry.getAttribute("edgeBaseColor").count).toBe(
    importedEdge.geometry.getAttribute("position").count,
  );
  expect([...importedEdge.geometry.getAttribute("edgeUseInstanceColor").array]).toContain(1);
  expect([...importedEdge.geometry.getAttribute("edgeUseInstanceColor").array]).toContain(0);
  const originalEdgeColor = [...importedEdge.geometry.getAttribute("instanceEdgeColor").array];
  expect(localEdge.visible).toBe(false);
  expect(edgeMaterial.uniforms.edgeContrast.value).toBe(NORMAL_EDGE_CONTRAST);
  expect(edgeMaterial.uniforms.whiteEdges.value).toBe(false);
  expect(importedEdge.visible).toBe(false);

  await act(async () => root.render(<BuilderCanvas {...props} edgeMode="thin" />));
  flushFrame();
  expect(importedEdge.visible).toBe(true);
  expect(localEdge.visible).toBe(true);
  expect(edgeMaterial.uniforms.lineWidth.value).toBe(NORMAL_EDGE_WIDTH_PX);
  expect(edgeMaterial.uniforms.edgeContrast.value).toBe(NORMAL_EDGE_CONTRAST);
  expect(edgeMaterial.uniforms.whiteEdges.value).toBe(false);

  await act(async () => root.render(<BuilderCanvas {...props} edgeMode="thin-white" />));
  flushFrame();
  expect(edgeMaterial.uniforms.lineWidth.value).toBe(NORMAL_EDGE_WIDTH_PX);
  expect(edgeMaterial.uniforms.edgeContrast.value).toBe(NORMAL_EDGE_CONTRAST);
  expect(edgeMaterial.uniforms.whiteEdges.value).toBe(true);
  expect([...importedEdge.geometry.getAttribute("instanceEdgeColor").array]).toEqual(originalEdgeColor);
  expect(edgeMaterial.fragmentShader).toContain("vec3 baseColor = mix(vEdgeColor, vInstanceEdgeColor, vEdgeUseInstanceColor);");
  expect(edgeMaterial.fragmentShader).toContain("smoothstep(1.0 - edgeWidth, 1.0, abs(vLineSide))");
  expect(edgeMaterial.vertexShader).toContain("vec4 clip = clipA;");
  expect(edgeMaterial.vertexShader).toContain("clip.z -= 0.000002 * clip.w;");
  expect(edgeMaterial.vertexShader).not.toContain("mix(clipA, clipB, lineEndpoint)");
  expect(localEdge.visible).toBe(true);
  expect(localEdge.renderOrder).toBeGreaterThan(0);
  expect(importedEdge.visible).toBe(true);
  expect(importedEdge.geometry).toBe(importedGeometry);
  expect(localEdge.geometry).toBe(localGeometry);
  const transformRows = importedEdge.geometry.getAttribute("instanceRow0");
  const beforeMove = transformRows.array[3];
  const moved = [...imported.instances[0].matrix] as Affine;
  moved[3] += 40;
  instanceIndex(modelRoot)!.preview(imported.instances[0].id, moved);
  expect(transformRows.array[3]).not.toBe(beforeMove);
  await act(async () => root.render(<BuilderCanvas {...props} edgeMode="thin-white" darkMode />));
  flushFrame();
  expect(edgeMaterial.uniforms.whiteEdges.value).toBe(true);
  expect([...importedEdge.geometry.getAttribute("instanceEdgeColor").array]).toEqual(originalEdgeColor);

  await act(async () => root.render(<BuilderCanvas {...props} edgeMode="off" />));
  flushFrame();
  expect(edgeMaterial.uniforms.lineWidth.value).toBe(NORMAL_EDGE_WIDTH_PX);
  expect(edgeMaterial.uniforms.edgeContrast.value).toBe(NORMAL_EDGE_CONTRAST);
  expect(edgeMaterial.uniforms.whiteEdges.value).toBe(false);
  expect(localEdge.visible).toBe(false);
  expect(importedEdge.visible).toBe(false);
});

it("draws thin white edges on the current local brick preview", async () => {
  observed.webglEnabled = true;
  const props = {
    projectId: "white-edge-preview", bricks: [], imported: undefined, selectedId: null,
    selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "build" as const,
    onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(), edgeMode: "thin-white" as const,
  };
  await act(async () => root.render(<BuilderCanvas {...props} />));
  flushFrame();

  const preview = observed.scene3d!.getObjectByName("placement-preview") as Mesh;
  const edges = preview.getObjectByName("brick-edges-brick-2x2") as Mesh;
  expect(edges).toBeDefined();
  expect(edges.visible).toBe(true);
  expect(edges.geometry.getAttribute("instanceEdgeColor").array).toHaveLength(3);
  expect(edges.geometry.getAttribute("edgeNormal").count).toBe(edges.geometry.getAttribute("position").count);
  expect(edges.geometry.getAttribute("edgeAlternateNormal").count).toBe(edges.geometry.getAttribute("position").count);
  expect((edges.material as ShaderMaterial).transparent).toBe(true);
  expect((edges.material as ShaderMaterial).uniforms.lineWidth.value).toBe(NORMAL_EDGE_WIDTH_PX);
  expect((edges.material as ShaderMaterial).uniforms.whiteEdges.value).toBe(true);
  expect((preview.material as MeshLambertMaterial).opacity).toBe(1);
  expect((preview.material as MeshLambertMaterial).transparent).toBe(false);
  const previewColor = edges.geometry.getAttribute("instanceEdgeColor").array;
  const faceColor = new Color("#B40000");
  const encoded = faceColor.getHex(SRGBColorSpace);
  expect(previewColor[0] / 255).toBeCloseTo(((encoded >> 16) & 0xff) / 255);
  expect(previewColor[1] / 255).toBeCloseTo(((encoded >> 8) & 0xff) / 255);
  expect(previewColor[2] / 255).toBeCloseTo((encoded & 0xff) / 255);
});

it("draws bounded thin white source edges in the compatibility renderer", async () => {
  const model = engineFixture(1, 1);
  const software = await softwareRendering.createSoftwareScene(model);
  expect([...software.records.values()].some(record => record.localEdges.length > 0)).toBe(true);
  const record = [...software.records.values()][0];
  expect(record.localEdgeColorCodes).toContain("16");
  expect(record.localEdgeColorCodes).toContain("2");
  expect(record.localEdgeNormals).toHaveLength(record.localEdges.length);
  expect(software.edgeRecords.length).toBeLessThanOrEqual(software.records.size);
  const local: Brick = { id: "compat-local", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 };
  const renderer = new FallbackRenderer();
  renderer.setSize(600, 600);
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  camera.position.set(10, 10, 10);
  camera.lookAt(0, 0, 0);
  renderer.render(camera, new Vector3(), [local], null, software, 0, false, undefined,
    constructionArea(new Box3()), false, null, null, "thin-white");
  expect(observedLineWidths).toContain(NORMAL_EDGE_WIDTH_PX);
  expect(observedStrokes.some(stroke => stroke.width === NORMAL_EDGE_WIDTH_PX && stroke.color === "#ffffff")).toBe(true);
  expect(observedPaints.some(item => item.globalAlpha === 1 && item.fillStyle.startsWith("rgb("))).toBe(true);
  expect(software.records.size).toBe(1);
});

it("omits hidden submodel faces and white edges in the compatibility renderer", async () => {
  const model = engineFixture(1, 1);
  const software = await softwareRendering.createSoftwareScene(model);
  const renderer = new FallbackRenderer();
  renderer.setSize(600, 600);
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  camera.position.set(10, 10, 10);
  camera.lookAt(0, 0, 0);
  const draw = (hiddenIds?: ReadonlySet<string>) => {
    observedStrokes.length = 0;
    observedPaints.length = 0;
    renderer.render(camera, new Vector3(), [], null, software, 0, false, undefined,
      constructionArea(new Box3()), false, null, null, "thin-white", undefined, true, hiddenIds);
    return {
      faces: observedPaints.filter(item => item.globalAlpha === 1 && item.fillStyle.startsWith("rgb(")).length,
      edges: observedStrokes.filter(item => item.width === NORMAL_EDGE_WIDTH_PX && item.color === "#ffffff").length,
    };
  };
  const visible = draw();
  expect(visible.faces).toBeGreaterThan(0);
  expect(visible.edges).toBeGreaterThan(0);
  expect(draw(new Set([model.instances[0].id]))).toEqual({ faces: 0, edges: 0 });
  expect(draw()).toEqual(visible);
});

it("omits hidden local bricks and their white edges in the compatibility renderer", () => {
  const brick: Brick = { id: "hidden-local", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 };
  const renderer = new FallbackRenderer();
  renderer.setSize(600, 600);
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  camera.position.set(10, 10, 10);
  camera.lookAt(0, 0, 0);
  const draw = (hiddenIds?: ReadonlySet<string>) => {
    observedStrokes.length = 0;
    observedPaints.length = 0;
    renderer.render(camera, new Vector3(), [brick], null, undefined, 0, false, undefined,
      constructionArea(new Box3()), false, null, null, "thin-white", undefined, true, hiddenIds);
    return {
      faces: observedPaints.filter(item => item.globalAlpha === 1 && item.fillStyle.startsWith("rgb(")).length,
      edges: observedStrokes.filter(item => item.width === NORMAL_EDGE_WIDTH_PX && item.color === "#ffffff").length,
    };
  };
  expect(draw().faces).toBeGreaterThan(0);
  expect(draw(new Set([brick.id]))).toEqual({ faces: 0, edges: 0 });
});

it("draws thin black edges only when the thin edge mode is selected", () => {
  const local: Brick = { id: "black-edge-local", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 };
  const renderer = new FallbackRenderer();
  renderer.setSize(600, 600);
  const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
  camera.position.set(10, 10, 10);
  camera.lookAt(0, 0, 0);
  renderer.render(camera, new Vector3(), [local], null);
  const blackEdgesWhenOff = observedStrokes.filter(stroke =>
    stroke.width === NORMAL_EDGE_WIDTH_PX && stroke.color === "rgb(0,0,0)",
  ).length;
  expect(blackEdgesWhenOff).toBe(0);
  renderer.render(camera, new Vector3(), [local], null, undefined, 0, false, undefined,
    constructionArea(new Box3()), false, null, null, "thin");
  expect(NORMAL_EDGE_CONTRAST).toBe(0);
  expect(observedStrokes.filter(stroke =>
    stroke.width === NORMAL_EDGE_WIDTH_PX && stroke.color === "rgb(0,0,0)",
  ).length).toBeGreaterThan(blackEdgesWhenOff);
  expect(observedPaints.some(paint => paint.globalAlpha === 1 && paint.fillStyle !== "rgb(0,0,0)")).toBe(true);
});

it("outlines every selected local part in the compatibility renderer", () => {
  vi.spyOn(PartOutlines.prototype, "canDraw").mockReturnValue(true);
  const outlines = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
  const bricks: Brick[] = [
    { id: "outline-first", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "outline-second", type: "brick-1x2", color: "#1E5AA8", x: 5, y: 0, z: 0, rotation: 0 },
  ];
  act(() => root.render(<BuilderCanvas bricks={bricks} selectedId={bricks[0].id} selectedIds={bricks.map(brick => brick.id)}
    selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
    onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
  flushFrame();
  expect(outlines.mock.calls.filter(call => call[5] === "#e45e32")).toHaveLength(2);
  expect(outlines.mock.calls.every(call => call[2].geometry.length > 0)).toBe(true);
});

describe("frame-coalesced drag transactions", () => {
  it("updates a native pin's connected selection at each live bore and restores it on cancel", async () => {
    const fixture = connectionFixture([
      partLine("2780"),
      partLine("2780"),
      partLine("2780"),
    ].join("\n"));
    const pinMatrix = (x: number) =>
      affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0));
    fixture.instances.forEach((instance, index) => {
      instance.id = `live-drag-pin-${index}`;
      instance.matrix = pinMatrix(index * 100);
    });
    const nativePin: Brick = {
      id: "live-drag-native-pin", type: "brick-1x2", color: "#ffffff",
      x: 0, y: 0, z: 0, rotation: 0,
    };
    const startingSelection = [nativePin.id];
    let selectedIds = [...startingSelection];
    const onSelectParts = vi.fn((ids: readonly string[]) => { selectedIds = [...ids]; });
    const onMove = vi.fn();
    const props = {
      projectId: "live-pin-bore-selection-drag",
      bricks: [nativePin],
      imported: fixture,
      selectedId: nativePin.id,
      selectedIds,
      selectedType: "brick-1x2" as const,
      selectedColor: nativePin.color,
      toolMode: "select" as const,
      onMove,
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined());
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);
    const project = (point: Vector3) => {
      const projected = point.project(observed.camera!);
      return { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
    };
    const start = project(new Vector3(0.4, 1.11, 0.9));
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(start.x / 300 - 1, 1 - start.y / 300), observed.camera!);
    const planeStart = ray.ray.intersectPlane(
      new Plane(new Vector3(0, 1, 0), 0),
      new Vector3(),
    )!;
    pointer("pointerdown", start.x, start.y);

    for (const [index, x] of [5, 10].entries()) {
      const target = project(planeStart.clone().add(new Vector3(x, 0, 0)));
      pointer("pointermove", target.x, target.y);
      flushFrame();
      expect(selectedIds).toEqual([nativePin.id, fixture.instances[index + 1].id]);
    }

    const cancelPoint = project(planeStart.clone().add(new Vector3(10, 0, 0)));
    pointer("pointercancel", cancelPoint.x, cancelPoint.y);

    expect(selectedIds).toEqual(startingSelection);
    expect(onSelectParts).toHaveBeenLastCalledWith(startingSelection, "replace");
    expect(onMove).not.toHaveBeenCalled();
    expect(nativePin.x).toBe(0);
  });

  it("settles a local brick onto a lower support and then the floor before committing", () => {
    observed.webglEnabled = true;
    const brick: Brick = { id: "moving", type: "brick-2x4", color: "#B40000",
      x: 0, y: 4.8, z: 0, rotation: 0 };
    const support = { ...brick, id: "support", x: 8, y: 0 };
    const onMove = vi.fn();
    act(() => root.render(<BuilderCanvas projectId="local-settling" bricks={[brick, support]}
      selectedId={brick.id} selectedType="brick-2x4" selectedColor="#B40000" toolMode="select"
      onMove={onMove} onSelect={vi.fn()} onPlace={vi.fn()} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);
    const project = (x: number, y: number, z = 0) => {
      const point = new Vector3(x, y, z).project(observed.camera!);
      return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
    };
    const start = project(0, brick.y + 1.11);
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(start.x / 300 - 1, 1 - start.y / 300), observed.camera!);
    const anchor = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -brick.y), new Vector3())!;
    const lower = project(anchor.x + 8, brick.y, anchor.z);
    const empty = project(anchor.x + 20, brick.y, anchor.z);
    const renderedY = () => {
      const draw = observed.scene3d!.getObjectByName("brick-group-brick-2x4") as InstancedMesh;
      const matrix = new Matrix4();
      draw.getMatrixAt(0, matrix);
      return matrix.elements[13];
    };
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", lower.x, lower.y);
    flushFrame();
    expect(renderedY()).toBeCloseTo(brickConstructionBounds(support).max.y);
    expect(onMove).not.toHaveBeenCalled();
    pointer("pointermove", empty.x, empty.y);
    flushFrame();
    expect(renderedY()).toBeCloseTo(0);
    pointer("pointerup", empty.x, empty.y);
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][1].y).toBeCloseTo(0);
    expect(brick.y).toBe(4.8);
  });
  for (const webgl of [true, false]) {
    const rendererName = webgl ? "WebGL" : "Kompatibilitätsansicht";
    it(`keeps the ground and camera current for directly built parts in ${rendererName}`, () => {
      observed.webglEnabled = webgl;
      const original: Brick = {
        id: "local", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
      };
      const props = { bricks: [original], selectedId: null, selectedType: "brick-2x4" as const,
        selectedColor: "#B40000", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();
      const camera = { ...observed.cameraPose! };
      const renderStep = (bricks: Brick[]) => {
        act(() => root.render(<BuilderCanvas {...props} bricks={bricks} />));
        flushFrame();
        const bounds = bricks.reduce((result, brick) => result.union(brickConstructionBounds(brick)), new Box3());
        expectConstructionArea(bounds);
        expectCameraPose(camera);
      };

      renderStep([original, { ...original, id: "added", x: 48, z: -24 }]);
      renderStep([original, { ...original, id: "added", x: 96, z: 32 }]);
      renderStep([original]);
    });

    it(`renders a bounded grid for very large builds in ${rendererName}`, () => {
      observed.webglEnabled = webgl;
      const bricks: Brick[] = [
        { id: "west", type: "brick-2x4", color: "#B40000", x: -500_000, y: 0, z: -300_000, rotation: 0 },
        { id: "east", type: "brick-2x4", color: "#B40000", x: 500_000, y: 0, z: 300_000, rotation: 0 },
      ];
      const props = { bricks, selectedId: null, selectedType: "brick-2x4" as const,
        selectedColor: "#B40000", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const bounds = bricks.reduce((result, brick) => result.union(brickConstructionBounds(brick)), new Box3());
      expectConstructionArea(bounds);
      const grid = observed.scene3d!.getObjectByName("construction-grid") as import("three").LineSegments;
      const position = grid.geometry.getAttribute("position");
      expect(position.count / 2).toBeLessThanOrEqual(MAX_STUD_GRID_LINES);
      expect(Array.from(position.array).every(Number.isFinite)).toBe(true);
      expect(observed.scene3d!.getObjectByName("construction-floor")).toBeDefined();
    });

    it(`keeps the ground and camera current for imported parts in ${rendererName}`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 3);
      const props = { projectId: "floor-regression", bricks: [], imported: model, selectedId: null,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      await act(async () => {
        await vi.waitFor(() => expect(webgl ? instanceIndex(
          observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group,
        ) : observed.scene).toBeDefined());
      });
      flushFrame();
      const camera = { ...observed.cameraPose! };
      const remote = (x: number, z: number, rotationDegrees: number) => {
        const angle = rotationDegrees * Math.PI / 180;
        const cosine = Math.cos(angle), sine = Math.sin(angle);
        return {
          ...model.instances[0], id: "remote",
          matrix: [cosine, 0, sine, x * 20, 0, 1, 0, 0, -sine, 0, cosine, z * 20] as Affine,
        };
      };
      const renderStep = async (next: typeof model, expectedRemote?: typeof model.instances[number]) => {
        await act(async () => root.render(<BuilderCanvas {...props} imported={next} />));
        flushFrame();
        const bounds = currentImportedBounds(webgl);
        expectConstructionArea(bounds);
        if (expectedRemote) {
          const actual = currentImportedInstanceBounds(expectedRemote.id, webgl);
          const expected = transformedPartBounds(next, expectedRemote);
          const unrotated = transformedPartBounds(next, {
            ...expectedRemote, matrix: [1, 0, 0, expectedRemote.matrix[3], 0, 1, 0, 0, 0, 0, 1, expectedRemote.matrix[11]],
          });
          expect(expected.getSize(new Vector3()).x).not.toBeCloseTo(unrotated.getSize(new Vector3()).x, 5);
          expect(actual.min.x).toBeLessThanOrEqual(expected.min.x + 1e-5);
          expect(actual.max.x).toBeGreaterThanOrEqual(expected.max.x - 1e-5);
          expect(actual.min.z).toBeLessThanOrEqual(expected.min.z + 1e-5);
          expect(actual.max.z).toBeGreaterThanOrEqual(expected.max.z - 1e-5);
          const area = constructionArea(bounds);
          expect(area.minX).toBeLessThanOrEqual(actual.min.x);
          expect(area.maxX).toBeGreaterThanOrEqual(actual.max.x);
          expect(area.minZ).toBeLessThanOrEqual(actual.min.z);
          expect(area.maxZ).toBeGreaterThanOrEqual(actual.max.z);
        }
        expectCameraPose(camera);
      };

      const addedPart = remote(100, -60, 45);
      const added = { ...model, instances: [...model.instances, addedPart] };
      await renderStep(added, addedPart);
      const movedPart = remote(180, 72, 135);
      const moved = { ...added, instances: added.instances.map(instance =>
        instance.id === "remote" ? movedPart : instance) };
      await renderStep(moved, movedPart);
      await renderStep({ ...moved, instances: moved.instances.filter(instance => instance.id !== "remote") });
    });

    it(`combines and restores the floor for local and imported parts in ${rendererName}`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 3);
      const importedAt = (source: ImportedModel, x: number, z: number): ImportedModel => ({
        ...source,
        instances: source.instances.map(instance => ({
          ...instance,
          matrix: [...instance.matrix.slice(0, 3), x * 20, ...instance.matrix.slice(4, 11), z * 20] as Affine,
        })),
      });
      const localAt = (x: number, z = 0): Brick => ({
        id: "mixed-local", type: "brick-2x4", color: "#B40000", x, y: 0, z, rotation: 0,
      });
      const expectedBounds = (bricks: Brick[], imported?: ImportedModel) => {
        const bounds = bricks.reduce(
          (result, brick) => result.union(brickConstructionBounds(brick)),
          new Box3(),
        );
        for (const instance of imported?.instances ?? []) {
          bounds.union(transformedPartBounds(imported!, instance));
        }
        return bounds;
      };
      const props = { projectId: `mixed-floor-${rendererName}`, bricks: [localAt(120)], imported: model,
        selectedId: null, selectedType: "brick-2x4" as const, selectedColor: "#B40000",
        toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
      const renderStep = async (bricks: Brick[], imported?: ImportedModel) => {
        await act(async () => root.render(<BuilderCanvas {...props} bricks={bricks} imported={imported} />));
        if (imported) {
          await vi.waitFor(() => expect(currentImportedBounds(webgl).isEmpty()).toBe(false));
        } else if (webgl) {
          await vi.waitFor(() => expect(currentImportedBounds(webgl).isEmpty()).toBe(true));
        }
        flushFrame();
        if (!imported && !webgl) {
          // The preparation observer retains its last scene; inspect the live
          // renderer input to verify that the scene was actually removed.
          expect(fallbackRender.mock.calls.at(-1)?.[4]).toBeUndefined();
        }
        expectConstructionArea(expectedBounds(bricks, imported));
      };

      await renderStep(props.bricks, model);
      await renderStep([localAt(-160)], model);
      await renderStep([], model);

      const movedLocal = [localAt(190, -120)];
      await renderStep(movedLocal, model);
      const movedImported = importedAt(model, -260, 180);
      await renderStep(movedLocal, movedImported);
      await renderStep(movedLocal, undefined);
    });

    it(`keeps tilted and mirrored imported bounds current in ${rendererName}`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 1);
      model.resources["parts/test.dat"].content =
        "3 16 -40 -10 -10 40 -10 -10 -20 30 30\n2 24 -40 -10 -10 40 -10 -10";
      const props = { projectId: `tilted-floor-${rendererName}`, bricks: [], imported: model, selectedId: null,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      await act(async () => {
        await vi.waitFor(() => expect(webgl ? instanceIndex(
          observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group,
        ) : observed.scene).toBeDefined());
      });
      flushFrame();
      const camera = { ...observed.cameraPose! };
      const originalBounds = currentImportedBounds(webgl).clone();

      const transformed = (position: Vector3, angles: readonly [number, number, number], mirrored: boolean) => ({
        ...model.instances[0], id: "transformed",
        matrix: importedTiltTransform(position, angles, mirrored),
      });
      const renderStep = async (next: ImportedModel, changed?: ImportedModel["instances"][number]) => {
        await act(async () => root.render(<BuilderCanvas {...props} imported={next} />));
        flushFrame();

        const expectedBounds = next.instances.reduce(
          (bounds, instance) => bounds.union(transformedPartBoxBounds(next, instance)),
          new Box3(),
        );
        const actualBounds = currentImportedBounds(webgl);
        expect(actualBounds.min.x).toBeCloseTo(expectedBounds.min.x, 3);
        expect(actualBounds.max.x).toBeCloseTo(expectedBounds.max.x, 3);
        expect(actualBounds.min.y).toBeCloseTo(expectedBounds.min.y, 3);
        expect(actualBounds.max.y).toBeCloseTo(expectedBounds.max.y, 3);
        expect(actualBounds.min.z).toBeCloseTo(expectedBounds.min.z, 3);
        expect(actualBounds.max.z).toBeCloseTo(expectedBounds.max.z, 3);
        expectConstructionArea(actualBounds);
        if (changed) {
          const expectedPart = transformedPartBoxBounds(next, changed);
          const actualPart = currentImportedInstanceBounds(changed.id, webgl);
          expect(actualPart.min.x).toBeCloseTo(expectedPart.min.x, 3);
          expect(actualPart.max.x).toBeCloseTo(expectedPart.max.x, 3);
          expect(actualPart.min.z).toBeCloseTo(expectedPart.min.z, 3);
          expect(actualPart.max.z).toBeCloseTo(expectedPart.max.z, 3);
          const area = constructionArea(actualBounds);
          expect(area.minX).toBeLessThanOrEqual(actualPart.min.x);
          expect(area.maxX).toBeGreaterThanOrEqual(actualPart.max.x);
          expect(area.minZ).toBeLessThanOrEqual(actualPart.min.z);
          expect(area.maxZ).toBeGreaterThanOrEqual(actualPart.max.z);
        }
        expectCameraPose(camera);
      };

      const tilted = transformed(new Vector3(90, 12, -70), [38, 0, -27], false);
      const added = { ...model, instances: [...model.instances, tilted] };
      await renderStep(added, tilted);

      const tiltedAndMirrored = transformed(new Vector3(-150, -8, 130), [-31, 19, 42], true);
      const moved = { ...added, instances: added.instances.map(instance =>
        instance.id === "transformed" ? tiltedAndMirrored : instance) };
      await renderStep(moved, tiltedAndMirrored);

      await renderStep({ ...moved, instances: moved.instances.filter(instance => instance.id !== "transformed") });
      const restoredBounds = currentImportedBounds(webgl);
      expect(restoredBounds.min.x).toBeCloseTo(originalBounds.min.x, 3);
      expect(restoredBounds.max.x).toBeCloseTo(originalBounds.max.x, 3);
      expect(restoredBounds.min.y).toBeCloseTo(originalBounds.min.y, 3);
      expect(restoredBounds.max.y).toBeCloseTo(originalBounds.max.y, 3);
      expect(restoredBounds.min.z).toBeCloseTo(originalBounds.min.z, 3);
      expect(restoredBounds.max.z).toBeCloseTo(originalBounds.max.z, 3);
    });
  }

  it("applies the latest instruction focus after asynchronous preparation and reuses the software scene on toggles and steps", async () => {
    const model = engineFixture(4, 3), original = structuredClone(model);
    const props = { projectId: "focus", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-1x2" as const, selectedColor: "#fff", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} instructionFocusIds={new Set([model.instances[0].id])} />));
    const current = new Set([model.instances[1].id]);
    act(() => root.render(<BuilderCanvas {...props} instructionFocusIds={current} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    flushFrame();
    const scene = observed.scene!, positions = scene.positions;
    expect(scene.instructionColors).toBeDefined();
    const display = [...scene.instructionColors!];
    act(() => root.render(<BuilderCanvas {...props} instructionFocusIds={new Set()} />));
    expect(scene.instructionColors).not.toEqual(display);
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(scene.instructionColors).toBeUndefined();
    const cumulative = { ...model, instances: model.instances.slice(0, 2) };
    act(() => root.render(<BuilderCanvas {...props} imported={cumulative} instructionFocusIds={current} />));
    expect(observed.scene).toBe(scene); expect(scene.positions).toBe(positions);
    expect(observed.preparations).toBe(1); expect(scene.transformedTriangles).toBe(0);
    expect(scene.instructionColors).toBeDefined();
    expect(model).toEqual(original);
  });
  it("keeps floating diagnostics enabled and recalculates them after switching projects", () => {
    const props = { projectId: "floating-first", bricks: [{ id: "air", type: "brick-1x2" as const, color: "#fff", x: 0, y: 3, z: 0, rotation: 0 }],
      selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Schwebewarnung anzeigen']")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(element.querySelector("[data-testid='floating-warning']")).toBeNull();
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='floating-warning']")?.textContent).toContain("1 Teil");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(element.querySelector("[data-testid='floating-warning']")).toBeNull();

    act(() => toggle.click());
    expect(element.querySelector("[data-testid='floating-warning']")?.textContent).toContain("1 Teil");
    const grounded = [{ id: "grounded", type: "brick-1x2" as const, color: "#fff", x: 0, y: 0, z: 0, rotation: 0 }];
    act(() => root.render(<BuilderCanvas {...props} projectId="floating-second" bricks={grounded} />));
    expect(element.querySelector<HTMLButtonElement>("[aria-label='Schwebewarnung anzeigen']")?.getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='floating-warning']")).toBeNull();
    const hovering = [{ id: "air-again", type: "brick-1x2" as const, color: "#fff", x: 0, y: 4, z: 0, rotation: 0 }];
    act(() => root.render(<BuilderCanvas {...props} projectId="floating-second" bricks={hovering} />));
    expect(element.querySelector("[data-testid='floating-warning']")?.textContent).toContain("1 Teil");
  });
  it("returns to the view in which the project was left", async () => {
    localStorage.removeItem("brickbuilder-project-views");
    const props = { bricks: [], imported: engineFixture(1, 3), selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "view" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(), rememberView: true };
    const saved = (id: string) => readProjectView(id).camera;
    await act(async () => root.render(<BuilderCanvas {...props} projectId="left" />));
    await act(async () => root.render(<BuilderCanvas {...props} projectId="other" />));
    // Untouched, only the direction is kept, so that the whole model fits on any screen.
    expect(saved("left")).toEqual({ theta: expect.any(Number), phi: expect.any(Number) });
    const camera = { theta: 1.5, phi: 0.6, distance: 44, target: [1, 2, 3] as [number, number, number] };
    saveProjectView("left", { camera });
    await act(async () => root.render(<BuilderCanvas {...props} projectId="left" />));
    await act(async () => root.render(<BuilderCanvas {...props} projectId="other" />));
    expect(saved("left")).toEqual(camera);
    localStorage.removeItem("brickbuilder-project-views");
  });
  it("places notices in the given host and leads to the floating parts", async () => {
    const brick = (id: string, x: number, y: number) =>
      ({ id, type: "brick-1x2" as const, color: "#fff", x, y, z: 0, rotation: 0 });
    const noticeHost = document.createElement("div");
    const onInspectPart = vi.fn();
    const props = { bricks: [brick("air-1", 0, 3), brick("air-2", 6, 5)], selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "view" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
      showFloatingWarnings: true, noticeHost, onInspectPart };
    await act(async () => root.render(<BuilderCanvas {...props} selectedId={null} />));
    expect(element.querySelector("[data-testid='floating-warning']")).toBeNull();
    const click = (id: string) => act(async () =>
      noticeHost.querySelector<HTMLButtonElement>(`[data-testid='${id}']`)!.click());
    await click("button-floating-warning-show");
    expect(onInspectPart).toHaveBeenLastCalledWith("air-1");
    await act(async () => root.render(<BuilderCanvas {...props} selectedId="air-1" />));
    expect(noticeHost.textContent).toContain("1 / 2");
    await click("button-floating-warning-previous");
    expect(onInspectPart).toHaveBeenLastCalledWith("air-2");
  });
  it("collects what the view marks in a labelled menu and announces the current state", () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(element.querySelector("[aria-label='Verbindungsvorschau anzeigen']")).toBeNull();
    expect(element.querySelector("[data-testid='connection-preview-range']")).toBeNull();
    const menu = element.querySelector<HTMLButtonElement>("[data-testid='button-canvas-display']")!;
    const options = element.querySelector<HTMLElement>("#canvas-display-options")!;
    expect(menu.textContent).toBe("Anzeige");
    expect(options.hidden).toBe(true);
    act(() => menu.click());
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    for (const [label, name, initial, text] of [
      ["Kollisionswarnung anzeigen", "Kollisionswarnung", false, "Kollisionen"],
      ["Schwebewarnung anzeigen", "Schwebewarnung", false, "Schwebende Teile"],
      ["Verbindungen anzeigen", "Verbindungen", true, "Verbindungen"],
    ] as const) {
      const toggle = element.querySelector<HTMLButtonElement>(`[aria-label='${label}']`)!;
      expect(options.contains(toggle)).toBe(true);
      expect(toggle.textContent).toBe(text);
      expect(toggle.querySelector("svg")).not.toBeNull();
      expect(toggle.getAttribute("aria-pressed")).toBe(String(initial));
      act(() => toggle.click());
      expect(options.hidden).toBe(false);
      expect(element.querySelector("[data-testid='construction-toggle-toast']")?.textContent).toBe(`${name} ${initial ? "inaktiv" : "aktiv"}`);
      act(() => toggle.click());
      expect(toggle.getAttribute("aria-pressed")).toBe(String(initial));
      expect(element.querySelector("[data-testid='construction-toggle-toast']")?.textContent).toBe(`${name} ${initial ? "aktiv" : "inaktiv"}`);
    }
    // A tap anywhere else only closes the menu.
    const reached = vi.fn();
    element.addEventListener("pointerdown", reached);
    act(() => { element.querySelector("canvas, svg")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(options.hidden).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    element.removeEventListener("pointerdown", reached);
  });
  it("offers the display menu with the edges in every mode", () => {
    const onEdgeModeChange = vi.fn();
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      edgeMode: "off" as const, onEdgeModeChange, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    const edge = (mode: string) => element.querySelector<HTMLButtonElement>(`[data-testid='button-edges-${mode}']`)!;
    const switches = () => [...element.querySelectorAll("#canvas-display-options > button")].map(button => button.textContent);
    for (const [toolMode, expected] of [
      ["view", ["Kollisionen", "Schwebende Teile"]],
      ["build", ["Verbindungen", "Kollisionen", "Schwebende Teile"]],
      ["delete", ["Kollisionen", "Schwebende Teile"]],
    ] as const) {
      act(() => root.render(<BuilderCanvas {...props} toolMode={toolMode} />));
      expect(element.querySelectorAll("[data-testid='button-canvas-display']")).toHaveLength(1);
      expect(switches()).toEqual(expected);
      expect([edge("off"), edge("thin"), edge("thin-white")].map(button => button.textContent)).toEqual(["Aus", "Schwarz", "Weiß"]);
    }
    expect(edge("off").getAttribute("aria-pressed")).toBe("true");
    act(() => edge("thin-white").click());
    expect(onEdgeModeChange).toHaveBeenCalledWith("thin-white");
    act(() => root.render(<BuilderCanvas {...props} toolMode="view" edgeMode="thin-white" />));
    expect(edge("thin-white").getAttribute("aria-pressed")).toBe("true");
    // The instruction preview has no switches of its own.
    act(() => root.render(<BuilderCanvas {...props} toolMode="view" showConstructionControls={false} showViewTapToggle={false} />));
    expect(element.querySelector("[data-testid='button-canvas-display']")).toBeNull();
  });
  it("keeps the multi-selection control in the canvas row for every selection-mode state", () => {
    const onToggleGroupSelection = vi.fn();
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(), onToggleGroupSelection };
    act(() => root.render(<BuilderCanvas {...props} />));

    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-group-selection']")!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-label")).toBe("Mehrfachauswahl öffnen");
    expect(toggle.parentElement?.getAttribute("data-testid")).toBe("construction-controls");
    expect(element.querySelector("[data-testid='button-move-connected-above']")).toBeNull();
    expect(toggle.querySelector("svg")).not.toBeNull();
    act(() => toggle.click());
    expect(onToggleGroupSelection).toHaveBeenCalledOnce();
    act(() => root.render(<BuilderCanvas {...props} showConstructionControls={false} />));
    expect(element.querySelector("[data-testid='button-group-selection']")).not.toBeNull();

    act(() => root.render(<BuilderCanvas {...props} toolMode="build" />));
    expect(element.querySelector("[data-testid='button-group-selection']")).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} toolMode="view" />));
    expect(element.querySelector("[data-testid='button-group-selection']")).toBeNull();
  });
  it("defaults direct multi-selection off and toggles selected parts from canvas taps when enabled", async () => {
    const { props, point, model } = await mount("select");
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-multiselect-on-tap']")!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.querySelector("svg")).not.toBeNull();
    expect(toggle.classList.contains("border-border")).toBe(true);
    expect(toggle.classList.contains("bg-card/95")).toBe(true);

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.classList.contains("border-primary")).toBe(true);
    expect(element.querySelector("[data-testid='construction-toggle-toast']")?.textContent)
      .toBe("Direkte Mehrfachauswahl aktiv: Teile antippen zum Hinzufügen oder Entfernen");

    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onToggleSelection).toHaveBeenCalledWith(model.instances[0].id);
    expect(props.onSelect).not.toHaveBeenCalled();
  });
  it("keeps icon toggle gestures from starting a canvas camera gesture", async () => {
    await mount("select");
    const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
    const capturePointer = vi.mocked(host.setPointerCapture);
    capturePointer.mockClear();

    pointerOn(toggle, "pointerdown", 120, 150);
    pointerOn(toggle, "pointermove", 180, 150);
    pointerOn(toggle, "pointerup", 180, 150);

    expect(capturePointer).not.toHaveBeenCalled();

    const multiSelectionToggle = element.querySelector<HTMLButtonElement>("[data-testid='button-group-selection']")!;
    pointerOn(multiSelectionToggle, "pointerdown", 120, 150);
    pointerOn(multiSelectionToggle, "pointermove", 180, 150);
    pointerOn(multiSelectionToggle, "pointerup", 180, 150);
    expect(capturePointer).not.toHaveBeenCalled();
  });
  it("shows collisions on demand and recalculates after moving and deleting parts", async () => {
    const brick: Brick = { id: "a", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
    const props = { bricks: [brick, { ...brick, id: "b" }], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("2 Teile kollidieren");
    await act(async () => root.render(<BuilderCanvas {...props} bricks={[brick, { ...brick, id: "b", x: 10 }]} />));
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent).toBe("Keine Kollisionen erkannt");
    await act(async () => root.render(<BuilderCanvas {...props} bricks={[brick]} />));
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent).toBe("Keine Kollisionen erkannt");
    act(() => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
  });
  it("keeps rounded legal imported contacts out of the collision count after edits", async () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onInspectPart: vi.fn(), onPlace: vi.fn() };
    const model = contactStack("3003", "3001", "rounded");
    model.instances[0].part.name = "Catalog square brick";
    model.instances[1].part.name = "";
    await act(async () => root.render(<BuilderCanvas {...props} imported={model} />));
    await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent)
      .toBe("Keine Kollisionen erkannt");
    expect(element.querySelector("[data-testid='collision-uncertain-parts']")).toBeNull();
    // Genuinely missing geometry must still expose selectable uncertain parts.
    const incomplete = { ...model, instances: model.instances.map(instance => ({
      ...instance, part: { ...instance.part, status: "missing" as const },
    })) };
    await act(async () => root.render(<BuilderCanvas {...props} imported={incomplete} />));
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent)
      .toBe("Keine Kollisionen gefunden · einige Teile ließen sich nicht sicher prüfen");
    const uncertainParts = [...element.querySelectorAll<HTMLButtonElement>("[data-testid='uncertain-collision-part']")];
    expect(uncertainParts).toHaveLength(2);
    expect(uncertainParts.map(button => button.textContent).sort()).toEqual(["3001", "3003"]);
    expect(element.querySelector("[data-testid='collision-uncertain-parts']")?.textContent).toContain("2 Teile");
    await act(async () => uncertainParts[0].click());
    expect(props.onInspectPart).toHaveBeenCalledWith(uncertainParts[0].dataset.uncertainPartId);
    await act(async () => uncertainParts[1].click());
    expect(props.onInspectPart).toHaveBeenLastCalledWith(uncertainParts[1].dataset.uncertainPartId);
    expect(props.onSelect).not.toHaveBeenCalled();
    const collidingModel = contactStack("3003", "3001", "rounded", 2.5);
    collidingModel.instances[0].part.name = "Catalog square brick";
    collidingModel.instances[1].part.name = "";
    await act(async () => root.render(<BuilderCanvas {...props} imported={collidingModel} />));
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("2 Teile kollidieren");
    const pair = element.querySelector<HTMLButtonElement>("[data-testid='collision-pair']")!;
    expect(pair.textContent?.split(" ↔ ").sort()).toEqual(["3001", "Catalog square brick (3003)"]);
    expect(pair.title.split(" ↔ ").sort()).toEqual(["3001", "Catalog square brick (3003)"]);
    await act(async () => root.render(<BuilderCanvas {...props} imported={contactStack("3003", "3001", "rounded")} />));
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent)
      .toBe("Keine Kollisionen erkannt");
  });
  it("keeps repeated imported collision parts distinct when names are blank or differ", async () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    const cases = [
      { names: ["", ""] as const, labels: ["3001 #1", "3001 #2"] },
      { names: ["", "Named catalog part"] as const, labels: ["3001 #1", "Named catalog part (3001) #2"] },
      { names: ["First catalog name", "Second catalog name"] as const,
        labels: ["First catalog name (3001) #1", "Second catalog name (3001) #2"] },
    ];

    for (const [index, { names, labels }] of cases.entries()) {
      const model = contactStack("3001", "3001", "rounded", 2.5);
      model.instances.forEach((instance, partIndex) => { instance.part.name = names[partIndex]; });
      await act(async () => root.render(<BuilderCanvas {...props} projectId={`repeated-imported-collision-${index}`} imported={model} />));
      const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
      if (toggle.getAttribute("aria-pressed") !== "true") await act(async () => toggle.click());

      const pair = element.querySelector<HTMLButtonElement>("[data-testid='collision-pair']")!;
      expect(pair.textContent?.split(" ↔ ").sort()).toEqual(labels);
      expect(pair.title.split(" ↔ ").sort()).toEqual(labels);
      expect(pair.textContent?.split(" ↔ ").every(label => label.includes("3001"))).toBe(true);
      expect(pair.textContent).toContain("#1");
      expect(pair.textContent).toContain("#2");
    }
  });
  it("shows each imported part ID when colliding catalog names match", async () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    const model = contactStack("3003", "3001", "rounded", 2.5);
    model.instances.forEach(instance => { instance.part.name = "Shared catalog name"; });
    await act(async () => root.render(
      <BuilderCanvas {...props} projectId="same-catalog-name-different-ids" imported={model} />,
    ));
    await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());

    const pair = element.querySelector<HTMLButtonElement>("[data-testid='collision-pair']")!;
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent)
      .toContain("2 Teile kollidieren");
    expect(pair.textContent?.split(" ↔ ").sort()).toEqual([
      "Shared catalog name (3001)",
      "Shared catalog name (3003)",
    ]);
    expect(pair.title.split(" ↔ ").sort()).toEqual([
      "Shared catalog name (3001)",
      "Shared catalog name (3003)",
    ]);
  });
  it("numbers only repeated imported parts in confirmed pairs as collision results change", async () => {
    const props = { projectId: "partial-repeated-imported-collisions", bricks: [], selectedId: null,
      selectedType: "brick-1x2" as const, selectedColor: "#fff", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    const source = contactStack("3001", "3001", "rounded", 2.5);
    const instanceIds = Array.from({ length: 6 }, (_, index) => `same-part-${index}`);
    const modelWithPairs = (pairs: [number, number][]) => {
      const pairByInstance = new Map<number, { pairIndex: number; partIndex: number }>();
      pairs.forEach(([first, second], pairIndex) => {
        pairByInstance.set(first, { pairIndex, partIndex: 0 });
        pairByInstance.set(second, { pairIndex, partIndex: 1 });
      });
      const instances = instanceIds.map((id, index) => {
        const pair = pairByInstance.get(index);
        const sourcePart = source.instances[pair?.partIndex ?? 0];
        const matrix = [...sourcePart.matrix] as typeof sourcePart.matrix;
        matrix[3] += pair ? pair.pairIndex * 500 : 2000 + index * 1000;
        return { ...sourcePart, id, matrix, part: { ...sourcePart.part, name: "" } };
      });
      return { ...source, instances };
    };
    const renderModel = async (model: ImportedModel) => {
      await act(async () => root.render(<BuilderCanvas {...props} imported={model} />));
      const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
      if (toggle.getAttribute("aria-pressed") !== "true") await act(async () => toggle.click());
      return [...element.querySelectorAll<HTMLButtonElement>("[data-testid='collision-pair']")];
    };

    const firstPairs = await renderModel(modelWithPairs([[1, 2], [3, 4]]));
    expect(firstPairs).toHaveLength(2);
    expect(firstPairs.map(pair => [pair.dataset.collisionPairA, pair.dataset.collisionPairB])).toEqual([
      [instanceIds[1], instanceIds[2]],
      [instanceIds[3], instanceIds[4]],
    ]);
    expect(firstPairs.map(pair => pair.textContent)).toEqual([
      "3001 #1 ↔ 3001 #2",
      "3001 #3 ↔ 3001 #4",
    ]);

    const changedPairs = await renderModel(modelWithPairs([[0, 5]]));
    expect(changedPairs).toHaveLength(1);
    expect([changedPairs[0].dataset.collisionPairA, changedPairs[0].dataset.collisionPairB])
      .toEqual([instanceIds[0], instanceIds[5]]);
    expect(changedPairs[0].textContent).toBe("3001 #1 ↔ 3001 #2");
  });
  it("drags the collision notice by its grip without capturing a canvas gesture", async () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    await act(async () => root.render(<BuilderCanvas {...props} />));
    await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    const panel = element.querySelector<HTMLElement>("[data-testid='collision-warning']")!;
    panel.getBoundingClientRect = () => ({ left: 100, top: 120, width: 300, height: 170 } as DOMRect);
    const host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    const capture = vi.fn();
    host.setPointerCapture = capture;
    const grip = panel.querySelector<HTMLElement>("[data-testid='button-move-collision-panel']")!;
    const pointer = (type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerId: { value: 7 }, clientX: { value: x }, clientY: { value: y } });
      (type === "pointerdown" ? grip : window).dispatchEvent(event);
    };
    await act(async () => {
      pointer("pointerdown", 100, 120);
      pointer("pointermove", 200, 220);
      pointer("pointerup", 200, 220);
    });
    expect(panel.classList.contains("is-positioned")).toBe(true);
    expect(panel.style.left).toBe("200px");
    expect(panel.style.top).toBe("220px");
    expect(capture).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
  });
  it("dismisses the collision notice outside without disabling marks and reopens only for toggles or edits", async () => {
    const brick: Brick = { id: "a", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
    const props = { bricks: [brick, { ...brick, id: "b" }], selectedId: null,
      selectedType: "brick-1x2" as const, selectedColor: "#fff", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    const toggle = () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
    const notice = () => element.querySelector<HTMLElement>("[data-testid='collision-warning']");
    await act(async () => toggle().click());
    expect(notice()?.textContent).toContain("2 Teile kollidieren");
    pointerOn(notice()!, "pointerdown", 30, 30);
    expect(notice()).not.toBeNull();
    pointerOn(document.body, "pointerdown", 10, 10);
    expect(notice()).toBeNull();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await act(async () => root.render(<BuilderCanvas {...props} selectedId="a" darkMode />));
    expect(notice()).toBeNull();
    await act(async () => root.render(<BuilderCanvas {...props} bricks={[brick, { ...brick, id: "b", x: 10 }]} />));
    expect(notice()?.textContent).toContain("Keine Kollisionen erkannt");
    pointerOn(document.body, "pointerdown", 10, 10);
    expect(notice()).toBeNull();
    await act(async () => toggle().click());
    await act(async () => toggle().click());
    expect(notice()).not.toBeNull();
  });
  it("keeps a dismissed pending collision notice closed when worker progress and results arrive", async () => {
    const workers: WorkerStub[] = [];
    class WorkerStub {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror = null; onmessageerror = null; requestId = 0;
      constructor() { workers.push(this); }
      postMessage(data: { requestId: number }) { this.requestId = data.requestId; }
      terminate() {}
    }
    vi.stubGlobal("Worker", WorkerStub);
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const,
      selectedColor: "#fff", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    expect(element.querySelector("[data-testid='collision-warning']")).not.toBeNull();
    pointerOn(document.body, "pointerdown", 10, 10);
    const worker = workers[0];
    await act(async () => {
      worker.onmessage?.({ data: { requestId: worker.requestId, progress: { phase: "checking", percent: 50 } } } as MessageEvent);
      worker.onmessage?.({ data: { requestId: worker.requestId, boxes: [], uncertain: false, uncertainIds: [] } } as MessageEvent);
    });
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
  });
  it("retains a project worker and ignores stale requests after edits, disabling or project changes", async () => {
    const workers: {
      onmessage: ((event: MessageEvent) => void) | null;
      terminated: boolean;
    }[] = [];
    const drawOverlay = vi.spyOn(ConnectionOverlay.prototype, "draw");
    class WorkerStub {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal("Worker", WorkerStub);
    const props = { projectId: "first-project", bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
    act(() => toggle.click());
    expect(workers).toHaveLength(1);

    const sendProgress = (worker: typeof workers[number], percent: number, requestId = 1) => {
      act(() => worker.onmessage?.({ data: { requestId, progress: { phase: "checking", percent } } } as MessageEvent));
    };
    sendProgress(workers[0], 42);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("42 %");
    expect(element.querySelector<HTMLProgressElement>("progress[aria-label='Fortschritt der Kollisionsprüfung']")?.value).toBe(42);

    const bricks = ["new", "peer"].map(id => ({ id, type: "brick-1x2" as const, color: "#fff", x: 0, y: 0, z: 0, rotation: 0 as const }));
    act(() => root.render(<BuilderCanvas {...props} bricks={bricks} />));
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
    sendProgress(workers[0], 91);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("0 %");
    sendProgress(workers[0], 18, 2);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("18 %");

    act(() => toggle.click());
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    expect(workers[0].terminated).toBe(false);
    act(() => toggle.click());
    expect(workers).toHaveLength(1);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("0 %");
    sendProgress(workers[0], 99, 2);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("0 %");
    await act(async () => workers[0].onmessage?.({ data: {
      requestId: 3, uncertain: true, boxes: bricks.map(part => [part.id, [-0.5, 0, -1], [0.5, 1.2, 1]]),
      pairs: [["new", "peer"]], uncertainIds: ["new"],
    } } as MessageEvent));
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("2 Teile kollidieren");
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("Einige Teile ließen sich nicht sicher prüfen");
    expect(element.querySelectorAll("[data-testid='collision-pair']")).toHaveLength(1);
    expect(element.querySelector("[data-testid='collision-pair']")?.getAttribute("data-collision-pair-a")).toBe("new");
    expect(element.querySelector("[data-testid='collision-pair']")?.getAttribute("data-collision-pair-b")).toBe("peer");
    expect(element.querySelector("[data-testid='uncertain-collision-part']")?.getAttribute("data-uncertain-part-id")).toBe("new");
    act(() => root.render(<BuilderCanvas {...props} bricks={bricks} projectId="second-project"
      warningRefreshRevision={1} toolMode="view" />));
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(element.querySelector("[data-testid='collision-pair']")).toBeNull();
    expect(element.querySelector("[data-testid='uncertain-collision-part']")).toBeNull();
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    sendProgress(workers[0], 87, 3);
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    sendProgress(workers[1], 25);
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    expect(element.querySelector("[data-testid='colliding-notice']")).toBeNull();
    await act(async () => workers[1].onmessage?.({ data: {
      requestId: 1, boxes: bricks.map(part => [part.id, [-0.5, 0, -1], [0.5, 1.2, 1]]),
      pairs: [["new", "peer"]], uncertain: false, uncertainIds: [],
    } } as MessageEvent));
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    flushFrame();
    const overlay = drawOverlay.mock.contexts.at(-1) as ConnectionOverlay;
    expect(overlay.collisions.has("new")).toBe(true);
    // Outside the selection mode one line explains the outlines and leads to the first pair.
    expect(element.querySelector("[data-testid='colliding-notice']")?.textContent).toContain("2 Teile kollidieren");
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-colliding-notice-show']")!.click());
    expect(props.onSelect).toHaveBeenLastCalledWith("new");
    act(() => root.render(<BuilderCanvas {...props} bricks={bricks} projectId="second-project"
      warningRefreshRevision={1} toolMode="select" />));
    expect(element.querySelector("[data-testid='colliding-notice']")).toBeNull();
    expect(element.querySelector("[data-testid='collision-warning']")).not.toBeNull();
    expect(element.querySelector("[data-testid='collision-pair']")).not.toBeNull();
    pointerOn(document.body, "pointerdown", 10, 10);
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} bricks={bricks} projectId="second-project"
      warningRefreshRevision={1} toolMode="view" />));
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} bricks={bricks} projectId="second-project"
      warningRefreshRevision={1} toolMode="select" />));
    expect(element.querySelector("[data-testid='collision-warning']")).not.toBeNull();
    expect(element.querySelector("[data-testid='collision-pair']")).not.toBeNull();

    const thirdProject: Brick[] = [{ ...bricks[0], id: "third-project-part" }];
    act(() => root.render(<BuilderCanvas {...props} bricks={thirdProject} projectId="third-project"
      warningRefreshRevision={2} toolMode="view" />));
    expect(workers).toHaveLength(3);
    expect(workers[1].terminated).toBe(true);
    expect(element.querySelector("[data-testid='collision-pair']")).toBeNull();
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    sendProgress(workers[1], 99);
    await act(async () => workers[1].onmessage?.({ data: {
      requestId: 1, boxes: bricks.map(part => [part.id, [-0.5, 0, -1], [0.5, 1.2, 1]]),
      pairs: [["new", "peer"]], uncertain: true, uncertainIds: ["new"],
    } } as MessageEvent));
    expect(element.querySelector("[data-testid='collision-warning']")).toBeNull();
    expect(element.querySelector("[data-testid='collision-pair']")).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} bricks={thirdProject} projectId="third-project"
      warningRefreshRevision={2} toolMode="select" />));
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("0 %");
    sendProgress(workers[2], 40);
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("40 %");
  });
  it("restarts enabled collision and floating warnings when a project canvas is recreated", async () => {
    const workers: {
      onmessage: ((event: MessageEvent) => void) | null;
      terminated: boolean;
    }[] = [];
    class WorkerStub {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal("Worker", WorkerStub);
    const shared = {
      bricks: [] as Brick[],
      selectedId: null,
      selectedType: "brick-1x2" as const,
      selectedColor: "#fff",
      toolMode: "select" as const,
      showCollisionWarnings: true,
      showFloatingWarnings: true,
      warningRefreshRevision: 0,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
    };
    const first = [{ id: "first-air", type: "brick-1x2" as const, color: "#fff", x: 0, y: 3, z: 0, rotation: 0 }];
    await act(async () => root.render(<BuilderCanvas key="first" {...shared} projectId="first-project" bricks={first} />));
    expect(workers).toHaveLength(1);
    expect(element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")?.getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector<HTMLButtonElement>("[aria-label='Schwebewarnung anzeigen']")?.getAttribute("aria-pressed")).toBe("true");

    const second: Brick[] = [
      { id: "collision-a", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "collision-b", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-air", type: "brick-1x2", color: "#fff", x: 4, y: 3, z: 0, rotation: 0 },
    ];
    await act(async () => root.render(<BuilderCanvas key="second" {...shared} warningRefreshRevision={1}
      projectId="second-project" bricks={second} />));
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(element.querySelector("[data-testid='floating-warning']")?.textContent).toContain("1 Teil");
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("0 %");

    await act(async () => workers[1].onmessage?.({ data: {
      requestId: 1,
      boxes: [
        ["collision-a", [-0.5, 0, -1], [0.5, 1.2, 1]],
        ["collision-b", [-0.5, 0, -1], [0.5, 1.2, 1]],
      ],
      pairs: [["collision-a", "collision-b"]],
      uncertain: false,
      uncertainIds: [],
    } } as MessageEvent));
    expect(element.querySelector("[data-testid='collision-warning']")?.textContent).toContain("2 Teile kollidieren");
    expect(element.querySelector("[data-testid='collision-pair']")).not.toBeNull();
  });
  it("lists and navigates confirmed collision pairs, focuses exact occurrences, and syncs across edits, undo/redo and project switches", async () => {
    const first: Brick = { id: "b1", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
    const second: Brick = { id: "b2", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
    const third: Brick = { id: "b3", type: "brick-2x4", color: "#fff", x: 20, y: 0, z: 0, rotation: 0 };
    const fourth: Brick = { id: "b4", type: "brick-2x2", color: "#fff", x: 20, y: 0, z: 0, rotation: 0 };
    const onInspectParts = vi.fn();
    const onInspectPart = vi.fn();
    const props = {
      projectId: "pair-navigation",
      bricks: [first, second, third, fourth],
      selectedId: null as string | null,
      selectedIds: [] as string[],
      selectedType: "brick-1x2" as const,
      selectedColor: "#fff",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onInspectPart,
      onInspectParts,
      onPlace: vi.fn(),
    };
    const render = async (overrides: Partial<typeof props> = {}) => {
      await act(async () => root.render(<BuilderCanvas {...props} {...overrides} />));
    };
    await render();
    const toggle = element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!;
    await act(async () => toggle.click());

    const pairButtons = () => [...element.querySelectorAll<HTMLButtonElement>("[data-testid='collision-pair']")];
    expect(pairButtons()).toHaveLength(2);
    expect(pairButtons().map(button => button.textContent)).toEqual([
      "Schmaler Stein (3004) #1 ↔ Schmaler Stein (3004) #2",
      "Klassischer Stein (3001) ↔ Quadratischer Stein (3003)",
    ]);
    expect(pairButtons()[0].title).toBe("Schmaler Stein (3004) #1 ↔ Schmaler Stein (3004) #2");
    expect(pairButtons()[0].getAttribute("aria-label"))
      .toBe("Kollisionspaar prüfen: Schmaler Stein (3004) #1 und Schmaler Stein (3004) #2");
    expect(element.querySelector("[data-testid='collision-uncertain-parts']")).toBeNull();

    // Selecting the first pair inspects both exact occurrences, focuses camera, and keeps warning panel open.
    await act(async () => pairButtons()[0].click());
    expect(onInspectParts).toHaveBeenLastCalledWith(["b1", "b2"]);
    expect(pairButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='collision-pair-position']")?.textContent).toBe("1 / 2");
    expect(element.querySelector("[data-testid='collision-warning']")).not.toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const firstTargetX = observed.cameraPose!.target[0];

    // Next / Previous buttons step between pairs without losing warning state.
    await act(async () => element.querySelector<HTMLButtonElement>("[data-testid='button-collision-pair-next']")!.click());
    expect(onInspectParts).toHaveBeenLastCalledWith(["b3", "b4"]);
    expect(pairButtons()[1].getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='collision-pair-position']")?.textContent).toBe("2 / 2");
    expect(observed.cameraPose!.target[0]).toBeGreaterThan(firstTargetX + 10);

    await act(async () => element.querySelector<HTMLButtonElement>("[data-testid='button-collision-pair-prev']")!.click());
    expect(onInspectParts).toHaveBeenLastCalledWith(["b1", "b2"]);
    expect(pairButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='collision-pair-position']")?.textContent).toBe("1 / 2");

    // Moving b1 away clears the first pair; only the second pair remains selectable.
    let history = createHistory({ ...createEmptyDocument("Pairs"), bricks: [first, second, third, fourth] });
    history = commit(history, { ...history.document, bricks: [{ ...first, x: -10 }, second, third, fourth] });
    await render({ bricks: history.document.bricks });
    expect(pairButtons()).toHaveLength(1);
    expect(pairButtons()[0].dataset.collisionPairA).toBe("b3");
    expect(pairButtons()[0].dataset.collisionPairB).toBe("b4");
    expect(pairButtons()[0].getAttribute("aria-pressed")).toBe("false");

    // Undo restores the first pair; redo clears it again.
    history = undo(history);
    await render({ bricks: history.document.bricks });
    expect(pairButtons()).toHaveLength(2);
    history = redo(history);
    await render({ bricks: history.document.bricks });
    expect(pairButtons()).toHaveLength(1);

    // Deleting b4 clears all confirmed pairs; no stale pairs remain.
    await render({ bricks: [{ ...first, x: -10 }, second, third] });
    expect(pairButtons()).toHaveLength(0);
    expect(element.querySelector("[data-testid='collision-pairs']")).toBeNull();
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent)
      .toBe("Keine Kollisionen erkannt");

    // Switching projects clears any previous pair state and loads the new project's pairs.
    await render({ projectId: "pair-navigation-two", bricks: [first, second] });
    expect(pairButtons()).toHaveLength(1);
    expect(pairButtons()[0].dataset.collisionPairA).toBe("b1");
    expect(pairButtons()[0].dataset.collisionPairB).toBe("b2");
    expect(pairButtons()[0].getAttribute("aria-pressed")).toBe("false");
  });
  it.each([
    ["en", "Show collision warnings", "Narrow brick (3004) #1 ↔ Narrow brick (3004) #2",
      "Inspect colliding pair Narrow brick (3004) #1 and Narrow brick (3004) #2"],
    ["de", "Kollisionswarnung anzeigen", "Schmaler Stein (3004) #1 ↔ Schmaler Stein (3004) #2",
      "Kollisionspaar prüfen: Schmaler Stein (3004) #1 und Schmaler Stein (3004) #2"],
  ] as const)("keeps collision pair names, IDs, and occurrences localized in %s", async (locale, toggleLabel, pairLabel, pairDescription) => {
    const previousLocale = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
    try {
      const first: Brick = { id: "collision-label-first", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 };
      const second: Brick = { ...first, id: "collision-label-second" };
      const props = {
        projectId: `collision-label-${locale}`,
        bricks: [first, second],
        selectedId: null,
        selectedType: "brick-1x2" as const,
        selectedColor: "#fff",
        toolMode: "select" as const,
        onMove: vi.fn(),
        onSelect: vi.fn(),
        onPlace: vi.fn(),
      };
      await act(async () => root.render(<BuilderCanvas {...props} />));
      await act(async () => element.querySelector<HTMLButtonElement>(`[aria-label="${toggleLabel}"]`)!.click());

      const pair = element.querySelector<HTMLButtonElement>("[data-testid='collision-pair']");
      expect(pair?.textContent).toBe(pairLabel);
      expect(pair?.title).toBe(pairLabel);
      expect(pair?.getAttribute("aria-label")).toBe(pairDescription);
    } finally {
      if (previousLocale === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      else localStorage.setItem(LANGUAGE_STORAGE_KEY, previousLocale);
    }
  });
  it("clears worker progress after failure and ignores later messages from that worker", async () => {
    const workers: {
      onmessage: ((event: MessageEvent) => void) | null;
      terminated: boolean;
    }[] = [];
    class WorkerStub {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminated = false;
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal("Worker", WorkerStub);
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    act(() => element.querySelector<HTMLButtonElement>("[aria-label='Kollisionswarnung anzeigen']")!.click());
    expect(workers).toHaveLength(1);

    const worker = workers[0];
    act(() => worker.onmessage?.({
      data: { requestId: 1, progress: { phase: "checking", percent: 42 } },
    } as MessageEvent));
    expect(element.querySelector<HTMLProgressElement>("progress[aria-label='Fortschritt der Kollisionsprüfung']")?.value).toBe(42);

    await act(async () => {
      worker.onmessage?.({
        data: { requestId: 1, error: { name: "Error", message: "simulated worker failure" } },
      } as MessageEvent);
    });
    expect(worker.terminated).toBe(false);
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent).toBe("Kollisionsprüfung nicht abgeschlossen");
    expect(element.querySelector("progress[aria-label='Fortschritt der Kollisionsprüfung']")).toBeNull();

    act(() => worker.onmessage?.({
      data: { requestId: 1, progress: { phase: "checking", percent: 91 } },
    } as MessageEvent));
    expect(element.querySelector("[data-testid='collision-warning'] [role='status']")?.textContent).toBe("Kollisionsprüfung nicht abgeschlossen");
    expect(element.querySelector("progress[aria-label='Fortschritt der Kollisionsprüfung']")).toBeNull();
  });
  it("keeps the multi-selection trigger visible while hiding other construction controls", () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(), showConstructionControls: false };
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(element.querySelector("[data-testid='construction-controls']")).not.toBeNull();
    expect(element.querySelector("[data-testid='button-group-selection']")).not.toBeNull();
    expect(element.querySelector("[data-testid='button-multiselect-on-tap']")).toBeNull();
    expect(element.querySelector("[aria-label='Verbindungen anzeigen']")).toBeNull();
    expect(element.querySelector("[aria-label='Verbindungsvorschau anzeigen']")).toBeNull();
    expect(element.querySelector("[aria-label='Kollisionswarnung anzeigen']")).toBeNull();
    expect(element.querySelector("[aria-label='Schwebewarnung anzeigen']")).toBeNull();
  });
  it("leaves out the connections while deleting and restores them afterwards", () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    const labels = ["Kollisionswarnung anzeigen", "Schwebewarnung anzeigen"];
    const connections = () => element.querySelector("[aria-label='Verbindungen anzeigen']");
    act(() => root.render(<BuilderCanvas {...props} />));
    for (const label of labels) expect(element.querySelector(`[aria-label='${label}']`)).not.toBeNull();
    expect(connections()).not.toBeNull();
    act(() => root.render(<BuilderCanvas {...props} toolMode="delete" />));
    expect(connections()).toBeNull();
    for (const label of labels) expect(element.querySelector(`[aria-label='${label}']`)).not.toBeNull();
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(connections()).not.toBeNull();
  });
  it("hides construction controls in view-only mode", () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "view" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    expect(element.querySelector("[data-testid='construction-controls']")).toBeNull();
    expect(element.querySelector("[aria-label='Verbindungen anzeigen']")).toBeNull();
    expect(element.querySelector("[aria-label='Verbindungsvorschau anzeigen']")).toBeNull();
    expect(element.querySelector("[aria-label='Drehgriffe anzeigen']")).toBeNull();
  });
  it("places the submodel menu in the warning row and keeps it mounted while open", () => {
    const props = { bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#fff",
      toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
      submodelActions: <button data-testid="synthetic-submodel-toggle">Submodels</button> };
    act(() => root.render(<BuilderCanvas {...props} />));
    const row = element.querySelector("[data-testid='construction-controls']")!;
    expect(row.contains(element.querySelector("[aria-label='Kollisionswarnung anzeigen']"))).toBe(true);
    expect(row.contains(element.querySelector("[data-testid='synthetic-submodel-toggle']"))).toBe(true);
    act(() => root.render(<BuilderCanvas {...props} showConstructionControls={false} />));
    expect(element.querySelector("[data-testid='synthetic-submodel-toggle']")).not.toBeNull();
    expect(element.querySelector("[aria-label='Kollisionswarnung anzeigen']")).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} toolMode="view" />));
    const viewToggle = element.querySelector("[data-testid='button-view-tap-select-toggle']")!;
    expect(viewToggle.parentElement!.contains(element.querySelector("[data-testid='synthetic-submodel-toggle']"))).toBe(true);
  });
  for (const webgl of [true, false]) {
    it(`drags a build preview onto plate studs without orbiting and commits the visible snap in ${webgl ? "WebGL" : "compatibility"} mode`, async () => {
      observed.webglEnabled = webgl;
      const snapshot = JSON.parse(new TextDecoder().decode(gunzipSync(
        readFileSync(resolve("public/parts/import-geometry-2026-10-31.bin")),
      )));
      const imported = connectionFixture(partLine("3795", 0, -8));
      const model = connectionFixture(partLine("3023b"));
      for (const item of [imported, model]) {
        item.resources = Object.fromEntries(snapshot.files.map((file: { path: string }) => [file.path, file]));
        item.instances.forEach(instance => { instance.part.status = "resolved"; });
      }
      const prepared: PreparedPart = {
        part: { id: "plate-1x2", packageId: "catalog", ldrawId: "3023b", name: "Plate 1 x 2",
          category: "Plates", keywords: [], file: "parts/3023b.dat" },
        model, bottom: localPartBounds(model, model.instances[0].reference)
          .clone().applyMatrix4(worldMatrix(model.instances[0].matrix)).min.y,
      };
      const onPlace = vi.fn();
      act(() => root.render(<BuilderCanvas bricks={[]} imported={imported} selectedId={null}
        selectedType="brick-1x2" selectedColor="#B40000" placementPreview={prepared}
        toolMode="build" onPlace={onPlace} onSelect={vi.fn()} onMove={vi.fn()} />));
      await act(async () => { await vi.waitFor(() => {
        if (webgl) expect(observed.scene3d?.getObjectByName("placement-preview")).toBeDefined();
        else expect(observed.scene).toBeDefined();
      }); });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();
      observed.camera!.updateMatrixWorld(true);
      const cameraPosition = observed.camera!.position.clone();
      const cameraQuaternion = observed.camera!.quaternion.clone();
      const project = (x: number, y: number, z: number) => {
        const point = new Vector3(x, y, z).project(observed.camera!);
        return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
      };
      const start = project(4, 0, 3), end = project(0.03, 0.4, 0.52);
      const search = vi.spyOn(snapping, "magneticConstructionTransform");
      const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
      pointer("pointerdown", start.x, start.y);
      pointer("pointermove", end.x, end.y);
      flushFrame();
      expect(onPlace).not.toHaveBeenCalled();
      expect(observed.camera!.position.equals(cameraPosition)).toBe(true);
      expect(observed.camera!.quaternion.equals(cameraQuaternion)).toBe(true);
      const snapped = search.mock.results.at(-1)!.value.transform;
      expect(snapped.contacts).toHaveLength(2);
      expect(snapped.matrix).toEqual([1, 0, 0, 0, 0, 1, 0, -16, 0, 0, 1, 10]);
      if (webgl) {
        const previewRoot = observed.scene3d!.getObjectByName("placement-preview") as Group;
        const mesh = previewRoot.children.find(child => child instanceof InstancedMesh) as InstancedMesh;
        const matrix = new Matrix4();
        mesh.getMatrixAt(0, matrix);
        expect(matrix.elements[12]).toBeCloseTo(0);
        expect(matrix.elements[13]).toBeCloseTo(0.8);
        expect(matrix.elements[14]).toBeCloseTo(0.5);
      } else {
        expect((fallbackRender.mock.lastCall![10] as { matrix: Affine }).matrix).toEqual(snapped.matrix);
      }
      pointer("pointerup", end.x, end.y);
      expect(onPlace).toHaveBeenCalledOnce();
      expect(onPlace.mock.calls[0][1]).toEqual(snapped.matrix);
      let document = placePreparedPart({ ...createEmptyDocument(), imported }, prepared, onPlace.mock.calls[0][0], "#B40000");
      const id = document.imported!.instances.at(-1)!.id;
      document = moveImported(document, id, onPlace.mock.calls[0][0], false, onPlace.mock.calls[0][1]);
      expect(snapping.activeConnections(document.imported!, id)).toHaveLength(2);
      onPlace.mockClear();
      pointer("pointerdown", start.x, start.y, 1);
      pointer("pointerdown", start.x + 40, start.y, 2);
      pointer("pointermove", start.x + 80, start.y + 30, 2);
      pointer("pointerup", start.x + 80, start.y + 30, 2);
      pointer("pointermove", end.x, end.y, 1);
      pointer("pointerup", end.x, end.y, 1);
      expect(observed.camera!.position.equals(cameraPosition)).toBe(false);
      expect(onPlace).not.toHaveBeenCalled();
      fallbackRender.mockRestore();
    });
    it(`shows a real LDraw placement preview without committing in ${webgl ? "WebGL" : "compatibility"} mode`, async () => {
      observed.webglEnabled = webgl;
      const snapshot = JSON.parse(new TextDecoder().decode(gunzipSync(
        readFileSync(resolve("public/parts/import-geometry-2026-10-31.bin")),
      )));
      const model = connectionFixture(partLine("3023b"));
      model.resources = Object.fromEntries(snapshot.files.map((file: { path: string }) => [file.path, file]));
      const source = model.instances[0];
      source.part.status = "resolved";
      const bottom = localPartBounds(model, source.reference)
        .clone().applyMatrix4(worldMatrix(source.matrix)).min.y;
      const prepared: PreparedPart = {
        part: { id: "plate-1x2", packageId: "catalog", ldrawId: "3023b", name: "Plate 1 x 2",
          category: "Plates", keywords: [], file: "parts/3023b.dat" },
        model, bottom,
      };
      const committedSnapshot = JSON.stringify(model.instances);
      const onPlace = vi.fn(), props = {
        projectId: `placement-preview-${webgl}`, bricks: [], imported: model, selectedId: null,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", selectedColorCode: "4",
        placementPreview: prepared, toolMode: "build" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace,
      };
      const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => { await vi.waitFor(() => {
        if (webgl) {
          expect(observed.scene3d?.getObjectByName("placement-preview")).toBeDefined();
          expect(observed.scene3d?.children.some(child =>
            child instanceof Group && child.name !== "placement-preview" && instanceIndex(child),
          )).toBe(true);
        } else {
          expect(element.querySelector("[data-renderer='canvas-fallback']")).toBeDefined();
        }
      }); });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();
      expect(onPlace).not.toHaveBeenCalled();
      expect(model.instances).toHaveLength(1);
      if (webgl) {
        const previewRoot = observed.scene3d!.getObjectByName("placement-preview") as Group;
        const index = instanceIndex(previewRoot)!;
        expect(index.model.instances[0].colorCode).toBe("4");
        expect(index.records.has("placement-preview")).toBe(true);
      } else {
        const preview = fallbackRender.mock.lastCall![10] as { surfaces: unknown[]; colorCode: string };
        expect(preview.surfaces.length).toBeGreaterThan(0);
        expect(preview.colorCode).toBe("4");
      }

      observed.camera!.updateMatrixWorld(true);
      const projected = new Vector3(1, 0, 1).project(observed.camera!);
      const target = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
      pointer("pointermove", target.x, target.y);
      flushFrame();
      const visiblePosition = () => {
        if (webgl) {
          const previewRoot = observed.scene3d!.getObjectByName("placement-preview") as Group;
          const mesh = previewRoot.children.find(child => child instanceof InstancedMesh) as InstancedMesh;
          const matrix = new Matrix4();
          mesh.getMatrixAt(0, matrix);
          return [matrix.elements[12], matrix.elements[13], matrix.elements[14]];
        }
        const preview = fallbackRender.mock.lastCall![10] as { matrix: Affine };
        return [preview.matrix[3], preview.matrix[7], preview.matrix[11]];
      };
      if (webgl) {
        expect(visiblePosition()[0]).toBeCloseTo(1);
      } else {
        expect(visiblePosition()[0]).toBeCloseTo(20);
      }
      // The one-stud footprint is centred on a half stud, so its edges,
      // rather than its source origin, must coincide with the grid.
      const previewZ = visiblePosition()[2] / (webgl ? 1 : 20);
      expect(previewZ - 0.5).toBeCloseTo(Math.round(previewZ - 0.5));
      const positionBeforeColorChange = visiblePosition();

      const assertPreviewAppearance = (code: string, alpha: number, hex: string) => {
        expect(model.instances).toHaveLength(1);
        expect(JSON.stringify(model.instances)).toBe(committedSnapshot);
        expect(onPlace).not.toHaveBeenCalled();
        if (webgl) {
          const previewRoot = observed.scene3d!.getObjectByName("placement-preview") as Group;
          const index = instanceIndex(previewRoot)!;
          expect(index.model.instances[0].colorCode).toBe(code);
          const inheritedFace = index.records.get("placement-preview")!.slots
            .map(slot => slot.draw)
            .find(draw => draw instanceof InstancedMesh && draw.userData.inherited) as InstancedMesh | undefined;
          expect(inheritedFace).toBeDefined();
          const material = inheritedFace!.material as MeshLambertMaterial;
          expect(material.opacity).toBeCloseTo(alpha / 255);
          expect(material.transparent).toBe(alpha < 255);
          expect(material.depthWrite).toBe(alpha === 255);
          const color = new Color();
          inheritedFace!.getColorAt(0, color);
          expect(color.getHexString()).toBe(hex);
          const committedRoot = observed.scene3d!.children.find(child =>
            child instanceof Group && child.name !== "placement-preview" && instanceIndex(child),
          ) as Group | undefined;
          expect(committedRoot).toBeDefined();
          expect(JSON.stringify(instanceIndex(committedRoot!)!.model.instances)).toBe(committedSnapshot);
        } else {
          const preview = fallbackRender.mock.lastCall![10] as { surfaces: unknown[]; colorCode: string };
          expect(preview.surfaces.length).toBeGreaterThan(0);
          expect(preview.colorCode).toBe(code);
          expect(JSON.stringify(observed.scene!.model.instances)).toBe(committedSnapshot);
        }
      };

      act(() => root.render(<BuilderCanvas {...props} selectedColor="#AEE9EF" selectedColorCode="43" />));
      flushFrame();
      expect(visiblePosition()).toEqual(positionBeforeColorChange);
      assertPreviewAppearance("43", 128, "aee9ef");

      act(() => root.render(<BuilderCanvas {...props} selectedColor="#F4F4F4" selectedColorCode="15" />));
      flushFrame();
      expect(visiblePosition()).toEqual(positionBeforeColorChange);
      assertPreviewAppearance("15", 255, "f4f4f4");

      pointer("pointerdown", target.x, target.y);
      pointer("pointercancel", target.x, target.y);
      expect(onPlace).not.toHaveBeenCalled();
      pointer("pointerdown", target.x, target.y);
      pointer("pointerup", target.x, target.y);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });
      expect(onPlace).toHaveBeenCalledOnce();
      expect(model.instances).toHaveLength(1);

      await act(async () => root.render(<BuilderCanvas {...props} toolMode="select" />));
      flushFrame();
      if (webgl) {
        expect(observed.scene3d?.getObjectByName("placement-preview")).toBeUndefined();
      } else {
        expect(fallbackRender.mock.lastCall![10]).toBeNull();
        expect(fallbackRender.mock.lastCall![11]).toBeNull();
      }
      expect(onPlace).toHaveBeenCalledOnce();
      expect(model.instances).toHaveLength(1);

      await act(async () => root.render(<BuilderCanvas {...props} projectId="next-project" />));
      flushFrame();
      if (webgl) {
        expect(observed.scene3d?.getObjectByName("placement-preview")).toBeUndefined();
      } else {
        expect(fallbackRender.mock.lastCall![10]).toBeNull();
        expect(fallbackRender.mock.lastCall![11]).toBeNull();
      }
      expect(onPlace).toHaveBeenCalledOnce();
      expect(model.instances).toHaveLength(1);
    });
    it(`updates built-in brick preview color in ${webgl ? "WebGL" : "compatibility"} mode`, async () => {
      observed.webglEnabled = webgl;
      const fallbackRender = vi.spyOn(FallbackRenderer.prototype, "render");
      const onPlace = vi.fn();
      const props = {
        bricks: [], selectedId: null, selectedType: "brick-1x2" as const, selectedColor: "#e4b844",
        toolMode: "build" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace,
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();
      const preview = observed.scene3d?.getObjectByName("placement-preview");
      if (webgl) {
        expect(preview).toBeInstanceOf(Mesh);
        expect((preview as Mesh).geometry.getAttribute("position").count).toBeGreaterThan(0);
        expect(((preview as Mesh).material as MeshLambertMaterial).color.getHexString()).toBe("e4b844");
      } else {
        const brick = fallbackRender.mock.lastCall![11] as Brick;
        expect(brick).toMatchObject({ id: "placement-preview-brick", type: "brick-1x2", color: "#e4b844" });
      }

      observed.camera!.updateMatrixWorld(true);
      const projected = new Vector3(1, 0, 1).project(observed.camera!);
      const target = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
      pointer("pointermove", target.x, target.y);
      flushFrame();
      const visiblePosition = () => {
        if (webgl) {
          const preview = observed.scene3d?.getObjectByName("placement-preview") as Mesh;
          return [preview.position.x, preview.position.y, preview.position.z];
        }
        const brick = fallbackRender.mock.lastCall![11] as Brick;
        return [brick.x, brick.y, brick.z];
      };
      if (webgl) {
        expect(visiblePosition()[0]).toBeCloseTo(1);
        expect(visiblePosition()[2]).toBeCloseTo(1);
      } else {
        expect(visiblePosition()[0]).toBeCloseTo(1);
        expect(visiblePosition()[2]).toBeCloseTo(1);
      }
      const positionBeforeColorChange = visiblePosition();
      act(() => root.render(<BuilderCanvas {...props} selectedColor="#1E5AA8" />));
      flushFrame();
      expect(visiblePosition()).toEqual(positionBeforeColorChange);
      expect(onPlace).not.toHaveBeenCalled();
      if (webgl) {
        const updatedPreview = observed.scene3d?.getObjectByName("placement-preview") as Mesh;
        expect(updatedPreview).toBeInstanceOf(Mesh);
        expect((updatedPreview.material as MeshLambertMaterial).color.getHexString()).toBe("1e5aa8");
      } else {
        expect(fallbackRender.mock.lastCall![11]).toMatchObject({ color: "#1E5AA8" });
      }
      pointer("pointerdown", target.x, target.y);
      pointer("pointercancel", target.x, target.y);
      expect(onPlace).not.toHaveBeenCalled();
      pointer("pointerdown", target.x, target.y);
      expect(onPlace).not.toHaveBeenCalled();
      pointer("pointerup", target.x, target.y);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });
      expect(onPlace).toHaveBeenCalledOnce();
    });
  }
  it("paints selected translucent LDraw colors with their alpha and appearance in compatibility mode", () => {
    const renderer = new FallbackRenderer();
    renderer.setSize(600, 600);
    const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const geometry = {
      surfaces: [{
        colorCode: "16",
        positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        edges: new Float32Array(),
      }],
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as Affine,
      colorCode: "43",
    } satisfies NonNullable<Parameters<FallbackRenderer["render"]>[10]>;

    renderer.render(camera, new Vector3(), [], null, undefined, 0, false, undefined,
      constructionArea(new Box3(new Vector3(-2, -2, -2), new Vector3(2, 2, 2))), false, geometry);

    const paint = observedPaints.find(item => Math.abs(item.globalAlpha - 128 / 255) < 1e-6);
    expect(paint).toBeDefined();
    expect(paint!.fillStyle).toMatch(/^rgb\(/);
    const channels = paint!.fillStyle.match(/\d+/g)!.map(Number);
    expect(channels[0]).toBeGreaterThanOrEqual(97);
    expect(channels[0]).toBeLessThanOrEqual(174);
    expect(channels[1]).toBeGreaterThanOrEqual(135);
    expect(channels[1]).toBeLessThanOrEqual(233);
    expect(channels[2]).toBeGreaterThanOrEqual(138);
    expect(channels[2]).toBeLessThanOrEqual(239);

    observedPaints.length = 0;
    renderer.render(camera, new Vector3(), [], null, undefined, 0, false, undefined,
      constructionArea(new Box3(new Vector3(-2, -2, -2), new Vector3(2, 2, 2))), false,
      { ...geometry, colorCode: "15" });
    const opaquePaint = observedPaints.find(item =>
      Math.abs(item.globalAlpha - 1) < 1e-6 && item.fillStyle !== "#e1e6df");
    expect(opaquePaint).toBeDefined();
    expect(opaquePaint!.fillStyle).toMatch(/^rgb\(/);
    const opaqueChannels = opaquePaint!.fillStyle.match(/\d+/g)!.map(Number);
    for (const channel of opaqueChannels) {
      expect(channel).toBeGreaterThanOrEqual(198);
      expect(channel).toBeLessThanOrEqual(244);
    }
  });
  it("switches between lower and upper support surfaces during one drag", async () => {
    const model = connectionFixture([
      partLine("3003"), partLine("3003", 0, -48), partLine("3003", 0, -96), partLine("3003", 200),
    ].join("\n"));
    const id = model.instances[3].id, onMove = vi.fn();
    act(() => root.render(<BuilderCanvas projectId="support-heights" bricks={[]} imported={model}
      selectedId={id} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={onMove} onSelect={vi.fn()} onPlace={vi.fn()} />));
    await act(async () => { await vi.waitFor(() => expect(observed.scene).toBeDefined()); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const project = catalogProjection();
    const start = project(10, 0.1, 0);
    const lower = project(0, -0.1, 1);
    const middle = project(0, 2.3, 1);
    const upper = project(0, 4.9, 0);
    const search = vi.spyOn(snapping, "magneticConstructionTransform");
    pointer("pointerdown", start.x, start.y);
    for (const [point, y] of [[lower, 1.2], [middle, 3.6], [upper, 6], [middle, 3.6], [lower, 1.2], [upper, 6]] as const) {
      pointer("pointermove", point.x, point.y);
      flushFrame();
      const result = search.mock.results.at(-1)?.value.transform;
      expect(result, `missing drag transform at height ${y}`).toBeDefined();
      expect(-result.matrix[7] / 20).toBeCloseTo(y);
    }
    pointer("pointerup", upper.x, upper.y);
    expect(onMove).toHaveBeenCalledOnce();
    expect(-onMove.mock.calls[0][2][7] / 20).toBeCloseTo(6);
  });
  it("switches between the underside and top of the same elevated part", async () => {
    const model = connectionFixture([partLine("3003", 0, -80), partLine("3003", 200)].join("\n"));
    const id = model.instances[1].id, onMove = vi.fn();
    act(() => root.render(<BuilderCanvas projectId="attachment-faces" viewStepId="reference-orbit" bricks={[]} imported={model}
      selectedId={id} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={onMove} onSelect={vi.fn()} onPlace={vi.fn()} />));
    await act(async () => { await vi.waitFor(() => expect(observed.scene).toBeDefined()); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const project = catalogProjection(DEFAULT_INSTRUCTION_THETA), start = project(10, 0.1, 0);
    const underside = project(0, 2.9, 1), top = project(0, 4.1, 0);
    const search = vi.spyOn(snapping, "magneticConstructionTransform");
    pointer("pointerdown", start.x, start.y);
    for (const [point, y] of [[underside, 2.8], [top, 5.2], [underside, 2.8]] as const) {
      pointer("pointermove", point.x, point.y);
      flushFrame();
      const result = search.mock.results.at(-1)?.value.transform;
      expect(result).toBeDefined();
      expect(-result.matrix[7] / 20).toBeCloseTo(y);
      expect(result.contacts.length).toBeGreaterThan(0);
    }
    pointer("pointerup", underside.x, underside.y);
    expect(onMove).toHaveBeenCalledOnce();
    expect(-onMove.mock.calls[0][2][7] / 20).toBeCloseTo(2.8);
  });
  it("snaps a tall axle-hole part onto an elevated horizontal axle instead of sticking above or below it", async () => {
    const model = connectionFixture([
      partLine("3705", 0, -160, 0, "0 1 0 1 0 0 0 0 1"),
      partLine("32064", 160, -60, 0),
    ].join("\n"));
    model.resources = {
      ...model.resources,
      "parts/tall-rotor.dat": {
        path: "parts/tall-rotor.dat",
        author: "Synthetic fixture",
        license: "CC-BY-4.0",
        content: [
          "0 Synthetic tall rotor with central axle hole",
          "1 16 0 0 0 1 0 0 0 1 0 0 0 1 32064.dat",
          "4 16 -6 -60 -4 6 -60 -4 6 60 -4 -6 60 -4",
          "4 16 -6 -60 4 6 -60 4 6 60 4 -6 60 4",
        ].join("\n"),
      },
    };
    const rotor = model.instances[1];
    rotor.reference = "tall-rotor.dat";
    rotor.part.ldrawId = "tall-rotor";
    const onMove = vi.fn();
    act(() => root.render(<BuilderCanvas projectId="elevated-axle-snap" bricks={[]} imported={model}
      selectedId={rotor.id} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={onMove} onSelect={vi.fn()} onPlace={vi.fn()} />));
    await act(async () => { await vi.waitFor(() => expect(observed.scene).toBeDefined()); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const project = catalogProjection();
    const start = project(8, 3, 0);
    const axleHit = project(0, 8, 0);
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", axleHit.x, axleHit.y);
    flushFrame();
    pointer("pointerup", axleHit.x, axleHit.y);
    expect(onMove).toHaveBeenCalledOnce();
    const snappedMatrix = onMove.mock.calls[0][2] as Affine;
    expect(Math.abs(-snappedMatrix[7] / 20 - 8)).toBeLessThan(0.6);
    const committed: ImportedModel = {
      ...model,
      instances: model.instances.map(instance => instance.id === rotor.id ? { ...instance, matrix: snappedMatrix } : instance),
    };
    expect(snapping.activeConnections(committed, rotor.id).some(contact => contact.targetId === model.instances[0].id)).toBe(true);
  });
  it("drags real catalog plate geometry onto both rows with live contacts and identical committed rendering", async () => {
    const snapshot = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(resolve("public/parts/import-geometry-2026-10-31.bin")))));
    const sourceText = "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3795.dat\n1 7 80 -8 0 1 0 0 0 1 0 0 0 1 3023b.dat";
    const model: ImportedModel = { version: 1, format: "ldr", sourceName: "catalog.ldr", sourceText,
      originalBytes: [...new TextEncoder().encode(sourceText)], ...parseLDraw(sourceText),
      resources: Object.fromEntries(snapshot.files.map((f: { path: string }) => [f.path, f])), legalDocuments: snapshot.legalDocuments };
    model.instances.forEach(instance => { instance.part.status = "resolved"; });
    const id = model.instances[1].id, onMove = vi.fn();
    const props = { projectId: "catalog", bricks: [], imported: model, selectedId: id,
      selectedType: "brick-1x2" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove, onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => { await vi.waitFor(() => expect(observed.scene).toBeDefined()); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const project = catalogProjection(), start = project(4, 0.4, 0), end = project(0.03, 0.4, 0.52);
    const search = vi.spyOn(snapping, "magneticConstructionTransform");
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", end.x, end.y);
    flushFrame();
    expect(search).toHaveBeenCalledOnce();
    expect(search.mock.calls[0]).toEqual([model, id, expect.any(Object), undefined, false, true]);
    const transform = search.mock.results[0].value.transform;
    expect(transform.contacts).toHaveLength(2);
    expect(transform.matrix).toEqual([1, 0, 0, 0, 0, 1, 0, -16, 0, 0, 1, 10]);
    expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("2 Verbindungen");
    const preview = observed.scene!.positions.slice();
    pointer("pointerup", end.x, end.y);
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][2]).toEqual(transform.matrix);
    const committed = moveImported({ ...createEmptyDocument(), imported: model }, id, onMove.mock.calls[0][1], false, onMove.mock.calls[0][2]);
    act(() => root.render(<BuilderCanvas {...props} imported={committed.imported} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    flushFrame();
    expect(observed.scene!.positions).toEqual(preview);
    expect(snapping.activeConnections(committed.imported!, id)).toHaveLength(2);
  });
  it("restores a pre-existing imported connection when returning to its unchanged pose", async () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 0, -48)].join("\n"));
    const sourceMoving = model.instances[1];
    const originalMatrix = [...sourceMoving.matrix] as Affine;
    const detached = moveImported({ ...createEmptyDocument(), imported: model }, sourceMoving.id,
      { x: 4, y: 2.4, z: 0 }, false).imported!;
    const moving = detached.instances[1], onMove = vi.fn(), onSelect = vi.fn();
    expect(snapping.activeConnections(detached, moving.id)).toHaveLength(0);
    act(() => root.render(<BuilderCanvas projectId="return-to-joint" viewStepId="reference-orbit" bricks={[]} imported={detached}
      selectedId={moving.id} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={onMove} onSelect={onSelect} onPlace={vi.fn()} />));
    await act(async () => { await vi.waitFor(() => expect(observed.scene).toBeDefined()); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const restore = vi.spyOn(snapping, "restoreExistingConnection");
    vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({
      transform: { matrix: [...moving.matrix] as Affine, contacts: [], status: "unconnected" },
      latch: undefined,
    });
    const project = catalogProjection(DEFAULT_INSTRUCTION_THETA);
    const start = project(5, 2.7, 1), end = project(1, 2.7, 1);
    pointer("pointerdown", start.x, start.y);
    expect(onSelect).toHaveBeenCalledWith(moving.id);
    pointer("pointermove", end.x, end.y);
    flushFrame();
    pointer("pointerup", end.x, end.y);

    expect(restore).toHaveBeenCalled();
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][2]).toEqual(originalMatrix);
    expect(restore.mock.results.at(-1)?.value?.contacts.length).toBeGreaterThan(0);
  });
  for (const webgl of [true, false]) {
    it(`previews and commits real tilted stud contacts with ${webgl ? "WebGL" : "software rendering"}`, async () => {
      observed.webglEnabled = webgl;
      let document = { ...createEmptyDocument(), imported: connectionFixture([
        partLine("3001", 4.6, -200, 3.4), partLine("3003", 160, -200),
      ].join("\n")) };
      const [target, moving] = document.imported.instances;
      for (const instance of [target, moving]) {
        document = tiltImported(document, instance.id, 27, -18) as typeof document;
      }
      const expected = affine(matrix4(document.imported.instances[0].matrix).multiply(new Matrix4().makeTranslation(0, -24, 0)));
      document = moveImported(document, moving.id, {
        x: expected[3] / 20 + 4, y: -expected[7] / 20, z: expected[11] / 20,
      }, false) as typeof document;
      const model = document.imported, id = moving.id, onMove = vi.fn();
      const props = { projectId: "tilted-studs", bricks: [], imported: model, selectedId: id,
        selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove, onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(webgl ? observed.scene3d && currentImportedBounds(true).isEmpty() === false : observed.scene).toBeTruthy());
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();
      const camera = observed.camera!, bounds = currentImportedBounds(webgl);
      const offset = Math.max(0, -bounds.min.y), matrix = model.instances[1].matrix;
      const toScreen = (point: Vector3) => {
        const p = point.clone().project(camera);
        return { x: (p.x + 1) * 300, y: (1 - p.y) * 300 };
      };
      const start = toScreen(currentImportedInstanceBounds(id, webgl).getCenter(new Vector3()).add(new Vector3(0, offset, 0)));
      const ray = new Raycaster();
      ray.setFromCamera(new Vector2((start.x - 300) / 300, (300 - start.y) / 300), camera);
      const planeStart = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), matrix[7] / 20 - offset), new Vector3())!;
      const end = toScreen(planeStart.clone().add(new Vector3((expected[3] - matrix[3]) / 20 + 0.03, 0, 0.02)));
      const search = vi.spyOn(snapping, "magneticConstructionTransform");
      pointer("pointerdown", start.x, start.y);
      expect(props.onSelect).toHaveBeenCalledWith(id);
      pointer("pointermove", end.x, end.y);
      flushFrame();
      expect(search).toHaveBeenCalledOnce();
      const transform = search.mock.results[0].value.transform;
      expect(transform.contacts.length).toBeGreaterThan(0);
      expected.forEach((n, i) => expect(transform.matrix[i]).toBeCloseTo(n, 9));
      expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("Magnetisch eingerastet");
      const previewBounds = currentImportedInstanceBounds(id, webgl);
      pointer("pointerup", end.x, end.y);
      expect(onMove).toHaveBeenCalledOnce();
      expect(onMove.mock.calls[0][2]).toEqual(transform.matrix);
      const committed = moveImported(document, id, onMove.mock.calls[0][1], false, onMove.mock.calls[0][2]);
      act(() => root.render(<BuilderCanvas {...props} imported={committed.imported} />));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      flushFrame();
      const committedBounds = currentImportedInstanceBounds(id, webgl);
      expect(committedBounds.min.distanceTo(previewBounds.min)).toBeLessThan(1e-6);
      expect(committedBounds.max.distanceTo(previewBounds.max)).toBeLessThan(1e-6);
      expect(snapping.activeConnections(committed.imported!, id).length).toBeGreaterThan(0);
    });
  }
  for (const webgl of [true, false]) {
    for (const [targetPart, movingPart] of [["3700", "2780"], ["32064", "3705"], ["4085a", "30374"]] as const) {
      it(`renders committed mixed-tilt ${movingPart}/${targetPart} joints in ${webgl ? "WebGL" : "software view"}`, async () => {
        observed.webglEnabled = webgl;
        const pair = licensedTiltedMechanicalPair(targetPart, movingPart);
        const model = pair.document.imported!, moving = model.instances.find(instance => instance.id === pair.id)!;
        const result = snapping.constructionTransform(model, pair.id, pair.desired);
        expect(result.contacts.some(contact => contact.movingConnectorId === pair.movingConnectorId &&
          contact.targetConnectorId === pair.targetConnectorId)).toBe(true);
        expect(basis(result.matrix)).toEqual(basis(moving.matrix));
        const committed = moveImported(pair.document, pair.id, {
          x: result.matrix[3] / 20, y: -result.matrix[7] / 20, z: result.matrix[11] / 20,
        }, false, result.matrix);
        const committedModel = committed.imported!;
        const markerArc = vi.fn();
        const overlayContext = new Proxy({ arc: markerArc }, {
          get: (target, key: string) => key in target ? target[key as keyof typeof target] : vi.fn(),
          set: () => true,
        });
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
          kind === "2d" ? overlayContext : observed.webglEnabled && kind === "webgl2" ? {} : null) as HTMLCanvasElement["getContext"]);
        const overlayDraw = vi.spyOn(ConnectionOverlay.prototype, "draw");
        const props = { projectId: `mixed-tilt-${targetPart}-${movingPart}`, bricks: [], imported: committedModel,
          selectedId: pair.id, selectedType: "brick-2x2" as const, selectedColor: "#B40000",
          toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
        act(() => root.render(<BuilderCanvas {...props} />));
        await act(async () => {
          await vi.waitFor(() => {
            const root = webgl
              ? observed.scene3d?.children.find(child => instanceIndex(child as Group)) as Group | undefined
              : undefined;
            expect(webgl ? root && instanceIndex(root)?.model : observed.scene?.model).toBe(committedModel);
          }, { timeout: 5_000 });
        });
        host = element.querySelector("[data-testid='canvas-3d']")!;
        flushFrame();

        const committedMoving = committedModel.instances.find(instance => instance.id === pair.id)!;
        for (const instance of [committedModel.instances.find(value => value.id === pair.targetId)!, committedMoving]) {
          const actual = currentImportedInstanceBounds(instance.id, webgl);
          const expected = transformedPartBounds(committedModel, instance);
          const rendered = webgl
            ? instanceIndex(observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group)!.records.get(instance.id)!.instance
            : observed.scene!.records.get(instance.id)!.instance;
          expect(rendered.matrix).toEqual(instance.matrix);
          expect(actual.min.distanceTo(expected.min)).toBeLessThan(0.25);
          expect(actual.max.distanceTo(expected.max)).toBeLessThan(0.25);
        }
        expect(element.querySelector("[data-testid='connection-status']")?.textContent)
          .toContain("geprüfte Verbindung");
        expect(overlayDraw.mock.contexts.some(context =>
          (context as ConnectionOverlay).contacts.some(contact =>
            contact.movingConnectorId === pair.movingConnectorId &&
            contact.targetConnectorId === pair.targetConnectorId &&
            contact.state === "verified"))).toBe(true);
        expect(markerArc.mock.calls.some(([, , radius]) => radius === 5)).toBe(true);
      });
    }
  }
  for (const [targetPart, movingPart] of [["3700", "2780"], ["32064", "3705"], ["4085a", "30374"]] as const) {
    it(`leaves a misaligned ${movingPart}/${targetPart} near-miss visibly unconnected`, async () => {
      const aligned = licensedTiltedMechanicalPair(targetPart, movingPart);
      const document = tiltImported(aligned.document, aligned.id, -15, 28) as typeof aligned.document;
      const model = document.imported!;
      const target = model.instances.find(instance => instance.id === aligned.targetId)!;
      const moving = model.instances.find(instance => instance.id === aligned.id)!;
      const a = describeConnections(`${movingPart}.dat`, model).connectors
        .map(connector => transformConnector(connector, moving.matrix)).find(connector => connector?.id === aligned.movingConnectorId)!;
      const b = describeConnections(`${targetPart}.dat`, model).connectors
        .map(connector => transformConnector(connector, target.matrix)).find(connector => connector?.id === aligned.targetConnectorId)!;
      const aa = axes(a), bb = axes(b), offset = aa.position.clone().sub(bb.position).dot(bb.y);
      const delta = bb.position.clone().addScaledVector(bb.y, offset).sub(aa.position);
      const desired = {
        x: (moving.matrix[3] + delta.x) / 20,
        y: -(moving.matrix[7] + delta.y) / 20,
        z: (moving.matrix[11] + delta.z) / 20,
      };
      const result = snapping.constructionTransform(model, aligned.id, desired);
      expect(result.status).toBe("unconnected");
      expect(result.contacts.some(contact => contact.movingConnectorId === aligned.movingConnectorId &&
        contact.targetConnectorId === aligned.targetConnectorId)).toBe(false);
      expect(basis(result.matrix)).toEqual(basis(moving.matrix));
      const committed = moveImported(document, aligned.id, {
        x: result.matrix[3] / 20, y: -result.matrix[7] / 20, z: result.matrix[11] / 20,
      }, false, result.matrix);
      const committedModel = committed.imported!;
      const markerArc = vi.fn();
      const overlayContext = new Proxy({ arc: markerArc }, {
        get: (target, key: string) => key in target ? target[key as keyof typeof target] : vi.fn(),
        set: () => true,
      });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
        kind === "2d" ? overlayContext : null) as HTMLCanvasElement["getContext"]);
      const overlayDraw = vi.spyOn(ConnectionOverlay.prototype, "draw");
      const props = { projectId: `near-miss-${targetPart}-${movingPart}`, bricks: [], imported: committedModel,
        selectedId: aligned.id, selectedType: "brick-2x2" as const, selectedColor: "#B40000",
        toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => { await vi.waitFor(() => expect(observed.scene?.model).toBe(committedModel)); });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      await act(async () => {
        await vi.waitFor(() => expect(snapping.activeConnections(committedModel, aligned.id)).toHaveLength(0));
      });
      flushFrame();
      expect(element.querySelector("[data-testid='connection-status']")?.textContent)
        .toContain("Keine aktive Verbindung");
      expect(overlayDraw.mock.contexts.some(context =>
        (context as ConnectionOverlay).contacts.some(contact =>
          contact.movingConnectorId === aligned.movingConnectorId &&
          contact.targetConnectorId === aligned.targetConnectorId))).toBe(false);
      expect(markerArc.mock.calls.some(([, , radius]) => radius === 5)).toBe(false);
      expect(snapping.activeConnections(committedModel, aligned.id).some(contact =>
        contact.movingConnectorId === aligned.movingConnectorId &&
        contact.targetConnectorId === aligned.targetConnectorId)).toBe(false);
    });
  }
  for (const webgl of [true, false]) {
    const rendererName = webgl ? "WebGL" : "Kompatibilitätsansicht";
    it(`restores and re-expands the committed floor after undo and redo in ${rendererName}`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(2, 3);
      const id = model.instances[1].id;
      const initialDocument = { ...createEmptyDocument(), imported: model };
      const movedDocument = moveImported(initialDocument, id, { x: 180, y: 0, z: -120 });
      let history = createHistory(initialDocument);
      const props = { projectId: `floor-history-${rendererName}`, bricks: [], selectedId: null,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      const renderHistory = async () => {
        await act(async () => root.render(<BuilderCanvas {...props} imported={history.document.imported} />));
        await act(async () => {
          await vi.waitFor(() => expect(webgl ? instanceIndex(
            observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group,
          ) : observed.scene).toBeDefined());
        });
        flushFrame();
      };

      await renderHistory();
      const initialBounds = currentImportedBounds(webgl);
      const camera = { ...observed.cameraPose! };
      const expectedBounds = (source: ImportedModel) => source.instances.reduce(
        (bounds, instance) => bounds.union(transformedPartBounds(source, instance)),
        new Box3(),
      );
      const expectedInitialBounds = expectedBounds(initialDocument.imported!);
      expectConstructionArea(expectedInitialBounds);

      const expectedMovedBounds = expectedBounds(movedDocument.imported!);
      const initialArea = constructionArea(expectedInitialBounds);
      const movedArea = constructionArea(expectedMovedBounds);
      expect(movedArea.width).toBeGreaterThan(initialArea.width);
      expect(movedArea.depth).toBeGreaterThan(initialArea.depth);
      history = commit(history, movedDocument);
      await renderHistory();
      expectConstructionArea(expectedMovedBounds);
      expect(currentImportedBounds(webgl).max.x).toBeGreaterThan(initialBounds.max.x + 100);
      expect(currentImportedBounds(webgl).min.z).toBeLessThan(initialBounds.min.z - 100);
      expectCameraPose(camera);

      history = undo(history);
      await renderHistory();
      expectConstructionArea(expectedInitialBounds);
      expect(currentImportedBounds(webgl).max.x).toBeCloseTo(initialBounds.max.x, 2);
      expect(currentImportedBounds(webgl).min.z).toBeCloseTo(initialBounds.min.z, 2);
      expectCameraPose(camera);

      history = redo(history);
      await renderHistory();
      expectConstructionArea(expectedMovedBounds);
      expect(currentImportedBounds(webgl).max.x).toBeGreaterThan(initialBounds.max.x + 100);
      expect(currentImportedBounds(webgl).min.z).toBeLessThan(initialBounds.min.z - 100);
      expectCameraPose(camera);
    });

    it(`expands the floor for a drag preview and restores it on cancellation in ${rendererName}`, async () => {
      observed.webglEnabled = webgl;
      const model = engineFixture(1, 2);
      const props = { projectId: `floor-preview-${rendererName}`, bricks: [], imported: model,
        selectedId: model.instances[0].id, selectedType: "brick-2x4" as const, selectedColor: "#B40000",
        toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(webgl ? instanceIndex(
          observed.scene3d!.children.find(child => instanceIndex(child as Group)) as Group,
        ) : observed.scene).toBeDefined());
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const committedBounds = currentImportedBounds(webgl);
      const committedArea = constructionArea(committedBounds);
      const camera = { ...observed.cameraPose! };
      expectConstructionArea(committedBounds);

      vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({
        transform: {
          matrix: [1, 0, 0, 6000, 0, 1, 0, 0, 0, 0, 1, 0],
          contacts: [],
          status: "unconnected",
        },
      });
      const projected = new Vector3(1 / 3, 2 / 3, 0).project(observed.camera!);
      const point = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
      pointer("pointerdown", point.x, point.y);
      pointer("pointermove", point.x + 80, point.y + 10);
      flushFrame();

      expect(snapping.magneticConstructionTransform).toHaveBeenCalledOnce();
      const previewBounds = currentImportedBounds(webgl);
      const previewFloorBounds = committedBounds.clone().union(previewBounds);
      const previewArea = constructionArea(previewFloorBounds);
      expect(previewBounds.max.x).toBeGreaterThan(committedBounds.max.x + 10);
      expect(previewArea.width).toBeGreaterThan(committedArea.width);
      expectConstructionArea(previewFloorBounds);
      expectCameraPose(camera);

      pointer("pointercancel", point.x + 80, point.y + 10);

      expect(props.onMove).not.toHaveBeenCalled();
      expect(currentImportedBounds(webgl).max.x).toBeCloseTo(committedBounds.max.x);
      expectConstructionArea(committedBounds);
      expectCameraPose(camera);
    });
  }
  for (const webgl of [true, false]) {
    const rendererName = webgl ? "WebGL" : "Kompatibilitätsansicht";
    it(`updates and restores the floor for a built-part drag in ${rendererName}`, () => {
      observed.webglEnabled = webgl;
      const original: Brick = {
        id: "local-preview", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0,
      };
      const props = { bricks: [original], selectedId: null, selectedType: "brick-2x4" as const,
        selectedColor: "#B40000", toolMode: "select" as const, onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
      act(() => root.render(<BuilderCanvas {...props} />));
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const committedBounds = brickConstructionBounds(original);
      const committedArea = constructionArea(committedBounds);
      const camera = { ...observed.cameraPose! };
      expectConstructionArea(committedBounds);
      observed.camera!.updateMatrixWorld(true);
      const screenPoint = (x: number, y: number, z: number) => {
        const projected = new Vector3(x, y, z).project(observed.camera!);
        return { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
      };
      const start = screenPoint(0, 1.11, 0);
      const end = screenPoint(-50, original.y, 0);
      const pointOnGround = (point: { x: number; y: number }) => {
        const raycaster = new Raycaster();
        raycaster.setFromCamera(new Vector2((point.x - 300) / 300, (300 - point.y) / 300), observed.camera!);
        return raycaster.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -original.y), new Vector3())!;
      };
      const startOnGround = pointOnGround(start), endOnGround = pointOnGround(end);
      const previewBrick = {
        ...original,
        x: Math.round(original.x + endOnGround.x - startOnGround.x),
        z: Math.round(original.z + endOnGround.z - startOnGround.z),
      };
      pointer("pointerdown", start.x, start.y);
      expect(props.onSelect).toHaveBeenCalledWith(original.id);
      pointer("pointermove", end.x, end.y);
      flushFrame();

      const previewBounds = committedBounds.clone().union(brickConstructionBounds(previewBrick));
      expect(constructionArea(previewBounds).width).toBeGreaterThan(committedArea.width);
      expectConstructionArea(previewBounds);
      expectCameraPose(camera);

      pointer("pointercancel", end.x, end.y);

      expect(props.onMove).not.toHaveBeenCalled();
      expectConstructionArea(committedBounds);
      expectCameraPose(camera);
    });
  }
  it("drags a selected secondary member and reports one shared group offset", () => {
    const overlayDraw = vi.spyOn(ConnectionOverlay.prototype, "draw");
    const bricks: Brick[] = [
      { id: "group-primary", type: "brick-2x2", color: "#B40000", x: 0, y: 0, z: 0, rotation: 35 },
      { id: "group-secondary", type: "brick-1x2", color: "#B40000", x: 8, y: 0, z: 0, rotation: 90 },
    ];
    const onMove = vi.fn(), onMoveGroup = vi.fn(), onSelect = vi.fn();
    const props = { bricks, selectedId: bricks[0].id, selectedIds: bricks.map(brick => brick.id),
      selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove, onMoveGroup, onSelect, onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    expect([...overlayDraw.mock.contexts.at(-1)!.selection].sort()).toEqual(bricks.map(brick => brick.id).sort());
    observed.camera!.updateMatrixWorld(true);
    const project = (point: Vector3) => {
      const projected = point.project(observed.camera!);
      return { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
    };
    const start = project(new Vector3(8, 1.11, 0));
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2((start.x - 300) / 300, (300 - start.y) / 300), observed.camera!);
    const planeStart = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), new Vector3())!;
    const end = project(planeStart.clone().add(new Vector3(1.2, 0, 2.2)));
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", end.x, end.y);
    flushFrame();
    pointer("pointerup", end.x, end.y);

    expect(onSelect).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
    expect(onMoveGroup).toHaveBeenCalledOnce();
    expect(onMoveGroup.mock.calls[0][0]).toEqual(bricks.map(brick => brick.id));
    expect(onMoveGroup.mock.calls[0][1].x).toBeGreaterThan(0);
    expect(onMoveGroup.mock.calls[0][1].z).toBeGreaterThan(0);
    expect(Number.isInteger(onMoveGroup.mock.calls[0][1].x)).toBe(true);
    expect(Number.isInteger(onMoveGroup.mock.calls[0][1].z)).toBe(true);
  });
  async function mount(toolMode: ToolMode = "select") {
    const model = engineFixture(1, 2), onMove = vi.fn(), onSelect = vi.fn(), onToggleSelection = vi.fn(), onViewPartTap = vi.fn();
     const onOpenRotationControls = vi.fn(), onLongPressSelected = vi.fn(), onPlace = vi.fn(), onSelectParts = vi.fn();
    const props = { projectId: "one", bricks: [], imported: model, selectedId: model.instances[0].id,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode, onMove, onSelect,
        onViewPartTap, onOpenRotationControls, onLongPressSelected, onToggleSelection, onSelectParts, onPlace };
    act(() => { root.render(<BuilderCanvas {...props} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    // A busy machine needs longer than that to load the scene.
    await act(async () => { await vi.waitFor(() => {
      flushFrame();
      expect(observed.scene).toBeDefined();
    }, { timeout: 5_000 }); });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    return { model, onMove, props, point: pickPoint() };
  }
  it.each([
    { toolMode: "view" as const, colorToolMode: "sample" as const },
    { toolMode: "select" as const, colorToolMode: "paint" as const },
    { toolMode: "build" as const, colorToolMode: "paint" as const },
  ])("routes a stationary $colorToolMode tap to the color tool without a normal canvas action", async ({ toolMode, colorToolMode }) => {
    const { model, props, point } = await mount(toolMode);
    const onColorToolTap = vi.fn();
    act(() => root.render(<BuilderCanvas {...props} colorToolMode={colorToolMode} onColorToolTap={onColorToolTap} />));
    flushFrame();

    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);

    expect(onColorToolTap).toHaveBeenCalledWith(model.instances[0].id);
    expect(onColorToolTap).toHaveBeenCalledOnce();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
    expect(props.onPlace).not.toHaveBeenCalled();

    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 20, point.y);
    pointer("pointerup", point.x + 20, point.y);
    expect(onColorToolTap).toHaveBeenCalledOnce();
  });
  it("selects projected parts with rectangular and lasso gestures", async () => {
    const { model, props, point } = await mount("select");
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    expect(regionMode.getAttribute("aria-pressed")).toBe("true");
    expect(element.querySelector("[data-testid='button-selection-operation']")).not.toBeNull();
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!.click());

    pointer("pointerdown", 5, 5);
    pointer("pointermove", 595, 595);
    expect(element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")?.style.display).toBe("block");
    pointer("pointerup", 595, 595);
    expect(props.onSelectParts).toHaveBeenLastCalledWith(
      expect.arrayContaining([model.instances[0].id]), "add",
    );
    expect(element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")?.style.display).toBe("none");

    act(() => regionMode.click());
    expect(regionMode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");
    const first = { x: point.x - 60, y: point.y - 60 };
    pointer("pointerdown", first.x, first.y);
    pointer("pointermove", point.x + 60, point.y - 60);
    pointer("pointermove", point.x + 60, point.y + 60);
    pointer("pointermove", point.x - 60, point.y + 60);
    pointer("pointerup", first.x, first.y);
    expect(props.onSelectParts).toHaveBeenLastCalledWith(
      expect.arrayContaining([model.instances[0].id]), "add",
    );
  });
  it.each(["add", "subtract"] as const)(
    "keeps a closed lasso selection when using %s",
    async operation => {
      const model = engineFixture(3, 2);
      model.instances.forEach((instance, index) => {
        instance.matrix[3] = (index - 1) * 240;
      });
      const target = model.instances[0];
      const targetId = target.id;
      const outsideId = model.instances[2].id;
      let selectedIds = operation === "add" ? [outsideId] : [targetId, outsideId];
      const onSelectParts = vi.fn((requestedIds: readonly string[], requestedOperation: SelectionOperation) => {
        selectedIds = applySelectionOperation(selectedIds, requestedIds, requestedOperation);
      });
      const props = {
        projectId: `closed-lasso-${operation}`,
        bricks: [],
        imported: model,
        selectedId: selectedIds[0],
        selectedIds,
        selectedType: "brick-2x4" as const,
        selectedColor: "#B40000",
        toolMode: "select" as const,
        onMove: vi.fn(),
        onSelect: vi.fn(),
        onSelectParts,
        onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const bounds = observed.scene!.instanceBounds.get(targetId)!.clone();
      bounds.translate(new Vector3(0, Math.max(0, -observed.scene!.bounds.min.y), 0));
      observed.camera!.updateMatrixWorld(true);
      const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
        index & 1 ? bounds.max.x : bounds.min.x,
        index & 2 ? bounds.max.y : bounds.min.y,
        index & 4 ? bounds.max.z : bounds.min.z,
      ).project(observed.camera!));
      const region = {
        minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 6,
        maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 6,
        minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 6,
        maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 6,
      };

      const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => regionMode.click());
      act(() => regionMode.click());
      const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
      if (operation === "add") {
        act(() => operationButton.click());
      } else {
        act(() => operationButton.click());
        act(() => operationButton.click());
      }

      pointer("pointerdown", region.minX, region.minY);
      pointer("pointermove", region.maxX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointermove", region.minX, region.maxY);
      pointer("pointerup", region.minX, region.minY);

      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts).toHaveBeenCalledWith([targetId], operation);
      expect(selectedIds.sort()).toEqual(
        (operation === "add" ? [outsideId, targetId] : [outsideId]).sort(),
      );
      expect(props.onSelect).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["rectangle", "Shift", { shiftKey: true }, "add"],
    ["rectangle", "Ctrl", { ctrlKey: true }, "add"],
    ["rectangle", "Meta", { metaKey: true }, "add"],
    ["rectangle", "Alt", { altKey: true }, "subtract"],
    ["lasso", "Shift", { shiftKey: true }, "add"],
    ["lasso", "Ctrl", { ctrlKey: true }, "add"],
    ["lasso", "Meta", { metaKey: true }, "add"],
    ["lasso", "Alt", { altKey: true }, "subtract"],
  ] as const)(
    "%s marquee gestures map %s to %s",
    async (mode, modifier, modifiers, operation) => {
      const model = engineFixture(2, 2);
      model.instances[0].matrix[3] = -160;
      model.instances[1].matrix[3] = 160;
      const targetId = model.instances[0].id;
      const outsideId = model.instances[1].id;
      let selectedIds = operation === "add" ? [outsideId] : [targetId, outsideId];
      const onSelectParts = vi.fn((requestedIds: readonly string[], requestedOperation: SelectionOperation) => {
        selectedIds = applySelectionOperation(selectedIds, requestedIds, requestedOperation);
      });
      const props = {
        projectId: `marquee-modifier-${mode}-${modifier}`,
        bricks: [],
        imported: model,
        selectedId: selectedIds[0],
        selectedIds,
        selectedType: "brick-2x4" as const,
        selectedColor: "#B40000",
        toolMode: "select" as const,
        onMove: vi.fn(),
        onSelect: vi.fn(),
        onSelectParts,
        onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const bounds = observed.scene!.instanceBounds.get(targetId)!.clone();
      bounds.translate(new Vector3(0, Math.max(0, -observed.scene!.bounds.min.y), 0));
      observed.camera!.updateMatrixWorld(true);
      const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
        index & 1 ? bounds.max.x : bounds.min.x,
        index & 2 ? bounds.max.y : bounds.min.y,
        index & 4 ? bounds.max.z : bounds.min.z,
      ).project(observed.camera!));
      const region = {
        minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 8,
        maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 8,
        minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 8,
        maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 8,
      };

      const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => regionMode.click());
      if (mode === "lasso") act(() => regionMode.click());
      pointer("pointerdown", region.minX, region.minY, 1, modifiers);
      pointer("pointermove", region.maxX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      if (mode === "lasso") pointer("pointermove", region.minX, region.maxY);
      pointer("pointerup", mode === "lasso" ? region.minX : region.maxX, region.maxY);

      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts).toHaveBeenCalledWith([targetId], operation);
      expect([...selectedIds].sort()).toEqual(
        (operation === "add" ? [outsideId, targetId] : [outsideId]).sort(),
      );
      expect(props.onSelect).not.toHaveBeenCalled();
    },
  );
  it("discards an active lasso when the region-selection mode changes", async () => {
    const { props } = await mount("select");
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    expect(regionMode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

    pointer("pointerdown", 5, 5);
    pointer("pointermove", 595, 595);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    act(() => regionMode.click());
    expect(marquee.style.display).toBe("none");
    pointer("pointerup", 595, 595);

    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onSelectParts).not.toHaveBeenCalled();
  });
  it("discards an active lasso when the tool mode changes", async () => {
    const { props } = await mount("select");
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());

    pointer("pointerdown", 5, 5);
    pointer("pointermove", 595, 595);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    act(() => root.render(<BuilderCanvas {...props} toolMode="view" />));
    expect(marquee.style.display).toBe("none");
    pointer("pointerup", 595, 595);

    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onSelectParts).not.toHaveBeenCalled();
  });
  it("keeps an interrupted lasso discarded after switching tools back", async () => {
    const { props } = await mount("select");
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());

    pointer("pointerdown", 5, 5);
    pointer("pointermove", 595, 595);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    act(() => root.render(<BuilderCanvas {...props} toolMode="view" />));
    expect(marquee.style.display).toBe("none");
    act(() => root.render(<BuilderCanvas {...props} toolMode="select" />));
    expect(marquee.style.display).toBe("none");
    pointer("pointermove", 540, 540);
    expect(marquee.style.display).toBe("none");
    pointer("pointerup", 595, 595);

    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onSelectParts).not.toHaveBeenCalled();
  });
  it("keeps parts outside a subtractive lasso selected", async () => {
    const model = engineFixture(3, 2);
    model.instances.forEach((instance, index) => {
      instance.matrix[3] = (index - 1) * 240;
    });
    const selectedPart = model.instances[0];
    let selectedIds = model.instances.map(instance => instance.id);
    let selectedId: string | null = selectedIds[0];
    const onSelectParts = vi.fn((requestedIds: readonly string[], operation: SelectionOperation) => {
      selectedIds = applySelectionOperation(selectedIds, requestedIds, operation);
      selectedId = selectedIds[0] ?? null;
    });
    const props = {
      projectId: "subtract-lasso-preserves-outside-parts",
      bricks: [],
      imported: model,
      selectedId,
      selectedIds,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const bounds = observed.scene!.instanceBounds.get(selectedPart.id)!.clone();
    bounds.translate(new Vector3(0, Math.max(0, -observed.scene!.bounds.min.y), 0));
    observed.camera!.updateMatrixWorld(true);
    const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
      index & 1 ? bounds.max.x : bounds.min.x,
      index & 2 ? bounds.max.y : bounds.min.y,
      index & 4 ? bounds.max.z : bounds.min.z,
    ).project(observed.camera!));
    const region = {
      minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 6,
      maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 6,
      minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 6,
      maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 6,
    };

    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    act(() => operationButton.click());
    act(() => operationButton.click());

    pointer("pointerdown", region.minX, region.minY);
    pointer("pointermove", region.maxX, region.minY);
    pointer("pointermove", region.maxX, region.maxY);
    pointer("pointermove", region.minX, region.maxY);
    pointer("pointerup", region.minX, region.maxY);

    const outsideIds = model.instances
      .filter(instance => instance.id !== selectedPart.id)
      .map(instance => instance.id);
    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith([selectedPart.id], "subtract");
    expect(selectedIds).toEqual(outsideIds);
    expect(selectedId).toBe(outsideIds[0]);
    act(() => root.render(<BuilderCanvas {...props} selectedId={selectedId} selectedIds={selectedIds} />));
  });
  it("removes every selected part inside a subtractive lasso and promotes the first remaining ID", async () => {
    const model = engineFixture(4, 2);
    model.instances.forEach((instance, index) => {
      instance.matrix[3] = index * 160;
    });
    const initialSelection = model.instances.map(instance => instance.id);
    let selectedIds = [...initialSelection];
    let selectedId: string | null = initialSelection[0];
    const onSelectParts = vi.fn((requestedIds: readonly string[], operation: SelectionOperation) => {
      selectedIds = applySelectionOperation(selectedIds, requestedIds, operation);
      selectedId = selectedIds[0] ?? null;
    });
    const props = {
      projectId: "subtract-lasso-removes-multiple-selected-parts",
      bricks: [],
      imported: model,
      selectedId,
      selectedIds,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const bounds = observed.scene!.instanceBounds.get(initialSelection[0])!.clone()
      .union(observed.scene!.instanceBounds.get(initialSelection[1])!);
    bounds.translate(new Vector3(0, Math.max(0, -observed.scene!.bounds.min.y), 0));
    observed.camera!.updateMatrixWorld(true);
    const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
      index & 1 ? bounds.max.x : bounds.min.x,
      index & 2 ? bounds.max.y : bounds.min.y,
      index & 4 ? bounds.max.z : bounds.min.z,
    ).project(observed.camera!));
    const region = {
      minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 8,
      maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 8,
      minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 8,
      maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 8,
    };

    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    act(() => operationButton.click());
    act(() => operationButton.click());
    pointer("pointerdown", region.minX, region.minY);
    pointer("pointermove", region.maxX, region.minY);
    pointer("pointermove", region.maxX, region.maxY);
    pointer("pointermove", region.minX, region.maxY);
    pointer("pointerup", region.minX, region.maxY);

    const remainingIds = initialSelection.slice(2);
    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith(initialSelection.slice(0, 2), "subtract");
    expect(selectedIds).toEqual(remainingIds);
    expect(selectedId).toBe(remainingIds[0]);
    act(() => root.render(<BuilderCanvas {...props} selectedId={selectedId} selectedIds={selectedIds} />));
    expect(selectedIds).toEqual(remainingIds);
  });
  it("keeps mixed built and imported parts selected after subtracting a lassoed anchor", async () => {
    const model = engineFixture(2, 2);
    model.instances[0].matrix[3] = -240;
    model.instances[1].matrix[3] = 240;
    const anchorBrick: Brick = {
      id: "mixed-subtract-anchor",
      type: "brick-2x2",
      color: "#B40000",
      x: 0,
      y: 0,
      z: 0,
      rotation: 0,
    };
    const remainingBrick: Brick = {
      id: "mixed-subtract-remaining-brick",
      type: "brick-2x2",
      color: "#1E5AA8",
      x: 80,
      y: 0,
      z: 0,
      rotation: 0,
    };
    let selectedIds = [anchorBrick.id, model.instances[0].id, remainingBrick.id, model.instances[1].id];
    let selectedId: string | null = anchorBrick.id;
    const onSelectParts = vi.fn((requestedIds: readonly string[], operation: SelectionOperation) => {
      selectedIds = applySelectionOperation(selectedIds, requestedIds, operation);
      selectedId = selectedIds[0] ?? null;
    });
    const props = {
      projectId: "subtract-lasso-preserves-mixed-selection",
      bricks: [anchorBrick, remainingBrick],
      imported: model,
      selectedId,
      selectedIds,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);

    const bounds = brickConstructionBounds(anchorBrick);
    const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
      index & 1 ? bounds.max.x : bounds.min.x,
      index & 2 ? bounds.max.y : bounds.min.y,
      index & 4 ? bounds.max.z : bounds.min.z,
    ).project(observed.camera!));
    const region = {
      minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 8,
      maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 8,
      minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 8,
      maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 8,
    };

    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    act(() => operationButton.click());
    act(() => operationButton.click());
    pointer("pointerdown", region.minX, region.minY);
    pointer("pointermove", region.maxX, region.minY);
    pointer("pointermove", region.maxX, region.maxY);
    pointer("pointermove", region.minX, region.maxY);
    pointer("pointerup", region.minX, region.maxY);

    const remainingIds = [model.instances[0].id, remainingBrick.id, model.instances[1].id];
    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith([anchorBrick.id], "subtract");
    expect(selectedIds).toEqual(remainingIds);
    expect(selectedId).toBe(model.instances[0].id);
    act(() => root.render(<BuilderCanvas {...props} selectedId={selectedId} selectedIds={selectedIds} />));
    expect(selectedIds).toEqual(remainingIds);
  });
  it("keeps multiple selected parts after a subtractive lasso hits empty space", async () => {
    const model = engineFixture(3, 2);
    const initialSelection = model.instances.map(instance => instance.id);
    let selectedIds = [...initialSelection];
    const onSelectParts = vi.fn((requestedIds: readonly string[], operation: SelectionOperation) => {
      selectedIds = applySelectionOperation(selectedIds, requestedIds, operation);
    });
    const props = {
      projectId: "subtract-empty-lasso-preserves-selection",
      bricks: [],
      imported: model,
      selectedId: selectedIds[0],
      selectedIds,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    act(() => operationButton.click());
    act(() => operationButton.click());

    pointer("pointerdown", 5, 5);
    pointer("pointermove", 55, 5);
    pointer("pointermove", 55, 55);
    pointer("pointermove", 5, 55);
    pointer("pointerup", 5, 55);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith([], "subtract");
    expect(selectedIds).toEqual(initialSelection);
  });
  it("clears the only selected part after a subtractive lasso", async () => {
    const model = engineFixture(1, 2);
    const selectedPart = model.instances[0];
    let selectedIds = [selectedPart.id];
    let selectedId: string | null = selectedPart.id;
    const onSelectParts = vi.fn((requestedIds: readonly string[], operation: SelectionOperation) => {
      selectedIds = applySelectionOperation(selectedIds, requestedIds, operation);
      selectedId = selectedIds[0] ?? null;
    });
    const props = {
      projectId: "subtract-lasso-clears-final-part",
      bricks: [],
      imported: model,
      selectedId,
      selectedIds,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const bounds = observed.scene!.instanceBounds.get(selectedPart.id)!.clone();
    bounds.translate(new Vector3(0, Math.max(0, -observed.scene!.bounds.min.y), 0));
    observed.camera!.updateMatrixWorld(true);
    const projected = Array.from({ length: 8 }, (_, index) => new Vector3(
      index & 1 ? bounds.max.x : bounds.min.x,
      index & 2 ? bounds.max.y : bounds.min.y,
      index & 4 ? bounds.max.z : bounds.min.z,
    ).project(observed.camera!));
    const region = {
      minX: Math.min(...projected.map(point => (point.x + 1) * 300)) - 6,
      maxX: Math.max(...projected.map(point => (point.x + 1) * 300)) + 6,
      minY: Math.min(...projected.map(point => (1 - point.y) * 300)) - 6,
      maxY: Math.max(...projected.map(point => (1 - point.y) * 300)) + 6,
    };

    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());
    act(() => regionMode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    act(() => operationButton.click());
    act(() => operationButton.click());
    pointer("pointerdown", region.minX, region.minY);
    pointer("pointermove", region.maxX, region.minY);
    pointer("pointermove", region.maxX, region.maxY);
    pointer("pointermove", region.minX, region.maxY);
    pointer("pointerup", region.minX, region.maxY);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith([selectedPart.id], "subtract");
    expect(selectedIds).toEqual([]);
    expect(selectedId).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} selectedId={selectedId} selectedIds={selectedIds} />));
  });
  it("lassos a built brick and imported part without selecting an outside instance", async () => {
    const model = engineFixture(2, 2);
    const importedPart = model.instances[0];
    const outsidePart = model.instances[1];
    outsidePart.matrix[3] = 280;
    const brick: Brick = {
      id: "lasso-built-part",
      type: "brick-2x2",
      color: "#B40000",
      x: 5,
      y: 0,
      z: 0,
      rotation: 0,
    };
    const onSelectParts = vi.fn();
    act(() => root.render(<BuilderCanvas
      projectId="mixed-built-imported-lasso"
      bricks={[brick]}
      imported={model}
      selectedId={null}
      selectedType="brick-2x2"
      selectedColor="#B40000"
      toolMode="select"
      onMove={vi.fn()}
      onSelect={vi.fn()}
      onSelectParts={onSelectParts}
      onPlace={vi.fn()}
    />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);

    const projectBounds = (bounds: Box3) => {
      const projected = Array.from({ length: 8 }, (_, index) => {
        const point = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(observed.camera!);
        return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
      });
      return {
        minX: Math.min(...projected.map(point => point.x)),
        maxX: Math.max(...projected.map(point => point.x)),
        minY: Math.min(...projected.map(point => point.y)),
        maxY: Math.max(...projected.map(point => point.y)),
      };
    };
    const importedOffset = Math.max(0, -observed.scene!.bounds.min.y);
    const importedBounds = observed.scene!.instanceBounds.get(importedPart.id)!.clone()
      .translate(new Vector3(0, importedOffset, 0));
    const localBounds = brickConstructionBounds(brick);
    const localScreen = projectBounds(localBounds);
    const importedScreen = projectBounds(importedBounds);
    const region = {
      minX: Math.min(localScreen.minX, importedScreen.minX) - 8,
      maxX: Math.max(localScreen.maxX, importedScreen.maxX) + 8,
      minY: Math.min(localScreen.minY, importedScreen.minY) - 8,
      maxY: Math.max(localScreen.maxY, importedScreen.maxY) + 8,
    };

    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    act(() => mode.click());
    expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");
    const first = { x: region.minX, y: region.minY };
    pointer("pointerdown", first.x, first.y);
    pointer("pointermove", region.maxX, region.minY);
    pointer("pointermove", region.maxX, region.maxY);
    pointer("pointermove", region.minX, region.maxY);
    pointer("pointerup", region.minX, region.maxY);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts.mock.calls[0][0]).toEqual([brick.id, importedPart.id]);
    expect(onSelectParts.mock.calls[0][0]).not.toContain(outsidePart.id);
  });
  it("uses the latest hidden IDs for each lasso without remounting", async () => {
    const model = engineFixture(2, 2);
    model.instances[0].matrix[3] = 0;
    model.instances[1].matrix[3] = 240;
    const visibleBrick: Brick = {
      id: "latest-visibility-visible-brick",
      type: "brick-2x2",
      color: "#B40000",
      x: 10,
      y: 0,
      z: 0,
      rotation: 0,
    };
    const hiddenBrick: Brick = {
      ...visibleBrick,
      id: "latest-visibility-hidden-brick",
      x: 20,
    };
    const visibleImported = model.instances[0];
    const hiddenImported = model.instances[1];
    const onSelectParts = vi.fn();
    const props = {
      projectId: "lasso-latest-visibility",
      bricks: [visibleBrick, hiddenBrick],
      imported: model,
      hiddenIds: new Set<string>(),
      selectedId: null,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);

    const projectBounds = (bounds: Box3) => {
      const projected = Array.from({ length: 8 }, (_, index) => {
        const point = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(observed.camera!);
        return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
      });
      return {
        minX: Math.min(...projected.map(point => point.x)),
        maxX: Math.max(...projected.map(point => point.x)),
        minY: Math.min(...projected.map(point => point.y)),
        maxY: Math.max(...projected.map(point => point.y)),
      };
    };
    const importedOffset = Math.max(0, -observed.scene!.bounds.min.y);
    const allBounds = [
      brickConstructionBounds(visibleBrick),
      brickConstructionBounds(hiddenBrick),
      ...model.instances.map(instance =>
        observed.scene!.instanceBounds.get(instance.id)!.clone()
          .translate(new Vector3(0, importedOffset, 0))),
    ].map(projectBounds);
    const region = {
      minX: Math.min(...allBounds.map(bounds => bounds.minX)) - 8,
      maxX: Math.max(...allBounds.map(bounds => bounds.maxX)) + 8,
      minY: Math.min(...allBounds.map(bounds => bounds.minY)) - 8,
      maxY: Math.max(...allBounds.map(bounds => bounds.maxY)) + 8,
    };
    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    act(() => mode.click());
    expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

    const lassoAllParts = () => {
      pointer("pointerdown", region.minX, region.minY);
      pointer("pointermove", region.maxX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointermove", region.minX, region.maxY);
      pointer("pointerup", region.minX, region.maxY);
    };
    const mountedScene = observed.scene;
    lassoAllParts();
    expect(onSelectParts).toHaveBeenLastCalledWith(
      [visibleBrick.id, hiddenBrick.id, visibleImported.id, hiddenImported.id],
      "replace",
    );

    const updatedProps = {
      ...props,
      hiddenIds: new Set([hiddenBrick.id, hiddenImported.id]),
    };
    act(() => root.render(<BuilderCanvas {...updatedProps} />));
    flushFrame();
    expect(observed.scene).toBe(mountedScene);

    lassoAllParts();
    expect(onSelectParts).toHaveBeenCalledTimes(2);
    expect(onSelectParts).toHaveBeenLastCalledWith(
      [visibleBrick.id, visibleImported.id],
      "replace",
    );
  });
  it.each(["rectangle", "lasso"] as const)(
    "uses visibility changes made while a %s selection is active",
    async gestureMode => {
    const model = engineFixture(2, 2);
    model.instances[0].matrix[3] = 0;
    model.instances[1].matrix[3] = 240;
    const visibleBrick: Brick = {
      id: "active-marquee-visible-brick",
      type: "brick-2x2",
      color: "#B40000",
      x: 10,
      y: 0,
      z: 0,
      rotation: 0,
    };
    const hiddenBrick: Brick = { ...visibleBrick, id: "active-marquee-hidden-brick", x: 20 };
    const visibleImported = model.instances[0];
    const hiddenImported = model.instances[1];
    const onSelectParts = vi.fn();
    const props = {
      projectId: "active-marquee-visibility",
      bricks: [visibleBrick, hiddenBrick],
      imported: model,
      hiddenIds: new Set<string>(),
      selectedId: null,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onSelectParts,
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);

    const projectBounds = (bounds: Box3) => {
      const projected = Array.from({ length: 8 }, (_, index) => {
        const point = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(observed.camera!);
        return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
      });
      return {
        minX: Math.min(...projected.map(point => point.x)),
        maxX: Math.max(...projected.map(point => point.x)),
        minY: Math.min(...projected.map(point => point.y)),
        maxY: Math.max(...projected.map(point => point.y)),
      };
    };
    const importedOffset = Math.max(0, -observed.scene!.bounds.min.y);
    const bounds = [
      brickConstructionBounds(visibleBrick),
      brickConstructionBounds(hiddenBrick),
      ...model.instances.map(instance =>
        observed.scene!.instanceBounds.get(instance.id)!.clone()
          .translate(new Vector3(0, importedOffset, 0))),
    ].map(projectBounds);
    const region = {
      minX: Math.min(...bounds.map(item => item.minX)) - 8,
      maxX: Math.max(...bounds.map(item => item.maxX)) + 8,
      minY: Math.min(...bounds.map(item => item.minY)) - 8,
      maxY: Math.max(...bounds.map(item => item.maxY)) + 8,
    };
    const modeButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => modeButton.click());
    if (gestureMode === "lasso") act(() => modeButton.click());
    const modeLabel = modeButton.getAttribute("aria-label")?.toLowerCase() ?? "";
    if (gestureMode === "lasso") expect(modeLabel).toContain("lasso");
    else expect(modeLabel).toMatch(/rectangle|rechteck/);

    pointer("pointerdown", region.minX, region.minY);
    if (gestureMode === "lasso") {
      pointer("pointermove", region.maxX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointermove", region.minX, region.maxY);
    } else {
      pointer("pointermove", region.maxX, region.maxY);
    }
    expect(element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!.style.display)
      .toBe("block");

    const mountedScene = observed.scene;
    act(() => root.render(<BuilderCanvas
      {...props}
      hiddenIds={new Set([hiddenBrick.id, hiddenImported.id])}
    />));
    expect(observed.scene).toBe(mountedScene);
    pointer("pointerup", region.maxX, region.maxY);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith(
      [visibleBrick.id, visibleImported.id],
      "replace",
    );
    expect(onSelectParts.mock.calls[0][0]).not.toContain(hiddenImported.id);
    expect(onSelectParts.mock.calls[0][0]).not.toContain(hiddenBrick.id);
    },
  );
  it.each([
    ["rectangle", "replace"],
    ["rectangle", "add"],
    ["rectangle", "subtract"],
    ["lasso", "replace"],
  ] as const)(
    "excludes hidden built and imported parts from mixed-model %s %s results",
    async (gestureMode, operation) => {
    const model = engineFixture(2, 2);
    model.instances[0].matrix[3] = 0;
    model.instances[1].matrix[3] = 240;
    const visibleBrick: Brick = {
      id: "lasso-visible-brick",
      type: "brick-2x2",
      color: "#B40000",
      x: 10,
      y: 0,
      z: 0,
      rotation: 0,
    };
    const hiddenBrick: Brick = {
      ...visibleBrick,
      id: "lasso-hidden-brick",
      x: 20,
    };
    const visibleImported = model.instances[0];
    const hiddenImported = model.instances[1];
    const onSelectParts = vi.fn();
    act(() => root.render(<BuilderCanvas
      projectId={`mixed-hidden-parts-${gestureMode}-${operation}`}
      bricks={[visibleBrick, hiddenBrick]}
      imported={model}
      hiddenIds={new Set([hiddenBrick.id, hiddenImported.id])}
      selectedId={null}
      selectedType="brick-2x2"
      selectedColor="#B40000"
      toolMode="select"
      onMove={vi.fn()}
      onSelect={vi.fn()}
      onSelectParts={onSelectParts}
      onPlace={vi.fn()}
    />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);

    const projectBounds = (bounds: Box3) => {
      const projected = Array.from({ length: 8 }, (_, index) => {
        const point = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(observed.camera!);
        return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
      });
      return {
        minX: Math.min(...projected.map(point => point.x)),
        maxX: Math.max(...projected.map(point => point.x)),
        minY: Math.min(...projected.map(point => point.y)),
        maxY: Math.max(...projected.map(point => point.y)),
      };
    };
    const importedOffset = Math.max(0, -observed.scene!.bounds.min.y);
    const allBounds = [
      brickConstructionBounds(visibleBrick),
      brickConstructionBounds(hiddenBrick),
      ...model.instances.map(instance =>
        observed.scene!.instanceBounds.get(instance.id)!.clone()
          .translate(new Vector3(0, importedOffset, 0))),
    ].map(projectBounds);
    const region = {
      minX: Math.min(...allBounds.map(bounds => bounds.minX)) - 8,
      maxX: Math.max(...allBounds.map(bounds => bounds.maxX)) + 8,
      minY: Math.min(...allBounds.map(bounds => bounds.minY)) - 8,
      maxY: Math.max(...allBounds.map(bounds => bounds.maxY)) + 8,
    };

    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
    if (operation === "add") act(() => operationButton.click());
    if (operation === "subtract") {
      act(() => operationButton.click());
      act(() => operationButton.click());
    }
    if (gestureMode === "lasso") {
      act(() => mode.click());
      expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");
      pointer("pointerdown", region.minX, region.minY);
      pointer("pointermove", region.maxX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointermove", region.minX, region.maxY);
      pointer("pointerup", region.minX, region.maxY);
    } else {
      expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("rechteck");
      pointer("pointerdown", region.minX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointerup", region.maxX, region.maxY);
    }

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith(
      [visibleBrick.id, visibleImported.id],
      operation,
    );
    },
  );
  it("does not commit a marquee interrupted by two-finger camera control", async () => {
    const { props } = await mount("select");
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());

    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", 5, 5, 11);
    pointer("pointermove", 595, 595, 11);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    pointer("pointerdown", 200, 300, 12);
    expect(marquee.style.display).toBe("none");
    pointer("pointermove", 5, 5, 11);
    pointer("pointermove", 240, 330, 12);
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    pointer("pointerup", 5, 5, 11);
    pointer("pointerup", 240, 330, 12);

    expect(props.onSelectParts).not.toHaveBeenCalled();
  });
  it("starts a fresh rectangle after both camera pointers lift", async () => {
    const { props } = await mount("select");
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    const cameraBefore = observed.camera!.position.clone();

    pointer("pointerdown", 5, 5, 11);
    pointer("pointermove", 595, 595, 11);
    expect(marquee.style.display).toBe("block");
    pointer("pointerdown", 200, 300, 12);
    expect(marquee.style.display).toBe("none");
    pointer("pointermove", 550, 550, 11);
    pointer("pointermove", 250, 340, 12);
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    pointer("pointerup", 550, 550, 11);
    pointer("pointerup", 250, 340, 12);

    expect(props.onSelectParts).not.toHaveBeenCalled();
    expect(marquee.style.display).toBe("none");

    pointer("pointerdown", 20, 20, 13);
    pointer("pointermove", 580, 580, 13);
    expect(marquee.style.display).toBe("block");
    pointer("pointerup", 580, 580, 13);

    expect(props.onSelectParts).toHaveBeenCalledOnce();
    expect(marquee.style.display).toBe("none");
  });
  it("keeps a marquee canceled when the camera pointer lifts first", async () => {
    const { props } = await mount("select");
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());

    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", 5, 5, 11);
    pointer("pointermove", 595, 595, 11);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    pointer("pointerdown", 200, 300, 12);
    expect(marquee.style.display).toBe("none");
    pointer("pointermove", 5, 5, 11);
    pointer("pointermove", 240, 330, 12);
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    pointer("pointerup", 240, 330, 12);
    pointer("pointermove", 595, 595, 11);
    pointer("pointerup", 595, 595, 11);

    expect(props.onSelectParts).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
  });
  it("does not commit a lasso interrupted by two-finger camera control", async () => {
    const model = engineFixture(2, 2), onSelectParts = vi.fn();
    const props = {
      projectId: "lasso-camera-takeover", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const center = catalogProjection()(0.25, -0.25, 0);
    const first = { x: center.x - 60, y: center.y - 60 };
    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    act(() => mode.click());
    expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", first.x, first.y, 21);
    pointer("pointermove", center.x + 60, center.y - 60, 21);
    pointer("pointermove", center.x + 60, center.y + 60, 21);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    expect(marquee.style.display).toBe("block");

    pointer("pointerdown", 200, 300, 22);
    expect(marquee.style.display).toBe("none");
    pointer("pointermove", first.x, first.y, 21);
    pointer("pointermove", 240, 330, 22);
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    pointer("pointerup", first.x, first.y, 21);
    pointer("pointerup", 240, 330, 22);

    expect(onSelectParts).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
  });
  it.each(["pointercancel", "lostpointercapture"] as const)(
    "clears a lasso interrupted by %s without changing selection",
    async interruption => {
      const { props } = await mount("select");
      const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => mode.click());
      act(() => mode.click());
      expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");

      pointer("pointerdown", 70, 70);
      pointer("pointermove", 240, 100);
      pointer("pointermove", 320, 260);
      const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
      expect(marquee.style.display).toBe("block");

      pointer(interruption, 320, 260);

      expect(props.onSelectParts).not.toHaveBeenCalled();
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(marquee.style.display).toBe("none");
    },
  );
  it.each(["pointercancel", "lostpointercapture"] as const)(
    "does not commit a rectangle interrupted by %s",
    async interruption => {
      const { props } = await mount("select");
      const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => mode.click());

      pointer("pointerdown", 5, 5);
      pointer("pointermove", 595, 595);
      const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
      expect(marquee.style.display).toBe("block");

      pointer(interruption, 595, 595);

      expect(props.onSelectParts).not.toHaveBeenCalled();
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(marquee.style.display).toBe("none");
    },
  );
  it.each(["pointercancel", "lostpointercapture"] as const)(
    "starts and commits a fresh rectangle after %s cancels a moved rectangle",
    async interruption => {
      const { props } = await mount("select");
      const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => mode.click());
      const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;

      pointer("pointerdown", 5, 5);
      pointer("pointermove", 595, 595);
      expect(marquee.style.display).toBe("block");
      pointer(interruption, 595, 595);
      expect(marquee.style.display).toBe("none");

      pointer("pointerdown", 20, 20);
      pointer("pointermove", 580, 580);
      expect(marquee.style.display).toBe("block");
      pointer("pointerup", 580, 580);

      expect(props.onSelectParts).toHaveBeenCalledTimes(1);
      expect(marquee.style.display).toBe("none");
    },
  );
  it.each([
    ["pointercancel", 11, 12],
    ["pointercancel", 12, 11],
    ["lostpointercapture", 11, 12],
    ["lostpointercapture", 12, 11],
  ] as const)(
    "recovers rectangle selection after %s cancels camera pointer %s",
    async (interruption, canceledPointerId, remainingPointerId) => {
      const { model, props } = await mount("select");
      const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => mode.click());
      const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
      const cameraBefore = observed.camera!.position.clone();

      pointer("pointerdown", 5, 5, 11);
      pointer("pointermove", 595, 595, 11);
      expect(marquee.style.display).toBe("block");
      pointer("pointerdown", 200, 300, 12);
      expect(marquee.style.display).toBe("none");
      pointer("pointermove", 240, 340, 12);
      expect(observed.camera!.position.equals(cameraBefore)).toBe(false);

      pointer(interruption, 240, 340, canceledPointerId);
      pointer("pointerup", 250, 350, remainingPointerId);

      expect(props.onSelectParts).not.toHaveBeenCalled();
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(marquee.style.display).toBe("none");

      pointer("pointerdown", 20, 20, 13);
      pointer("pointermove", 580, 580, 13);
      expect(marquee.style.display).toBe("block");
      pointer("pointerup", 580, 580, 13);

      expect(props.onSelectParts).toHaveBeenCalledOnce();
      expect(props.onSelectParts).toHaveBeenCalledWith([model.instances[0].id], "replace");
      expect(marquee.style.display).toBe("none");
    },
  );
  it("starts and commits a fresh rectangle after window blur cancels a moved rectangle", async () => {
    const { model, props } = await mount("select");
    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    const capturedPointers = new Set<number>();
    const setCapture = vi.spyOn(host, "setPointerCapture").mockImplementation(pointerId => {
      capturedPointers.add(pointerId);
    });
    const hasCapture = vi.spyOn(host, "hasPointerCapture").mockImplementation(pointerId =>
      capturedPointers.has(pointerId));
    const releaseCapture = vi.spyOn(host, "releasePointerCapture").mockImplementation(pointerId => {
      capturedPointers.delete(pointerId);
    });

    pointer("pointerdown", 5, 5, 13);
    pointer("pointermove", 595, 595, 13);
    expect(marquee.style.display).toBe("block");
    expect(setCapture).toHaveBeenCalledOnce();
    expect(setCapture).toHaveBeenCalledWith(13);

    act(() => window.dispatchEvent(new Event("blur")));

    expect(hasCapture).toHaveBeenCalledWith(13);
    expect(releaseCapture).toHaveBeenCalledOnce();
    expect(releaseCapture).toHaveBeenCalledWith(13);
    expect(capturedPointers.has(13)).toBe(false);
    expect(marquee.style.display).toBe("none");
    expect(props.onSelectParts).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();

    // A delayed release from the canceled pointer must not commit its rectangle.
    pointer("pointerup", 595, 595, 13);
    expect(releaseCapture).toHaveBeenCalledOnce();
    expect(props.onSelectParts).not.toHaveBeenCalled();

    pointer("pointerdown", 20, 20);
    pointer("pointermove", 580, 580);
    expect(marquee.style.display).toBe("block");
    pointer("pointerup", 580, 580);

    expect(props.onSelectParts).toHaveBeenCalledOnce();
    expect(props.onSelectParts).toHaveBeenCalledWith([model.instances[0].id], "replace");
    expect(marquee.style.display).toBe("none");
  });
  it.each(["rectangle", "lasso"] as const)(
    "cancels an active %s with Escape and allows a fresh selection",
    async gestureMode => {
      const { model, props, point } = await mount("select");
      const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => mode.click());
      if (gestureMode === "lasso") act(() => mode.click());
      const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
      const first = { x: point.x - 60, y: point.y - 60 };
      const drawGesture = () => {
        if (gestureMode === "lasso") {
          pointer("pointerdown", first.x, first.y);
          pointer("pointermove", point.x + 60, point.y - 60);
          pointer("pointermove", point.x + 60, point.y + 60);
          pointer("pointermove", point.x - 60, point.y + 60);
        } else {
          pointer("pointerdown", 5, 5);
          pointer("pointermove", 595, 595);
        }
      };
      const finishGesture = () => pointer(
        "pointerup",
        gestureMode === "lasso" ? point.x - 60 : 595,
        gestureMode === "lasso" ? point.y + 60 : 595,
      );

      drawGesture();
      expect(marquee.style.display).toBe("block");
      const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      act(() => window.dispatchEvent(escape));

      expect(escape.defaultPrevented).toBe(true);
      expect(marquee.style.display).toBe("none");
      expect(props.onSelectParts).not.toHaveBeenCalled();
      expect(props.onSelect).not.toHaveBeenCalled();

      // A delayed release from the canceled pointer must not commit its gesture.
      finishGesture();
      expect(props.onSelectParts).not.toHaveBeenCalled();
      expect(props.onSelect).not.toHaveBeenCalled();

      drawGesture();
      expect(marquee.style.display).toBe("block");
      finishGesture();

      expect(props.onSelectParts).toHaveBeenCalledOnce();
      expect(props.onSelectParts).toHaveBeenCalledWith([model.instances[0].id], "replace");
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(marquee.style.display).toBe("none");
    },
  );
  it("ignores Escape when no marquee is active", async () => {
    const { props } = await mount("select");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    act(() => window.dispatchEvent(escape));

    expect(escape.defaultPrevented).toBe(false);
    expect(props.onSelectParts).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
  });
  it("keeps marquee selection aligned with the camera view from pointer-down", async () => {
    const model = engineFixture(2, 2), onSelectParts = vi.fn();
    const props = {
      projectId: "marquee-camera-snapshot", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const project = catalogProjection();
    const first = project(0.25, -0.25, 0);
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());
    pointer("pointerdown", first.x - 45, first.y - 45);
    pointer("pointermove", first.x + 45, first.y + 45);
    const initialDistance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    wheel(-1000, 590, 10);
    flushFrame();

    expect(observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target)))
      .toBeLessThan(initialDistance);
    pointer("pointerup", first.x + 45, first.y + 45);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts.mock.calls[0][0]).toEqual([model.instances[0].id]);
  });
  it("starts new marquee selections from the current zoomed camera view", async () => {
    const model = engineFixture(2, 2), onSelectParts = vi.fn();
    const props = {
      projectId: "marquee-after-zoom", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const instance = model.instances[0];
    const bounds = observed.scene!.instanceBounds.get(instance.id)!.clone();
    const offset = Math.max(0, -observed.scene!.bounds.min.y);
    bounds.translate(new Vector3(0, offset, 0));
    const projectCenter = () => {
      observed.camera!.updateWorldMatrix(true, false);
      const point = bounds.getCenter(new Vector3()).project(observed.camera!);
      return { x: (point.x + 1) * 300, y: (1 - point.y) * 300 };
    };
    const previousPosition = projectCenter();
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());

    wheel(-1000, 590, 10);
    flushFrame();
    const zoomedPosition = projectCenter();
    expect(Math.hypot(zoomedPosition.x - previousPosition.x, zoomedPosition.y - previousPosition.y))
      .toBeGreaterThan(90);

    const marqueeAt = (center: { x: number; y: number }) => {
      pointer("pointerdown", center.x - 45, center.y - 45);
      pointer("pointermove", center.x + 45, center.y + 45);
      pointer("pointerup", center.x + 45, center.y + 45);
    };
    marqueeAt(zoomedPosition);
    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts.mock.calls[0][0]).toEqual([instance.id]);

    marqueeAt(previousPosition);
    expect(onSelectParts).toHaveBeenCalledTimes(2);
    expect(onSelectParts.mock.calls[1][0]).toEqual([]);
  });
  it("uses the resized viewport and camera projection for the next marquee", async () => {
    const model = engineFixture(1, 2), onSelectParts = vi.fn();
    const props = {
      projectId: "marquee-after-resize", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const instance = model.instances[0];
    const bounds = observed.scene!.instanceBounds.get(instance.id)!.clone();
    const offset = Math.max(0, -observed.scene!.bounds.min.y);
    bounds.translate(new Vector3(0, offset, 0));
    const projectedBounds = (width: number, height: number) => {
      observed.camera!.updateWorldMatrix(true, false);
      const corners = Array.from({ length: 8 }, (_, index) => {
        const point = new Vector3(
          index & 1 ? bounds.max.x : bounds.min.x,
          index & 2 ? bounds.max.y : bounds.min.y,
          index & 4 ? bounds.max.z : bounds.min.z,
        ).project(observed.camera!);
        return {
          x: (point.x + 1) * width / 2,
          y: (1 - point.y) * height / 2,
        };
      });
      return {
        minX: Math.min(...corners.map(point => point.x)),
        maxX: Math.max(...corners.map(point => point.x)),
        minY: Math.min(...corners.map(point => point.y)),
        maxY: Math.max(...corners.map(point => point.y)),
      };
    };
    const marqueeAt = (region: { minX: number; maxX: number; minY: number; maxY: number }) => {
      pointer("pointerdown", region.minX, region.minY);
      pointer("pointermove", region.maxX, region.maxY);
      pointer("pointerup", region.maxX, region.maxY);
    };
    const regionMode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => regionMode.click());

    const initial = projectedBounds(600, 600);
    marqueeAt({
      minX: initial.minX - 10, maxX: initial.maxX + 10,
      minY: initial.minY - 10, maxY: initial.maxY + 10,
    });
    expect(onSelectParts).toHaveBeenLastCalledWith([instance.id], "replace");

    onSelectParts.mockClear();
    canvasWidth = 900;
    act(() => resizeCallbacks[0]([], {} as ResizeObserver));
    expect(observed.camera!.aspect).toBeCloseTo(900 / 600);

    const resized = projectedBounds(900, 600);
    marqueeAt({
      minX: resized.minX - 10, maxX: resized.maxX + 10,
      minY: resized.minY - 10, maxY: resized.maxY + 10,
    });
    expect(onSelectParts).toHaveBeenLastCalledWith([instance.id], "replace");

    onSelectParts.mockClear();
    const centerY = (resized.minY + resized.maxY) / 2;
    const nearbyMissX = resized.minX - 22;
    marqueeAt({
      minX: nearbyMissX, maxX: nearbyMissX + 10,
      minY: centerY - 5, maxY: centerY + 5,
    });
    expect(onSelectParts).toHaveBeenLastCalledWith([], "replace");
  });
  it("keeps an active rectangle stable while the canvas is temporarily hidden", async () => {
    const model = engineFixture(2, 2), onSelectParts = vi.fn();
    model.instances[0].matrix[3] = -240;
    model.instances[1].matrix[3] = 240;
    const targetId = model.instances[0].id;
    const outsideId = model.instances[1].id;
    const props = {
      projectId: "rectangle-through-hidden-canvas", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateWorldMatrix(true, false);

    const offset = Math.max(0, -observed.scene!.bounds.min.y);
    const bounds = observed.scene!.instanceBounds.get(targetId)!.clone()
      .translate(new Vector3(0, offset, 0));
    const projected = Array.from({ length: 8 }, (_, index) => {
      const point = new Vector3(
        index & 1 ? bounds.max.x : bounds.min.x,
        index & 2 ? bounds.max.y : bounds.min.y,
        index & 4 ? bounds.max.z : bounds.min.z,
      ).project(observed.camera!);
      return { x: (point.x + 1) * canvasWidth / 2, y: (1 - point.y) * canvasHeight / 2 };
    });
    const start = {
      x: Math.min(...projected.map(point => point.x)) - 10,
      y: Math.min(...projected.map(point => point.y)) - 10,
    };
    const end = {
      x: Math.max(...projected.map(point => point.x)) + 10,
      y: Math.max(...projected.map(point => point.y)) + 10,
    };
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", end.x, end.y);
    const marquee = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    const originalPath = marquee.getAttribute("d");
    expect(marquee.style.display).toBe("block");

    const hostResizeIndex = resizeObservedElements.findIndex(targets => targets.includes(host));
    expect(hostResizeIndex).toBeGreaterThanOrEqual(0);
    const previousWidth = canvasWidth, previousHeight = canvasHeight;
    canvasWidth = 0;
    canvasHeight = 0;
    act(() => resizeCallbacks[hostResizeIndex]([], {} as ResizeObserver));
    expect(marquee.getAttribute("d")).toBe(originalPath);
    expect(marquee.style.display).toBe("block");

    const nextWidth = 900, nextHeight = 400;
    const remap = (point: { x: number; y: number }) => ({
      x: nextWidth / 2 + (point.x - previousWidth / 2) * nextHeight / previousHeight,
      y: nextHeight / 2 + (point.y - previousHeight / 2) * nextHeight / previousHeight,
    });
    const restoredEnd = remap(end);
    canvasWidth = nextWidth;
    canvasHeight = nextHeight;
    canvasLeft = 55;
    canvasTop = 90;
    act(() => resizeCallbacks[hostResizeIndex]([], {} as ResizeObserver));
    expect(marquee.getAttribute("d")).not.toBe(originalPath);

    pointer("pointerup", restoredEnd.x + canvasLeft, restoredEnd.y + canvasTop);
    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts).toHaveBeenCalledWith([targetId], "replace");
    expect(onSelectParts.mock.calls[0][0]).not.toContain(outsideId);
  });
  it("keeps lasso selection aligned with the camera view from pointer-down after zooming", async () => {
    const model = engineFixture(2, 2), onSelectParts = vi.fn();
    const props = {
      projectId: "lasso-camera-snapshot", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const project = catalogProjection();
    const center = project(0.25, -0.25, 0);
    const first = { x: center.x - 45, y: center.y - 45 };
    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    act(() => mode.click());
    expect(mode.getAttribute("aria-label")?.toLowerCase()).toContain("lasso");
    pointer("pointerdown", first.x, first.y);
    pointer("pointermove", center.x + 45, center.y - 45);
    pointer("pointermove", center.x + 45, center.y + 45);
    const initialDistance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    wheel(-1000, 590, 10);
    flushFrame();

    expect(observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target)))
      .toBeLessThan(initialDistance);
    pointer("pointerup", center.x - 45, center.y + 45);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts.mock.calls[0][0]).toEqual([model.instances[0].id]);
  });
  it.each(["rectangle", "lasso"] as const)(
    "keeps an active %s aligned with the scene when the canvas widens",
    async mode => {
      const model = engineFixture(2, 2), onSelectParts = vi.fn();
      // Keep the neighbour on the screen-right side of the reflected view.
      model.instances[1].matrix[3] *= -1;
      const props = {
        projectId: `resize-active-${mode}`, viewStepId: "reference-orbit", bricks: [], imported: model, selectedId: null,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const center = catalogProjection(DEFAULT_INSTRUCTION_THETA)(0.25, -0.25, 0);
      const modeButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => modeButton.click());
      if (mode === "lasso") act(() => modeButton.click());
      const start = { x: center.x - 45, y: center.y - 45 };
      pointer("pointerdown", start.x, start.y);
      if (mode === "rectangle") {
        pointer("pointermove", center.x + 45, center.y + 45);
      } else {
        pointer("pointermove", center.x + 45, center.y - 45);
        pointer("pointermove", center.x + 45, center.y + 45);
      }

      canvasWidth = 900;
      act(() => resizeCallbacks[0]([], {} as ResizeObserver));
      if (mode === "rectangle") {
        pointer("pointermove", center.x + 45, center.y + 45);
        pointer("pointerup", center.x + 45, center.y + 45);
      } else {
        pointer("pointermove", center.x - 45, center.y + 45);
        pointer("pointerup", start.x, start.y);
      }

      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts.mock.calls[0][0]).toEqual([model.instances[0].id]);
    },
  );
  it.each([
    ["rectangle", "replace"],
    ["rectangle", "add"],
    ["rectangle", "subtract"],
    ["lasso", "replace"],
    ["lasso", "add"],
    ["lasso", "subtract"],
  ] as const)(
    "keeps an active %s %s selection under the pointer when the canvas moves",
    async (mode, operation) => {
      const model = engineFixture(2, 2);
      const targetId = model.instances[0].id;
      const outsideId = model.instances[1].id;
      let selectedIds = operation === "subtract" ? [targetId, outsideId]
        : operation === "add" ? [outsideId] : [];
      const onSelectParts = vi.fn((requestedIds: readonly string[], requestedOperation: SelectionOperation) => {
        selectedIds = applySelectionOperation(selectedIds, requestedIds, requestedOperation);
      });
      const props = {
        projectId: `move-active-${mode}-${operation}`, bricks: [], imported: model,
        selectedId: selectedIds[0] ?? null, selectedIds,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const center = catalogProjection()(0.25, -0.25, 0);
      const offset = { x: 60, y: 35 };
      const start = { x: center.x - 45, y: center.y - 45 };
      const modeButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => modeButton.click());
      if (mode === "lasso") act(() => modeButton.click());
      const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
      if (operation === "add") act(() => operationButton.click());
      if (operation === "subtract") {
        act(() => operationButton.click());
        act(() => operationButton.click());
      }
      pointer("pointerdown", start.x, start.y);
      if (mode === "rectangle") {
        pointer("pointermove", center.x + 45, center.y + 45);
      } else {
        pointer("pointermove", center.x + 45, center.y - 45);
      }

      canvasLeft = offset.x;
      canvasTop = offset.y;
      const end = { x: center.x + 45 + offset.x, y: center.y + 45 + offset.y };
      pointer("pointermove", end.x, end.y);
      if (mode === "lasso") {
        pointer("pointermove", center.x - 45 + offset.x, center.y + 45 + offset.y);
        pointer("pointerup", start.x + offset.x, start.y + offset.y);
      } else {
        pointer("pointerup", end.x, end.y);
      }

      const path = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
      const firstPoint = path.getAttribute("d")!.match(/^M ([\d.-]+) ([\d.-]+)/);
      expect(firstPoint).not.toBeNull();
      expect(Number(firstPoint![1])).toBeCloseTo(start.x - offset.x);
      expect(Number(firstPoint![2])).toBeCloseTo(start.y - offset.y);
      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts).toHaveBeenCalledWith([targetId], operation);
      const expectedSelectedIds = operation === "replace" ? [targetId]
        : operation === "add" ? [outsideId, targetId] : [outsideId];
      expect(selectedIds.sort()).toEqual(expectedSelectedIds.sort());
    },
  );
  it.each([
    ["rectangle", "add"],
    ["rectangle", "subtract"],
    ["lasso", "add"],
    ["lasso", "subtract"],
  ] as const)(
    "keeps an active %s %s selection aligned when height and canvas position change",
    async (mode, operation) => {
      const model = engineFixture(1, 2);
      const targetId = model.instances[0].id;
      const outsideId = "already-selected-outside";
      let selectedIds = operation === "add" ? [outsideId] : [targetId, outsideId];
      const onSelectParts = vi.fn((requestedIds: readonly string[], requestedOperation: SelectionOperation) => {
        selectedIds = applySelectionOperation(selectedIds, requestedIds, requestedOperation);
      });
      const props = {
        projectId: `resize-active-${mode}-${operation}`, bricks: [], imported: model,
        selectedId: selectedIds[0] ?? null, selectedIds,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const modeButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => modeButton.click());
      if (mode === "lasso") act(() => modeButton.click());
      const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
      if (operation === "subtract") {
        act(() => operationButton.click());
        act(() => operationButton.click());
      } else {
        act(() => operationButton.click());
      }

      const remap = (
        point: { x: number; y: number },
        previousWidth: number,
        previousHeight: number,
        nextWidth: number,
        nextHeight: number,
      ) => {
        const scale = nextHeight / previousHeight;
        return {
          x: nextWidth / 2 + (point.x - previousWidth / 2) * scale,
          y: nextHeight / 2 + (point.y - previousHeight / 2) * scale,
        };
      };
      const center = catalogProjection()(0.25, -0.25, 0);
      let start = { x: center.x - 45, y: center.y - 45 };
      let upperRight = { x: center.x + 45, y: center.y - 45 };
      let lowerRight = { x: center.x + 45, y: center.y + 45 };
      let lowerLeft = { x: center.x - 45, y: center.y + 45 };
      canvasTop = 120;
      pointer("pointerdown", start.x, start.y + canvasTop);
      if (mode === "rectangle") {
        pointer("pointermove", lowerRight.x, lowerRight.y + canvasTop);
      } else {
        pointer("pointermove", upperRight.x, upperRight.y + canvasTop);
        pointer("pointermove", lowerRight.x, lowerRight.y + canvasTop);
      }

      const resizeViewport = (width: number, height: number, top: number) => {
        const previousWidth = canvasWidth, previousHeight = canvasHeight;
        start = remap(start, previousWidth, previousHeight, width, height);
        upperRight = remap(upperRight, previousWidth, previousHeight, width, height);
        lowerRight = remap(lowerRight, previousWidth, previousHeight, width, height);
        lowerLeft = remap(lowerLeft, previousWidth, previousHeight, width, height);
        canvasWidth = width;
        canvasHeight = height;
        canvasTop = top;
        act(() => resizeCallbacks[0]([], {} as ResizeObserver));

        const firstPoint = element.querySelector<SVGPathElement>(
          "[data-testid='selection-marquee'] path",
        )!.getAttribute("d")!.match(/^M ([\d.-]+) ([\d.-]+)/)!;
        expect(Number(firstPoint[1])).toBeCloseTo(start.x);
        expect(Number(firstPoint[2])).toBeCloseTo(start.y);
      };
      resizeViewport(600, 900, 80);
      resizeViewport(600, 400, 0);
      if (mode === "rectangle") {
        pointer("pointermove", lowerRight.x, lowerRight.y + canvasTop);
        pointer("pointerup", lowerRight.x, lowerRight.y + canvasTop);
      } else {
        pointer("pointermove", lowerLeft.x, lowerLeft.y + canvasTop);
        pointer("pointerup", lowerLeft.x, lowerLeft.y + canvasTop);
      }

      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts).toHaveBeenCalledWith([targetId], operation);
      const expectedSelectedIds = operation === "add" ? [outsideId, targetId] : [outsideId];
      expect([...selectedIds].sort()).toEqual([...expectedSelectedIds].sort());
    },
  );
  it.each([
    ["rectangle", "add"],
    ["rectangle", "subtract"],
    ["lasso", "add"],
    ["lasso", "subtract"],
  ] as const)(
    "finishes an active %s %s selection against the resized height on release",
    async (mode, operation) => {
      const model = engineFixture(1, 2);
      const targetId = model.instances[0].id;
      const outsideId = "already-selected-outside";
      let selectedIds = operation === "add" ? [outsideId] : [targetId, outsideId];
      const onSelectParts = vi.fn((requestedIds: readonly string[], requestedOperation: SelectionOperation) => {
        selectedIds = applySelectionOperation(selectedIds, requestedIds, requestedOperation);
      });
      const props = {
        projectId: `resize-release-${mode}-${operation}`, bricks: [], imported: model,
        selectedId: selectedIds[0] ?? null, selectedIds,
        selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
        onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
      };
      act(() => root.render(<BuilderCanvas {...props} />));
      await act(async () => {
        await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
      });
      host = element.querySelector("[data-testid='canvas-3d']")!;
      flushFrame();

      const modeButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
      act(() => modeButton.click());
      if (mode === "lasso") act(() => modeButton.click());
      const operationButton = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-operation']")!;
      if (operation === "subtract") {
        act(() => operationButton.click());
        act(() => operationButton.click());
      } else {
        act(() => operationButton.click());
      }

      const previousHeight = canvasHeight;
      const remapForHeight = (point: { x: number; y: number }, nextHeight: number) => ({
        x: canvasWidth / 2 + (point.x - canvasWidth / 2) * nextHeight / previousHeight,
        y: nextHeight / 2 + (point.y - previousHeight / 2) * nextHeight / previousHeight,
      });
      const center = catalogProjection()(0.25, -0.25, 0);
      const start = { x: center.x - 45, y: center.y - 45 };
      const upperRight = { x: center.x + 45, y: center.y - 45 };
      const lowerRight = { x: center.x + 45, y: center.y + 45 };
      const lowerLeft = { x: center.x - 45, y: center.y + 45 };
      canvasTop = 120;
      pointer("pointerdown", start.x, start.y + canvasTop);
      if (mode === "rectangle") {
        pointer("pointermove", lowerRight.x, lowerRight.y + canvasTop);
      } else {
        pointer("pointermove", upperRight.x, upperRight.y + canvasTop);
        pointer("pointermove", lowerRight.x, lowerRight.y + canvasTop);
      }

      const resizedHeight = 400;
      const resizedLowerRight = remapForHeight(lowerRight, resizedHeight);
      const resizedLowerLeft = remapForHeight(lowerLeft, resizedHeight);
      canvasHeight = resizedHeight;
      canvasTop = 0;
      act(() => resizeCallbacks[0]([], {} as ResizeObserver));

      pointer("pointerup",
        mode === "rectangle" ? resizedLowerRight.x : resizedLowerLeft.x,
        mode === "rectangle" ? resizedLowerRight.y : resizedLowerLeft.y);

      expect(onSelectParts).toHaveBeenCalledOnce();
      expect(onSelectParts).toHaveBeenCalledWith([targetId], operation);
      const expectedSelectedIds = operation === "add" ? [outsideId, targetId] : [outsideId];
      expect([...selectedIds].sort()).toEqual([...expectedSelectedIds].sort());
    },
  );
  it("transforms each large-model part bound once into camera space", async () => {
    const model = engineFixture(1_200, 1), onSelectParts = vi.fn();
    const props = {
      projectId: "large-spatial-selection", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onSelectParts, onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined(), { timeout: 5_000 });
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    const applyMatrix4 = vi.spyOn(Vector3.prototype, "applyMatrix4");
    const updateWorldMatrix = vi.spyOn(observed.camera!, "updateWorldMatrix");
    act(() => element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!.click());
    pointer("pointerdown", 0, 0);
    pointer("pointermove", 600, 600);
    pointer("pointerup", 600, 600);

    expect(onSelectParts).toHaveBeenCalledOnce();
    expect(onSelectParts.mock.calls[0][0]).toContain(model.instances[0].id);
    expect(applyMatrix4.mock.calls.filter(([matrix]) => matrix.equals(observed.camera!.matrixWorldInverse)))
      .toHaveLength(model.instances.length * 8);
    expect(updateWorldMatrix).toHaveBeenCalledOnce();
  });
  it("keeps a long lasso gesture bounded", async () => {
    const { props } = await mount("select");
    const mode = element.querySelector<HTMLButtonElement>("[data-testid='button-selection-region-mode']")!;
    act(() => mode.click());
    act(() => mode.click());
    pointer("pointerdown", 20, 20);
    act(() => {
      for (let index = 0; index < 6_000; index++) {
        const x = 20 + (index % 100) * 5;
        const y = 20 + (Math.floor(index / 100) % 2) * 5;
        const event = new MouseEvent("pointermove", {
          clientX: x, clientY: y, bubbles: true, cancelable: true,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        host.dispatchEvent(event);
      }
    });
    const path = element.querySelector<SVGPathElement>("[data-testid='selection-marquee'] path")!;
    const segmentCount = (path.getAttribute("d")!.match(/L /g) ?? []).length;
    expect(segmentCount).toBeLessThanOrEqual(255);

    pointer("pointerup", 30, 30);
    expect(props.onSelectParts).toHaveBeenCalledOnce();
  });
  function expectGestureGuideLine(title: string): void {
    expect(GESTURE_GUIDE_SECTIONS.flatMap(section => section.gestures).some(line => line.title === title)).toBe(true);
  }
  it("outlines every selected imported part in the WebGL scene", async () => {
    vi.spyOn(PartOutlines.prototype, "canDraw").mockReturnValue(true);
    const outlines = vi.spyOn(PartOutlines.prototype, "draw").mockReturnValue(true);
    observed.webglEnabled = true;
    const model = engineFixture(2, 3), selectedIds = model.instances.slice(0, 2).map(instance => instance.id);
    const props = { projectId: "multi-selected-import", bricks: [], imported: model,
      selectedId: selectedIds[0], selectedIds, selectedType: "brick-2x4" as const,
      selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene3d?.children.some(child => instanceIndex(child as Group))).toBe(true));
    });
    flushFrame();
    expect(outlines.mock.calls.filter(call => call[5] === "#e45e32")).toHaveLength(2);
    expect(outlines.mock.calls.every(call => call[2].geometry.length > 0)).toBe(true);
  });
  it("selects a part after a short, stationary tap in view mode", async () => {
    const { props, point, model } = await mount("view");
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);

    expect(props.onViewPartTap).toHaveBeenCalledWith(model.instances[0].id);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
  });
  it("zooms in by two on a double tap on empty space in view mode", async () => {
    expectGestureGuideLine("gesture.view.zoom.title");
    await mount("view");
    flushFrame();
    const target = new Vector3(...observed.cameraPose!.target);
    const initialDistance = observed.camera!.position.distanceTo(target);
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    flushFrame();

    const zoomedDistance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    expect(zoomedDistance).toBeCloseTo(initialDistance / 2, 2);
  });
  it("zooms toward the pointer on wheel input and prevents page scrolling", async () => {
    const onViewCameraChange = vi.fn();
    const { props } = await mount("view");
    act(() => root.render(<BuilderCanvas {...props} onViewCameraChange={onViewCameraChange} />));
    flushFrame();
    const initialTarget = observed.cameraPose!.target;
    const initialDistance = observed.cameraPose!.distance;

    const zoomIn = wheel(-120);
    flushFrame();

    expect(zoomIn.defaultPrevented).toBe(true);
    expect(observed.cameraPose!.distance).toBeLessThan(initialDistance);
    expect(observed.cameraPose!.target).not.toEqual(initialTarget);
    expect(onViewCameraChange).toHaveBeenCalledOnce();

    const zoomedDistance = observed.cameraPose!.distance;
    wheel(120);
    flushFrame();
    expect(observed.cameraPose!.distance).toBeGreaterThan(zoomedDistance);
    expectGestureGuideLine("gesture.mouse.wheel.title");
  });
  it("keeps the camera target stable and finite when repeated wheel input reaches either distance limit", async () => {
    await mount("view");
    const camera = observed.camera!;
    const expectFiniteCamera = () => {
      camera.updateMatrixWorld(true);
      expect(observed.cameraPose!.target.every(Number.isFinite)).toBe(true);
      expect(camera.position.toArray().every(Number.isFinite)).toBe(true);
      expect(camera.getWorldDirection(new Vector3()).toArray().every(Number.isFinite)).toBe(true);
      expect(camera.matrixWorld.elements.every(Number.isFinite)).toBe(true);
    };

    for (let index = 0; index < 20 && observed.cameraPose!.distance > 3; index++) {
      wheel(-1200);
      flushFrame();
    }
    expect(observed.cameraPose!.distance).toBeCloseTo(3, 8);
    expectFiniteCamera();
    const minimumTarget = [...observed.cameraPose!.target];
    for (let index = 0; index < 5; index++) {
      wheel(-1200);
      flushFrame();
    }
    expect(observed.cameraPose!.distance).toBeCloseTo(3, 8);
    expect(observed.cameraPose!.target).toEqual(minimumTarget);
    expectFiniteCamera();

    for (let index = 0; index < 20; index++) {
      wheel(1200);
      flushFrame();
    }
    const maxDistance = Math.max(1500, camera.far / 2);
    expect(observed.cameraPose!.distance).toBeLessThanOrEqual(maxDistance);
    expectFiniteCamera();
    const maximumTarget = [...observed.cameraPose!.target];
    for (let index = 0; index < 5; index++) {
      wheel(1200);
      flushFrame();
    }
    expect(observed.cameraPose!.distance).toBeLessThanOrEqual(maxDistance);
    expect(observed.cameraPose!.target).toEqual(maximumTarget);
    expectFiniteCamera();
  });
  it("keeps the point under the cursor anchored during wheel zoom at varied angles", async () => {
    const { props } = await mount("view");
    const basePose = observed.cameraPose!;
    const anglesAndCursors = [
      { theta: 0.28, phi: 0.42, cursor: { x: 118, y: 126 } },
      { theta: 1.84, phi: 1.12, cursor: { x: 476, y: 174 } },
      { theta: 4.12, phi: 0.76, cursor: { x: 214, y: 492 } },
    ];

    for (const [index, { theta, phi, cursor }] of anglesAndCursors.entries()) {
      const viewCamera: InstructionCamera = {
        theta,
        phi,
        distance: basePose.distance,
        target: basePose.target as [number, number, number],
        referenceDistance: basePose.distance,
        referenceTarget: basePose.target as [number, number, number],
      };
      await act(async () => root.render(
        <BuilderCanvas {...props} viewStepId={`wheel-anchor-${index}`} viewCamera={viewCamera} />,
      ));
      flushFrame();

      const camera = observed.camera!;
      camera.updateMatrixWorld(true);
      const ray = new Raycaster();
      const ndc = new Vector2((cursor.x - 300) / 300, (300 - cursor.y) / 300);
      ray.setFromCamera(ndc, camera);
      const target = new Vector3(...viewCamera.target);
      const zoomPlane = new Plane().setFromNormalAndCoplanarPoint(
        camera.getWorldDirection(new Vector3()),
        target,
      );
      const anchoredPoint = ray.ray.intersectPlane(zoomPlane, new Vector3())!;
      expect(anchoredPoint).toBeDefined();

      wheel(-120, cursor.x, cursor.y);
      flushFrame();

      const projected = anchoredPoint.clone().project(camera);
      expect((projected.x + 1) * 300).toBeCloseTo(cursor.x, 5);
      expect((1 - projected.y) * 300).toBeCloseTo(cursor.y, 5);
    }
  });
  it("zooms in by two on a double tap on empty space in selection mode", async () => {
    expectGestureGuideLine("gesture.select.zoom.title");
    await mount("select");
    flushFrame();
    const target = new Vector3(...observed.cameraPose!.target);
    const initialDistance = observed.camera!.position.distanceTo(target);
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    flushFrame();

    const zoomedDistance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    expect(zoomedDistance).toBeCloseTo(initialDistance / 2, 2);
  });
  it("does not double-tap zoom on empty space while a menu is open", async () => {
    const { props } = await mount("select");
    act(() => root.render(<BuilderCanvas {...props} emptyDoubleTapZoomEnabled={false} />));
    flushFrame();
    const target = new Vector3(...observed.cameraPose!.target);
    const initialDistance = observed.camera!.position.distanceTo(target);
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    flushFrame();

    const distance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    expect(distance).toBeCloseTo(initialDistance, 2);
  });
  it("does not zoom when a menu opens between empty-space taps", async () => {
    const { props } = await mount("select");
    flushFrame();
    const target = new Vector3(...observed.cameraPose!.target);
    const initialDistance = observed.camera!.position.distanceTo(target);
    const empty = { x: 8, y: 8 };

    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);

    act(() => root.render(<BuilderCanvas {...props} emptyDoubleTapZoomEnabled={false} />));
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    flushFrame();

    const distance = observed.camera!.position.distanceTo(new Vector3(...observed.cameraPose!.target));
    expect(distance).toBeCloseTo(initialDistance, 2);
  });
  it("does not use a build-mode empty tap to zoom after switching to select mode", async () => {
    const { props } = await mount("build");
    flushFrame();
    const initialDistance = observed.cameraPose!.distance;
    const empty = { x: 8, y: 8 };

    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    act(() => root.render(<BuilderCanvas {...props} toolMode="select" />));
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    flushFrame();

    expect(observed.cameraPose!.distance).toBeCloseTo(initialDistance, 2);
    expect(props.onPlace).not.toHaveBeenCalled();
  });
  it("treats an empty tap after a mode change as a single build tap", async () => {
    const { props } = await mount("view");
    const empty = { x: 8, y: 8 };

    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    act(() => root.render(<BuilderCanvas {...props} toolMode="build" />));
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);

    expect(props.onPlace).not.toHaveBeenCalled();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });
    expect(props.onPlace).toHaveBeenCalledOnce();
    expect(props.onPlace.mock.calls[0][2]).toEqual({ stayInBuildMode: true, floorSnap: true });
  });
  it("keeps Build mode by default after double-tap placement", async () => {
    expectGestureGuideLine("gesture.build.doubleTap.title");
    const { props } = await mount("build");
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-auto-select-after-placement']")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    expect(props.onPlace).not.toHaveBeenCalled();

    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);

    expect(props.onPlace).toHaveBeenCalledOnce();
    expect(props.onPlace.mock.calls[0][2]).toEqual({ stayInBuildMode: true, floorSnap: true });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });
    expect(props.onPlace).toHaveBeenCalledOnce();
  });
  it("can switch to Select after double-tap placement when the toggle is enabled", async () => {
    const { props } = await mount("build");
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-auto-select-after-placement']")!;
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    expect(props.onPlace).toHaveBeenCalledOnce();
    expect(props.onPlace.mock.calls[0][2]).toEqual({ floorSnap: true });
  });
  it("keeps a single empty-space tap in build mode as the normal placement action", async () => {
    const { props } = await mount("build");
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    expect(props.onPlace).not.toHaveBeenCalled();

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });

    expect(props.onPlace).toHaveBeenCalledOnce();
    expect(props.onPlace.mock.calls[0][2]).toEqual({ stayInBuildMode: true, floorSnap: true });
  });
  it("cancels a delayed empty-space placement when a menu opens", async () => {
    const { props } = await mount("build");
    const empty = { x: 8, y: 8 };
    pointer("pointerdown", empty.x, empty.y);
    pointer("pointerup", empty.x, empty.y);
    expect(props.onPlace).not.toHaveBeenCalled();

    act(() => root.render(<BuilderCanvas {...props} emptyDoubleTapZoomEnabled={false} />));
    act(() => root.render(<BuilderCanvas {...props} emptyDoubleTapZoomEnabled />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });

    expect(props.onPlace).not.toHaveBeenCalled();
  });
  it("treats a build-mode part double tap as one normal placement", async () => {
    expectGestureGuideLine("gesture.build.doubleTapPart.title");
    const { props, point } = await mount("build");
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });
    expect(props.onPlace).toHaveBeenCalledOnce();
    expect(props.onPlace.mock.calls[0][2]).toEqual({ stayInBuildMode: true });
  });
  it("cancels a delayed build-mode part placement during renderer recovery", async () => {
    observed.webglEnabled = true;
    const brick: Brick = {
      id: "part-tap-during-recovery", type: "brick-2x2", color: "#B40000",
      x: 0, y: 0, z: 0, rotation: 0,
    };
    const props = {
      projectId: "part-tap-during-recovery",
      bricks: [brick],
      selectedId: null,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "build" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);
    const projectedTap = new Vector3(0, 1.11, 0).project(observed.camera!);
    const point = { x: (projectedTap.x + 1) * 300, y: (1 - projectedTap.y) * 300 };
    const originalCanvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onPlace).not.toHaveBeenCalled();

    act(() => originalCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => {
        const replacement = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']");
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(originalCanvas);
        expect(replacement?.dataset.webglProfile).toBe("legacy");
      });
    });
    expect(props.onPlace).not.toHaveBeenCalled();

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });

    expect(props.onPlace).not.toHaveBeenCalled();
  });
  it("cancels a delayed empty-space placement during renderer recovery", async () => {
    observed.webglEnabled = true;
    const props = {
      projectId: "empty-tap-during-recovery",
      bricks: [],
      selectedId: null,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "build" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();

    const emptyPoint = { x: 8, y: 8 };
    const originalCanvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;
    pointer("pointerdown", emptyPoint.x, emptyPoint.y);
    pointer("pointerup", emptyPoint.x, emptyPoint.y);
    expect(props.onPlace).not.toHaveBeenCalled();

    act(() => originalCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => {
        const replacement = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']");
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(originalCanvas);
        expect(replacement?.dataset.webglProfile).toBe("legacy");
      });
    });
    expect(props.onPlace).not.toHaveBeenCalled();

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 620)); });

    expect(props.onPlace).not.toHaveBeenCalled();
  });
  it("opens rotation controls on a double tap only in selection mode", async () => {
    expectGestureGuideLine("gesture.select.rotate.title");
    const { props, point, model } = await mount("select");
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onOpenRotationControls).toHaveBeenCalledWith(model.instances[0].id);
    expect(props.onPlace).not.toHaveBeenCalled();
  });
  it("does not open rotation controls on a view-mode double tap after tap-selection switches modes", async () => {
    const { props, point, model } = await mount("view");
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onViewPartTap).toHaveBeenCalledWith(model.instances[0].id);
    act(() => root.render(<BuilderCanvas {...props} toolMode="select" selectedId={model.instances[0].id} />));
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
    expect(props.onSelect).toHaveBeenCalledWith(model.instances[0].id);
  });
  it("does nothing on a view-mode part double tap when tap-selection is disabled", async () => {
    expectGestureGuideLine("gesture.view.doubleTapPart.title");
    const { props, point } = await mount("view");
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-view-tap-select-toggle']")!;
    act(() => toggle.click());
    const target = new Vector3(...observed.cameraPose!.target);
    const initialDistance = observed.camera!.position.distanceTo(target);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onViewPartTap).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
    expect(observed.camera!.position.distanceTo(target)).toBeCloseTo(initialDistance);
  });
  it("disables part picking and connector markers in a presentation-only view", async () => {
    const { props, point } = await mount("view");
    const draw = vi.spyOn(ConnectionOverlay.prototype, "draw");
    act(() => root.render(<BuilderCanvas {...props} selectedId={null} viewPartSelectionEnabled={false} hideConnections />));
    flushFrame();

    expect(element.querySelector("[data-testid='button-view-tap-select-toggle']")).toBeNull();
    expect(element.querySelector("[data-testid='button-multiselect-on-tap']")).toBeNull();
    expect(element.querySelector("[data-testid='button-group-selection']")).toBeNull();
    expect(draw.mock.contexts.at(-1)?.visible).toBe(false);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onViewPartTap).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();

    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 30, point.y + 15);
    pointer("pointerup", point.x + 30, point.y + 15);
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    draw.mockRestore();
  });
  it("does not open rotation controls on a delete-mode double tap", async () => {
    expectGestureGuideLine("gesture.delete.doubleTap.title");
    const { props, point, model } = await mount("delete");
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
    expect(props.onSelect).toHaveBeenCalledOnce();
    expect(props.onSelect).toHaveBeenNthCalledWith(1, model.instances[0].id);
  });
  it.each(["select", "view", "delete"] as const)("takes the closest part for a finger just next to it in %s mode", async mode => {
    const { props, point, model } = await mount(mode);
    const tap = (x: number, pointerType: string) => {
      pointer("pointerdown", x, point.y, 1, { pointerType });
      pointer("pointerup", x, point.y, 1, { pointerType });
    };
    const chosen = mode === "view" ? props.onViewPartTap : props.onSelect;
    const hits = (x: number, pointerType: string) => {
      chosen.mockClear();
      tap(x, pointerType);
      // Two taps in the same place would count as a double tap.
      tap(5, "mouse");
      return chosen.mock.calls.some(([id]) => id !== null);
    };
    let edge = point.x;
    while (hits(edge, "mouse")) edge += 4;
    expect(edge).toBeGreaterThan(point.x);
    chosen.mockClear();
    tap(edge + 6, "touch");
    expect(chosen).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(new RegExp(model.instances.map(part => part.id).join("|"))));
    expect(hits(edge + 6, "mouse")).toBe(false);
    expect(hits(edge + 40, "touch")).toBe(false);
  });
  it("keeps long presses in view mode while allowing camera orbit", async () => {
    const { props, point } = await mount("view");
    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", point.x, point.y);
    await new Promise(resolve => setTimeout(resolve, 420));
    pointer("pointermove", point.x + 30, point.y + 15);
    pointer("pointerup", point.x + 30, point.y + 15);

    expect(props.onViewPartTap).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
  });
  it("opens actions for a selected part after a stationary long press without moving the camera", async () => {
    expectGestureGuideLine("gesture.select.longPress.title");
    const { props, point, model } = await mount("select");
    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", point.x, point.y);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SELECT_LONG_PRESS_DELAY_MS + 30)); });
    expect(props.onLongPressSelected).toHaveBeenCalledOnce();
    expect(props.onLongPressSelected).toHaveBeenCalledWith([model.instances[0].id], point);
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
    expect(observed.camera!.position.equals(cameraBefore)).toBe(true);
    pointer("pointerup", point.x, point.y);
  });
  function mouse(type: string, x: number, y: number) {
    act(() => {
      const event = new MouseEvent(type, { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
      host.dispatchEvent(event);
      if (type === "contextmenu") lastMenuPrevented = event.defaultPrevented;
    });
  }
  let lastMenuPrevented = false;
  it.each([
    ["before the button is released", ["pointerdown", "contextmenu", "pointerup"]],
    ["after the button is released", ["pointerdown", "pointerup", "contextmenu"]],
  ])("opens the same actions with a right click that is reported %s", async (_name, events) => {
    const { props, point, model } = await mount("select");
    for (const type of events) mouse(type, point.x, point.y);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SELECT_LONG_PRESS_DELAY_MS + 30)); });
    expect(props.onLongPressSelected).toHaveBeenCalledOnce();
    expect(props.onLongPressSelected).toHaveBeenCalledWith([model.instances[0].id], point);
    expect(lastMenuPrevented).toBe(true);
    // Pressing selects the part; releasing must not count as another tap.
    expect(props.onSelect.mock.calls).toEqual([[model.instances[0].id]]);
    expect(props.onToggleSelection).not.toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
  });
  it("opens no actions when the right button is dragged or a finger reports a context menu", async () => {
    const { props, point } = await mount("select");
    mouse("pointerdown", point.x, point.y);
    mouse("pointermove", point.x + 30, point.y);
    mouse("pointerup", point.x + 30, point.y);
    mouse("contextmenu", point.x + 30, point.y);
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    mouse("contextmenu", point.x, point.y);
    expect(props.onLongPressSelected).not.toHaveBeenCalled();
    expect(lastMenuPrevented).toBe(false);
  });
  it("cancels a selected-part long press during renderer recovery", async () => {
    observed.webglEnabled = true;
    const brick: Brick = {
      id: "long-press-during-recovery", type: "brick-2x2", color: "#B40000",
      x: 0, y: 0, z: 0, rotation: 0,
    };
    const props = {
      projectId: "long-press-during-recovery",
      bricks: [brick],
      selectedId: brick.id,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
      onLongPressSelected: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();
    observed.camera!.updateMatrixWorld(true);
    const projected = new Vector3(0, 1.11, 0).project(observed.camera!);
    const point = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
    const originalCanvas = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']")!;

    pointer("pointerdown", point.x, point.y);
    expect(props.onLongPressSelected).not.toHaveBeenCalled();

    act(() => originalCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await act(async () => {
      await vi.waitFor(() => {
        const replacement = element.querySelector<HTMLCanvasElement>("[data-renderer='webgl']");
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(originalCanvas);
        expect(replacement?.dataset.webglProfile).toBe("legacy");
      });
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, SELECT_LONG_PRESS_DELAY_MS + 30));
    });

    expect(props.onLongPressSelected).not.toHaveBeenCalled();
  });
  it("cancels the select-mode long press when the finger moves", async () => {
    const { props, point } = await mount("select");
    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 18, point.y);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SELECT_LONG_PRESS_DELAY_MS + 30)); });
    pointer("pointerup", point.x + 18, point.y);
    expect(props.onLongPressSelected).not.toHaveBeenCalled();
  });
  it.each([
    ["view", "gesture.view.orbit.title"],
    ["select", "gesture.select.camera.title"],
    ["delete", "gesture.delete.camera.title"],
  ] as const)("implements the documented one-finger camera orbit in %s mode", async (toolMode, guideTitle) => {
    const guideLines = GESTURE_GUIDE_SECTIONS.flatMap(section => section.gestures);
    expect(guideLines.some(line => line.title === guideTitle)).toBe(true);
    const { props } = await mount(toolMode);
    const cameraBefore = observed.camera!.position.clone();
    pointer("pointerdown", 8, 8);
    pointer("pointermove", 38, 28);
    flushFrame();
    pointer("pointerup", 38, 28);

    expect(observed.camera!.position.equals(cameraBefore)).toBe(false);
    expect(props.onMove).not.toHaveBeenCalled();
    expect(props.onPlace).not.toHaveBeenCalled();
    expect(props.onOpenRotationControls).not.toHaveBeenCalled();
  });
  it("allows disabling view-mode tap selection with its icon toggle", async () => {
    const { props, point } = await mount("view");
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid='button-view-tap-select-toggle']")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.classList.contains("canvas-control-toggle")).toBe(true);
    expect(toggle.classList.contains("view-tap-select-toggle")).toBe(true);
    expect(toggle.querySelector("svg")).not.toBeNull();
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);
    expect(props.onViewPartTap).not.toHaveBeenCalled();

    act(() => root.render(<BuilderCanvas {...props} toolMode="select" />));
    expect(element.querySelector("[data-testid='button-view-tap-select-toggle']")).toBeNull();
  });
  it("preserves the user's zoom when the selection controls resize the canvas", async () => {
    await mount("view");
    const gesture = vi.spyOn(cameraGestures, "cameraGesture");
    pointer("pointerdown", 240, 300, 1);
    pointer("pointerdown", 290, 300, 2);
    pointer("pointermove", 340, 300, 2);
    flushFrame();
    const zoomedDistance = gesture.mock.results.at(-1)!.value.distance;
    expect(zoomedDistance).toBeLessThan(gesture.mock.calls[0][0].camera.distance);
    pointer("pointerup", 340, 300, 2);
    pointer("pointerup", 240, 300, 1);

    // Selecting a part makes the mobile action row reduce the canvas height.
    canvasHeight = 500;
    act(() => resizeCallbacks[0]([], {} as ResizeObserver));
    pointer("pointerdown", 240, 300, 1);
    pointer("pointerdown", 290, 300, 2);
    pointer("pointermove", 291, 300, 2);
    flushFrame();
    expect(gesture.mock.calls.at(-1)![0].camera.distance).toBeCloseTo(zoomedDistance);
  });
  it("reports the rotated and zoomed touch camera when an instruction gesture ends", async () => {
    const { props } = await mount("view");
    const onViewCameraChange = vi.fn();
    act(() => root.render(<BuilderCanvas {...props} viewStepId="step-2" onViewCameraChange={onViewCameraChange} />));
    const gesture = vi.spyOn(cameraGestures, "cameraGesture");
    pointer("pointerdown", 240, 300, 1);
    pointer("pointerdown", 290, 300, 2);
    pointer("pointermove", 340, 330, 2);
    pointer("pointerup", 340, 330, 2);
    const saved = onViewCameraChange.mock.lastCall![0];
    const moved = gesture.mock.results.at(-1)!.value;
    expect(saved.distance).toBeCloseTo(moved.distance);
    // Mounted as the editor, so the fitted reference is the editor start view.
    expect(saved.theta).toBe(EDITOR_DEFAULT_THETA);
    expect(saved.phi).toBe(DEFAULT_INSTRUCTION_PHI);
    expect(onViewCameraChange.mock.lastCall![1]).toHaveLength(3);
    expect(saved.target).toHaveLength(3);
    expect(saved.referenceDistance).toBeGreaterThan(0);
  });
  it("does not convert a two-finger pan or zoom into instruction rotation", async () => {
    const { props } = await mount("view");
    const onViewCameraChange = vi.fn();
    act(() => root.render(<BuilderCanvas {...props} viewStepId="pan-only" onViewCameraChange={onViewCameraChange} />));
    const initialTarget = [...observed.cameraPose!.target];
    pointer("pointerdown", 240, 300, 1);
    pointer("pointerdown", 290, 300, 2);
    pointer("pointermove", 260, 330, 1);
    pointer("pointermove", 310, 330, 2);
    flushFrame();
    expect(observed.cameraPose!.target).not.toEqual(initialTarget);
    pointer("pointerup", 340, 300, 2);
    expect(onViewCameraChange).toHaveBeenCalledOnce();
    expect(onViewCameraChange.mock.lastCall![1]).toBeUndefined();
    const savedCamera = onViewCameraChange.mock.lastCall![0];
    act(() => root.render(<BuilderCanvas {...props} viewStepId="pan-only" viewCamera={savedCamera}
      onViewCameraChange={onViewCameraChange} />));
    flushFrame();
    expect(observed.cameraPose!.target).toEqual(savedCamera.target);
  });
  for (const toolMode of ["view", "build", "select", "delete"] as const) {
    it(`applies every documented two-finger camera action in ${toolMode} mode`, async () => {
      await mount(toolMode);
      const gesture = vi.spyOn(cameraGestures, "cameraGesture");
      const expectedBehaviors = new Set(CAMERA_GESTURE_GUIDE.map(item => item.behavior));

      for (const behavior of expectedBehaviors) {
        const start = { x: 200, y: 260 };
        const second = { x: 260, y: 260 };
        pointer("pointerdown", start.x, start.y, 31);
        pointer("pointerdown", second.x, second.y, 32);

        if (behavior === "pan") {
          pointer("pointermove", start.x + 20, start.y + 15, 31);
          pointer("pointermove", second.x + 20, second.y + 15, 32);
        } else if (behavior === "pinch") {
          pointer("pointermove", start.x - 20, start.y, 31);
          pointer("pointermove", second.x + 20, second.y, 32);
        } else {
          const angle = 0.4, centerX = (start.x + second.x) / 2, centerY = start.y;
          pointer("pointermove", centerX - 30 * Math.cos(angle), centerY - 30 * Math.sin(angle), 31);
          pointer("pointermove", centerX + 30 * Math.cos(angle), centerY + 30 * Math.sin(angle), 32);
        }
        flushFrame();

        const { camera } = gesture.mock.calls.at(-1)![0];
        const result = gesture.mock.results.at(-1)!.value;
        if (behavior === "pan") {
          expect(result.target).not.toEqual(camera.target);
          expect(result.distance).toBe(camera.distance);
          expect(result.theta).toBe(camera.theta);
        } else if (behavior === "pinch") {
          expect(result.distance).toBeLessThan(camera.distance);
          expect(result.target).toEqual(camera.target);
          expect(result.theta).toBe(camera.theta);
        } else {
          expect(result.theta).not.toBe(camera.theta);
          expect(result.distance).toBeCloseTo(camera.distance);
          expect(result.target.distanceTo(camera.target)).toBeLessThan(1e-10);
        }

        pointer("pointerup", start.x, start.y, 31);
        pointer("pointerup", second.x, second.y, 32);
      }

      expect([...expectedBehaviors]).toEqual(["pan", "pinch", "twist"]);
    });

    it(`takes over touches on parts in ${toolMode} without editor transactions`, async () => {
      const { props, point, model } = await mount(toolMode);
      const original = observed.scene!.positions.slice();
      const gesture = vi.spyOn(cameraGestures, "cameraGesture");
      pointer("pointerdown", point.x, point.y);
      if (toolMode === "delete") expect(props.onSelect).not.toHaveBeenCalled();
      const selections = props.onSelect.mock.calls.length;
      pointer("pointerdown", point.x + 180, point.y, 2);
      pointer("pointermove", point.x + 40, point.y + 30);
      pointer("pointermove", point.x + 220, point.y + 30, 2);
      flushFrame();
      const next = gesture.mock.results.at(-1)!.value;
      const start = gesture.mock.calls[0][0].camera;
      expect(next.theta).toBe(start.theta); expect(next.phi).toBe(start.phi);
      expect(next.distance).toBeCloseTo(start.distance);
      expect(next.target).not.toEqual(start.target);
      pointer("pointerup", point.x + 220, point.y + 30, 2);
      const count = gesture.mock.calls.length;
      pointer("pointermove", point.x + 80, point.y + 80);
      pointer("pointerup", point.x + 80, point.y + 80);
      pointer("pointerup", point.x + 80, point.y + 80);
      expect(gesture).toHaveBeenCalledTimes(count);
      expect(props.onMove).not.toHaveBeenCalled();
      expect(props.onPlace).not.toHaveBeenCalled();
      expect(props.onSelect).toHaveBeenCalledTimes(selections);
      expect(observed.scene!.positions).toEqual(original);
      expect(model.instances[0].matrix).toEqual(props.imported.instances[0].matrix);
    });
  }
  for (const end of ["pointerup", "pointercancel", "lostpointercapture"]) {
    it(`rebases after ${end} with a third finger and starts fresh gestures from the current camera`, async () => {
      const { props } = await mount("build");
      const gesture = vi.spyOn(cameraGestures, "cameraGesture");
      pointer("pointerdown", 20, 30);
      pointer("pointerdown", 220, 30, 2);
      pointer("pointermove", 40, 50);
      pointer("pointermove", 240, 50, 2);
      const before = gesture.mock.results.at(-1)!.value;
      pointer("pointerdown", 400, 400, 3);
      const count = gesture.mock.calls.length;
      pointer("pointermove", 450, 450, 3);
      expect(gesture).toHaveBeenCalledTimes(count);
      pointer(end, 40, 50);
      pointer("pointermove", 240, 50, 2);
      expect(gesture.mock.results.at(-1)!.value).toEqual(before);
      pointer("pointerup", 450, 450, 3);
      pointer("pointermove", 250, 60, 2);
      pointer("pointerdown", 100, 100, 4);
      pointer("pointermove", 100, 100, 4);
      expect(gesture.mock.results.at(-1)!.value).toEqual(before);
      pointer("pointerup", 100, 100, 4);
      pointer("pointerup", 250, 60, 2);
      pointer("pointerdown", 10, 10, 5);
      pointer("pointerdown", 210, 10, 6);
      pointer("pointermove", 210, 10, 6);
      expect(gesture.mock.calls.at(-1)![0].camera).toEqual(before);
      pointer("pointerup", 210, 10, 6); pointer("pointerup", 10, 10, 5);
      expect(props.onPlace).not.toHaveBeenCalled();
      expect(props.onMove).not.toHaveBeenCalled();
    });
  }
  it("clears a queued drag preview before two-finger takeover and still permits a new delete tap", async () => {
    const { props, point } = await mount();
    const original = observed.scene!.positions.slice();
    const preview = vi.spyOn(softwareRendering, "previewSoftware");
    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 50, point.y + 10);
    pointer("pointerdown", point.x - 100, point.y, 2);
    flushFrame();
    expect(preview).not.toHaveBeenCalled();
    expect(observed.scene!.positions).toEqual(original);
    pointer("pointerup", point.x + 50, point.y + 10);
    pointer("pointerup", point.x - 100, point.y, 2);
    expect(props.onMove).not.toHaveBeenCalled();
    act(() => root.render(<BuilderCanvas {...props} toolMode="delete" />));
    props.onSelect.mockClear();
    pointer("pointerdown", point.x, point.y);
    expect(props.onSelect).not.toHaveBeenCalled();
    pointer("pointerup", point.x, point.y);
    expect(props.onSelect).toHaveBeenCalledOnce();
  });
  it("previews at most once per frame without saves, then calls the editor exactly once", async () => {
    const { model, onMove, point, props } = await mount();
    const original = observed.scene!.positions.slice(), before = observed.scene!.transformedTriangles;
    pointer("pointerdown", point.x, point.y);
    expect(props.onSelect).toHaveBeenCalledWith(model.instances[0].id);
    for (let n = 1; n <= 20; n++) pointer("pointermove", point.x + n * 4, point.y + 10);
    expect(observed.scene!.transformedTriangles).toBe(before);
    expect(onMove).not.toHaveBeenCalled();
    flushFrame();
    expect(observed.scene!.positions).not.toEqual(original);
    expect(observed.scene!.transformedTriangles - before).toBe(observed.scene!.triangleCount);
    expect(model.instances[0].matrix[3]).toBe(0);
    pointer("pointerup", point.x + 80, point.y + 10);
    expect(onMove).toHaveBeenCalledOnce();
    const destination = onMove.mock.calls[0][1];
    expect(destination.x * 2).toBe(Math.round(destination.x * 2));
    expect(destination.z * 2).toBe(Math.round(destination.z * 2));
    expect(destination.y).toBeCloseTo(1);
    expect(observed.scene!.positions).toEqual(original);
    expect(observed.preparations).toBe(1);
  });
  it("keeps the established connection operations on the public engine entry point", () => {
    expect(snapping).toMatchObject({
      MAGNET_CAPTURE_STUDS: 0.75,
      MAGNET_RELEASE_STUDS: 0.95,
      CONNECTION_PREVIEW_STUDS: 1.5,
      activeConnections: expect.any(Function),
      activeNativeBrickConnections: expect.any(Function),
      carryPreviousConnections: expect.any(Function),
      constructionTransform: expect.any(Function),
      diagnosticMatingRegions: expect.any(Function),
      hasPreviousConnectionNear: expect.any(Function),
      hasUsableConnections: expect.any(Function),
      magneticConstructionTransform: expect.any(Function),
      previewConnections: expect.any(Function),
      rememberExistingConnection: expect.any(Function),
      restoreExistingConnection: expect.any(Function),
      settledDragPosition: expect.any(Function),
      snapConnection: expect.any(Function),
      snapFlexEndpoint: expect.any(Function),
    });
  });
  it("routes flex endpoint drags through the public snap export and applies its result", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const model = engineFixture(1, 2);
    const flexId = model.instances[0].id;
    model.instances[0].flex = createDefaultFlexSpec();
    const onMoveFlexAnchor = vi.fn();
    const onSelectFlexAnchor = vi.fn();
    const props = {
      projectId: "flex-endpoint-public-snap",
      bricks: [],
      imported: model,
      selectedId: flexId,
      selectedType: "brick-2x4" as const,
      selectedColor: "#B40000",
      toolMode: "select" as const,
      flexEditingActive: true,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
      onSelectFlexAnchor,
      onMoveFlexAnchor,
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene).toBeDefined());
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();

    canvasLeft = 31;
    canvasTop = 27;
    canvasWidth = 840;
    canvasHeight = 460;
    const hostResizeIndex = resizeObservedElements.findIndex(targets => targets.includes(host));
    expect(hostResizeIndex).toBeGreaterThanOrEqual(0);
    act(() => resizeCallbacks[hostResizeIndex]([], {} as ResizeObserver));
    flushFrame();
    const canvas = element.querySelector<HTMLCanvasElement>("[data-renderer='canvas-fallback']")!;
    expect(canvas.width).toBe(1050);
    expect(canvas.height).toBe(575);
    expect(canvas.style.width).toBe("840px");
    expect(canvas.style.height).toBe("460px");
    const initialCameraPosition = observed.camera!.position.clone();
    wheel(-120, canvasLeft + 410, canvasTop + 210);
    flushFrame();
    const activeCamera = observed.camera!;
    expect(activeCamera.position.equals(initialCameraPosition)).toBe(false);

    const snapResult = {
      worldScene: [2, 10, 3] as [number, number, number],
      axisWorldScene: [1, 0, 0] as [number, number, number],
      targetId: "target-stud",
      connectorId: "target:stud",
    };
    const snap = vi.spyOn(snapping, "snapFlexEndpoint").mockReturnValue(snapResult);
    const endpoint = element.querySelector<HTMLButtonElement>("[data-testid='flex-anchor-handle-2']")!;
    expect(endpoint).not.toBeNull();

    pointerOn(endpoint, "pointerdown", 500, 200);
    pointerOn(endpoint, "pointermove", 520, 230);
    flushFrame();

    expect(snap).toHaveBeenCalledOnce();
    expect(snap.mock.calls[0][2]).toBe(flexId);
    expect(snap.mock.calls[0][7]).toMatchObject({
      camera: activeCamera,
      width: 840,
      height: 460,
      screenX: 489,
      screenY: 203,
    });
    expect(onSelectFlexAnchor).toHaveBeenCalledWith(2);
    const importedOffset = snap.mock.calls[0][4];
    expect(onMoveFlexAnchor).toHaveBeenCalledWith(
      flexId,
      2,
      [40, -(snapResult.worldScene[1] - importedOffset) * 20, 60],
      [1, 0, 0],
    );
    pointerOn(endpoint, "pointerup", 520, 230);
  });
  it("routes canvas connection searches through spyable public engine exports", async () => {
    const { onMove, point } = await mount();
    const preview = vi.spyOn(softwareRendering, "previewSoftware");
    const snap = vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({ transform: { matrix: [1, 0, 0, 4.6, 0, 1, 0, -48, 0, 0, 1, 3.4], contacts: [], status: "candidate" } });
    pointer("pointerdown", point.x, point.y);
    for (let n = 1; n <= 20; n++) pointer("pointermove", point.x + n * 4, point.y + 10);
    expect(snap).not.toHaveBeenCalled();
    flushFrame();
    expect(snap).toHaveBeenCalledOnce();
    expect(preview.mock.calls.at(-1)?.[2]).toEqual(snap.mock.results[0].value.transform.matrix);
    pointer("pointerup", point.x + 80, point.y + 10);
    expect(snap).toHaveBeenCalledOnce();
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][1].x).toBeCloseTo(0.23);
    expect(onMove.mock.calls[0][1].y).toBeCloseTo(2.4);
    expect(onMove.mock.calls[0][1].z).toBeCloseTo(0.17);
    expect(onMove.mock.calls[0][2]).toEqual(snap.mock.results[0].value.transform.matrix);
  });
  it("drops a previously elevated imported part onto a lower part and then the floor during the same drag", async () => {
    const model = engineFixture(2, 2);
    model.instances[0].matrix[7] = -120;
    const onMove = vi.fn();
    const props = { projectId: "settling-drag", bricks: [], imported: model,
      selectedId: model.instances[0].id, selectedType: "brick-2x4" as const,
      selectedColor: "#B40000", toolMode: "select" as const,
      onMove, onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.records.size).toBe(2));
    });
    host = element.querySelector("[data-testid='canvas-3d']")!;
    flushFrame();
    const project = catalogProjection();
    const start = project(0.25, 5.75, 0);
    const lower = project(2.25, 5.75, 0);
    const empty = project(10.25, 5.75, 0);
    const search = vi.spyOn(snapping, "magneticConstructionTransform");
    pointer("pointerdown", start.x, start.y);
    pointer("pointermove", lower.x, lower.y);
    flushFrame();
    expect(search).toHaveBeenCalled();
    const lowerResult = search.mock.results.at(-1)!.value.transform.matrix;
    expect(-lowerResult[7] / 20).toBeCloseTo(1);
    pointer("pointermove", empty.x, empty.y);
    flushFrame();
    const floorResult = search.mock.results.at(-1)!.value.transform.matrix;
    expect(-floorResult[7] / 20).toBeCloseTo(1);
    pointer("pointerup", empty.x, empty.y);
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][2]).toEqual(floorResult);
    expect(model.instances[0].matrix[7]).toBe(-120);
    expect(stackingBounds(model).get(model.instances[0].id)!.min.y).toBeCloseTo(5);
  });
  it("resolves a pending connection on release even before the next frame", async () => {
    const { onMove, point } = await mount();
    const snap = vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({ transform: { matrix: [1, 0, 0, 4.6, 0, 1, 0, -48, 0, 0, 1, 3.4], contacts: [], status: "candidate" } });
    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 80, point.y + 10);
    pointer("pointerup", point.x + 80, point.y + 10);
    expect(snap).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][1].x).toBeCloseTo(0.23);
    expect(onMove.mock.calls[0][1].y).toBeCloseTo(2.4);
    expect(onMove.mock.calls[0][1].z).toBeCloseTo(0.17);
    expect(onMove.mock.calls[0][2]).toEqual(snap.mock.results[0].value.transform.matrix);
  });
  it("carries the magnetic latch across live frames without committing until release", async () => {
    const { model, onMove, point } = await mount();
    const transform: snapping.MagneticLatch["transform"] = {
      matrix: [1, 0, 0, 4.6, 0, 1, 0, -48, 0, 0, 1, 3.4], contacts: [contact], status: "candidate",
    };
    const latch: snapping.MagneticLatch = { model, id: model.instances[0].id, anchor: { x: 0.23, y: 0, z: 0.17 }, transform };
    const snap = vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({ transform, latch });
    pointer("pointerdown", point.x, point.y);
    pointer("pointermove", point.x + 40, point.y + 10);
    flushFrame();
    expect(snap.mock.calls[0][3]).toBeUndefined();
    const preview = observed.scene!.positions.slice();
    pointer("pointermove", point.x + 45, point.y + 10);
    flushFrame();
    expect(snap.mock.calls[1][3]).toBe(latch);
    expect(observed.scene!.positions).toEqual(preview);
    expect(onMove).not.toHaveBeenCalled();
    pointer("pointerup", point.x + 45, point.y + 10);
    expect(onMove).toHaveBeenCalledOnce();
    expect(onMove.mock.calls[0][2]).toEqual(transform.matrix);
  });
  for (const cancellation of ["pointercancel", "lostpointercapture", "multitouch", "project", "blur"]) {
    it(`rolls back ${cancellation} without changing the document`, async () => {
      const { onMove, point, props } = await mount(), original = observed.scene!.positions.slice();
      vi.spyOn(snapping, "magneticConstructionTransform").mockReturnValue({ transform: {
        matrix: [1, 0, 0, 4.6, 0, 1, 0, -48, 0, 0, 1, 3.4], contacts: [contact], status: "candidate",
      } });
      pointer("pointerdown", point.x, point.y);
      pointer("pointermove", point.x + 80, point.y + 10);
      flushFrame();
      expect(observed.scene!.positions).not.toEqual(original);
      expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("Magnetisch eingerastet");
      if (cancellation === "multitouch") pointer("pointerdown", point.x - 50, point.y, 2);
      else if (cancellation === "project") await act(async () => { root.render(<BuilderCanvas {...props} projectId="two" imported={undefined} />); });
      else if (cancellation === "blur") act(() => window.dispatchEvent(new Event("blur")));
      else pointer(cancellation, point.x, point.y);
      pointer("pointerup", point.x + 80, point.y + 10);
      expect(onMove).not.toHaveBeenCalled();
      expect(props.onSelect).toHaveBeenCalledTimes(1);
      expect(observed.scene!.positions).toEqual(original);
      expect(element.querySelector("[data-testid='connection-status']")).toBeNull();
    });
  }
  it("refreshes committed markers after edits, history, selection and project changes", async () => {
    const { model, props } = await mount();
    const active = vi.spyOn(snapping, "activeConnections").mockImplementation((current, id) =>
      current.instances[0].matrix[3] === 0 && id === model.instances[0].id ? [{ ...contact, state: "verified" }] : []);
    const changed = { ...model, instances: model.instances.map(i => ({ ...i, matrix: [...i.matrix] as typeof i.matrix })) };
    await act(async () => root.render(<BuilderCanvas {...props} imported={changed} />));
    expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("geprüfte Verbindung");
    // Browsers dispatch capture loss after pointerup. No active pointer means
    // the committed selection must keep its verified contacts.
    pointer("lostpointercapture", 0, 0);
    expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("geprüfte Verbindung");
    const shifted = { ...changed, instances: changed.instances.map(i => ({ ...i, matrix: [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0] as typeof i.matrix })) };
    await act(async () => root.render(<BuilderCanvas {...props} imported={shifted} />));
    expect(element.querySelector("[data-testid='connection-status']")?.textContent).not.toContain("geprüfte Verbindung");
    await act(async () => root.render(<BuilderCanvas {...props} imported={changed} />));
    expect(element.querySelector("[data-testid='connection-status']")?.textContent).toContain("geprüfte Verbindung");
    const button = element.querySelector("[aria-label='Verbindungen anzeigen']")!;
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(element.querySelector("[data-testid='connection-status']")).toBeNull();
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(element.querySelector("[data-testid='connection-status']")).not.toBeNull();
    await act(async () => root.render(<BuilderCanvas {...props} imported={changed} selectedId={null} />));
    expect(element.querySelector("[data-testid='connection-status']")).toBeNull();
    expect(active).toHaveBeenCalled();
  });
  it("shows the rotation handles only after they are switched on in the display menu", () => {
    const brick: Brick = { id: "handles", type: "brick-2x4", color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 };
    const onShow = vi.fn();
    const props = { projectId: "handles-off", bricks: [brick], selectedId: brick.id, selectedType: brick.type,
      selectedColor: brick.color, toolMode: "select" as const, onShowRotationHandlesChange: onShow,
      onChangeSelectionRotation: vi.fn(), onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn() };
    act(() => root.render(<BuilderCanvas {...props} />));
    act(() => flushFrame());
    const gizmo = element.querySelector<HTMLElement>("[data-testid='selection-rotation-gizmo']")!;
    expect(gizmo.style.display).toBe("none");
    const toggle = () => element.querySelector<HTMLButtonElement>("[aria-label='Drehgriffe anzeigen']");
    expect(toggle()!.getAttribute("aria-pressed")).toBe("false");
    act(() => toggle()!.click());
    expect(onShow).toHaveBeenCalledWith(true);
    act(() => root.render(<BuilderCanvas {...props} showRotationHandles />));
    act(() => flushFrame());
    expect(gizmo.style.display).toBe("block");
    expect(toggle()!.getAttribute("aria-pressed")).toBe("true");
    act(() => root.render(<BuilderCanvas {...props} showRotationHandles={false} />));
    act(() => flushFrame());
    expect(gizmo.style.display).toBe("none");
    act(() => root.render(<BuilderCanvas {...props} toolMode="build" />));
    expect(toggle()).toBeNull();
  });
  it("shows the rotation handles again once a held part is released", async () => {
    const model = connectionFixture(partLine("3001", 0, -24));
    function StatefulCanvas() {
      const [selection, setSelection] = useState<string | null>(null);
      return <BuilderCanvas projectId="handles-after-release" viewStepId="reference-orbit" bricks={[]} imported={model}
        selectedId={selection} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
        showRotationHandles onChangeSelectionRotation={vi.fn()} onMove={vi.fn()} onPlace={vi.fn()} onSelect={setSelection} />;
    }
    act(() => root.render(<StatefulCanvas />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.model).toBe(model));
    });
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();
    const handle = () => element.querySelector<HTMLElement>("[data-testid='rotation-handle-y-positive']")!.style.display;
    const projected = new Vector3(0, 1.2, 0).project(observed.camera!);
    const point = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
    pointer("pointerdown", point.x, point.y);
    flushFrame(); flushFrame();
    expect(handle()).toBe("none");
    pointer("pointerup", point.x, point.y);
    flushFrame();
    expect(handle()).toBe("grid");
  });

  it("shows verified connections after a stationary pointer selection without model edits", async () => {
    const model = connectionFixture([
      partLine("3001", 0, -24), partLine("3003", 0, -48),
      partLine("3001", 160, -24), partLine("3003", 160, -48),
    ].join("\n"));
    const overlayDraw = vi.spyOn(ConnectionOverlay.prototype, "draw");
    const selectedId = model.instances[1].id;
    const otherId = model.instances[3].id;
    const onSelect = vi.fn<(id: string | null) => void>();
    const props = {
      projectId: "select-connected-part-immediately", viewStepId: "reference-orbit", bricks: [], imported: model, selectedId: null,
      selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onPlace: vi.fn(),
    };
    function StatefulCanvas() {
      const [selection, setSelection] = useState<string | null>(null);
      return <BuilderCanvas {...props} selectedId={selection} onSelect={id => {
        onSelect(id);
        setSelection(id);
      }} />;
    }
    act(() => root.render(<StatefulCanvas />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.model).toBe(model));
    });
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();
    expect(element.querySelector("[data-testid='connection-status']")).toBeNull();
    const before = model.instances.map(instance => [...instance.matrix]);
    const selectAt = (id: string, x: number) => {
      const projected = new Vector3(x, 2.5, 0).project(observed.camera!);
      const point = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
      pointer("pointerdown", point.x, point.y);
      expect(onSelect).toHaveBeenLastCalledWith(id);
      flushFrame();
      expect(element.querySelector("[data-testid='connection-status']")?.textContent)
        .toContain("geprüfte Verbindung");
      expect(overlayDraw.mock.contexts.some(context =>
        (context as ConnectionOverlay).contacts.some(value => value.movingId === id && value.state === "verified"))).toBe(true);
      pointer("pointerup", point.x, point.y);
    };
    selectAt(selectedId, 0);
    selectAt(otherId, 8);
    selectAt(selectedId, 0);
    expect(model.instances.map(instance => [...instance.matrix])).toEqual(before);
    expect(element.querySelector("[data-testid='connection-status']")?.textContent)
      .toContain("geprüfte Verbindung");
  });
  it("keeps verified connections when a view-mode tap switches into selection mode", async () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 0, -48)].join("\n"));
    const overlayDraw = vi.spyOn(ConnectionOverlay.prototype, "draw");
    const selectedId = model.instances[1].id;
    const onViewPartTap = vi.fn();
    const props = {
      projectId: "view-tap-select-connected-part", bricks: [], imported: model,
      selectedType: "brick-2x2" as const, selectedColor: "#B40000",
      onMove: vi.fn(), onPlace: vi.fn(),
    };
    function StatefulCanvas() {
      const [selection, setSelection] = useState<string | null>(null);
      const [toolMode, setToolMode] = useState<ToolMode>("view");
      return <BuilderCanvas {...props} selectedId={selection} toolMode={toolMode}
        onSelect={id => setSelection(id)}
        onViewPartTap={id => {
          onViewPartTap(id);
          setToolMode("select");
          setSelection(id);
        }} />;
    }
    act(() => root.render(<StatefulCanvas />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.model).toBe(model));
    });
    host = element.querySelector<HTMLElement>("[data-testid='canvas-3d']")!;
    flushFrame();
    const before = model.instances.map(instance => [...instance.matrix]);
    const projected = new Vector3(0, 2.5, 0).project(observed.camera!);
    const point = { x: (projected.x + 1) * 300, y: (1 - projected.y) * 300 };
    pointer("pointerdown", point.x, point.y);
    pointer("pointerup", point.x, point.y);

    expect(onViewPartTap).toHaveBeenCalledWith(selectedId);
    expect(model.instances.map(instance => [...instance.matrix])).toEqual(before);
    expect(element.querySelector("[data-testid='connection-status']")?.textContent)
      .toContain("geprüfte Verbindung");
    expect(overlayDraw.mock.contexts.some(context =>
      (context as ConnectionOverlay).contacts.some(value => value.movingId === selectedId && value.state === "verified"))).toBe(true);
  });
  it("recenters and fits imported and local parts from the visible control", async () => {
    const { props } = await mount("view");
    const onViewCameraChange = vi.fn();
    const brick: Brick = {
      id: "distant-local-part", type: "brick-2x4", color: "#B40000", x: 60, y: 0, z: -20, rotation: 0,
    };
    await act(async () => root.render(<BuilderCanvas {...props} bricks={[brick]} selectedId={null} selectedIds={[]} onViewCameraChange={onViewCameraChange} />));

    const button = element.querySelector<HTMLButtonElement>("[data-testid='button-fit-model']")!;
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("Modell einpassen");

    wheel(120, 540, 80);
    flushFrame();
    const beforeFit = observed.cameraPose!;
    expect(beforeFit.target).not.toEqual([0, 0, 0]);
    onViewCameraChange.mockClear();

    canvasHeight = 900;
    act(() => resizeCallbacks[0]([], {} as ResizeObserver));
    act(() => button.click());
    flushFrame();

    const importedBounds = observed.scene!.bounds.clone();
    importedBounds.translate(new Vector3(0, Math.max(0, -importedBounds.min.y), 0));
    const fullBounds = importedBounds.union(brickConstructionBounds(brick));
    const expectedTarget = fullBounds.getCenter(new Vector3()).toArray();
    const radius = fullBounds.getSize(new Vector3()).length() / 2;
    const halfVertical = observed.camera!.fov * Math.PI / 360;
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * (600 / canvasHeight));
    const expectedDistance = Math.max(8, radius / Math.sin(Math.min(halfVertical, halfHorizontal)) * 1.08);

    expect(observed.camera!.aspect).toBeCloseTo(600 / canvasHeight);
    expect(observed.cameraPose!.target).toEqual(expectedTarget);
    expect(observed.cameraPose!.distance).toBeCloseTo(expectedDistance);
    expect(onViewCameraChange).toHaveBeenCalledOnce();
    expect(onViewCameraChange.mock.lastCall![0].target).toEqual(expectedTarget);
  });
  it("fits the full transformed bounds of a tilted local part", async () => {
    const { props } = await mount("view");
    const onViewCameraChange = vi.fn();
    const brick: Brick = {
      id: "tilted-local-part",
      type: "brick-2x4",
      color: "#B40000",
      x: 60,
      y: 7,
      z: -20,
      rotation: 18,
      tiltX: 35,
      tiltZ: -27,
    };
    await act(async () => root.render(
      <BuilderCanvas {...props} bricks={[brick]} imported={undefined} onViewCameraChange={onViewCameraChange} />,
    ));
    flushFrame();

    // Independently transform the brick's unrotated construction box so this
    // test catches both a bounds regression and a fit that omits tilted parts.
    const expectedBounds = new Box3(
      new Vector3(-1, 0, -2),
      new Vector3(1, 1.2, 2),
    ).applyMatrix4(new Matrix4()
      .makeTranslation(brick.x, brick.y, brick.z)
      .multiply(new Matrix4().makeRotationFromEuler(new Euler(
        brick.tiltX! * Math.PI / 180,
        brick.rotation * Math.PI / 180,
        brick.tiltZ! * Math.PI / 180,
        "XYZ",
      ))));
    const button = element.querySelector<HTMLButtonElement>("[data-testid='button-fit-model']")!;
    expect(button.disabled).toBe(false);

    wheel(120, 540, 80);
    flushFrame();
    onViewCameraChange.mockClear();
    act(() => button.click());
    flushFrame();

    const expectedTarget = expectedBounds.getCenter(new Vector3());
    const radius = expectedBounds.getSize(new Vector3()).length() / 2;
    const halfVertical = observed.camera!.fov * Math.PI / 360;
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * observed.camera!.aspect);
    const expectedDistance = Math.max(8, radius / Math.sin(Math.min(halfVertical, halfHorizontal)) * 1.08);
    expect(observed.cameraPose!.target).toEqual(expectedTarget.toArray());
    expect(observed.cameraPose!.distance).toBeCloseTo(expectedDistance);
    expect(onViewCameraChange).toHaveBeenCalledOnce();
    expect(onViewCameraChange.mock.lastCall![0].target).toEqual(expectedTarget.toArray());
    expect(onViewCameraChange.mock.lastCall![0].distance).toBeCloseTo(expectedDistance);

    observed.camera!.updateMatrixWorld(true);
    for (const x of [expectedBounds.min.x, expectedBounds.max.x]) {
      for (const y of [expectedBounds.min.y, expectedBounds.max.y]) {
        for (const z of [expectedBounds.min.z, expectedBounds.max.z]) {
          const projected = new Vector3(x, y, z).project(observed.camera!);
          expect(Math.abs(projected.x)).toBeLessThan(1);
          expect(Math.abs(projected.y)).toBeLessThan(1);
          expect(projected.z).toBeGreaterThan(-1);
          expect(projected.z).toBeLessThan(1);
        }
      }
    }
  });
});

describe("fitBoundsToView", () => {
  it("centers the bounds and uses the narrower canvas field of view", () => {
    const camera = new PerspectiveCamera(42, 0.5, 0.1, 4000);
    const bounds = new Box3(new Vector3(-30, -4, -8), new Vector3(30, 8, 8));
    const state = { target: new Vector3(), distance: 0, theta: 0.72, phi: 0.93 };

    fitBoundsToView(camera, bounds, state);

    const radius = bounds.getSize(new Vector3()).length() / 2;
    const halfVertical = camera.fov * Math.PI / 360;
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
    expect(state.target.toArray()).toEqual(bounds.getCenter(new Vector3()).toArray());
    expect(state.distance).toBeCloseTo(radius / Math.sin(halfHorizontal) * 1.08);
    expect(camera.far).toBeGreaterThan(state.distance);
    expect(camera.position.distanceTo(state.target)).toBeCloseTo(state.distance);
  });

  it("fits the selected brick, multiple selected bricks, or the full model without a selection", async () => {
    const bricks: Brick[] = [
      { id: "left", type: "brick-2x4", color: "#B40000", x: -20, y: 0, z: 0, rotation: 0 },
      { id: "selected", type: "brick-2x2", color: "#0033aa", x: 10, y: 0, z: 0, rotation: 0 },
      { id: "right", type: "brick-2x4", color: "#B40000", x: 50, y: 0, z: 0, rotation: 0 },
    ];
    const props = {
      projectId: "fit-selection-test", bricks, selectedId: "selected", selectedIds: ["selected"],
      selectedType: "brick-2x2" as const, selectedColor: "#B40000", toolMode: "select" as const,
      onMove: vi.fn(), onSelect: vi.fn(), onPlace: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => { await vi.waitFor(() => expect(host.querySelector('[data-testid="button-fit-model"]')).toBeDefined()); });
    const fit = () => act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-fit-model"]')!.click());

    fit();
    expect(observed.cameraPose!.target[0]).toBeCloseTo(10);
    expect(observed.cameraPose!.target[1]).toBeCloseTo(0.6);

    act(() => root.render(<BuilderCanvas {...props} selectedIds={["left", "right"]} />));
    fit();
    expect(observed.cameraPose!.target[0]).toBeCloseTo(15);

    act(() => root.render(<BuilderCanvas {...props} selectedId={null} selectedIds={[]} />));
    fit();
    expect(observed.cameraPose!.target[0]).toBeCloseTo(15);
  });

  it("fits selected imported parts in scene coordinates", async () => {
    const model = connectionFixture([partLine("3003"), partLine("3003", 400)].join("\n"));
    const id = model.instances[1].id;
    act(() => root.render(<BuilderCanvas projectId="fit-imported-selection" bricks={[]} imported={model}
      selectedId={id} selectedIds={[model.instances[0].id, id]} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => { await vi.waitFor(() => expect(observed.scene?.instanceBounds.has(id)).toBe(true)); });
    const fit = host.querySelector<HTMLButtonElement>('[data-testid="button-fit-model"]')!;
    act(() => fit.click());
    expect(observed.cameraPose!.target[0]).toBeCloseTo(10);
    const groupDistance = observed.cameraPose!.distance;

    act(() => root.render(<BuilderCanvas projectId="fit-imported-selection" bricks={[]} imported={model}
      selectedId={id} selectedIds={[id]} selectedType="brick-2x2" selectedColor="#B40000" toolMode="select"
      onMove={vi.fn()} onSelect={vi.fn()} onPlace={vi.fn()} />));
    act(() => fit.click());
    expect(observed.cameraPose!.target[0]).toBeCloseTo(20);
    expect(observed.cameraPose!.target[1]).toBeCloseTo(0.7);
    expect(groupDistance).toBeGreaterThan(observed.cameraPose!.distance);
  });

  it("refits the complete imported assembly after an instruction step reveals more parts", async () => {
    const model = connectionFixture([partLine("3003"), partLine("3003", 400)].join("\n"));
    const firstPart = model.instances[0]!;
    const secondPart = model.instances[1]!;
    const stepOne = { ...model, instances: [firstPart] };
    const commonProps = {
      projectId: "instruction-fit-imported",
      bricks: [],
      selectedId: null,
      selectedType: "brick-2x2" as const,
      selectedColor: "#B40000",
      toolMode: "view" as const,
      showConstructionControls: false,
      onMove: vi.fn(),
      onSelect: vi.fn(),
      onPlace: vi.fn(),
    };

    act(() => root.render(<BuilderCanvas {...commonProps} imported={stepOne} viewStepId="step-one" />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.instanceBounds.has(firstPart.id)).toBe(true));
    });

    act(() => root.render(<BuilderCanvas {...commonProps} imported={model} viewStepId="step-two" />));
    await act(async () => {
      await vi.waitFor(() => expect(observed.scene?.instanceBounds.has(secondPart.id)).toBe(true));
    });

    act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-fit-model"]')!.click());
    expect(observed.cameraPose!.target[0]).toBeCloseTo(10);
  });
});

describe("camera view controls", () => {
  it("changes only the camera direction and keeps zoom, target, and model geometry", async () => {
    const brick: Brick = {
      id: "camera-view-brick", type: "brick-2x4", color: "#B40000", x: 4, y: 0, z: -3, rotation: 27,
      tiltX: 12, tiltZ: -8,
    };
    const originalBrick = { ...brick };
    const onMove = vi.fn(), onPlace = vi.fn(), onSelect = vi.fn();
    const props = {
      projectId: "camera-views", bricks: [brick], selectedId: null,
      selectedType: "brick-2x4" as const, selectedColor: "#B40000", toolMode: "view" as const,
      onMove, onPlace, onSelect,
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => {
      await vi.waitFor(() => expect(element.querySelector('[data-testid="button-camera-views-toggle"]')).not.toBeNull());
    });
    const viewsToggle = element.querySelector<HTMLButtonElement>('[data-testid="button-camera-views-toggle"]')!;
    expect(element.querySelector('[data-testid="button-camera-view-top"]')?.closest(".camera-view-panel")?.hasAttribute("hidden")).toBe(true);
    act(() => viewsToggle.click());
    expect(element.querySelector('[data-testid="button-camera-view-top"]')).not.toBeNull();
    flushFrame();

    wheel(120);
    flushFrame();
    const initialTarget = observed.cameraPose!.target;
    const initialDistance = observed.cameraPose!.distance;
    expect(initialDistance).toBeGreaterThan(17);

    for (const [view, expectedTheta, expectedPhi] of [
      ["top", Math.PI, 0.08],
      ["front", Math.PI, Math.PI / 2],
      ["side", Math.PI / 2, Math.PI / 2],
      ["isometric", EDITOR_DEFAULT_THETA, DEFAULT_INSTRUCTION_PHI],
    ] as const) {
      const button = element.querySelector<HTMLButtonElement>(`[data-testid="button-camera-view-${view}"]`)!;
      expect(button.getAttribute("aria-label")).toBeTruthy();
      act(() => button.click());
      flushFrame();
      expect(observed.cameraPose!.target).toEqual(initialTarget);
      expect(observed.cameraPose!.distance).toBeCloseTo(initialDistance);
      const position = observed.camera!.position;
      const target = new Vector3(...initialTarget);
      const offset = position.clone().sub(target);
      expect(Math.cos(Math.atan2(offset.x, offset.z) - expectedTheta)).toBeCloseTo(1);
      expect(Math.acos(offset.y / offset.length())).toBeCloseTo(expectedPhi);
      const expectedAxisX = cameraAxisEndpoints(expectedTheta, expectedPhi).find(axis => axis.axis === "x")!;
      expect(Number(element.querySelector(`[data-axis-line="x"]`)?.getAttribute("x2"))).toBeCloseTo(expectedAxisX.x);
    }

    const frontAxis = element.querySelector<SVGGElement>('[data-camera-axis-control="z"]')!;
    expect(frontAxis.getAttribute("role")).toBe("button");
    expect(frontAxis.getAttribute("aria-label")).toBe("Ansicht von vorne");
    act(() => frontAxis.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    flushFrame();
    expect(Math.atan2(observed.camera!.position.x - initialTarget[0],
      observed.camera!.position.z - initialTarget[2])).toBeCloseTo(Math.PI);
    expect(observed.cameraPose!.distance).toBeCloseTo(initialDistance);

    const topButton = element.querySelector<HTMLButtonElement>('[data-testid="button-camera-view-top"]')!;
    act(() => topButton.click());
    wheel(-100);
    flushFrame();
    const zoomedOffset = observed.camera!.position.clone().sub(new Vector3(...observed.cameraPose!.target));
    expect(Math.acos(zoomedOffset.y / zoomedOffset.length())).toBeCloseTo(0.08);

    // App menus hide some canvas controls while open; they must not reset the view.
    const beforeMenu = observed.camera!.position.clone();
    act(() => root.render(<BuilderCanvas {...props} showConstructionControls={false} />));
    expect(element.querySelector('[data-testid="camera-view-controls"]')).toBeNull();
    act(() => root.render(<BuilderCanvas {...props} showConstructionControls />));
    expect(observed.camera!.position.distanceTo(beforeMenu)).toBeLessThan(1e-8);
    expect(brick).toEqual(originalBrick);
    expect(onMove).not.toHaveBeenCalled();
    expect(onPlace).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("only shows standard views in view mode and provides a draggable menu", async () => {
    const props = {
      projectId: "camera-view-menu", bricks: [], selectedId: null,
      selectedType: "brick-2x2" as const, selectedColor: "#B40000",
      toolMode: "select" as const, onMove: vi.fn(), onPlace: vi.fn(), onSelect: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => { await vi.waitFor(() => expect(element.querySelector('[data-testid="canvas-3d"]')).not.toBeNull()); });
    expect(element.querySelector('[data-testid="button-camera-views-toggle"]')).toBeNull();
    expect(element.querySelector('[data-testid="button-camera-view-top"]')).toBeNull();

    act(() => root.render(<BuilderCanvas {...props} toolMode="view" />));
    const toggle = element.querySelector<HTMLButtonElement>('[data-testid="button-camera-views-toggle"]')!;
    expect(toggle).not.toBeNull();
    act(() => toggle.click());
    expect(element.querySelector('[data-testid="button-move-camera-view-panel"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="button-camera-view-top"]')).not.toBeNull();

    act(() => root.render(<BuilderCanvas {...props} toolMode="select" />));
    expect(element.querySelector('[data-testid="button-camera-views-toggle"]')).toBeNull();
    expect(element.querySelector('[data-testid="button-camera-view-top"]')).toBeNull();
  });

  it("closes standard camera views when tapping outside the menu", async () => {
    const props = {
      projectId: "camera-view-outside-dismiss", bricks: [], selectedId: null,
      selectedType: "brick-2x2" as const, selectedColor: "#B40000",
      toolMode: "view" as const, onMove: vi.fn(), onPlace: vi.fn(), onSelect: vi.fn(),
    };
    act(() => root.render(<BuilderCanvas {...props} />));
    host = element.querySelector("[data-testid='canvas-3d']")!;
    await act(async () => { await vi.waitFor(() => expect(element.querySelector('[data-testid="button-camera-views-toggle"]')).not.toBeNull()); });

    const toggle = element.querySelector<HTMLButtonElement>('[data-testid="button-camera-views-toggle"]')!;
    act(() => toggle.click());
    const panel = element.querySelector<HTMLElement>(".camera-view-panel")!;
    expect(panel.hidden).toBe(false);

    const viewButton = element.querySelector<HTMLButtonElement>('[data-testid="button-camera-view-top"]')!;
    pointerOn(viewButton, "pointerdown", 10, 10);
    expect(panel.hidden).toBe(false);

    pointerOn(document.body, "pointerdown", 10, 10);
    expect(panel.hidden).toBe(true);
  });
});
