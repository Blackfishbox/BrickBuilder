// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import TiltControls, { snapRotationDetent } from "./TiltControls";
import DraggablePanel from "./DraggablePanel";
import type { RotationAnchor } from "@/features/connections/rotation-anchors";
import { LANGUAGE_STORAGE_KEY } from "@/i18n/I18nProvider";

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
const initialViewportWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
const initialViewportHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
const initialVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
function createVisualViewport(width: number, height: number, offsetLeft = 0, offsetTop = 0) {
  const viewport = new EventTarget() as unknown as VisualViewport;
  const setMetrics = (nextWidth: number, nextHeight: number, nextOffsetLeft: number, nextOffsetTop: number) => {
    Object.defineProperties(viewport, {
      width: { configurable: true, value: nextWidth },
      height: { configurable: true, value: nextHeight },
      offsetLeft: { configurable: true, value: nextOffsetLeft },
      offsetTop: { configurable: true, value: nextOffsetTop },
    });
  };
  setMetrics(width, height, offsetLeft, offsetTop);
  Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  return { viewport, setMetrics };
}
function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function dispatchTouchPointer(element: HTMLInputElement, type: string, x = 10, y = 10) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerType: { value: "touch" },
    clientX: { value: x },
    clientY: { value: y },
  });
  element.dispatchEvent(event);
}
function tap(element: HTMLInputElement, x = 10, y = 10) {
  dispatchTouchPointer(element, "pointerdown", x, y);
  dispatchTouchPointer(element, "pointerup", x, y);
}
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove(); root = undefined; host = undefined; vi.unstubAllGlobals(); vi.clearAllMocks();
  if (initialViewportWidth) Object.defineProperty(window, "innerWidth", initialViewportWidth);
  if (initialViewportHeight) Object.defineProperty(window, "innerHeight", initialViewportHeight);
  if (initialVisualViewport) Object.defineProperty(window, "visualViewport", initialVisualViewport);
  else Reflect.deleteProperty(window, "visualViewport");
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

it("shows only three whole-degree sliders for rotation and tilt", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls rotationY={90} tiltX={12} tiltZ={-24} onRotate={vi.fn()} onTilt={vi.fn()} />));

  expect(host.querySelectorAll('input[type="range"]')).toHaveLength(3);
  expect(host.querySelectorAll('input:not([type="range"])')).toHaveLength(0);
  expect(host.querySelector('[data-testid="slider-rotation-y"]')?.getAttribute("step")).toBe("1");
  expect(host.querySelector('[data-testid="slider-tilt-x"]')?.getAttribute("step")).toBe("1");
  expect(host.querySelector('[data-testid="slider-tilt-z"]')?.getAttribute("step")).toBe("1");
  expect(host.querySelector('[data-testid="value-rotation-y"]')?.textContent).toBe("90°");
  expect(host.querySelector('[data-testid="value-tilt-x"]')?.textContent).toBe("12°");
  expect(host.querySelector('[data-testid="value-tilt-z"]')?.textContent).toBe("-24°");
  expect(host.querySelector('[aria-label="Drehung und Neigung einstellen"]')).toBeTruthy();
  expect(host.querySelector('[aria-label="Drehung und Neigung einstellen"]')?.textContent?.trim()).toBe("");
});

it("shows the current Y rotation and displays a full turn as zero", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open rotationY={360} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  const slider = host.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  expect(slider.value).toBe("0");
  expect(host.querySelector('[data-testid="value-rotation-y"]')?.textContent).toBe("0°");

  act(() => root!.render(<TiltControls open rotationY={90} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  expect(slider.value).toBe("90");
  expect(host.querySelector('[data-testid="value-rotation-y"]')?.textContent).toBe("90°");
});

it("uses only supplied anchors and reports an explicit origin fallback", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const anchor: RotationAnchor = {
    id: "0,-0.823,-9.895", position: [0, -0.82275, -9.8951], family: "clip",
    evidencePath: "parts/3820.dat", evidenceLine: 12,
  };
  const onPivotChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls tiltX={0} tiltZ={0} onTilt={vi.fn()} anchors={[anchor]}
    onPivotChange={onPivotChange} rotationPivot={null} />));

  const select = host.querySelector<HTMLSelectElement>('[data-testid="select-rotation-anchor"]')!;
  expect(host.querySelector('[data-testid="rotation-origin-only"]')).toBeNull();
  expect([...select.options].map(option => option.value)).toEqual(["origin", anchor.id]);
  act(() => {
    select.value = anchor.id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(onPivotChange).toHaveBeenCalledWith(anchor.position);

  act(() => root!.render(<TiltControls tiltX={0} tiltZ={0} onTilt={vi.fn()} anchors={[anchor]}
    onPivotChange={onPivotChange} rotationPivot={anchor.position} />));
  expect(select.value).toBe(anchor.id);
});

