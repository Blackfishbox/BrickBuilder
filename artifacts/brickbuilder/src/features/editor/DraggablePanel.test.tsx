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
