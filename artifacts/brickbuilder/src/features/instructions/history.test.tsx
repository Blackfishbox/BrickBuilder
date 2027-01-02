// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "../editor/model";
import { commit, createHistory, redo, sameModel, undo } from "../editor/history";
import { stepAfterHistoryChange } from "./history-step";
import InstructionsPanel from "./InstructionsPanel";
import { updateInstructions } from "./model";
import type { InstructionStep } from "./types";

vi.mock("../engine/BuilderCanvas", () => ({ default: () => null }));

let root: Root | undefined, host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.unstubAllGlobals();
});

const step = (id: string, ...partIds: string[]): InstructionStep => ({ id, title: id, notes: "", partIds });

it("shows the step an undo brings back or changes", () => {
  const all = [step("a", "1"), step("b", "2"), step("c", "3")];
  // A deleted step comes back.
  expect(stepAfterHistoryChange([step("a", "1", "2"), step("c", "3")], all, 0)).toBe(1);
  // The open step changed itself, or moved.
  expect(stepAfterHistoryChange([step("a"), step("b", "2", "1"), step("c", "3")], all, 1)).toBe(1);
  expect(stepAfterHistoryChange([all[1], all[0], all[2]], all, 0)).toBe(1);
  // Only steps out of sight changed.
  expect(stepAfterHistoryChange([step("a", "2"), step("b", "1"), step("c", "3")], all, 2)).toBe(0);
  // The open step is gone, or nothing changed.
  expect(stepAfterHistoryChange([...all, step("d")], all, 3)).toBe(2);
  expect(stepAfterHistoryChange(all, all, 1)).toBe(1);
});

it("undoes and redoes changes to the steps without touching the model", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("History");
  source.bricks = ["one", "two", "three"].map((id, index) => ({
    id, type: "brick-1x2" as const, color: "#ff0000", x: index * 4, y: 0, z: 0, rotation: 0 }));
  const steps = [step("a", "one"), step("b", "two"), step("c", "three")];
  // The last change before opening the instructions was one to the model.
  const opened = commit(createHistory({ ...source, bricks: source.bricks.slice(1) }),
    { ...source, instructions: { version: 1, source: "manual", edited: true, warnings: [], steps } });
  function Harness() {
    const [history, setHistory] = useState(opened);
    const { document, past, future } = history;
    return <InstructionsPanel document={document} onClose={() => {}} onExportPDF={async () => {}}
      onChange={plan => setHistory(state => commit(state, updateInstructions(state.document, plan)))}
      onUndo={sameModel(past.at(-1), document) ? () => setHistory(undo) : undefined}
      onRedo={sameModel(future[0], document) ? () => setHistory(redo) : undefined} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  const button = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="button-instructions-${id}"]`)!;
  const shown = () => [host.querySelector<HTMLInputElement>('[data-testid="input-instructions-step-number"]')!.value,
    host.querySelector('[data-testid="text-instructions-summary"]')!.textContent];
  const key = (init: KeyboardEventInit, target: EventTarget = document.body) =>
    act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });

  expect(button("undo").disabled).toBe(true);
  act(() => button("next").click());
  act(() => button("add-step").click());
  expect(shown()[0]).toBe("3");
  expect(shown()[1]).toContain("4");
  act(() => button("undo").click());
  expect(shown()[1]).toContain("3");
  // The change to the model stays out of reach here.
  expect(button("undo").disabled).toBe(true);
  act(() => button("redo").click());
  expect(shown()).toEqual(["3", expect.stringContaining("4")]);
  expect(button("redo").disabled).toBe(true);

  key({ key: "z", ctrlKey: true }, host.querySelector('[data-testid="input-instructions-step-number"]')!);
  expect(shown()[1]).toContain("4");
  key({ key: "z", ctrlKey: true });
  expect(shown()[1]).toContain("3");
  key({ key: "Z", ctrlKey: true, shiftKey: true });
  expect(shown()[1]).toContain("4");
});