it.each([
  ["en", "This part can only be rotated around its center."],
  ["de", "Dieses Teil lässt sich nur um seine Mitte drehen."],
] as const)("explains origin-only rotation in %s", (locale, expectedMessage) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  expect(host.querySelector('[data-testid="rotation-origin-only"]')?.textContent?.trim()).toBe(expectedMessage);
  expect(host.querySelector('[data-testid="select-rotation-anchor"]')).toBeNull();
});

it("keeps the rotation anchor combobox dark when its panel is portaled on mobile", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 390);
  const anchor: RotationAnchor = {
    id: "0,1,0", position: [0, 1, 0], family: "cylinder",
    evidencePath: "parts/3001.dat", evidenceLine: 4,
  };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls darkMode open portalOnMobile tiltX={0} tiltZ={0} onTilt={vi.fn()}
    anchors={[anchor]} />));

  const panel = document.body.querySelector<HTMLElement>(".tilt-panel.is-dark");
  expect(panel).toBeTruthy();
  expect(panel?.querySelector('[data-testid="select-rotation-anchor"]')).toBeTruthy();
});

it("keeps the open rotation panel open if releasing the drag lands over its toggle", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 320);
  vi.stubGlobal("innerHeight", 240);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    x: 24, y: 20, left: 24, top: 20, right: 294, bottom: 228, width: 270, height: 208, toJSON: () => ({}),
  });
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const onOpenChange = vi.fn();
  act(() => root!.render(<TiltControls open onOpenChange={onOpenChange} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const activeHandle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="button-tilt-controls"]')!;
  const dispatch = (type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: x }, clientY: { value: y } });
    (type === "pointerdown" ? activeHandle : window).dispatchEvent(event);
  };
  act(() => {
    dispatch("pointerdown", 120, 100);
    dispatch("pointermove", 700, 700);
    dispatch("pointerup", 700, 700);
    toggle.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });

  expect(host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')?.dataset.open).toBe("true");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
  const left = Number.parseFloat(panel.style.left), top = Number.parseFloat(panel.style.top);
  expect(left).toBeGreaterThanOrEqual(8);
  expect(left + 270).toBeLessThanOrEqual(312);
  expect(top).toBeGreaterThanOrEqual(8);
  expect(top + 208).toBeLessThanOrEqual(232);
});

it.each([
  {
    direction: "portrait to landscape",
    startWidth: 320,
    startHeight: 640,
    endWidth: 700,
    endHeight: 320,
    pointerX: 300,
    pointerY: 600,
    expectedLeft: 42,
    expectedTop: 104,
  },
  {
    direction: "landscape to portrait",
    startWidth: 700,
    startHeight: 320,
    endWidth: 320,
    endHeight: 640,
    pointerX: 650,
    pointerY: 250,
    expectedLeft: 42,
    expectedTop: 104,
  },
])("keeps a dragged panel visible after rotating $direction", ({
  startWidth, startHeight, endWidth, endHeight, pointerX, pointerY, expectedLeft, expectedTop,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: startWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: startHeight });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    x: 24, y: 20, left: 24, top: 20, right: 294, bottom: 228, width: 270, height: 208, toJSON: () => ({}),
  });
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 3 }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatch(handle, "pointerdown", 120, 100);
    dispatch(window, "pointermove", pointerX, pointerY);
    dispatch(window, "pointerup", pointerX, pointerY);
  });

  Object.defineProperty(window, "innerWidth", { configurable: true, value: endWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: endHeight });
  act(() => window.dispatchEvent(new Event("resize")));

  expect(Number.parseFloat(panel.style.left)).toBe(expectedLeft);
  expect(Number.parseFloat(panel.style.top)).toBe(expectedTop);
});

