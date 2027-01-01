import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Box3 } from "three";
import { describe, expect, it } from "vitest";
import { worldMatrix } from "../engine/ldraw-geometry";
import { localPartBounds } from "../engine/stacking";
import { parseLDraw } from "../formats/ldraw/parser";
import type { Affine, ImportedModel } from "../formats/types";
import { effectiveInstructions, updateInstructions } from "../instructions/model";
import { brickBounds } from "./brick-transform";
import { createGroup, groupViews, setGroupLocked } from "./groups";
import { appearanceCode, type PreparedPart } from "./ldraw-editing";
import { createEmptyDocument, type BuilderDocument } from "./model";
import { RECTANGULAR_PARTS, rectangularPart } from "./rectangular-parts";
import { changeParts, requiredParts, splitMergeOptions, type PartChange } from "./split-merge";

const archive = JSON.parse(gunzipSync(readFileSync(
  new URL("../../../public/parts/import-geometry-2026-10-31.bin", import.meta.url))).toString("utf8"));
const plates = JSON.parse(readFileSync(new URL("../../../public/parts/ldraw-plates-2026-10-31.json", import.meta.url), "utf8"));
const resources = Object.fromEntries([...archive.files, ...plates.files].map((file: { path: string }) => [file.path, file])) as ImportedModel["resources"];

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const QUARTER = [0, 0, 1, 0, 1, 0, -1, 0, 0];
type Placement = [part: string, x: number, y: number, z: number, rotation?: number[], color?: string];
const line = ([part, x, y, z, rotation = IDENTITY, color = "4"]: Placement) =>
  `1 ${color} ${[x, y, z, ...rotation].join(" ")} ${part}.dat`;

function modelOf(source: string): ImportedModel {
  const model: ImportedModel = {
    version: 1, format: "ldr", sourceName: "test.ldr", originalBytes: [], sourceText: source,
    ...parseLDraw(source), resources, legalDocuments: [],
  };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  return model;
}
const documentOf = (...parts: Placement[]): BuilderDocument =>
  ({ ...createEmptyDocument(), imported: modelOf(parts.map(line).join("\n")) });
const idsOf = (document: BuilderDocument) => [
  ...document.bricks.map(brick => brick.id), ...(document.imported?.instances.map(part => part.id) ?? [])];
const merged = (document: BuilderDocument, ids = idsOf(document)) => {
  const { merge } = splitMergeOptions(document, ids);
  return "part" in merge ? merge.part.name : merge.reason;
};
const splits = (document: BuilderDocument, ids = idsOf(document)) => splitMergeOptions(document, ids).splits
  .map(({ direction, results }) => `${direction}: ${results.map(item => `${item.count} ${item.part.name}`).join(" + ")}`);

function change(document: BuilderDocument, type: PartChange, ids = idsOf(document)) {
  const prepared = requiredParts(document, ids, type).map((part): PreparedPart =>
    ({ part, bottom: 0, model: modelOf(line([part.ldrawId, 0, 0, 0])) }));
  const result = changeParts(document, ids, type, prepared);
  expect(result).not.toBeNull();
  return result!;
}
/** Everything the parts cover, without the studs. */
function bodies(document: BuilderDocument, ids = idsOf(document)) {
  const wanted = new Set(ids), box = new Box3();
  for (const part of document.imported?.instances ?? []) {
    if (!wanted.has(part.id)) continue;
    const bounds = localPartBounds(document.imported!, part.reference).clone();
    bounds.min.y = Math.max(0, bounds.min.y);
    box.union(bounds.applyMatrix4(worldMatrix(part.matrix)));
  }
  for (const brick of document.bricks) if (wanted.has(brick.id)) box.union(brickBounds(brick));
  return [...box.min.toArray(), ...box.max.toArray()].map(value => Math.round(value * 1000) / 1000 || 0);
}
const names = (document: BuilderDocument) => document.imported!.instances.map(part => part.part.ldrawId).sort();

