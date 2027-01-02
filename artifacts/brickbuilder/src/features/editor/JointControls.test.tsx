// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { hierarchyRecords } from "../connections/dataset";
import { connectionFixture, partLine } from "../connections/fixtures";
import { snapConnection } from "../connections/engine";
import { jointViews } from "../connections/joints";
import { setJointAngle } from "./joint-edit";
import { createEmptyDocument, type BuilderDocument } from "./model";
import { detectJointLimits } from "../engine/joint-limits";
import JointControls, { type Joints, useJoints } from "./JointControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../engine/joint-limits", async importOriginal => {
  const actual = await importOriginal<typeof import("../engine/joint-limits")>();
  return { ...actual, detectJointLimits: vi.fn(actual.detectJointLimits) };
});

vi.mock("../connections/joints", async importOriginal => {
  const actual = await importOriginal<typeof import("../connections/joints")>();
  return { ...actual, jointViews: vi.fn(actual.jointViews) };
});

/** What a hand-made joint state needs to be adjustable. */
const READY = { adjustable: true, scale: { min: -90, max: 90 } };

/** One act per poll, so state updates from the background search are rendered in between. */
async function pollUntil(done: () => boolean) {
  for (let poll = 0; poll < 200 && !done(); poll++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
}

it.each([
  ["en", "Axis", "0.707"],
  ["de", "Achse", "0,707"],
])("distinguishes world axes before long part names at a shared pivot (%s)", async (locale, label, diagonal) => {
  const previous = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", locale);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const base = {
    kind: "ball", point: new Vector3(1, 2, 3), setting: { first: "a", second: "b" },
    partNames: ["Long connector arm", "Socket"], side: ["a"], other: ["b"],
  };
  const views = [
    { ...base, key: "vertical", axis: new Vector3(0, 1, 0) },
    { ...base, key: "left", axis: new Vector3(1, 0, -1).normalize() },
    { ...base, key: "right", axis: new Vector3(1, 0, 1).normalize() },
    { ...base, key: "elsewhere", point: new Vector3(), axis: new Vector3(1, 0, 0) },
  ];
  const choose = vi.fn();
  const render = (index: number) => root.render(<I18nProvider>
    <JointControls joints={{ views, view: views[index], choose, scope: "side", angle: 0, progress: 0, ...READY } as unknown as Joints}
      open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
  </I18nProvider>);
  try {
    await act(async () => render(0));
    const select = container.querySelector<HTMLSelectElement>('[data-testid="select-joint"]')!;
    const options = Array.from(select.options, option => option.text);
    expect(options[0]).toContain(`1 · ${label} Y ·`);
    expect(options[1]).toContain(`2 · ${label} X ${diagonal} Z -${diagonal} ·`);
    expect(options[2]).toContain(`3 · ${label} X ${diagonal} Z ${diagonal} ·`);
    expect(options[3]).not.toContain(label);
    await act(async () => {
      select.value = "left";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(choose).toHaveBeenCalledWith("left");
    await act(async () => render(1));
    expect(select.selectedOptions[0].text).toBe(options[1]);
    expect(options[1]).toContain("Long connector arm ↔ Socket (1, 2, 3)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (previous === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previous);
  }
});

it("labels ball-joint choices from the rotated reference part's world-space axes", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const imported = connectionFixture([
    partLine("14417"),
    partLine("30396", 160),
  ].join("\n"));
  const [target, moving] = imported.instances;
  const snap = snapConnection(imported, moving.id, { x: 0.02, y: -0.2, z: -1.5 });
  expect(snap).not.toBeNull();
  imported.instances = imported.instances.map(instance =>
    instance.id === moving.id ? { ...instance, matrix: snap!.matrix } : instance,
  );

  const modelDocument = { ...createEmptyDocument(), imported };
  const initialViews = jointViews(modelDocument, moving.id).filter(view => view.kind === "ball");
  expect(initialViews).toHaveLength(3);
  const referenceId = initialViews[0].setting.second;
  expect([target.id, moving.id]).toContain(referenceId);

  // Turning the reference part around one ball axis changes its other two
  // world-space markers while their saved local axes remain fixed.
  const turningView = initialViews[0];
  const rotated = setJointAngle(modelDocument, turningView, [referenceId], 45);
  expect(rotated.imported!.instances.find(instance => instance.id === referenceId)!.matrix)
    .not.toEqual(imported.instances.find(instance => instance.id === referenceId)!.matrix);
  const views = jointViews(rotated, moving.id).filter(view => view.kind === "ball");
  expect(views).toHaveLength(3);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={{
          view: views[0], views, scope: "side", angle: views[0].angle, progress: 0, ...READY,
        } as unknown as Joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));

    const options = Array.from(
      container.querySelector<HTMLSelectElement>('[data-testid="select-joint"]')!.options,
      option => option.text,
    );
    const axisLabel = (axis: Vector3) => {
      const values = axis.toArray().map(value => Math.round(value * 1000) / 1000);
      const aligned = values.findIndex(value => Math.abs(value) === 1);
      if (aligned >= 0 && values.filter(Boolean).length === 1) {
        return `${values[aligned] < 0 ? "−" : ""}${["X", "Y", "Z"][aligned]}`;
      }
      return values.map((value, index) => value
        ? `${["X", "Y", "Z"][index]} ${value.toLocaleString("en")}` : "")
        .filter(Boolean).join(" ");
    };
    const rotatedMarkerIndex = views.findIndex(view =>
      view.axis.toArray().some((value, index) => Math.abs(value - view.setting.axis[index]) > 0.2),
    );
    expect(rotatedMarkerIndex).toBeGreaterThanOrEqual(0);
    const marker = views[rotatedMarkerIndex];
    const localAxisLabel = axisLabel(new Vector3(...marker.setting.axis));
    const worldAxisLabel = axisLabel(marker.axis);
    expect(worldAxisLabel).not.toBe(localAxisLabel);
    expect(options[rotatedMarkerIndex]).toContain(`Axis ${worldAxisLabel} ·`);
    expect(options[rotatedMarkerIndex]).not.toContain(`Axis ${localAxisLabel} ·`);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it("keeps both resolved hinge names visible when selecting the joint after its first turn", async () => {
  const imported = connectionFixture(partLine("73983"));
  imported.resources = { ...imported.resources };
  const hierarchy = hierarchyRecords();
  for (const name of ["73983", "2429c01", "2429", "2430"]) {
    const path = `parts/${name}.dat`;
    const record = hierarchy[path];
    imported.resources[path] = {
      ...Object.values(imported.resources)[0], path, sha256: record.sha256,
      content: [`0 Hinge leaf ${name}`, ...record.refs].join("\n"),
    };
  }
  const model = { ...createEmptyDocument(), imported };
  const [whole] = imported.instances;
  const [before] = jointViews(model, whole.id);
  expect(before.split).toBe(whole.id);
  const turned = setJointAngle(model, before, before.side, 90);
  const [after] = jointViews(turned, whole.id);
  expect(after.split).toBeUndefined();
  const halves = turned.imported!.instances;
  expect(halves.map(part => part.reference)).toEqual(["2429.dat", "2430.dat"]);
  expect([after.setting.first, after.setting.second].sort()).toEqual(halves.map(part => part.id).sort());
  const names = halves.map(part => part.part.name!);
  expect(new Set(names).size).toBe(2);

  // Supply another pivot so the panel offers a choice.
  const alternate = { ...after, key: "alternate", partNames: ["Door", "Frame"] };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const choose = vi.fn();
  const render = (view: typeof after | typeof alternate, single = false) => root.render(
    <I18nProvider>
      <JointControls joints={{ view, views: single ? [view] : [alternate, after], choose, scope: "side",
        angle: view.angle, progress: 0, ...READY } as unknown as Joints}
        open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>,
  );
  try {
    await act(async () => render(alternate));
    const selectedNames = () => container.querySelector('[data-testid="joint-part-names"]')?.textContent;
    expect(selectedNames()).toContain("Door");
    const select = container.querySelector<HTMLSelectElement>('[data-testid="select-joint"]')!;
    await act(async () => {
      select.value = after.key;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(choose).toHaveBeenCalledWith(after.key);
    await act(async () => render(after));
    expect(select.value).toBe(after.key);
    for (const name of names) {
      expect(name).toBeTruthy();
      expect(select.selectedOptions[0].textContent).toContain(name);
      expect(selectedNames()).toContain(name);
    }
    await act(async () => render(after, true));
    expect(container.querySelector('[data-testid="select-joint"]')).toBeNull();
    for (const name of names) expect(selectedNames()).toContain(name);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("uses the shared X close control and closes the joint panel", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onOpenChange = vi.fn();
  const view = { key: "a", kind: "hinge", point: { toArray: () => [0, 0, 0] }, side: ["a"], other: ["b"] };
  const set = vi.fn();
  const joints = { view, views: [view], scope: "side", angle: 90, range: { key: "a", min: 0, max: 90 }, set, adjustable: true, scale: { min: 0, max: 90 } } as unknown as Joints;
  try {
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={joints} open onOpenChange={onOpenChange}
          locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));

    const close = container.querySelector<HTMLButtonElement>('[data-testid="button-close-joints"]');
    expect(close?.classList.contains("panel-close-button")).toBe(true);
    expect(close?.getAttribute("aria-label")).toBe("Close");
    expect(close?.textContent?.trim()).toBe("");
    expect(close?.querySelector("svg")).not.toBeNull();
    // The collision stops bound the slider and the step buttons.
    const slider = container.querySelector<HTMLInputElement>('[data-testid="slider-joint-angle"]')!;
    expect([slider.min, slider.max]).toEqual(["0", "90"]);
    const step = (degrees: number) => container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-step-${degrees}"]`)!;
    expect(step(15).disabled).toBe(true);
    expect(step(-15).disabled).toBe(false);
    const presets = () => [...container.querySelectorAll<HTMLButtonElement>('[data-testid^="button-joint-preset-"]')];
    const preset = (degrees: number) => container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-preset-${degrees}"]`);
    expect(presets().map(button => button.textContent)).toEqual(["0°", "45°", "90°"]);
    expect(preset(90)?.getAttribute("aria-label")).toBe("Set joint angle to 90 degrees");
    expect(preset(90)?.getAttribute("aria-pressed")).toBe("true");
    expect(preset(0)?.disabled).toBe(false);
    await act(async () => preset(0)?.click());
    expect(set).toHaveBeenCalledWith(0);
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={{ ...joints, angle: 0 }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));
    expect(preset(0)?.getAttribute("aria-pressed")).toBe("true");
    expect(preset(0)?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="value-joint-angle"]')?.textContent).toBe("0°");
    // Steps wider than the possible swing are not offered.
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={{ ...joints, angle: 0, range: { key: "a", min: -5, max: 5 } }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));
    expect([-15, -1, 1, 15].map(degrees => !!step(degrees))).toEqual([false, true, true, false]);
    expect(presets().map(button => button.textContent)).toEqual(["0°"]);
    // Accessible preset labels follow the active locale.
    await act(async () => {
      localStorage.setItem("brickbuilder-language", "de");
      root.render(<I18nProvider key="de">
        <JointControls joints={{ ...joints, angle: 0, range: { key: "a", min: 0, max: 90 } }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>);
    });
    expect(preset(45)?.getAttribute("aria-label")).toBe("Gelenkwinkel auf 45 Grad einstellen");
    localStorage.setItem("brickbuilder-language", "en");
    // No swing at all: only the reason is shown.
    await act(async () => root.render(
      <I18nProvider key="en">
        <JointControls joints={{ ...joints, angle: 0, range: { key: "a", min: 0, max: 0 } }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));
    expect(container.querySelector('[data-testid="joint-blocked"]')?.textContent).toContain("collide");
    expect(container.querySelector('input[type="range"], [data-testid^="button-joint-step"], [data-testid^="button-joint-preset-"]'))
      .toBeNull();
    // A single pivot needs no choice.
    expect(container.querySelector('[data-testid="select-joint"]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-close-joints"]')?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it("shows positive and negative presets as absolute angles for the opposite side", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const set = vi.fn();
  const view = {
    key: "opposite-side-joint",
    kind: "hinge",
    point: { toArray: () => [0, 0, 0] },
    setting: { first: "first-side", second: "opposite-side" },
    side: ["opposite-side"],
    other: ["first-side"],
  };
  const render = (angle: number) => {
    const joints = {
      view, views: [view], scope: "side", ids: ["opposite-side"], angle,
      range: { key: view.key, min: -90, max: 90 }, set, ...READY,
    } as unknown as Joints;
    return root.render(
      <I18nProvider>
        <JointControls joints={joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    );
  };
  const preset = (degrees: number) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-preset-${degrees}"]`)!;
  try {
    await act(async () => render(0));

    await act(async () => preset(45).click());
    expect(set).toHaveBeenLastCalledWith(45);
    await act(async () => render(45));
    expect(container.querySelector('[data-testid="value-joint-angle"]')?.textContent).toBe("45°");
    expect(preset(45).getAttribute("aria-pressed")).toBe("true");

    await act(async () => preset(-45).click());
    expect(set).toHaveBeenLastCalledWith(-45);
    await act(async () => render(-45));
    expect(container.querySelector('[data-testid="value-joint-angle"]')?.textContent).toBe("-45°");
    expect(preset(-45).getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it("offers only reachable presets for either side of an asymmetric joint", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const set = vi.fn();
  const base = {
    key: "asymmetric-joint",
    kind: "hinge",
    point: { toArray: () => [0, 0, 0] },
    setting: { first: "first-side", second: "second-side" },
  };
  const sides = [
    {
      view: { ...base, side: ["first-side"], other: ["second-side"] },
      range: { key: base.key, min: -78, max: 7 },
      reachable: [-45, 0],
      target: -45,
    },
    {
      view: { ...base, side: ["second-side"], other: ["first-side"] },
      range: { key: base.key, min: -7, max: 78 },
      reachable: [0, 45],
      target: 45,
    },
  ] as const;
  const render = (side: typeof sides[number]) => root.render(
    <I18nProvider>
      <JointControls joints={{
        view: side.view, views: [side.view], scope: "side", angle: 0, range: side.range, set, ...READY,
      } as unknown as Joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>,
  );
  try {
    for (const side of sides) {
      await act(async () => render(side));
      const presets = [...container.querySelectorAll<HTMLButtonElement>('[data-testid^="button-joint-preset-"]')];
      expect(presets.map(button => Number(button.textContent?.replace("°", "")))).toEqual(side.reachable);
      const target = container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-preset-${side.target}"]`)!;
      expect(target.disabled).toBe(false);
      await act(async () => target.click());
      expect(set).toHaveBeenLastCalledWith(side.target);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it.each(["hinge", "clip", "pin", "axle", "ball"] as const)(
  "accepts an in-range quick angle for a %s joint",
  async kind => {
    const previousLanguage = localStorage.getItem("brickbuilder-language");
    localStorage.setItem("brickbuilder-language", "en");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const set = vi.fn();
    const view = {
      key: `${kind}-joint`,
      kind,
      point: { toArray: () => [0, 0, 0] },
      side: ["moving"],
      other: ["stationary"],
    };
    const joints = {
      view,
      views: [view],
      scope: "side",
      angle: 0,
      range: { key: view.key, min: -90, max: 90 },
      set,
      ...READY,
    } as unknown as Joints;
    try {
      await act(async () => root.render(
        <I18nProvider>
          <JointControls joints={joints} open onOpenChange={vi.fn()}
            locked={false} onLocked={vi.fn()} />
        </I18nProvider>,
      ));

      const preset = container.querySelector<HTMLButtonElement>(
        '[data-testid="button-joint-preset-45"]',
      );
      expect(preset).not.toBeNull();
      expect(preset?.disabled).toBe(false);
      await act(async () => preset?.click());
      expect(set).toHaveBeenCalledWith(45);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
      else localStorage.setItem("brickbuilder-language", previousLanguage);
    }
  },
);

it("invalidates quick angles until collision stops are recalculated for changed geometry", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const imported = connectionFixture(partLine("73983"));
  imported.resources = { ...imported.resources };
  const hierarchy = hierarchyRecords();
  for (const name of ["73983", "2429c01", "2429", "2430"]) {
    const path = `parts/${name}.dat`;
    const record = hierarchy[path];
    imported.resources[path] = {
      ...Object.values(imported.resources)[0], path, sha256: record.sha256,
      content: [`0 Hinge leaf ${name}`, ...record.refs].join("\n"),
    };
  }
  const initialDocument = { ...createEmptyDocument(), imported };
  const [initialView] = jointViews(initialDocument, imported.instances[0].id);
  const angledDocument = setJointAngle(initialDocument, initialView, initialView.side, 10);
  const updatedDocument = { ...angledDocument, imported: { ...angledDocument.imported! } };
  vi.mocked(detectJointLimits)
    .mockResolvedValueOnce({ min: -90, max: 90, uncertain: false })
    .mockResolvedValueOnce({ min: -30, max: 30, uncertain: false });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onBegin = vi.fn();
  const onApply = vi.fn();
  const onEnd = vi.fn();
  function Harness({ current }: { current: BuilderDocument }) {
    const joints = useJoints({
      document: current, selectedId: imported.instances[0].id, enabled: true, open: true,
      onBegin, onApply, onEnd, onCorrect: vi.fn(),
    });
    return <I18nProvider>
      <JointControls joints={joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>;
  }
  const preset = (degrees: number) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-preset-${degrees}"]`);
  const settleCheck = () => new Promise<void>(resolve => setTimeout(resolve, 45));

  try {
    await act(async () => root.render(<Harness current={angledDocument} />));
    await act(async () => settleCheck());
    expect(preset(45)?.disabled).toBe(false);

    // Without waiting: the joint search may finish at any moment and enable the angles again.
    act(() => root.render(<Harness current={updatedDocument} />));
    // Old angles are disabled immediately, before the next collision search.
    expect(preset(45)?.disabled).toBe(true);
    act(() => preset(45)?.click());
    expect(onBegin).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();

    await pollUntil(() => !preset(45));
    expect(preset(45)).toBeNull();
    expect(preset(-45)).toBeNull();
    expect(preset(0)?.disabled).toBe(false);
    await act(async () => preset(0)?.click());
    expect(onApply).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(detectJointLimits).mockReset();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it("shows each pivot's angle and applies a quick angle only to the chosen joint", async () => {
  const previousLanguage = localStorage.getItem("brickbuilder-language");
  localStorage.setItem("brickbuilder-language", "en");
  const imported = connectionFixture(partLine("970c00"));
  imported.resources = { ...imported.resources };
  const hierarchy = hierarchyRecords();
  for (const name of ["970c00", "3815c01", "3815", "3816", "3817"]) {
    const path = `parts/${name}.dat`;
    const record = hierarchy[path];
    imported.resources[path] = {
      ...Object.values(imported.resources)[0], path, sha256: record.sha256,
      content: [`0 Minifigure legs ${name}`, ...record.refs].join("\n"),
    };
  }

  const selectedId = imported.instances[0].id;
  const initialDocument = { ...createEmptyDocument(), imported };
  const views = jointViews(initialDocument, selectedId);
  expect(views).toHaveLength(2);
  const [firstView, secondView] = views;
  const firstWithAngle = { ...firstView, angle: 45 };
  const secondWithAngle = { ...secondView, angle: -45 };
  const displayViews = [firstWithAngle, secondWithAngle];
  let selectedKey = firstWithAngle.key;
  const set = vi.fn((key: string, angle: number) => undefined);
  const renderDisplay = () => {
    const view = displayViews.find(entry => entry.key === selectedKey)!;
    return root.render(
      <I18nProvider>
        <JointControls joints={{
          view, views: displayViews, choose: key => { selectedKey = key; },
          scope: "side", angle: view.angle, range: { key: view.key, min: -90, max: 90 },
          set: (angle: number) => { set(selectedKey, angle); }, ...READY,
        } as unknown as Joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    );
  };

  vi.mocked(detectJointLimits).mockResolvedValue({ min: -90, max: 90, uncertain: false });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let appliedDocument: BuilderDocument | null = null;
  const settleCheck = () => new Promise<void>(resolve => setTimeout(resolve, 45));

  function Harness() {
    const joints = useJoints({
      document: initialDocument, selectedId, enabled: true, open: true,
      onBegin: vi.fn(),
      onApply: edit => { appliedDocument = edit(initialDocument); },
      onEnd: vi.fn(), onCorrect: vi.fn(),
    });
    return <I18nProvider>
      <JointControls joints={joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>;
  }

  try {
    await act(async () => renderDisplay());
    const select = container.querySelector<HTMLSelectElement>('[data-testid="select-joint"]')!;
    const angle = () => container.querySelector('[data-testid="value-joint-angle"]')?.textContent;
    const preset = (degrees: number) =>
      container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-preset-${degrees}"]`)!;
    expect(angle()).toBe("45°");
    expect(preset(45).getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      select.value = secondWithAngle.key;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      renderDisplay();
    });
    expect(angle()).toBe("-45°");
    expect(preset(-45).getAttribute("aria-pressed")).toBe("true");
    await act(async () => preset(0).click());
    expect(set).toHaveBeenCalledWith(secondWithAngle.key, 0);

    await act(async () => root.render(<Harness />));
    await act(async () => settleCheck());
    const liveSelect = container.querySelector<HTMLSelectElement>('[data-testid="select-joint"]')!;
    await act(async () => {
      liveSelect.value = secondView.key;
      liveSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => settleCheck());
    const livePreset = container.querySelector<HTMLButtonElement>('[data-testid="button-joint-preset-45"]')!;
    await act(async () => livePreset.click());
    expect(appliedDocument?.joints).toHaveLength(1);
    expect(appliedDocument?.joints?.[0]).toMatchObject({
      first: secondView.setting.first,
      second: secondView.setting.second,
      point: secondView.setting.point,
    });
    expect(appliedDocument?.joints?.[0]).not.toMatchObject({
      first: firstView.setting.first,
      second: firstView.setting.second,
      point: firstView.setting.point,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(detectJointLimits).mockReset();
    if (previousLanguage === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLanguage);
  }
});

it("keeps the slider usable without a new collision search while it is dragged", async () => {
  const imported = connectionFixture([partLine("3937"), partLine("3938")].join("\n"));
  const initialDocument = { ...createEmptyDocument(), imported };
  const selectedId = imported.instances[1].id;
  vi.mocked(detectJointLimits).mockReset();
  vi.mocked(detectJointLimits).mockResolvedValue({ min: -90, max: 90, uncertain: false });

  let joints!: Joints;
  let replace!: (document: BuilderDocument) => void;
  function Harness() {
    const [document, setDocument] = useState<BuilderDocument>(initialDocument);
    const start = useRef(document);
    replace = setDocument;
    joints = useJoints({
      document, selectedId, enabled: true, open: true,
      onBegin: () => { start.current = document; },
      onApply: edit => setDocument(edit(start.current)),
      onEnd: vi.fn(), onCorrect: vi.fn(),
    });
    return <I18nProvider>
      <JointControls joints={joints} open onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const settleCheck = () => new Promise<void>(resolve => setTimeout(resolve, 45));
  const slider = () => container.querySelector<HTMLInputElement>('[data-testid="slider-joint-angle"]')!;
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => settleCheck());
    expect(detectJointLimits).toHaveBeenCalledTimes(1);

    await act(async () => joints.begin());
    for (const angle of [10, 20, 0, 30]) {
      await act(async () => joints.turn(angle));
      expect(slider().disabled).toBe(false);
      expect(slider().value).toBe(String(angle));
    }
    await act(async () => joints.finish());
    await act(async () => settleCheck());
    expect(slider().disabled).toBe(false);
    expect(detectJointLimits).toHaveBeenCalledTimes(1);

    // Any other change to the model still needs a new search.
    await act(async () => replace({ ...initialDocument, imported: { ...imported } }));
    await pollUntil(() => vi.mocked(detectJointLimits).mock.calls.length > 1);
    expect(detectJointLimits).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(detectJointLimits).mockReset();
  }
});

it("goes on with a turned joint at once and searches for all joints in the background", async () => {
  const imported = connectionFixture([partLine("3937"), partLine("3938")].join("\n"));
  const initial = { ...createEmptyDocument(), imported };
  const selectedId = imported.instances[1].id;
  vi.mocked(detectJointLimits).mockReset();
  vi.mocked(detectJointLimits).mockResolvedValue({ min: -90, max: 90, uncertain: false });
  let joints!: Joints, current = initial as BuilderDocument;
  function Harness() {
    const [document, setDocument] = useState<BuilderDocument>(initial);
    const start = useRef(document);
    current = document;
    joints = useJoints({
      document, selectedId, enabled: true, open: true,
      onBegin: () => { start.current = document; },
      onApply: edit => setDocument(edit(start.current)),
      onEnd: vi.fn(), onCorrect: vi.fn(),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const background = () => act(async () => { await vi.runAllTimersAsync(); });
  try {
    await act(async () => root.render(<Harness />));
    await background();
    const { point, key } = joints.view!;
    vi.mocked(jointViews).mockClear();

    // No search blocks the panel, not even for a second turn right after the first.
    for (const angle of [30, 45]) {
      await act(async () => joints.set(angle));
      expect(jointViews).not.toHaveBeenCalled();
      expect(joints.angle).toBe(angle);
      expect(joints.view?.key).toBe(key);
      expect(joints.range).not.toBeNull();
      expect(joints.marker).not.toBeNull();
    }
    await background();
    const [searched] = jointViews(current, selectedId);
    expect(joints.view).toEqual(searched);
    expect(joints.angle).toBe(45);
    expect(joints.view!.point.distanceTo(point)).toBeLessThan(1e-6);
    expect(detectJointLimits).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.mocked(detectJointLimits).mockReset();
  }
});

it("searches for joints after the selection has been shown and keeps the button during an edit", async () => {
  const imported = connectionFixture([partLine("3937"), partLine("3938")].join("\n"));
  const initial = { ...createEmptyDocument(), imported };
  const [first, second] = imported.instances.map(instance => instance.id);
  let joints!: Joints;
  function Harness({ current, selectedId, open = false }: {
    current: BuilderDocument; selectedId: string | null; open?: boolean;
  }) {
    joints = useJoints({
      document: current, selectedId, enabled: true, open, onBegin: vi.fn(), onApply: vi.fn(), onEnd: vi.fn(),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (current: BuilderDocument, selectedId: string | null, open = false) =>
    act(async () => root.render(<I18nProvider>
      <Harness current={current} selectedId={selectedId} open={open} />
    </I18nProvider>));
  // The search pauses with timers. It must not finish before the test says so.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const found = () => act(async () => { await vi.runAllTimersAsync(); });
  try {
    await render(initial, first);
    expect(joints.view).toBeNull();
    await found();
    expect(joints.view?.side).toContain(first);

    // An edit keeps the button, but not the axis of the old position.
    const edited = { ...initial, imported: { ...imported, instances: [...imported.instances] } };
    await render(edited, first);
    expect(joints.view).not.toBeNull();
    expect(joints.marker).toBeNull();
    await found();

    // Another part never shows the joint of the previous one.
    await render(edited, second);
    expect(joints.view).toBeNull();
    await found();
    expect(joints.view?.side).toContain(second);
    await render(edited, null);
    expect(joints.view).toBeNull();

    // The open panel does not wait.
    await render(edited, first);
    await render(edited, second, true);
    expect(joints.view?.side).toContain(second);
    expect(joints.marker).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("turns a joint before its stops are known and returns it to the last free angle", async () => {
  const imported = connectionFixture([partLine("3937"), partLine("3938")].join("\n"));
  const initial: BuilderDocument = { ...createEmptyDocument(), imported };
  const [selectedId, otherId] = [imported.instances[1].id, imported.instances[0].id];
  let found!: (limits: { min: number; max: number; uncertain: boolean }) => void;
  vi.mocked(detectJointLimits).mockReset();
  vi.mocked(detectJointLimits).mockImplementation(() => new Promise(resolve => { found = resolve; }));
  let joints!: Joints, current = initial, setOpen!: (open: boolean) => void, select!: (id: string) => void;
  const edits: string[] = [];
  function Harness() {
    const [document, setDocument] = useState(initial);
    const [open, changeOpen] = useState(true), [id, changeId] = useState(selectedId);
    const start = useRef(document);
    current = document; setOpen = changeOpen; select = changeId;
    joints = useJoints({
      document, selectedId: id, enabled: true, open,
      onBegin: () => { start.current = document; },
      onApply: edit => setDocument(edit(start.current)),
      onEnd: () => edits.push("step"),
      onCorrect: edit => { edits.push("correction"); setDocument(edit(current)); },
    });
    return <I18nProvider>
      <JointControls joints={joints} open={open} onOpenChange={vi.fn()} locked={false} onLocked={vi.fn()} />
    </I18nProvider>;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const savedAngle = () => jointViews(current, selectedId)[0].angle;
  const stop = async () => act(async () => { found({ min: -30, max: 40, uncertain: false }); });
  try {
    await act(async () => root.render(<Harness />));
    await pollUntil(() => vi.mocked(detectJointLimits).mock.calls.length === 1);
    const slider = () => container.querySelector<HTMLInputElement>('[data-testid="slider-joint-angle"]')!;
    expect(joints.range).toBeNull();
    expect(slider().disabled).toBe(false);
    expect(container.querySelector('[data-testid="joint-checking"]')).not.toBeNull();

    // Within the stops nothing changes, and the running search is not repeated.
    await act(async () => joints.set(20));
    await act(async () => joints.set(90));
    expect(joints.angle).toBe(90);
    await pollUntil(() => Math.abs(savedAngle() - 90) < 0.1);
    expect(detectJointLimits).toHaveBeenCalledTimes(1);

    await stop();
    expect(joints.angle).toBe(40);
    expect(savedAngle()).toBeCloseTo(40);
    expect(joints.corrected).toEqual({ from: 90, to: 40 });
    expect(joints.range).toMatchObject({ min: -30, max: 40 });
    expect(container.querySelector('[data-testid="joint-range"]')).not.toBeNull();
    // The correction belongs to the last step instead of adding one.
    expect(edits).toEqual(["step", "step", "correction"]);

    // While dragging, the scale stays and the angle stops at once.
    await act(async () => select(otherId));
    await pollUntil(() => vi.mocked(detectJointLimits).mock.calls.length === 2);
    await act(async () => { joints.begin(); joints.turn(-120); });
    await stop();
    expect(joints.angle).toBe(-30);
    expect(slider().min).toBe("-180");
    await act(async () => joints.turn(-170));
    expect(joints.angle).toBe(-30);
    await act(async () => joints.finish());
    expect(slider().min).toBe("-30");

    // Closing the panel does not skip the check.
    await act(async () => select(selectedId));
    await pollUntil(() => vi.mocked(detectJointLimits).mock.calls.length === 3);
    await act(async () => joints.set(100));
    await act(async () => setOpen(false));
    await stop();
    expect(joints.corrected).toEqual({ from: 100, to: 40 });
    expect(savedAngle()).toBeCloseTo(40);
    expect(vi.mocked(detectJointLimits).mock.calls[2][3].aborted).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(detectJointLimits).mockReset();
  }
});
