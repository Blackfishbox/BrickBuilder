// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import DraggablePanel from "./DraggablePanel";

afterEach(() => vi.unstubAllGlobals());

it("marks the panel and active slider row only while the slider is held", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <DraggablePanel className="tilt-panel" title="Panel" headingClassName="heading" handleTestId="handle">
      <div className="row"><input type="range" /><button type="button">preset</button></div>
    </DraggablePanel>,
  ));
  const panel = host.querySelector(".tilt-panel")!, row = host.querySelector(".row")!;
  const press = (selector: string) => host.querySelector(selector)!
    .dispatchEvent(new Event("pointerdown", { bubbles: true }));

  press("button");
  expect(panel.hasAttribute("data-adjusting")).toBe(false);
  for (const release of ["pointerup", "pointercancel"]) {
    press("input");
    expect(panel.hasAttribute("data-adjusting")).toBe(true);
    expect(row.hasAttribute("data-adjusting-row")).toBe(true);
    window.dispatchEvent(new Event(release));
    expect(panel.hasAttribute("data-adjusting")).toBe(false);
    expect(row.hasAttribute("data-adjusting-row")).toBe(false);
  }
  await act(async () => root.unmount());
  host.remove();
});

it("docks on phones, can still be moved and has a close button", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host), onClose = vi.fn();
  try {
    await act(async () => root.render(
      <DraggablePanel className="fine-position-panel" title="Panel" headingClassName="heading" handleTestId="handle"
        testId="panel" portalOnMobile onClose={onClose} closeTestId="close">text</DraggablePanel>,
    ));
    const panel = document.querySelector<HTMLElement>('[data-testid="panel"]')!;
    expect(panel.classList.contains("panel-docked")).toBe(true);
    const pointer = (type: string, x: number, y: number) => Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }), { pointerId: 1, pointerType: "touch" });
    await act(async () => {
      panel.querySelector('[data-testid="handle"]')!.dispatchEvent(pointer("pointerdown", 100, 100));
      window.dispatchEvent(pointer("pointermove", 160, 180));
      window.dispatchEvent(pointer("pointerup", 160, 180));
    });
    expect(panel.classList.contains("is-positioned")).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid="close"]')!.click());
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});
