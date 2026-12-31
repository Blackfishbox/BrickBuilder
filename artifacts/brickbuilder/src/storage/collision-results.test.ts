import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import { collisionBuild, loadCollisionResults, saveCollisionResults, type StoredCollisionResults } from "./collision-results";
import { builderDatabase, saveProject } from "./database";
import { clearRemovableStorage, removeStoredProject } from "./management";

vi.mock("../platform/pdf-resume-cache", () => ({
  clearPdfResumeCache: vi.fn(async () => undefined),
  withPdfResumeLease: vi.fn(async (_id: string, operation: () => Promise<unknown>) => operation()),
}));

const results = {
  ids: ["a", "b"], signatures: ["1", "2"], boxes: new Float64Array(12), pairs: [{ a: 0, b: 1, result: "overlap" as const }],
  movements: [[1, 0, 0]],
} as unknown as StoredCollisionResults;
async function project() {
  const document = createEmptyDocument(); await saveProject(document); return document.id;
}
afterEach(async () => { vi.restoreAllMocks(); await builderDatabase.delete(); await builderDatabase.open(); });

describe("stored collision results", () => {
  it("belong to one build of the checking code", async () => {
    const id = await project();
    await saveCollisionResults(id, "one.js", results);
    expect(await loadCollisionResults(id, "one.js")).toMatchObject({ ids: ["a", "b"], pairs: results.pairs });
    expect(await loadCollisionResults(id, "two.js")).toBeUndefined();
    expect(collisionBuild("https://x.test/assets/collision-warning.worker-Ab_9-x1Z.js")).toBe("collision-warning.worker-Ab_9-x1Z.js");
    expect(collisionBuild("https://x.test/src/collision-warning.worker.ts?worker")).toBeUndefined();
  });
  it("disappear with their project and never outlive it", async () => {
    const id = await project();
    await saveCollisionResults(id, "one.js", results);
    const open = await project();
    await removeStoredProject(id, open);
    expect(await builderDatabase.collisionResults.count()).toBe(0);
    await saveCollisionResults(id, "one.js", results);
    expect(await builderDatabase.collisionResults.count()).toBe(0);
  });
  it("are cleared with removed projects only", async () => {
    const other = await project(), open = await project();
    for (const id of [other, open]) await saveCollisionResults(id, "one.js", results);
    await clearRemovableStorage(open);
    expect(await builderDatabase.collisionResults.toCollection().primaryKeys()).toEqual([open]);
  });
  it("never let a storage failure reach the check", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(builderDatabase.collisionResults, "get").mockRejectedValue(new Error("blocked"));
    expect(await loadCollisionResults("x", "one.js")).toBeUndefined();
  });
});
