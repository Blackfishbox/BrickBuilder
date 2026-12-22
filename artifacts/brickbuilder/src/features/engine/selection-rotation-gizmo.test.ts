// @vitest-environment jsdom
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { SelectionRotationGizmo, type RotationHandleLabels } from "./selection-rotation-gizmo";

const labels: RotationHandleLabels = {
  group: "Selected-part rotation handles",
  angleInput: "Rotation angle in whole degrees",
  handles: {
    "x:1": "Rotate around X axis", "x:-1": "Rotate around X axis",
    "y:1": "Rotate around Y axis", "y:-1": "Rotate around Y axis",
    "z:1": "Rotate around Z axis", "z:-1": "Rotate around Z axis",
  },
};

const hosts: HTMLElement[] = [];
const gizmos: SelectionRotationGizmo[] = [];

function pointer(type: string, pointerId: number, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: pointerId }, clientX: { value: clientX }, clientY: { value: clientY },
  });
  return event;
}

function setup() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  vi.spyOn(host, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}),
  } as DOMRect);
  const camera = new PerspectiveCamera(42, 4 / 3, 0.1, 100);
  camera.position.set(8, 7, 10);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return { host, camera, bounds: new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)) };
}

afterEach(() => {
  gizmos.splice(0).forEach(gizmo => gizmo.dispose());
  hosts.splice(0).forEach(host => host.remove());
  vi.restoreAllMocks();
});

it("shows one handle per axis and supports dragging in both directions", () => {
  const { host, camera, bounds } = setup();
  const onStart = vi.fn(), onChange = vi.fn(), onEnd = vi.fn();
  const gizmo = new SelectionRotationGizmo(host, { onStart, onChange, onEnd });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels);

  const buttons = [...gizmo.root.querySelectorAll<HTMLButtonElement>(".selection-rotation-handle")];
  expect(buttons).toHaveLength(3);
  expect(buttons.every(button => button.style.display === "grid")).toBe(true);
  expect(buttons.map(button => button.querySelector(".selection-rotation-axis")?.textContent))
    .toEqual(["X", "Y", "Z"]);
  expect(gizmo.readout.querySelector(".selection-rotation-degree")?.textContent).toBe("°");
  expect(gizmo.readout.querySelector(".selection-rotation-readout-axis")?.nextElementSibling)
    .toBe(gizmo.readout.querySelector(".selection-rotation-angle-input"));
  expect(buttons.every(button =>
    Math.hypot(Number.parseFloat(button.style.left) - 200, Number.parseFloat(button.style.top) - 150) > 34,
  )).toBe(true);
  expect(buttons.every(button =>
    button.querySelectorAll(".rotation-arrow-outline").length === 2 &&
    button.querySelectorAll(".rotation-arrow").length === 2,
  )).toBe(true);

  const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      pointerId: { value: pointerId }, clientX: { value: clientX }, clientY: { value: clientY },
    });
    return event;
  };
  buttons.forEach((button, index) => {
    const arrowAngle = Number.parseFloat(button.style.getPropertyValue("--rotation-arrow-angle")) - 90;
    for (const [direction, distance] of [[1, 32], [-1, -32]] as const) {
      const pointerId = index * 2 + (direction > 0 ? 1 : 2);
      button.dispatchEvent(pointer("pointerdown", pointerId, 100, 100));
      button.dispatchEvent(pointer("pointermove", pointerId,
        100 + Math.cos(arrowAngle * Math.PI / 180) * distance,
        100 + Math.sin(arrowAngle * Math.PI / 180) * distance));
      button.dispatchEvent(pointer("pointerup", pointerId, 100, 100));
    }
  });

  expect(onStart).toHaveBeenCalledTimes(6);
  expect(onEnd).toHaveBeenCalledTimes(6);
  expect(onChange).toHaveBeenCalledTimes(6);
  expect(new Set(onChange.mock.calls.map(([axis]) => axis))).toEqual(new Set(["x", "y", "z"]));
  for (const axis of ["x", "y", "z"] as const) {
    const axisChanges = onChange.mock.calls.filter(([changedAxis]) => changedAxis === axis);
    expect(axisChanges.some(([, delta]) => delta > 0)).toBe(true);
    expect(axisChanges.some(([, delta]) => delta < 0)).toBe(true);
  }
  expect(onChange.mock.calls.every(([, delta]) => Number.isInteger(delta))).toBe(true);
  expect(onChange.mock.calls.every(([, , pivot]) => pivot.length === 3)).toBe(true);
});

