// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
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

it("isolates preview documents by part IDs", () => {
  const isolated = submodelPreviewDocument(document, groups[1]);
  expect(isolated?.imported?.instances.map(part => part.id)).toEqual(["p2"]);
  expect(submodelPreviewDocument(document, { ...groups[0], partIds: [] })).toBeNull();
});

it("hides checked groups together, toggles individually, and distinguishes placements", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = window.document.createElement("div"), root = createRoot(container);
  const onSetHidden = vi.fn(), onShowAll = vi.fn(), onSelectParts = vi.fn();
  try {
    await act(async () => root.render(<SubmodelControls groups={groups} document={document} hiddenGroupIds={new Set(["b"])}
      selectionEnabled selectedPartIds={new Set(["p1", "p2"])} onSelectParts={onSelectParts}
      open onOpenChange={vi.fn()} onSetHidden={onSetHidden} onShowAll={onShowAll} />));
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
