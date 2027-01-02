// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { builderDatabase } from "@/storage/database";
import type { RetrievalSnapshot } from "../formats/types";
import { addFavoritePart } from "./favorite-parts";
import { rememberRecentPart } from "./recent-parts";
import { restoreSavedPartGeometry } from "./saved-part-geometry";
import type { LibraryPart } from "./types";

const { acquire } = vi.hoisted(() => ({ acquire: vi.fn() }));
vi.mock("./thumbnails/acquire", () => ({ acquireBundledGeometry: acquire }));
vi.mock("../formats/bundled-geometry", () => ({
  bundledGeometryPaths: () => Promise.resolve(new Set(["3001", "973", "3815", "4265c", "3941"].map(id => `parts/${id}.dat`))),
}));
vi.mock("./library", () => ({ ensureBundledPackages: () => Promise.resolve() }));

const part = (ldrawId: string): LibraryPart => ({
  id: `catalog:${ldrawId}`, packageId: "catalog", ldrawId, file: `parts/${ldrawId}.dat`, name: ldrawId, category: "Steine", keywords: [],
});
const snapshot = (id: string, ...parts: string[]) => ({
  version: 1, id, createdAt: id, roots: [], graph: {}, legalDocuments: [], files: parts.map(name => ({ path: `parts/${name}.dat` })),
}) as unknown as RetrievalSnapshot;
const run = () => restoreSavedPartGeometry(new AbortController().signal);

beforeEach(async () => { localStorage.clear(); acquire.mockReset().mockResolvedValue(undefined); await builderDatabase.open(); });
afterEach(async () => { await builderDatabase.delete(); });

it("does nothing without saved parts", async () => {
  await run();
  expect(acquire).not.toHaveBeenCalled();
});

it("restores only bundled parts without local geometry, all at once and not again", async () => {
  for (const id of ["3001", "973", "3815", "only-online"]) rememberRecentPart(part(id));
  addFavoritePart(part("4265c"));
  await builderDatabase.libraryParts.add({ ...part("3001"), id: "bricks:3001", packageId: "bricks" });
  await builderDatabase.geometrySnapshots.add(snapshot("a", "973"));
  await run();
  expect(acquire.mock.calls.map(([ids]) => ids)).toEqual([["3815", "4265c"]]);
  await run();
  expect(acquire).toHaveBeenCalledTimes(1);
  // Clearing the offline data makes the previews unavailable once more.
  await builderDatabase.geometrySnapshots.clear();
  await run();
  expect(acquire.mock.calls[1][0]).toEqual(["3815", "973", "4265c"]);
});

it("does not repeat a failed attempt before something changes", async () => {
  rememberRecentPart(part("3941"));
  acquire.mockRejectedValue(new Error("Broken package"));
  await run();
  await run();
  expect(acquire).toHaveBeenCalledTimes(1);
  await builderDatabase.geometrySnapshots.add(snapshot("b", "3001"));
  await run();
  expect(acquire).toHaveBeenCalledTimes(2);
});