it("hides the handles when selection is absent", () => {
  const { host, camera, bounds } = setup();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange: vi.fn(), onEnd: vi.fn(),
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels);
  gizmo.update(camera, new Box3(), false, labels);
  expect(gizmo.root.style.display).toBe("none");
  expect([...gizmo.root.querySelectorAll("button")].every(button => button.style.display === "none")).toBe(true);
});

it("coalesces frequent pointer moves to one preview update per animation frame", () => {
  const { host, camera, bounds } = setup();
  const onChange = vi.fn();
  const gizmo = new SelectionRotationGizmo(host, { onStart: vi.fn(), onChange, onEnd: vi.fn() });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels);
  let drawFrame: FrameRequestCallback | undefined;
  const schedule = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
    drawFrame = callback;
    return 8;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="y"][data-sign="1"]')!;
  const angle = Number.parseFloat(button.style.getPropertyValue("--rotation-arrow-angle")) - 90;
  const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      pointerId: { value: pointerId }, clientX: { value: clientX }, clientY: { value: clientY },
    });
    return event;
  };
  button.dispatchEvent(pointer("pointerdown", 12, 20, 20));
  expect(gizmo.readoutAxis.textContent).toBe("Y");
  expect(gizmo.angleInput.value).toBe("0");
  expect(Number.parseFloat(gizmo.readout.style.left)).toBeCloseTo(200, 0);
  expect(Number.parseFloat(gizmo.readout.style.top)).toBeCloseTo(150, 0);
  const moveAlongTangent = (distance: number) => button.dispatchEvent(pointer(
    "pointermove", 12,
    20 + Math.cos(angle * Math.PI / 180) * distance,
    20 + Math.sin(angle * Math.PI / 180) * distance,
  ));
  moveAlongTangent(8);
  moveAlongTangent(24);
  expect(schedule).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();
  drawFrame?.(16);
  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange.mock.calls[0][1]).toBeGreaterThan(0);
  expect(gizmo.readoutAxis.textContent).toBe("Y");
  expect(Number(gizmo.angleInput.value)).toBeGreaterThan(0);
  expect(Number.isInteger(onChange.mock.calls[0][1])).toBe(true);
  button.dispatchEvent(pointer("pointerup", 12, 20, 20));
  expect(gizmo.readout.style.display).toBe("flex");
});

it("keeps the angle editor open after rotation and applies an edited whole-degree value", () => {
  const { host, camera, bounds } = setup();
  const onStart = vi.fn(), onChange = vi.fn(), onEnd = vi.fn();
  const gizmo = new SelectionRotationGizmo(host, { onStart, onChange, onEnd });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels);

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="x"][data-sign="1"]')!;
  const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      pointerId: { value: pointerId }, clientX: { value: clientX }, clientY: { value: clientY },
    });
    return event;
  };
  button.dispatchEvent(pointer("pointerdown", 51, 100, 100));
  button.dispatchEvent(pointer("pointerup", 51, 100, 100));
  expect(gizmo.readout.style.display).toBe("flex");

  gizmo.angleInput.value = "37";
  gizmo.angleInput.dispatchEvent(new Event("change", { bubbles: true }));
  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange.mock.calls[0]).toEqual(["x", 37, expect.any(Array)]);
  expect(gizmo.angleInput.value).toBe("37");
  expect(gizmo.readout.style.display).toBe("flex");

  document.body.dispatchEvent(pointer("pointerdown", 52, 200, 100));
  expect(gizmo.readout.style.display).toBe("none");

  button.dispatchEvent(pointer("pointerdown", 53, 100, 100));
  expect(gizmo.angleInput.value).toBe("37");
  button.dispatchEvent(pointer("pointerup", 53, 100, 100));
});

