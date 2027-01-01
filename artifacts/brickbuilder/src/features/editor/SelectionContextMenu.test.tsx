// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { rectangularPartById } from "./rectangular-parts";
import SelectionContextMenu from "./SelectionContextMenu";
import type { SplitMergeOptions } from "./split-merge";

afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("exposes a focused, accessible duplicate action and closes on Escape", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("brickbuilder-language", "en");
  const root = createRoot(document.createElement("div"));
  const onDuplicate = vi.fn(), onClose = vi.fn();
  try {
    await act(async () => root.render(
      <SelectionContextMenu point={{ x: 120, y: 100 }} count={3} changes={null}
        onDuplicate={onDuplicate} onChange={vi.fn()} onClose={onClose} />,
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

const part = (id: string) => rectangularPartById(id)!;
async function menuFor(changes: SplitMergeOptions, check: (menu: HTMLElement, onChange: ReturnType<typeof vi.fn>) => Promise<void>, busy = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("brickbuilder-language", "en");
  const root = createRoot(document.createElement("div")), onChange = vi.fn();
  try {
    await act(async () => root.render(<SelectionContextMenu point={{ x: 120, y: 100 }} count={2} changes={changes}
      busy={busy} onDuplicate={vi.fn()} onChange={onChange} onClose={vi.fn()} />));
    await check(document.body.querySelector<HTMLElement>("[data-testid='selection-context-menu']")!, onChange);
  } finally { await act(async () => root.unmount()); }
}
const button = (menu: HTMLElement, id: string) => menu.querySelector<HTMLButtonElement>(`[data-testid='${id}']`);

it("names the results of merging and splitting", () => menuFor({
  merge: { part: part("3020") },
  splits: [
    { direction: "length", results: [{ part: part("3023b"), count: 2 }, { part: part("3024"), count: 2 }] },
    { direction: "height", results: [{ part: part("3022"), count: 6 }] },
  ],
}, async (menu, onChange) => {
  expect([...menu.querySelectorAll("button")].map(item => item.textContent)).toEqual([
    "Duplicate selected parts (2)", "Merge into Plate 2 x 4",
    "Split into 2 × Plate 1 x 2 + 2 × Plate 1 x 1", "Split into 6 × Plate 2 x 2",
  ]);
  await act(async () => button(menu, "button-merge-selected")!.click());
  await act(async () => button(menu, "button-split-height")!.click());
  expect(onChange.mock.calls).toEqual([[{ type: "merge" }], [{ type: "split", direction: "height" }]]);
  const press = (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await press("ArrowDown");
  expect(document.activeElement).toBe(button(menu, "button-merge-selected"));
  await press("ArrowUp"); await press("ArrowUp");
  expect(document.activeElement).toBe(button(menu, "button-split-height"));
}));

it.each([
  ["colors", "button-merge-selected", "Merge partsOnly possible with the same color"],
  ["shape", "button-merge-selected", "Merge partsNo single part has this shape"],
  ["single", "button-split-selected", "Split partNot possible for this part"],
] as const)("explains why nothing can be changed: %s", (reason, id, text) => menuFor({ merge: { reason }, splits: [] },
  async (menu, onChange) => {
    const item = button(menu, id)!;
    expect(item.textContent).toBe(text);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await act(async () => item.click());
    expect(onChange).not.toHaveBeenCalled();
  }));

it("accepts no further action while parts are loading", () => menuFor({ merge: { part: part("3020") }, splits: [] },
  async (menu, onChange) => {
    expect(menu.querySelector("[role='status']")?.textContent).toBe("Loading part…");
    await act(async () => button(menu, "button-merge-selected")!.click());
    expect(onChange).not.toHaveBeenCalled();
  }, true));
