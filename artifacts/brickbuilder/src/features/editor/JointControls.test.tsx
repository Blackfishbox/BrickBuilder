// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import JointControls, { type Joints } from "./JointControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("uses the shared X close control and closes the joint panel", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onOpenChange = vi.fn();
  const view = { key: "a", kind: "hinge", point: { toArray: () => [0, 0, 0] }, side: ["a"], other: ["b"] };
  const joints = { view, views: [view], scope: "side", angle: 90, range: { key: "a", min: 0, max: 90 } } as unknown as Joints;
  try {
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={joints} open onOpenChange={onOpenChange}
          locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));

    const close = container.querySelector<HTMLButtonElement>('[data-testid="button-close-joints"]');
    expect(close?.classList.contains("dialog-close-button")).toBe(true);
    expect(close?.getAttribute("aria-label")).toBe("Schließen");
    expect(close?.textContent?.trim()).toBe("");
    expect(close?.querySelector("svg")).not.toBeNull();
    // The collision stops bound the slider and the step buttons.
    const slider = container.querySelector<HTMLInputElement>('[data-testid="slider-joint-angle"]')!;
    expect([slider.min, slider.max]).toEqual(["0", "90"]);
    const step = (degrees: number) => container.querySelector<HTMLButtonElement>(`[data-testid="button-joint-step-${degrees}"]`)!;
    expect(step(15).disabled).toBe(true);
    expect(step(-15).disabled).toBe(false);
    // Steps wider than the possible swing are not offered.
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={{ ...joints, angle: 0, range: { key: "a", min: -5, max: 5 } }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));
    expect([-15, -1, 1, 15].map(degrees => !!step(degrees))).toEqual([false, true, true, false]);
    // No swing at all: only the reason is shown.
    await act(async () => root.render(
      <I18nProvider>
        <JointControls joints={{ ...joints, angle: 0, range: { key: "a", min: 0, max: 0 } }} open
          onOpenChange={onOpenChange} locked={false} onLocked={vi.fn()} />
      </I18nProvider>,
    ));
    expect(container.querySelector('[data-testid="joint-blocked"]')?.textContent).toContain("Kollisionen");
    expect(container.querySelector('input[type="range"], [data-testid^="button-joint-step"], [data-testid="button-joint-zero"]'))
      .toBeNull();
    // A single pivot needs no choice.
    expect(container.querySelector('[data-testid="select-joint"]')).toBeNull();
    await act(async () => close?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
