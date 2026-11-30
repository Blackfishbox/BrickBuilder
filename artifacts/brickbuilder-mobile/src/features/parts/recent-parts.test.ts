// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { readRecentParts, rememberRecentPart } from "./recent-parts";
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
