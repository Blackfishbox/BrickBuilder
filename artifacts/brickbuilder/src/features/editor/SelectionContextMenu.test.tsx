// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import SelectionContextMenu from "./SelectionContextMenu";

afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("exposes a focused, accessible duplicate action and closes on Escape", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("brickbuilder-language", "en");
  const root = createRoot(document.createElement("div"));
  const onDuplicate = vi.fn(), onClose = vi.fn();
  try {
    await act(async () => root.render(
      <SelectionContextMenu point={{ x: 120, y: 100 }} count={3}
        onDuplicate={onDuplicate} onClose={onClose} />,
    ));
    const menu = document.body.querySelector<HTMLElement>("[data-testid='selection-context-menu']")!;
    const action = menu.querySelector<HTMLButtonElement>("[data-testid='button-duplicate-selected']")!;
    expect(menu.getAttribute("role")).toBe("menu");
    expect(action.getAttribute("role")).toBe("menuitem");
    expect(action.getAttribute("aria-label")).toBe("Duplicate selected parts (3)");
    expect(document.activeElement).toBe(action);

    await act(async () => action.click());
    expect(onDuplicate).toHaveBeenCalledOnce();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
