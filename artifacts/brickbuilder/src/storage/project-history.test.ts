import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { commit, createHistory, redo, undo, type HistoryState } from "@/features/editor/history";
import { createEmptyDocument, type BuilderDocument } from "@/features/editor/model";
import { connectionFixture, partLine } from "@/features/connections/fixtures";
import { builderDatabase, loadProject, loadProjectHistory, saveProject } from "./database";
import { clearRemovableStorage, removeStoredProject } from "./management";

const rename = (document: BuilderDocument, name: string) => ({ ...document, name });

async function reopen(id: string): Promise<HistoryState> {
  const document = (await loadProject(id))!;
  return { document, ...await loadProjectHistory(document) };
}

beforeEach(async () => {
  await builderDatabase.delete();
  await builderDatabase.open();
});
afterAll(() => builderDatabase.delete());

describe("persisted undo history", () => {
  it("restores undo and redo after the project is reopened", async () => {
    const first = createEmptyDocument("first");
    let state = commit(createHistory(first), rename(first, "second"));
    state = commit(state, rename(state.document, "third"));
    state = undo(state);
    await saveProject(state.document, state);
    builderDatabase.close();
    await builderDatabase.open();

    const restored = await reopen(first.id);
    expect(undo(restored).document.name).toBe("first");
    expect(redo(restored).document.name).toBe("third");
  });

  it("does not store unchanged imported data again for each step", async () => {
    const model = connectionFixture(partLine("3005"));
    const first: BuilderDocument = { ...createEmptyDocument(), imported: model };
    const second = { ...first, imported: { ...model, instances: [] } };
    const state = commit(createHistory(first), second);
    await saveProject(state.document, state);

    const record = (await builderDatabase.projectHistory.get(first.id))!;
    expect(record.past[0].document.imported!.originalBytes).toBeUndefined();
    expect(record.past[0].document.imported!.resources).toEqual({});

    const restored = await reopen(first.id);
    const previous = undo(restored).document.imported!;
    expect(previous).toEqual(model);
    expect(previous.originalBytes).toBe(restored.document.imported!.originalBytes);
    expect(previous.resources).toBe(restored.document.imported!.resources);
  });

  it("ignores a history that belongs to another saved state", async () => {
    const first = createEmptyDocument("first");
    const state = commit(createHistory(first), rename(first, "second"));
    await saveProject(state.document, state);
    await new Promise(resolve => setTimeout(resolve, 5));
    await saveProject(rename(first, "changed elsewhere"));
    expect((await reopen(first.id)).past).toEqual([]);
  });

  it("removes the history together with its project", async () => {
    const documents = [createEmptyDocument(), createEmptyDocument(), createEmptyDocument()];
    for (const document of documents) {
      await saveProject(document, commit(createHistory(document), rename(document, "changed")));
    }
    const [removed, cleared, active] = documents;
    await removeStoredProject(removed.id, active.id).catch(() => undefined);
    expect(await builderDatabase.projectHistory.get(removed.id)).toBeUndefined();
    await clearRemovableStorage(active.id);
    expect(await builderDatabase.projectHistory.get(cleared.id)).toBeUndefined();
    expect(await builderDatabase.projectHistory.get(active.id)).toBeDefined();
  });
});