it("starts from the selected part's saved Euler angle", () => {
  const { host, camera, bounds } = setup();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange: vi.fn(), onEnd: vi.fn(),
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels, null, "saved-project:brick-1", {
    x: 42, y: 90, z: -15,
  });

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="x"][data-sign="1"]')!;
  const down = new Event("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperties(down, {
    pointerId: { value: 61 }, clientX: { value: 100 }, clientY: { value: 100 },
  });
  button.dispatchEvent(down);
  expect(gizmo.angleInput.value).toBe("42");
});

it("refreshes an open angle readout when the same project selection is reloaded", () => {
  const { host, camera, bounds } = setup();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange: vi.fn(), onEnd: vi.fn(),
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels, null, "reloaded-project:brick-1", {
    x: 42, y: 90, z: -15,
  });

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="x"][data-sign="1"]')!;
  button.dispatchEvent(pointer("pointerdown", 64, 100, 100));
  button.dispatchEvent(pointer("pointerup", 64, 100, 100));
  expect(gizmo.angleInput.value).toBe("42");

  gizmo.update(camera, bounds, true, labels, null, "reloaded-project:brick-1", {
    x: 127, y: 245, z: 33,
  });
  expect(gizmo.angleInput.value).toBe("127");

  button.dispatchEvent(pointer("pointerdown", 65, 100, 100));
  expect(gizmo.angleInput.value).toBe("127");
});

it("sets one chosen axis to zero instead of applying an Euler-coupled delta", () => {
  const { host, camera, bounds } = setup();
  const onChange = vi.fn();
  const onSetAngle = vi.fn();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange, onEnd: vi.fn(), onSetAngle,
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels, null, "saved-project:brick-2", {
    x: 35, y: 80, z: -20,
  });

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="x"][data-sign="1"]')!;
  const down = new Event("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperties(down, {
    pointerId: { value: 62 }, clientX: { value: 100 }, clientY: { value: 100 },
  });
  button.dispatchEvent(down);
  gizmo.angleInput.value = "0";
  gizmo.angleInput.dispatchEvent(new Event("change", { bubbles: true }));

  expect(onSetAngle).toHaveBeenCalledOnce();
  expect(onSetAngle.mock.calls[0][0]).toBe("x");
  expect(onSetAngle.mock.calls[0][1]).toBe(0);
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps a zero-degree Y input as zero instead of displaying a full turn", () => {
  const { host, camera, bounds } = setup();
  const onSetAngle = vi.fn();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange: vi.fn(), onEnd: vi.fn(), onSetAngle,
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels, null, "saved-project:brick-3", {
    x: 35, y: 90, z: -20,
  });

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="y"][data-sign="1"]')!;
  const down = new Event("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperties(down, {
    pointerId: { value: 63 }, clientX: { value: 100 }, clientY: { value: 100 },
  });
  button.dispatchEvent(down);
  gizmo.angleInput.value = "0";
  gizmo.angleInput.dispatchEvent(new Event("change", { bubbles: true }));

  expect(onSetAngle).toHaveBeenCalledOnce();
  expect(onSetAngle.mock.calls[0][0]).toBe("y");
  expect(onSetAngle.mock.calls[0][1]).toBe(0);
  expect(gizmo.angleInput.value).toBe("0");
});

it("normalizes a saved 360-degree Y orientation to zero", () => {
  const { host, camera, bounds } = setup();
  const gizmo = new SelectionRotationGizmo(host, {
    onStart: vi.fn(), onChange: vi.fn(), onEnd: vi.fn(),
  });
  gizmos.push(gizmo);
  gizmo.update(camera, bounds, true, labels, null, "saved-project:brick-4", {
    x: 0, y: 360, z: 0,
  });

  const button = gizmo.root.querySelector<HTMLButtonElement>('[data-axis="y"][data-sign="1"]')!;
  const down = new Event("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperties(down, {
    pointerId: { value: 64 }, clientX: { value: 100 }, clientY: { value: 100 },
  });
  button.dispatchEvent(down);
  expect(gizmo.angleInput.value).toBe("0");
});