it("keeps a dragged panel visible when the visual viewport resizes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  const { viewport, setMetrics } = createVisualViewport(390, 844);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    x: 24, y: 20, left: 24, top: 20, right: 294, bottom: 228, width: 270, height: 208, toJSON: () => ({}),
  });
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 4 }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatch(handle, "pointerdown", 120, 100);
    dispatch(window, "pointermove", 700, 800);
    dispatch(window, "pointerup", 700, 800);
  });

  setMetrics(320, 500, 0, 0);
  act(() => viewport.dispatchEvent(new Event("resize")));

  const left = Number.parseFloat(panel.style.left), top = Number.parseFloat(panel.style.top);
  expect(left).toBe(42);
  expect(top).toBe(284);
  expect(left).toBeGreaterThanOrEqual(8);
  expect(left + 270).toBeLessThanOrEqual(320 - 8);
  expect(top).toBeGreaterThanOrEqual(8);
  expect(top + 208).toBeLessThanOrEqual(500 - 8);
});

it("keeps a dragged panel visible when the visual viewport offset changes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  const { viewport, setMetrics } = createVisualViewport(390, 844);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    x: 24, y: 20, left: 24, top: 20, right: 294, bottom: 228, width: 270, height: 208, toJSON: () => ({}),
  });
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 5 }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatch(handle, "pointerdown", 120, 100);
    dispatch(window, "pointermove", 700, 800);
    dispatch(window, "pointerup", 700, 800);
  });

  setMetrics(330, 420, 12, 180);
  act(() => viewport.dispatchEvent(new Event("scroll")));

  const left = Number.parseFloat(panel.style.left), top = Number.parseFloat(panel.style.top);
  expect(left).toBe(64);
  expect(top).toBe(384);
  expect(left).toBeGreaterThanOrEqual(12 + 8);
  expect(left + 270).toBeLessThanOrEqual(12 + 330 - 8);
  expect(top).toBeGreaterThanOrEqual(180 + 8);
  expect(top + 208).toBeLessThanOrEqual(180 + 420 - 8);
});

it.each([
  { variant: "fine-position", className: "fine-position-panel", width: 240, height: 180 },
  { variant: "submodel", className: "fine-position-panel submodel-panel", width: 304, height: 320 },
  { variant: "rotation-selection", className: "rotation-selection-panel", width: 280, height: 300 },
  { variant: "camera-view", className: "camera-view-panel", width: 240, height: 240 },
])("keeps the $variant panel inside a resized visual viewport", ({ variant, className, width, height }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  const { viewport, setMetrics } = createVisualViewport(390, 844);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const handleTestId = `button-move-${variant}-panel`;
  act(() => root!.render(<DraggablePanel className={className} title={variant} headingClassName=""
    handleTestId={handleTestId} portalOnMobile>
    <div>Panel content sized for the {variant} controls.</div>
  </DraggablePanel>));

  const panel = document.body.querySelector<HTMLElement>(`.${className.split(" ")[0]}`)!;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    x: 24, y: 20, left: 24, top: 20, right: 24 + width, bottom: 20 + height,
    width, height, toJSON: () => ({}),
  });
  const handle = panel.querySelector<HTMLElement>(`[data-testid="${handleTestId}"]`)!;
  const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 7 }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatch(handle, "pointerdown", 120, 100);
    dispatch(window, "pointermove", 700, 800);
    dispatch(window, "pointerup", 700, 800);
  });

  const offsetLeft = 12, offsetTop = 64, viewportWidth = 320, viewportHeight = 500;
  setMetrics(viewportWidth, viewportHeight, offsetLeft, offsetTop);
  act(() => {
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  });

  const left = Number.parseFloat(panel.style.left), top = Number.parseFloat(panel.style.top);
  expect(left).toBeGreaterThanOrEqual(offsetLeft + 8);
  expect(left + width).toBeLessThanOrEqual(offsetLeft + viewportWidth - 8);
  expect(top).toBeGreaterThanOrEqual(offsetTop + 8);
  expect(top + height).toBeLessThanOrEqual(offsetTop + viewportHeight - 8);
});

