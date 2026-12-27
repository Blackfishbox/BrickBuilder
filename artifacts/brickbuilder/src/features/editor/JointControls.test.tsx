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
  const joints = { view: null, views: [] } as unknown as Joints;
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
    await act(async () => close?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
