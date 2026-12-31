import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createHistory, undo } from "@/features/editor/history";
import { createEmptyDocument, type BuilderDocument } from "@/features/editor/model";
import type { ImportedModel, ModelGeometryFile } from "@/features/formats/types";
import { connectionFixture, partLine } from "@/features/connections/fixtures";
import {
  builderDatabase, createImportedProject, listProjects, loadCurrentProject, loadProject, loadProjectHistory, saveProject,
} from "./database";
import { clearRemovableStorage, removeStoredProject } from "./management";

const file = (path: string): ModelGeometryFile => ({
  path, sourceUrl: "https://library.ldraw.org/" + path, author: "Fixture", license: "CC-BY-4.0",
  content: `0 ${path}\n3 16 0 0 0 20 0 0 0 0 20\n`,
});
function project(): BuilderDocument & { imported: ImportedModel } {
  const model = connectionFixture([partLine("3005"), partLine("3004")].join("\n"));
  return { ...createEmptyDocument("Model"), imported: { ...model, originalBytes: Uint8Array.from([0, 254, 1]) } };
}
const edit = <T extends BuilderDocument>(document: T, change: Partial<ImportedModel>): T =>
  ({ ...document, imported: { ...document.imported!, edited: true, ...change } });
const dataIds = async (id: string) =>
  (await builderDatabase.projectData.where("projectId").equals(id).primaryKeys()).sort();
const imported = async (id: string) => (await loadProject(id))!.imported!;

beforeEach(async () => { await builderDatabase.delete(); await builderDatabase.open(); });
afterAll(() => builderDatabase.delete());

describe("separately stored import data", () => {
  it("restores the whole project and writes its import data only once", async () => {
    const first = project();
    await saveProject(first);
    const ids = await dataIds(first.id);
    expect(ids).toHaveLength(1);
    const record = (await builderDatabase.projects.get(first.id))!;
    expect(record.imported!.originalBytes).toBeUndefined();
    expect(record.imported!.resources).toEqual({});

    const add = vi.spyOn(builderDatabase.projectData, "add");
    const moved = edit(first, { instances: first.imported.instances.slice(1) });
    await saveProject(moved);
    expect(add).not.toHaveBeenCalled();
    add.mockRestore();
    expect(await dataIds(first.id)).toEqual(ids);

    const restored = (await loadCurrentProject())!;
    expect(restored).toEqual({ ...moved, updatedAt: restored.updatedAt });
    expect(Object.keys(restored.imported!.resources)).toEqual(Object.keys(first.imported.resources));
    expect(restored).not.toHaveProperty("importedData");
    expect((await listProjects()).map(entry => entry.imported!.sourceText)).toEqual([first.imported.sourceText]);
  });

  it("keeps skipping unchanged data after the project was opened again", async () => {
    const first = project();
    await saveProject(first);
    const ids = await dataIds(first.id);
    const opened = (await loadProject(first.id))!;
    await saveProject(edit(opened, { instances: [] }));
    expect(await dataIds(first.id)).toEqual(ids);
    expect((await imported(first.id)).instances).toEqual([]);
  });

  it("adds only new geometry, replaces changed files and removes unused records", async () => {
    const first = project();
    await saveProject(first);
    const [base] = await dataIds(first.id);
    const flex = "parts/flex-one.dat";
    const withFlex = edit(first, { resources: { [flex]: file(flex), ...first.imported.resources } });
    await saveProject(withFlex);
    const added = (await dataIds(first.id)).filter(id => id !== base);
    expect(added).toHaveLength(1);
    expect(Object.keys((await builderDatabase.projectData.get(added[0]))!.resources)).toEqual([flex]);
    expect(Object.keys((await imported(first.id)).resources)[0]).toBe(flex);

    const bent = { ...file(flex), content: "0 bent\n" };
    await saveProject(edit(withFlex, { resources: { ...withFlex.imported.resources, [flex]: bent } }));
    expect(await dataIds(first.id)).toHaveLength(2);
    expect(await dataIds(first.id)).not.toContain(added[0]);
    expect((await imported(first.id)).resources[flex]).toEqual(bent);

    await saveProject(first);
    expect(await dataIds(first.id)).toEqual([base]);
    expect((await imported(first.id)).resources).toEqual(first.imported.resources);
  });

  it("merges the records after many added parts", async () => {
    let document = project();
    await saveProject(document);
    for (let i = 0; i < 45; i++) {
      const path = `parts/new-${i}.dat`;
      document = edit(document, { resources: { ...document.imported.resources, [path]: file(path) } });
      await saveProject(document);
      expect((await dataIds(document.id)).length).toBeLessThanOrEqual(40);
    }
    expect((await imported(document.id)).resources).toEqual(document.imported.resources);
  });

  it("writes everything again when another tab removed the stored data", async () => {
    const first = project();
    await saveProject(first);
    await builderDatabase.projectData.clear();
    await expect(loadProject(first.id)).rejects.toThrow("unvollständig");
    await saveProject(first);
    expect((await imported(first.id)).resources).toEqual(first.imported.resources);
  });

  it("does not trust data of a save that failed", async () => {
    const first = project();
    const put = vi.spyOn(builderDatabase.metadata, "put").mockRejectedValueOnce(new Error("quota"));
    await expect(saveProject(first)).rejects.toThrow("quota");
    put.mockRestore();
    expect(await builderDatabase.projectData.count()).toBe(0);
    await saveProject(first);
    expect((await imported(first.id)).sourceText).toBe(first.imported.sourceText);
  });

  it("opens projects of older versions and separates their data with the next save", async () => {
    const old = project();
    await builderDatabase.projects.put(old);
    await builderDatabase.metadata.put({ key: "activeProjectId", value: old.id });
    const opened = (await loadCurrentProject())!;
    expect(opened).toEqual(old);
    await saveProject(opened);
    expect(await dataIds(old.id)).toHaveLength(1);
    expect((await imported(old.id)).originalBytes).toEqual(old.imported.originalBytes);
  });

  it("keeps the undo history without a second copy of the import data", async () => {
    const first = project();
    const state = commit(createHistory(first), edit(first, { instances: [] }));
    await saveProject(state.document, state);
    const record = (await builderDatabase.projectHistory.get(first.id))!;
    expect(record.past[0].document.imported!.sections).toBeUndefined();
    const opened = (await loadProject(first.id))!;
    expect(undo({ document: opened, ...await loadProjectHistory(opened) }).document.imported).toEqual(first.imported);
  });

  it("separates imported projects and deletes the data together with its project", async () => {
    const [first, second, third] = [project(), project(), project()];
    await createImportedProject(first, second);
    await createImportedProject((await loadProject(second.id))!, third);
    for (const { id } of [first, second, third]) expect(await dataIds(id)).toHaveLength(1);
    await removeStoredProject(first.id, third.id).catch(() => undefined);
    expect(await dataIds(first.id)).toEqual([]);
    expect((await imported(second.id)).sourceText).toBe(second.imported.sourceText);
    await clearRemovableStorage(third.id);
    expect(await dataIds(second.id)).toEqual([]);
    expect((await imported(third.id)).resources).toEqual(third.imported.resources);
  });
});
