import { Box3 } from "three";
import { describe, expect, it } from "vitest";
import { brickBounds } from "./brick-transform";
import { createEmptyDocument } from "./model";
import { duplicateSelectionDocument, findFreeFloorOffset } from "./duplicate-selection";
import type { ImportedModel } from "../formats/types";
import { allocatedCounts, inventorySpreadCandidates } from "../inventory/accounting";

describe("duplicate selected placements", () => {
  it("finds nearby unoccupied floor space for a newly created part", () => {
    const brick = { id: "first", type: "brick-2x2" as const, color: "#b40000", x: 0, y: 0, z: 0, rotation: 0 };
    const candidate = brickBounds(brick);
    const document = { ...createEmptyDocument(), bricks: [brick] };
    const offset = findFreeFloorOffset(document, candidate);
    const placed = candidate.clone().translate({ x: offset.x, y: 0, z: offset.z });
    expect(placed.intersectsBox(brickBounds(brick))).toBe(false);
    expect(Math.hypot(offset.x, offset.z)).toBeGreaterThan(0);
  });

  it("keeps a mixed group together, finds nearby free floor space, and preserves originals", () => {
    const first = { id: "first", type: "brick-2x2" as const, color: "#b40000", x: 0, y: 0, z: 0, rotation: 0 };
    const second = { id: "second", type: "brick-1x2" as const, color: "#0055bb", x: 4, y: 0, z: 1, rotation: 90 };
    const selectedBounds = new Box3().union(brickBounds(first)).union(brickBounds(second));
    const stepX = selectedBounds.max.x - selectedBounds.min.x + 0.5;
    const firstRightCandidate = { ...first, x: first.x + stepX };
    const obstacle = {
      id: "obstacle", type: "brick-2x2" as const, color: "#668b6e",
      x: firstRightCandidate.x, y: 0, z: firstRightCandidate.z, rotation: 0,
    };
    const document = { ...createEmptyDocument(), bricks: [first, second, obstacle] };
    const result = duplicateSelectionDocument(document, [first.id, second.id]);

    expect(result.ids).toHaveLength(2);
    expect(new Set(result.ids).size).toBe(2);
    const copies = result.ids.map(id => result.document.bricks.find(brick => brick.id === id)!);
    expect(copies[0].id).not.toBe(first.id);
    expect(copies[1].id).not.toBe(second.id);
    expect(copies[0].x - first.x).toBe(copies[1].x - second.x);
    expect(copies[0].z - first.z).toBe(copies[1].z - second.z);
    expect(document.bricks).toEqual([first, second, obstacle]);
    expect(result.document.bricks.slice(0, 3)).toEqual(document.bricks);
    for (const copy of copies) {
      const bounds = brickBounds(copy);
      expect(bounds.intersectsBox(brickBounds(first))).toBe(false);
      expect(bounds.intersectsBox(brickBounds(second))).toBe(false);
      expect(bounds.intersectsBox(brickBounds(obstacle))).toBe(false);
    }
  });

  it("duplicates transformed imported parts with new independent identities and translated edit bases", () => {
    const matrix = [1, 0, 0, 40, 0, 1, 0, -24, 0, 0, 1, 60] as const;
    const source = {
      id: "source-instance", reference: "parts/missing.dat", colorCode: "4",
      matrix: [...matrix], sourcePath: ["model.ldr"], sourceOccurrence: [2, 4],
      rotationY: 35, tiltX: 12, rotationBaseMatrix: [...matrix],
      tiltBaseMatrix: [...matrix], rotationPivot: [0, 2, 0] as [number, number, number],
      part: { ldrawId: "missing", status: "missing" as const },
    };
    const imported = {
      version: 1, format: "ldr", sourceName: "model.ldr", sourceText: "original source",
      originalBytes: [1, 2, 3], root: "model.ldr", sections: {}, instances: [source],
      issues: [], resources: {}, legalDocuments: [],
    } as unknown as ImportedModel;
    const document = { ...createEmptyDocument(), imported };
    const result = duplicateSelectionDocument(document, [source.id]);
    const copy = result.document.imported!.instances[1];

    expect(result.ids).toEqual([copy.id]);
    expect(copy.id).not.toBe(source.id);
    expect(copy.matrix[3]).toBeGreaterThan(source.matrix[3]);
    expect(copy.matrix[7]).toBe(source.matrix[7]);
    expect(copy.matrix[11]).toBe(source.matrix[11]);
    expect(copy.rotationBaseMatrix?.[3]).toBe(copy.matrix[3]);
    expect(copy.tiltBaseMatrix?.[3]).toBe(copy.matrix[3]);
    expect(copy).toMatchObject({
      reference: source.reference, colorCode: source.colorCode,
      rotationY: source.rotationY, tiltX: source.tiltX, tiltBaseMatrix: expect.any(Array),
      rotationPivot: source.rotationPivot, sourcePath: ["BrickBuilder"], sourceOccurrence: undefined,
    });
    expect(result.document.imported!.sourceText).toBe(imported.sourceText);
    expect(result.document.imported!.instances[0]).toEqual(source);
    expect(document.imported!.instances).toEqual([source]);
    expect(result.document.imported!.edited).toBe(true);
  });

  it("does not assign an original inventory allocation to a duplicated imported part", () => {
    const allocation = { listId: "inventory-list", rowId: "inventory-row" };
    const source = {
      id: "allocated-instance", reference: "parts/3001.dat", colorCode: "4",
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      sourcePath: ["model.ldr"], allocation,
      part: { ldrawId: "3001", status: "resolved" as const },
    };
    const imported = {
      version: 1, format: "ldr", sourceName: "model.ldr", sourceText: "original source",
      originalBytes: [1, 2, 3], root: "model.ldr", sections: {}, instances: [source],
      issues: [], resources: {}, legalDocuments: [],
    } as unknown as ImportedModel;
    const inventory = {
      version: 1 as const, id: allocation.listId, name: "Parts list", importedAt: "2026-01-01T00:00:00.000Z",
      rows: [{
        id: allocation.rowId, partId: "3001", colorId: "5", quantity: 2,
        itemType: "P", sourceRows: [1], metadata: [],
      }],
    };
    const document = { ...createEmptyDocument(), imported, inventory };
    const remainingStock = (value: typeof document) => inventorySpreadCandidates(value, {
      [allocation.rowId]: {
        parts: [{ ldrawId: "3001", name: "Brick" }],
        colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }],
      },
    }, {})[0].quantity;
    const stockBeforeDuplicate = remainingStock(document);

    const result = duplicateSelectionDocument(document, [source.id]);
    const copy = result.document.imported!.instances[1];

    expect(result.document.imported!.instances[0].allocation).toEqual(allocation);
    expect(copy.allocation).toBeUndefined();
    expect(allocatedCounts(result.document).get(allocation.rowId)).toBe(1);
    expect(remainingStock(result.document)).toBe(stockBeforeDuplicate);
  });

  it("returns the same document when none of the requested IDs exists", () => {
    const document = createEmptyDocument();
    const result = duplicateSelectionDocument(document, ["missing"]);
    expect(result.document).toBe(document);
    expect(result.ids).toEqual([]);
  });
});
