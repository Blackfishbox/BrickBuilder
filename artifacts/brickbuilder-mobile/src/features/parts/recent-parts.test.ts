// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { clearRecentSearches, pinRecentSearch, readPinnedSearchEntries, readPinnedSearches, readRecentParts, readRecentSearchEntries, readRecentSearches, rememberRecentPart, rememberRecentSearch, removePinnedSearch, removeRecentSearch, unpinRecentSearch } from "./recent-parts";
import type { LibraryPart } from "./types";

const part = (id: number): LibraryPart => ({
  id: `part-${id}`, ldrawId: String(id), packageId: "local", file: `parts/${id}.dat`,
  name: `Part ${id}`, category: "Steine", keywords: [],
});

beforeEach(() => localStorage.clear());

it("keeps ten unique most recent parts and moves reused parts to the front", () => {
  for (let id = 1; id <= 12; id++) rememberRecentPart(part(id));
  expect(readRecentParts().map(p => p.ldrawId)).toEqual(["12", "11", "10", "9", "8", "7", "6", "5", "4", "3"]);
  rememberRecentPart({ ...part(7), id: "catalog:7" });
  expect(readRecentParts()).toHaveLength(10);
  expect(readRecentParts()[0].id).toBe("catalog:7");
  expect(readRecentParts().filter(p => p.ldrawId === "7")).toHaveLength(1);
});

it("ignores malformed saved history", () => {
  localStorage.setItem("brickbuilder-recent-parts", "{invalid");
  expect(readRecentParts()).toEqual([]);
  localStorage.setItem("brickbuilder-recent-parts", JSON.stringify([null, {}, part(1), part(1)]));
  expect(readRecentParts()).toEqual([part(1)]);
});

it("persists short recent search history, ignores blanks, and deduplicates normalized queries", () => {
  expect(rememberRecentSearch("   ")).toEqual([]);
  rememberRecentSearch("  Brick   2 x 4 ");
  rememberRecentSearch("brick 2 x 4");
  for (let index = 1; index <= 10; index++) rememberRecentSearch(`part ${index}`);
  expect(readRecentSearches()).toHaveLength(8);
  expect(readRecentSearches()[0]).toBe("part 10");
  expect(readRecentSearches()).not.toContain("Brick 2 x 4");

  rememberRecentSearch(" BRICK 2 X 4 ");
  expect(readRecentSearches()[0]).toBe("BRICK 2 X 4");
  expect(readRecentSearches().filter(query => query.toLowerCase() === "brick 2 x 4")).toHaveLength(1);
  expect(removeRecentSearch("brick 2 x 4")).not.toContain("BRICK 2 X 4");
  clearRecentSearches();
  expect(readRecentSearches()).toEqual([]);
});

it("cleans malformed and duplicate stored search history", () => {
  localStorage.setItem("brickbuilder-recent-searches", JSON.stringify(["", "  ", "Brick", " brick ", null, 1]));
  expect(readRecentSearches()).toEqual(["Brick"]);
});

it("reads legacy text searches and preserves category metadata through pinning", () => {
  localStorage.setItem("brickbuilder-recent-searches", JSON.stringify(["Brick 2 x 4"]));
  expect(readRecentSearchEntries()).toEqual([{ query: "Brick 2 x 4", category: "" }]);
  expect(rememberRecentSearch("Brick 2 x 4", "Fliesen")).toEqual(["Brick 2 x 4"]);
  expect(pinRecentSearch("Brick 2 x 4")).toEqual(["Brick 2 x 4"]);
  expect(readPinnedSearchEntries()).toEqual([{ query: "Brick 2 x 4", category: "Fliesen" }]);
  unpinRecentSearch("Brick 2 x 4");
  expect(readRecentSearchEntries()).toEqual([{ query: "Brick 2 x 4", category: "Fliesen" }]);
});

it("keeps pinned searches outside the short recent-history limit", () => {
  rememberRecentSearch("Brick 2 x 4");
  expect(pinRecentSearch("  brick   2 X 4 ")).toEqual(["brick 2 X 4"]);
  expect(readRecentSearches()).toEqual([]);

  for (let index = 1; index <= 12; index++) rememberRecentSearch(`part ${index}`);
  expect(readRecentSearches()).toHaveLength(8);
  expect(readRecentSearches()[0]).toBe("part 12");
  expect(readPinnedSearches()).toEqual(["brick 2 X 4"]);

  expect(unpinRecentSearch("BRICK 2 x 4")).toEqual([]);
  expect(readRecentSearches()[0]).toBe("BRICK 2 x 4");
  expect(readRecentSearches()).toHaveLength(8);
});

it("clears recent history without clearing pins and removes pins explicitly", () => {
  pinRecentSearch("Brick 2 x 4");
  rememberRecentSearch("3001");

  clearRecentSearches();
  expect(readRecentSearches()).toEqual([]);
  expect(readPinnedSearches()).toEqual(["Brick 2 x 4"]);

  expect(removePinnedSearch(" brick 2 x 4 ")).toEqual([]);
  expect(readPinnedSearches()).toEqual([]);
});

it("cleans malformed and duplicate pinned searches", () => {
  localStorage.setItem("brickbuilder-pinned-searches", JSON.stringify(["", "Brick", " brick ", null, 1]));
  expect(readPinnedSearches()).toEqual(["Brick"]);
});

it("treats blocked storage reads and writes as unavailable preferences", () => {
  const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage access denied");
  });
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage access denied");
  });

  try {
    expect(readRecentSearches()).toEqual([]);
    expect(readPinnedSearches()).toEqual([]);
    expect(readRecentParts()).toEqual([]);
    expect(rememberRecentSearch("3001")).toEqual(["3001"]);
    expect(pinRecentSearch("3001")).toEqual(["3001"]);
    expect(rememberRecentPart(part(3001))).toEqual([part(3001)]);
    expect(() => clearRecentSearches()).not.toThrow();
    expect(getItem).toHaveBeenCalled();
    expect(setItem).toHaveBeenCalled();
  } finally {
    getItem.mockRestore();
    setItem.mockRestore();
  }
});
