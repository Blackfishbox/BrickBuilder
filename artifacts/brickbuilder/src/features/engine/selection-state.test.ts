import { describe, expect, it } from "vitest";
import {
  applySelectionOperation,
  invertedSelectionIds,
  matchingPartIds,
} from "./selection-state";

describe("selection operations", () => {
  it("replaces, adds, and removes IDs without introducing duplicates", () => {
    expect(applySelectionOperation(["a", "b"], ["c", "c"], "replace")).toEqual(["c"]);
    expect(applySelectionOperation(["a", "b"], ["b", "c"], "add")).toEqual(["a", "b", "c"]);
    expect(applySelectionOperation(["a", "b", "b"], ["b"], "subtract")).toEqual(["a"]);
  });

  it("returns an empty selection when subtracting its only ID", () => {
    expect(applySelectionOperation(["only-part"], ["only-part"], "subtract")).toEqual([]);
  });

  it("keeps every selected ID when subtracting an empty region", () => {
    const selectedIds = ["first-part", "second-part", "third-part"];

    expect(applySelectionOperation(selectedIds, [], "subtract")).toEqual(selectedIds);
  });

  it("inverts only the provided visible IDs", () => {
    expect(invertedSelectionIds(["a", "b", "c", "c"], new Set(["b"]))).toEqual(["a", "c"]);
  });

  it("matches a part number, optionally requiring the same color", () => {
    const targets = [
      { id: "red", number: "3001", colorHex: "#FF0000" },
      { id: "red-copy", number: "3001", colorHex: "#ff0000" },
      { id: "blue", number: "3001", colorHex: "#0000ff" },
      { id: "other", number: "3002", colorHex: "#ff0000" },
    ];
    expect(matchingPartIds(targets, targets[0], false)).toEqual(["red", "red-copy", "blue"]);
    expect(matchingPartIds(targets, targets[0], true)).toEqual(["red", "red-copy"]);
  });
});