it("reclamps a positioned panel when its content grows near the viewport edge", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 240 });
  let observeResize: ResizeObserverCallback | undefined;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { observeResize = callback; }
    observe() {}
    disconnect() {}
    unobserve() {}
  });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  let width = 200, height = 100;
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() => ({
    x: 40, y: 40, left: 40, top: 40, right: 40 + width, bottom: 40 + height,
    width, height, toJSON: () => ({}),
  }));
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const dispatch = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 6 }, clientX: { value: x }, clientY: { value: y } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatch(handle, "pointerdown", 50, 50);
    dispatch(window, "pointermove", 150, 150);
    dispatch(window, "pointerup", 150, 150);
  });
  expect(panel.style.left).toBe("112px");
  expect(panel.style.top).toBe("132px");

  width = 260;
  height = 180;
  act(() => observeResize?.([], {} as ResizeObserver));

  expect(panel.style.left).toBe("52px");
  expect(panel.style.top).toBe("52px");
  expect(Number.parseFloat(panel.style.left) + width).toBeLessThanOrEqual(320 - 8);
  expect(Number.parseFloat(panel.style.top) + height).toBeLessThanOrEqual(240 - 8);
});

it("does not reposition or close the panel on a simple grip tap", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onOpenChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls open onOpenChange={onOpenChange} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const panel = host.querySelector<HTMLElement>(".tilt-panel")!;
  const before = panel.getBoundingClientRect();
  const handle = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const dispatchPointer = (target: EventTarget, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: 30 }, clientY: { value: 30 } });
    target.dispatchEvent(event);
  };
  act(() => {
    dispatchPointer(handle, "pointerdown");
    dispatchPointer(window, "pointerup");
    handle.click();
  });
  expect(host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')?.dataset.open).toBe("true");
  expect(panel.classList.contains("is-positioned")).toBe(false);
  expect(panel.style.left).toBe("");
  expect(panel.style.top).toBe("");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});

it("uses an explicit toggle and keeps the panel open through a grip touch", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onOpenChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls onOpenChange={onOpenChange} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const menu = host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')!;
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="button-tilt-controls"]')!;
  act(() => toggle.click());
  expect(menu.dataset.open).toBe("true");
  expect(onOpenChange).toHaveBeenLastCalledWith(true);

  const grip = host.querySelector<HTMLElement>('[data-testid="button-move-tilt-panel"]')!;
  const pointer = (target: EventTarget, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: 2 }, clientX: { value: 80 }, clientY: { value: 60 } });
    target.dispatchEvent(event);
  };
  act(() => {
    pointer(grip, "pointerdown");
    pointer(window, "pointerup");
    grip.click();
  });
  expect(menu.dataset.open).toBe("true");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);

  act(() => toggle.click());
  expect(menu.dataset.open).toBe("false");
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
});

it("sends slider changes as whole-degree values", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotate = vi.fn(), onTilt = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls onRotate={onRotate} tiltX={0} tiltZ={0} onTilt={onTilt} />));

  act(() => {
    setInputValue(host!.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!, "137.5");
    setInputValue(host!.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')!, "48.5");
    setInputValue(host!.querySelector<HTMLInputElement>('[data-testid="slider-tilt-z"]')!, "-36.5");
  });
  expect(onRotate).toHaveBeenLastCalledWith(138);
  expect(onTilt.mock.calls).toEqual([["x", 49], ["z", -36]]);
});

it("snaps the rotation slider to the 90 and 180 degree detents", () => {
  expect(snapRotationDetent(87)).toBe(90);
  expect(snapRotationDetent(93)).toBe(90);
  expect(snapRotationDetent(177)).toBe(180);
  expect(snapRotationDetent(183)).toBe(180);
  expect(snapRotationDetent(86)).toBe(86);
  expect(snapRotationDetent(184)).toBe(184);
  expect(snapRotationDetent(360)).toBe(0);
  expect(snapRotationDetent(359.8)).toBe(0);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotate = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls onRotate={onRotate} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const render = (rotationY: number) => act(() => root!.render(
    <TiltControls onRotate={onRotate} rotationY={rotationY} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));
  const click = (side: string) => act(() => host!.querySelector<HTMLButtonElement>(`[data-testid="button-rotate-${side}"]`)!.click());
  // Each tap turns further, also across a full turn.
  click("left"); click("right");
  render(270); click("left"); click("right");
  render(30); click("right");
  expect(onRotate.mock.calls).toEqual([[90], [270], [0], [180], [300]]);
});

it("wraps a full-turn slider value to zero", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotate = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls onRotate={onRotate} tiltX={0} tiltZ={0} onTilt={vi.fn()} />));

  act(() => setInputValue(host!.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!, "360"));
  expect(onRotate).toHaveBeenLastCalledWith(0);
});

