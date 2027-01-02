// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { GroupSelectionTarget } from "./GroupSelectionItem";
import GroupSelectionRows from "./GroupSelectionRows";
import { createEmptyDocument } from "./model";

const project = createEmptyDocument();
const targets = (count: number): GroupSelectionTarget[] => Array.from({ length: count }, (_, i) => {
  const part = { id: `part-${i}`, type: "brick-2x4" as const, color: "#006400", x: 0, y: 0, z: 0, rotation: 0 };
  return {
    id: part.id, number: "3001", name: `Brick ${i}`, colorName: "Green", colorHex: part.color, searchText: "",
    imageEntry: { kind: "legacy", part, count: 1, number: "3001", colorName: "Green", colorHex: part.color, key: "k" },
  };
});
let root: Root, host: HTMLElement;
const onChange = vi.fn();
const render = (list: GroupSelectionTarget[], selected: string[] = []) => act(async () => root.render(
  <I18nProvider><GroupSelectionRows targets={list} document={project} selectedIds={new Set(selected)} onChange={onChange} /></I18nProvider>,
));
const rows = () => [...host.querySelectorAll<HTMLElement>(".rotation-selection-item")];
const numbers = () => rows().map(row => Number(row.dataset.targetId!.slice(5)));
const scrollTo = async (top: number) => {
  const list = host.querySelector<HTMLElement>(".rotation-selection-list")!;
  await act(async () => { list.scrollTop = top; list.dispatchEvent(new Event("scroll", { bubbles: true })); });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); onChange.mockClear();
});

it("draws short lists completely", async () => {
  await render(targets(60));
  expect(rows()).toHaveLength(60);
  expect(rows()[0].style.top).toBe("");
});

it("draws only the rows in view of a long list at their positions", async () => {
  await render(targets(3000));
  expect(host.querySelector<HTMLElement>(".rotation-selection-rows")!.style.height).toBe(`${3000 * 48}px`);
  expect(numbers()[0]).toBe(0);
  expect(rows().length).toBeLessThan(30);

  await render(targets(3000), ["part-1500"]);
  await scrollTo(1500 * 48);
  expect(rows().length).toBeLessThan(30);
  expect(numbers()).toEqual(numbers().map((_, i) => numbers()[0] + i));
  const row = host.querySelector<HTMLElement>('[data-target-id="part-1500"]')!;
  expect(row.style.top).toBe(`${1500 * 48}px`);
  expect(row.querySelector("input")!.checked).toBe(true);
  await act(async () => host.querySelector<HTMLElement>('[data-target-id="part-1501"] input')!.click());
  expect(onChange).toHaveBeenCalledWith(true, "part-1501");

  await scrollTo(3000 * 48);
  expect(numbers().at(-1)).toBe(2999);
  // A search shortens the list below the scroll position.
  await render(targets(100));
  expect(numbers().at(-1)).toBe(99);
});

it("brings parts selected in the 3D view into sight", async () => {
  const list = () => host.querySelector<HTMLElement>(".rotation-selection-list")!;
  const long = targets(3000);
  await render(long, ["part-1500"]);
  expect(numbers()).toContain(1500);
  const opened = list().scrollTop;
  await render(long, ["part-1500", "part-1501"]);
  expect(list().scrollTop).toBe(opened);
  await render(long, ["part-20"]);
  expect(numbers()).toContain(20);
  // Removing a part, or ticking one in the list itself, leaves the list where it is.
  await scrollTo(2000 * 48);
  await render(long, []);
  expect(list().scrollTop).toBe(2000 * 48);
  await act(async () => host.querySelector<HTMLElement>('[data-target-id="part-2004"] input')!.click());
  await render(long, ["part-2004"]);
  expect(list().scrollTop).toBe(2000 * 48);
  await render(long, ["part-2004", "part-7"]);
  expect(numbers()).toContain(7);
});

it("keeps the focused row while scrolling away", async () => {
  await render(targets(3000));
  const input = host.querySelector<HTMLElement>('[data-target-id="part-3"] input')!;
  await act(async () => input.focus());
  await scrollTo(2000 * 48);
  expect(document.activeElement).toBe(input);
  expect(numbers()[0]).toBe(3);
  await act(async () => input.blur());
  expect(numbers()).not.toContain(3);
});

it("follows taller rows of a larger text size", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(64);
  await render(targets(1000));
  expect(host.querySelector<HTMLElement>(".rotation-selection-rows")!.style.height).toBe(`${1000 * 64}px`);
  expect(rows()[1].style.top).toBe("64px");
});
