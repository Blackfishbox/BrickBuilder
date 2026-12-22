// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { addFavoritePart, readFavoriteParts, removeFavoritePart } from "./favorite-parts";
import { readRecentParts, rememberRecentPart } from "./recent-parts";
import type { LibraryPart } from "./types";

const part = (id: string, name = `Part ${id}`): LibraryPart => ({
  id: `part-${id}`, ldrawId: id, packageId: "local", file: `parts/${id}.dat`,
  name, category: "Bricks", keywords: [], brickLinkId: `bl-${id}`,
});

beforeEach(() => localStorage.clear());

it("persists favorites separately from recents and updates duplicate parts once", () => {
  const original = part("3001");
  addFavoritePart(original);
  addFavoritePart({ ...original, id: "updated-3001", name: "Updated brick" });
  rememberRecentPart(part("3002"));

  expect(readFavoriteParts()).toEqual([{ ...original, id: "updated-3001", name: "Updated brick" }]);
  expect(readRecentParts()).toEqual([part("3002")]);
  expect(JSON.parse(localStorage.getItem("brickbuilder-favorite-parts")!)).toHaveLength(1);

  removeFavoritePart("3001");
  expect(readFavoriteParts()).toEqual([]);
  expect(readRecentParts()).toEqual([part("3002")]);
});

it("ignores corrupt and invalid saved entries, removes duplicates, and bounds the list", () => {
  localStorage.setItem("brickbuilder-favorite-parts", "{broken");
  expect(readFavoriteParts()).toEqual([]);
  localStorage.setItem("brickbuilder-favorite-parts", JSON.stringify([
    null,
    {},
    { ...part("bad"), keywords: "not an array" },
    { ...part("too-long"), name: "x".repeat(513) },
    part("3001"),
    { ...part("3001"), name: "Duplicate" },
    ...Array.from({ length: 110 }, (_, index) => part(String(index + 1))),
  ]));

  const favorites = readFavoriteParts();
  expect(favorites).toHaveLength(100);
  expect(favorites[0]).toEqual(part("3001"));
  expect(favorites.filter(favorite => favorite.ldrawId === "3001")).toHaveLength(1);
});

it("does not throw when local preference storage is blocked", () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage disabled", "QuotaExceededError");
  });
  expect(() => addFavoritePart(part("3001"))).not.toThrow();
  expect(readFavoriteParts()).toEqual([]);
  setItem.mockRestore();
});