it("offers accessible preset buttons for every common X and Z tilt angle", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onTilt = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls tiltX={90} tiltZ={-45} onTilt={onTilt} />));

  const angles = [-135, -90, -45, 0, 45, 90, 135];
  for (const axis of ["x", "z"] as const) {
    const group = host!.querySelector(`[data-testid="group-tilt-presets-${axis}"]`);
    expect(group).toBeTruthy();
    expect(group?.getAttribute("aria-label")).toContain(axis.toUpperCase());
    expect(group?.querySelectorAll("button")).toHaveLength(angles.length);
    expect(angles.map(angle =>
      group?.querySelector<HTMLButtonElement>(`[data-testid="button-tilt-detent-${axis}-${angle}"]`)?.textContent,
    )).toEqual(angles.map(angle => `${angle}°`));
    expect(group?.querySelector<HTMLButtonElement>(`[data-testid="button-tilt-detent-${axis}-${axis === "x" ? 90 : -45}"]`)
      ?.getAttribute("aria-pressed")).toBe("true");
  }
  expect(host.querySelector('[data-testid="value-tilt-x"]')?.textContent).toBe("90°");
  expect(host.querySelector('[data-testid="value-tilt-z"]')?.textContent).toBe("-45°");
  expect(host.querySelector('[data-testid="slider-tilt-x"]')?.getAttribute("aria-valuetext")).toContain("90");
  expect(host.querySelector('[data-testid="slider-tilt-z"]')?.getAttribute("aria-valuetext")).toContain("-45");

  act(() => {
    for (const axis of ["x", "z"] as const) {
      for (const angle of angles) {
        host!.querySelector<HTMLButtonElement>(`[data-testid="button-tilt-detent-${axis}-${angle}"]`)!.click();
      }
    }
  });
  expect(onTilt.mock.calls).toEqual([
    ...angles.map(angle => ["x", angle]),
    ...angles.map(angle => ["z", angle]),
  ]);
});

it("brackets pointer gestures on every rotation-menu axis as one history step", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotateStart = vi.fn(), onRotateEnd = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls tiltX={0} tiltZ={0} onRotateStart={onRotateStart} onRotateEnd={onRotateEnd} onTilt={vi.fn()} />));

  const ySlider = host.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  const xSlider = host.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')!;
  act(() => {
    dispatchTouchPointer(ySlider, "pointerdown");
    dispatchTouchPointer(ySlider, "pointerup");
    dispatchTouchPointer(xSlider, "pointerdown");
    dispatchTouchPointer(xSlider, "pointerup");
  });
  expect(onRotateStart.mock.calls.map(([axis]) => axis)).toEqual(["y", "x"]);
  expect(onRotateEnd.mock.calls.map(([axis]) => axis)).toEqual(["y", "x"]);
});

it("resets the double-tapped rotation or tilt slider without affecting the others", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotate = vi.fn(), onTilt = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls rotationY={90} tiltX={28} tiltZ={-14} onRotate={onRotate} onTilt={onTilt} />));

  const ySlider = host.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  const xSlider = host.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')!;
  const zSlider = host.querySelector<HTMLInputElement>('[data-testid="slider-tilt-z"]')!;
  act(() => { tap(ySlider); tap(ySlider); });
  expect(onRotate).toHaveBeenCalledTimes(1);
  expect(onRotate).toHaveBeenLastCalledWith(0);
  expect(onTilt).not.toHaveBeenCalled();
  act(() => { tap(xSlider); tap(xSlider); });
  act(() => { tap(zSlider); tap(zSlider); });
  expect(onTilt.mock.calls).toEqual([["x", 0], ["z", 0]]);
});

it("resets the Y rotation on desktop double click too", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onRotate = vi.fn(), onTilt = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls rotationY={180} tiltX={20} tiltZ={0} onRotate={onRotate} onTilt={onTilt} />));

  act(() => {
    host!.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
  });
  expect(onRotate).toHaveBeenCalledWith(0);
  expect(onTilt).not.toHaveBeenCalled();
});

it("does not interpret a slider drag as a double tap", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onTilt = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<TiltControls tiltX={30} tiltZ={0} onTilt={onTilt} />));

  const slider = host.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')!;
  act(() => { tap(slider); });
  act(() => {
    dispatchTouchPointer(slider, "pointerdown", 10, 10);
    dispatchTouchPointer(slider, "pointermove", 40, 10);
    dispatchTouchPointer(slider, "pointerup", 40, 10);
  });
  act(() => { tap(slider); });
  expect(onTilt).not.toHaveBeenCalled();
});
