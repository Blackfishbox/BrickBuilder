// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { builderDatabase, saveProject } from "@/storage/database";
import { createEmptyDocument } from "./model";
import { useBuilder } from "./useBuilder";

vi.mock("../catalog/client", () => ({
  useCatalog: () => ({ status: "ready" }),
  ensureCatalog: async () => {},
}));

let root: ReturnType<typeof createRoot> | undefined;
let editor: ReturnType<typeof useBuilder>;
function Probe() { editor = useBuilder(); return null; }

async function close() {
  if (root) await act(async () => root!.unmount());
  root = undefined;
}
async function open() {
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Probe />));
  // State updates are applied when each act() scope ends, so poll in short scopes.
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(editor.isReady).toBe(true);
  }, { timeout: 5000 });
}
async function waitForSaved(id: string, check: (name: string) => void) {
  await act(async () => { await vi.waitFor(async () => {
    check((await builderDatabase.projects.get(id))!.name);
    expect(await builderDatabase.projectHistory.get(id)).toBeDefined();
  }, { timeout: 3000 }); });
}

afterEach(async () => {
  await close();
  await builderDatabase.delete();
  vi.unstubAllGlobals();
});

it("keeps undo and redo across an app restart and a project switch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  const other = createEmptyDocument("other");
  await saveProject(other);
  const project = createEmptyDocument("before");
  await saveProject(project);

  await open();
  await act(async () => editor.updateDocument(current => ({ ...current, name: "after" })));
  await waitForSaved(project.id, name => expect(name).toBe("after"));
  await close();

  await open();
  expect(editor.canUndo).toBe(true);
  await act(async () => { await editor.openProject(other.id); });
  expect(editor.canUndo).toBe(false);
  await act(async () => { await editor.openProject(project.id); });
  await act(async () => editor.undo());
  expect(editor.document.name).toBe("before");
  await waitForSaved(project.id, name => expect(name).toBe("before"));
  await close();

  await open();
  await act(async () => editor.redo());
  expect(editor.document.name).toBe("after");
});

it("keeps turning the view of one instruction step as a single change to undo", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", class { addEventListener() {} postMessage() {} terminate() {} });
  await builderDatabase.open();
  await saveProject(createEmptyDocument("steps"));
  await open();
  const plan = (theta: number, title = "Step") => ({
    version: 1 as const, source: "manual" as const, edited: true, warnings: [],
    steps: ["a", "b"].map(id => ({ id, title, notes: "", partIds: [], rotation: [0, id === "a" ? theta : 0, 0] as [number, number, number] })),
  });
  const turn = () => editor.document.instructions!.steps[0].rotation![1];
  await act(async () => editor.setInstructionPlan(plan(0)));
  await act(async () => editor.setInstructionPlan(plan(10), "a"));
  await act(async () => editor.setInstructionPlan(plan(20), "a"));
  await act(async () => editor.setInstructionPlan(plan(20, "Renamed")));
  await act(async () => editor.setInstructionPlan(plan(30), "a"));
  await act(async () => editor.undo());
  expect([turn(), editor.document.instructions!.steps[0].title]).toEqual([20, "Renamed"]);
  await act(async () => editor.undo());
  expect(turn()).toBe(20);
  await act(async () => editor.undo());
  expect(turn()).toBe(0);
  expect(editor.canUndoInstructions).toBe(true);
  // A change after undoing starts anew.
  await act(async () => editor.setInstructionPlan(plan(40), "a"));
  await act(async () => editor.undo());
  expect(turn()).toBe(0);
  await act(async () => editor.undo());
  await act(async () => editor.updateDocument(current => ({ ...current, name: "model change" })));
  expect(editor.canRedoInstructions).toBe(false);
});
