import { describe, expect, it } from "vitest";
import { createEmptyDocument, normalizeDocument, type Brick, type BuilderDocument } from "./model";
import {
  addPartsToGroup, createGroup, groupViews, keepsLockedParts, moveGroupTo, removePartsFromGroup,
  renameGroup, setGroupLocked, ungroup,
} from "./groups";
import { exportInternal, importInternal } from "../formats/internal/adapter";

const brick = (id: string): Brick => ({ id, type: "brick-2x2", color: "#000000", x: 0, y: 0, z: 0, rotation: 0 });
const base = (): BuilderDocument => ({ ...createEmptyDocument(), bricks: ["a", "b", "c"].map(brick) });
const view = (document: BuilderDocument, id: string) => groupViews(document).find(group => group.id === id)!;

describe("assembly groups", () => {
  const nested = () => createGroup(createGroup(base(), "Wheel", ["a"], "wheel"), "Axle", ["a", "b"], "axle");

  it("nests fully selected groups inside a new group", () => {
    const document = nested();
    expect(view(document, "wheel")).toMatchObject({ parentId: "axle", depth: 1, partIds: ["a"] });
    expect(view(document, "axle").partIds.sort()).toEqual(["a", "b"]);
  });

  it("renames and re-nests without allowing cycles", () => {
    const document = nested();
    expect(view(renameGroup(document, "axle", " Front "), "axle").name).toBe("Front");
    expect(renameGroup(document, "axle", "  ")).toBe(document);
    expect(moveGroupTo(document, "axle", "wheel")).toBe(document);
    expect(view(moveGroupTo(document, "wheel", null), "wheel").depth).toBe(0);
  });

  it("changes membership and dissolves groups without deleting parts", () => {
    let document = addPartsToGroup(nested(), "wheel", ["c"]);
    expect(view(document, "axle").partIds).toHaveLength(3);
    document = removePartsFromGroup(document, "wheel", ["c"]);
    expect(view(document, "wheel").partIds).toEqual(["a"]);
    expect(view(document, "axle").partIds).toContain("c");
    document = ungroup(document, "axle");
    expect(view(document, "wheel").parentId).toBeNull();
    expect(document.bricks).toHaveLength(3);
  });

  it("protects locked parts and structure, including subgroups", () => {
    const document = setGroupLocked(nested(), "axle", true);
    const without = { ...document, bricks: document.bricks.filter(item => item.id !== "a") };
    expect(keepsLockedParts(document, without)).toBe(false);
    expect(keepsLockedParts(document, { ...document, bricks: document.bricks.map(item => ({ ...item, x: 2 })) })).toBe(false);
    expect(keepsLockedParts(document, { ...document, bricks: document.bricks.filter(item => item.id !== "c") })).toBe(true);
    expect(renameGroup(document, "wheel", "Other")).toBe(document);
    expect(ungroup(document, "wheel")).toBe(document);
    expect(addPartsToGroup(document, "axle", ["c"])).toBe(document);
    expect(view(createGroup(document, "Steal", ["a"], "steal"), "steal").partIds).toEqual([]);
  });

  it("survives reloading and JSON backups", () => {
    const document = setGroupLocked(nested(), "axle", true);
    expect(normalizeDocument(document).groups).toEqual(document.groups);
    expect(importInternal(exportInternal(document)).groups).toEqual(document.groups);
  });
});
