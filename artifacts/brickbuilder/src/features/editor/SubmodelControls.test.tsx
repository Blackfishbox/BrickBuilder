// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("@/features/instructions/callouts", () => ({
  instructionCalloutImage: vi.fn((_doc: unknown, _callout: unknown, signal: AbortSignal) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))),
}));
import SubmodelControls, { submodelPreviewDocument } from "./SubmodelControls";
import type { BuilderDocument } from "./model";
import type { SubmodelOccurrence } from "./submodels";

const groups: SubmodelOccurrence[] = [
  { id: "a", name: "Wheel", section: "wheel.ldr", occurrence: [0], partIds: ["p1"], depth: 0 },
  { id: "b", name: "Wheel", section: "wheel.ldr", occurrence: [1], partIds: ["p2"], depth: 0 },
];
const document = { id: "d", bricks: [], imported: { instances: [{ id: "p1" }, { id: "p2" }] } } as unknown as BuilderDocument;

it("constrains long-name layout and disables horizontal panel scrolling", () => {
  const css = readFileSync("src/features/editor/submodel-controls.css", "utf8");
  expect(css).toMatch(/\.submodel-panel\s*\{[^}]*overflow-x:\s*hidden/s);
  expect(css).toMatch(/\.submodel-panel\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/s);
  expect(css).toMatch(/\.submodel-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  expect(css).toMatch(/\.submodel-text strong\s*\{[^}]*text-overflow:\s*ellipsis/s);
  expect(css).toMatch(/\.submodel-preview\s*\{[^}]*background:\s*var\(--floating-action-bg\)/s);
  expect(css).toMatch(/\.submodel-body\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/s);
  expect(css).toMatch(/\.submodel-fixed-header\s*\{[^}]*flex:\s*0 0 auto/s);
  expect(css).toMatch(/\.submodel-list-scroll\s*\{[^}]*min-height:\s*0;[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto/s);
  expect(css).toMatch(/\.submodel-heading\.draggable-panel-heading\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+44px\s+44px/s);
  expect(css).toMatch(/@media \(orientation: landscape\)[\s\S]*max-height:\s*min\(520px,\s*calc\(100dvh - 80px/);
});

it("portals the header outside clipped canvases even in wide landscape viewports", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previousWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  const container = window.document.createElement("div"), root = createRoot(container);
  container.style.overflow = "hidden";
  try {
    await act(async () => root.render(<SubmodelControls groups={groups} document={document}
      hiddenGroupIds={new Set()} open onOpenChange={vi.fn()} onSetHidden={vi.fn()} onShowAll={vi.fn()} portalToBody />));
    const panel = window.document.body.querySelector(".submodel-panel")!;
    expect(panel.parentElement).toBe(window.document.body);
    expect(panel.classList.contains("draggable-panel-portal")).toBe(true);
    expect(panel.querySelector('[data-testid="button-close-submodels"]')).not.toBeNull();
    expect(panel.querySelector('[data-testid="button-move-submodel-panel"]')).not.toBeNull();
    expect(container.querySelector(".submodel-panel")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
    vi.unstubAllGlobals();
  }
});

it("isolates preview documents by part IDs", () => {
  const isolated = submodelPreviewDocument(document, groups[1]);
  expect(isolated?.imported?.instances.map(part => part.id)).toEqual(["p2"]);
  expect(submodelPreviewDocument(document, { ...groups[0], partIds: [] })).toBeNull();
});

it("hides checked groups together, toggles individually, and distinguishes placements", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = window.document.createElement("div"), root = createRoot(container);
  const onSetHidden = vi.fn(), onShowAll = vi.fn(), onSelectParts = vi.fn(), onIsolate = vi.fn();
  try {
    await act(async () => root.render(<SubmodelControls groups={groups} document={document} hiddenGroupIds={new Set(["b"])}
      selectionEnabled selectedPartIds={new Set(["p1", "p2"])} onSelectParts={onSelectParts}
      open onOpenChange={vi.fn()} onSetHidden={onSetHidden} onShowAll={onShowAll} onIsolate={onIsolate} />));
    expect(container.querySelector('[data-testid="row-submodel-a"]')?.textContent).toContain("1");
    expect(container.querySelector('[data-testid="row-submodel-b"]')?.hasAttribute("data-hidden")).toBe(true);
    expect(container.querySelector('[data-testid="button-submodel-visibility-b"]')?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="checkbox-submodel-a"]')!.click();
    });
    expect(onSelectParts).toHaveBeenLastCalledWith(["p1"], false);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels-hide-selected"]')!.click());
    expect(onSetHidden).toHaveBeenLastCalledWith(["a", "b"], true);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodel-visibility-b"]')!.click());
    expect(onSetHidden).toHaveBeenLastCalledWith(["b"], false);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels-show-all"]')!.click());
    expect(onShowAll).toHaveBeenCalled();
    // Further actions belong to the row that was tapped; only one row shows them.
    const actions = () => container.querySelectorAll(".submodel-row-actions");
    expect(actions()).toHaveLength(0);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodel-actions-a"]')!.click());
    await act(async () => container.querySelector<HTMLElement>('[data-testid="img-submodel-preview-b"]')!.click());
    expect(actions()).toHaveLength(1);
    expect(container.querySelector('[data-testid="button-submodel-actions-b"]')?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodel-isolate-b"]')!.click());
    expect(onIsolate).toHaveBeenLastCalledWith("b");
    const heading = container.querySelector(".submodel-heading")!;
    const body = container.querySelector<HTMLElement>(".submodel-list-scroll")!;
    const fixedHeader = container.querySelector<HTMLElement>('[data-testid="submodel-fixed-header"]')!;
    const close = container.querySelector<HTMLButtonElement>('[data-testid="button-close-submodels"]')!;
    expect(close.classList.contains("panel-close-button")).toBe(true);
    const drag = container.querySelector('[data-testid="button-move-submodel-panel"]')!;
    const showAll = container.querySelector('[data-testid="button-submodels-show-all"]')!;
    expect(heading.contains(close)).toBe(true);
    expect(heading.contains(drag)).toBe(true);
    expect(fixedHeader.contains(showAll)).toBe(true);
    expect(body.contains(showAll)).toBe(false);
    expect(body.contains(close)).toBe(false);
    expect(body.contains(drag)).toBe(false);
    await act(async () => { body.scrollTop = 1000; body.dispatchEvent(new Event("scroll")); });
    expect(heading.contains(close)).toBe(true);
    expect(heading.contains(drag)).toBe(true);
    expect(fixedHeader.contains(showAll)).toBe(true);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("keeps complete long names as tooltips and requests transparent preview backgrounds", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = window.document.createElement("div"), root = createRoot(container);
  const name = "VeryLongSubmodelNameWithoutSpaces".repeat(20);
  try {
    await act(async () => root.render(<SubmodelControls groups={[{ ...groups[0], name }]} document={document}
      hiddenGroupIds={new Set()} hiddenPartIds={new Set(["p2"])}
      open onOpenChange={vi.fn()} onSetHidden={vi.fn()} onShowAll={vi.fn()} />));
    expect(container.querySelector(".submodel-text strong")?.getAttribute("title")).toBe(name);
    // Show all must also restore hidden root-level parts not represented by a row.
    expect(container.querySelector<HTMLButtonElement>('[data-testid="button-submodels-show-all"]')!.disabled).toBe(false);
    const { instructionCalloutImage } = await import("@/features/instructions/callouts");
    expect(instructionCalloutImage).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.any(AbortSignal),
      { transparentBackground: true });
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("shows selection checkboxes only in Select mode and reflects partial part selections", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = window.document.createElement("div"), root = createRoot(container);
  const onSelectParts = vi.fn();
  const nested = [{ ...groups[0], partIds: ["p1", "p2"] }];
  const render = (selectionEnabled: boolean) => act(async () => root.render(
    <SubmodelControls groups={nested} document={document} hiddenGroupIds={new Set()}
      open onOpenChange={vi.fn()} onSetHidden={vi.fn()} onShowAll={vi.fn()}
      selectionEnabled={selectionEnabled} selectedPartIds={new Set(["p1"])} onSelectParts={onSelectParts} />));
  try {
    await render(false);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.querySelector('[data-testid="button-submodels-hide-selected"]')).toBeNull();
    expect(container.querySelector(".submodel-eye")).not.toBeNull();
    await render(true);
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.indeterminate).toBe(true);
    expect(checkbox.checked).toBe(false);
    await act(async () => checkbox.click());
    expect(onSelectParts).toHaveBeenLastCalledWith(["p1", "p2"], true);
    await render(false);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("creates a selected submodel with an automatic name and no name field", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = window.document.createElement("div"), root = createRoot(container);
  const create = vi.fn();
  const management = {
    create, rename: vi.fn(), move: vi.fn(), addParts: vi.fn(), removeParts: vi.fn(),
    ungroup: vi.fn(), setLocked: vi.fn(),
  };
  try {
    await act(async () => root.render(<SubmodelControls groups={groups} document={document}
      hiddenGroupIds={new Set()} open onOpenChange={vi.fn()} onSetHidden={vi.fn()} onShowAll={vi.fn()}
      management={management} selectionEnabled selectedPartIds={new Set(["p1"])} />));
    expect(container.querySelector('[data-testid="input-group-new"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('[data-testid^="input-group-name-"]')).toBeNull();
    const button = container.querySelector<HTMLButtonElement>('[data-testid="button-group-create"]')!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(create).toHaveBeenCalledWith(expect.stringMatching(/^(Submodel|Untermodell) 1$/), ["p1"]);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});