describe("rectangular parts", () => {
  it("lists every size once", () => {
    const keys = RECTANGULAR_PARTS.map(part => `${part.family} ${part.width}x${part.length}x${part.layers}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(RECTANGULAR_PARTS.map(part => part.ldrawId)).size).toBe(keys.length);
    expect(rectangularPart("studded", 4, 2, 1)?.ldrawId).toBe("3020");
  });

  it("matches the size of all available library geometry", () => {
    const model = modelOf(line(["3001", 0, 0, 0]));
    const available = RECTANGULAR_PARTS.filter(part => resources[`parts/${part.ldrawId}.dat`]);
    expect(available.length).toBeGreaterThan(30);
    for (const part of available) {
      const { min, max } = localPartBounds(model, `${part.ldrawId}.dat`);
      const expected = [-part.length * 10, part.family === "tile" ? 0 : -4, -part.width * 10,
        part.length * 10, part.layers * 8, part.width * 10];
      [...min.toArray(), ...max.toArray()].forEach((value, index) => expect(value, part.name).toBeCloseTo(expected[index], 1));
      const title = resources[`parts/${part.ldrawId}.dat`].content.split("\n")[0].replace(/\s+/g, " ");
      expect(title).toContain(part.name);
    }
  });
});

describe("merging parts", () => {
  it.each<[string, string, Placement[]]>([
    ["two plates side by side", "Plate 2 x 4", [["3022", 0, 0, 0], ["3022", 40, 0, 0]]],
    ["two plates one behind the other", "Plate 2 x 4", [["3022", 0, 0, 0], ["3022", 0, 0, 40]]],
    ["plates turned differently", "Plate 2 x 4", [["3022", -20, 0, 10], ["3023b", 10, 0, 10, QUARTER], ["3023b", 30, 0, 10, QUARTER]]],
    ["three stacked plates", "Brick 2 x 4", [["3020", 0, 0, 0], ["3020", 0, 8, 0], ["3020", 0, 16, 0]]],
    ["a brick next to three plates", "Brick 1 x 4", [["3004", 0, 0, 0], ["3023", 40, 0, 0], ["3023", 40, 8, 0], ["3023", 40, 16, 0]]],
    ["tiles", "Tile 1 x 4", [["3069b", 0, 0, 0], ["3069b", 40, 0, 0]]],
  ])("recognizes %s", (_name, expected, parts) => {
    const document = documentOf(...parts);
    expect(merged(document)).toBe(expected);
    const result = change(document, { type: "merge" });
    expect(result.ids).toHaveLength(1);
    expect(idsOf(result.document)).toEqual(result.ids);
    expect(bodies(result.document)).toEqual(bodies(document));
    expect(result.document.imported!.instances[0].colorCode).toBe("4");
  });

  it.each<[string, string, Placement[]]>([
    ["a single part", "single", [["3022", 0, 0, 0]]],
    ["a gap", "shape", [["3022", 0, 0, 0], ["3022", 60, 0, 0]]],
    ["an overlap", "shape", [["3022", 0, 0, 0], ["3022", 20, 0, 0], ["3022", 20, 0, 0]]],
    ["an offset of half a stud", "shape", [["3022", 0, 0, 0], ["3022", 40, 0, 10]]],
    ["an L shape", "shape", [["3022", 0, 0, 0], ["3022", 40, 0, 0], ["3022", 0, 0, 40]]],
    ["two stacked plates", "shape", [["3022", 0, 0, 0], ["3022", 0, 8, 0]]],
    ["a size without a part", "shape", [["3020", 0, 0, 0], ["3021", 70, 0, 0]]],
    ["different heights", "shape", [["3022", 0, 0, 0], ["3003", 40, 0, 0]]],
    ["a plate and a tile", "shape", [["3023b", 0, 0, 0], ["3069b", 40, 0, 0]]],
    ["an upside-down part", "shape", [["3022", 0, 0, 0], ["3022", 40, 8, 0, [1, 0, 0, 0, -1, 0, 0, 0, -1]]]],
    ["a stretched part", "shape", [["3022", 0, 0, 0], ["3022", 60, 0, 0, [2, 0, 0, 0, 1, 0, 0, 0, 1]]]],
    ["an unknown part", "shape", [["3022", 0, 0, 0], ["2420", 40, 0, 0]]],
    ["different colors", "colors", [["3022", 0, 0, 0], ["3022", 40, 0, 0, IDENTITY, "1"]]],
  ])("refuses %s", (_name, reason, parts) => {
    const document = documentOf(...parts);
    expect(merged(document)).toBe(reason);
    expect(requiredParts(document, idsOf(document), { type: "merge" })).toEqual([]);
    expect(changeParts(document, idsOf(document), { type: "merge" }, [])).toBeNull();
  });

  it("keeps the exact place of tilted and mirrored parts", () => {
    const c = Math.cos(0.5), s = Math.sin(0.5), tilt = [c, -s, 0, s, c, 0, 0, 0, 1], mirror = [-c, -s, 0, -s, c, 0, 0, 0, 1];
    const document = documentOf(["3022", 7, 3, 5, tilt], ["3022", 7 + 40 * c, 3 + 40 * s, 5, mirror]);
    expect(merged(document)).toBe("Plate 2 x 4");
    const { matrix } = change(document, { type: "merge" }).document.imported!.instances[0];
    const center = [7 + 20 * c, 3 + 20 * s, 5];
    [matrix[3], matrix[7], matrix[11]].forEach((value, index) => expect(value).toBeCloseTo(center[index], 3));
    expect(worldMatrix(matrix as Affine).determinant()).toBeLessThan(0); // scene y points up, so this is unmirrored
    expect(matrix[5]).toBeCloseTo(c, 5);
  });

  it("does not use a part whose drawn size differs from its number", () => {
    const document = documentOf(["3022", 0, 0, 0], ["3022", 40, 0, 0]);
    const model = document.imported!;
    document.imported = { ...model, resources: { ...resources,
      "parts/3022.dat": { ...resources["parts/3022.dat"], content: resources["parts/3021.dat"].content } } };
    expect(merged(document)).toBe("shape");
  });

  it("merges separate classic bricks with imported parts that are raised to the floor", () => {
    const brick = { id: "classic", type: "brick-2x2" as const, color: "#b40000", x: 0, y: 0, z: 0, rotation: 0 };
    const alone: BuilderDocument = { ...createEmptyDocument(), bricks: [brick, { ...brick, id: "other", x: 2 }] };
    expect(merged(alone)).toBe("Brick 2 x 4");
    const result = change(alone, { type: "merge" });
    expect(result.document.bricks).toEqual([]);
    expect(bodies(result.document)).toEqual(bodies(alone));

    // The imported brick reaches one brick below zero and is shown raised by that height.
    const mixed: BuilderDocument = { ...documentOf(["3003", 40, 0, 0]), bricks: [brick] };
    mixed.imported!.instances[0].colorCode = appearanceCode(brick.color);
    expect(merged(mixed)).toBe("Brick 2 x 4");
    const combined = change(mixed, { type: "merge" });
    expect(combined.document.bricks).toEqual([]);
    expect(bodies(combined.document)).toEqual([-1, -1.2, -1, 3, 0, 1]);
  });
});

describe("splitting parts", () => {
  it.each<[string, Placement[], string[]]>([
    ["a plate", [["3020", 0, 0, 0]], ["length: 2 Plate 2 x 2", "width: 2 Plate 1 x 4"]],
    ["a square plate", [["3022", 0, 0, 0]], ["length: 2 Plate 1 x 2"]],
    ["an odd length", [["3623", 0, 0, 0]], ["length: 1 Plate 1 x 2 + 1 Plate 1 x 1"]],
    ["a brick", [["3001", 0, 0, 0]], ["length: 2 Brick 2 x 2", "width: 2 Brick 1 x 4", "height: 3 Plate 2 x 4"]],
    ["a tall brick", [["3245c", 0, 0, 0]], ["height: 2 Brick 1 x 2"]],
    ["two equal parts of different colors", [["3020", 0, 0, 0], ["3020", 200, 0, 0, QUARTER, "1"]],
      ["length: 4 Plate 2 x 2", "width: 4 Plate 1 x 4"]],
    ["the smallest plate", [["3024", 0, 0, 0]], []],
    ["different parts", [["3020", 0, 0, 0], ["3022", 200, 0, 0]], []],
    ["a part that is not rectangular", [["2420", 0, 0, 0]], []],
  ])("offers the ways to split %s", (_name, parts, expected) => {
    expect(splits(documentOf(...parts))).toEqual(expected);
  });

  it.each(["length", "width", "height"] as const)("covers the same space and can be reversed: %s", direction => {
    const document = documentOf(["3001", 30, -24, 50, QUARTER, "14"]);
    const split = change(document, { type: "split", direction });
    expect(bodies(split.document)).toEqual(bodies(document));
    expect(split.document.imported!.instances.every(part => part.colorCode === "14")).toBe(true);
    expect(merged(split.document)).toBe("Brick 2 x 4");
    const back = change(split.document, { type: "merge" });
    expect(names(back.document)).toEqual(["3001"]);
    expect(bodies(back.document)).toEqual(bodies(document));
  });
});

describe("related data", () => {
  const source = () => {
    let document = documentOf(["3022", 0, 0, 0], ["3022", 40, 0, 0], ["3001", 0, 8, 0]);
    const [a, b, c] = idsOf(document);
    document = updateInstructions(document, { ...effectiveInstructions(document), steps: [[c], [b], [a]].map((partIds, index) =>
      ({ id: `step-${index}`, title: "", notes: "", partIds })) });
    return { document: createGroup(document, "Top", [a, b], "top"), a, b, c };
  };

  it("puts the merged part in the group and the earliest step of its parts", () => {
    const { document, a, b, c } = source();
    const result = change(document, { type: "merge" }, [a, b]);
    expect(groupViews(result.document)[0].partIds).toEqual(result.ids);
    expect(result.document.instructions!.steps.map(step => step.partIds)).toEqual([[c], result.ids, []]);
  });

  it("keeps all split parts in the group and step of their source", () => {
    const { document, a, b, c } = source();
    const result = change(document, { type: "split", direction: "length" }, [b]);
    expect(groupViews(result.document)[0].partIds).toEqual([a, ...result.ids]);
    expect(result.document.instructions!.steps.map(step => step.partIds)).toEqual([[c], result.ids, [a]]);
  });

  it("keeps the steps of an imported model", () => {
    const text = [line(["3022", 0, 0, 0]), line(["3022", 40, 0, 0]), "0 STEP", line(["3001", 0, 8, 0])].join("\n");
    const document = { ...createEmptyDocument(), imported: modelOf(text) }, [a, b, c] = idsOf(document);
    const result = change(document, { type: "merge" }, [a, b]);
    expect(effectiveInstructions(result.document).steps.map(step => step.partIds)).toEqual([result.ids, [c]]);
  });

  it("frees inventory pieces and removes joints of replaced parts", () => {
    const { document, a, b, c } = source();
    const joint = (first: string, second: string, side: string[]) => ({
      kind: "pin" as const, first, second, side, point: [0, 0, 0] as [number, number, number],
      axis: [0, 1, 0] as [number, number, number], zero: Array(16).fill(0),
    });
    document.joints = [joint(a, c, [a]), joint(c, "other", [a, b, c])];
    document.imported!.instances.forEach(part => { part.allocation = { listId: "list", rowId: "row" } as never; });
    const result = change(document, { type: "merge" }, [a, b]);
    expect(result.document.joints).toHaveLength(1);
    expect(result.document.joints![0].side).toEqual([...result.ids, c]);
    expect(result.document.imported!.instances.find(part => part.id === result.ids[0])!.allocation).toBeUndefined();
  });

  it("leaves the previous model untouched", () => {
    const { document, a, b } = source(), before = JSON.stringify(document);
    change(setGroupLocked(document, "missing", true), { type: "merge" }, [a, b]);
    expect(JSON.stringify(document)).toBe(before);
  });
});
