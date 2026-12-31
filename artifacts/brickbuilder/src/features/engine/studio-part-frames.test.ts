import { describe, expect, it, vi } from "vitest";
import type { Affine, ImportedModel } from "../formats/types";
import { activeConnections } from "../connections/engine";
import { createEmptyDocument } from "../editor/model";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { CollisionPairIndex } from "./collision-pairs";
import { collisionWarnings } from "./collision-warning";
import { compilePart, reuseGeometryCache } from "./ldraw-geometry";
import { withStudioFrames } from "./studio-frames";
import { inferStudioFrames } from "./studio-part-frames";

// Synthetic parts only; no uploaded models.
vi.mock("../connections/dataset", () => {
  const snaps = (gender: string, positions: number[][]) => ({ sha256: "a".repeat(64), text: positions
    .map(p => `0 !LDCAD SNAP_CYL [gender=${gender}] [caps=one] [secs=R 6 4] [pos=${p.join(" ")}]`).join("\n") });
  const records: Record<string, ReturnType<typeof snaps>> = {
    "parts/plate.dat": snaps("M", [[-10, 0, -10], [10, 0, -10], [-10, 0, 10], [10, 0, 10]]),
    "parts/shifted.dat": snaps("F", [[-10, 0, 0], [10, 0, 0], [-10, 0, 20], [10, 0, 20]]),
    "parts/bar.dat": snaps("M", [[0, 0, -10], [0, 0, 10], [0, 0, 30]]),
    "parts/turned.dat": snaps("F", [[-10, 0, 0], [10, 0, 0], [30, 0, 0]]),
  };
  return { hierarchyRecord: () => undefined, shadowRecord: (path: string) => records[path] };
});

const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
function box([x0, y0, z0]: number[], [x1, y1, z1]: number[]) {
  const corners = [x0, x1].flatMap(x => [y0, y1].flatMap(y => [z0, z1].map(z => `${x} ${y} ${z}`)));
  return quads.map(quad => `4 16 ${quad.map(i => corners[i]).join(" ")}`).join("\n");
}
const at = (x: number, y: number, z: number): Affine => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const parts: Record<string, string> = {
  "plate.dat": box([-20, 0, -20], [20, 8, 20]),
  // Drawn 10 LDU beside the place where the model expects it.
  "shifted.dat": box([-20, -24, -10], [20, 0, 30]),
  "bar.dat": box([-10, 0, -20], [10, 8, 40]),
  // Drawn along X although the model expects it along Z.
  "turned.dat": box([-20, -24, -10], [40, 0, 10]),
  "wall.dat": box([-10, -24, -10], [10, 0, 10]),
};
function model(placed: [string, Affine][], format: ImportedModel["format"] = "io"): ImportedModel {
  return {
    version: 1, format, sourceName: `synthetic.${format}`, sourceText: "0 synthetic", originalBytes: [1], root: "main.ldr",
    sections: {}, issues: [], legalDocuments: [],
    resources: Object.fromEntries(Object.entries(parts).map(([name, content]) => [`parts/${name}`, {
      path: `parts/${name}`, author: "Synthetic fixture", license: "CC-BY-4.0" as const, sourceUrl: "https://example.test/synthetic", content: `0 Synthetic\n${content}`,
    }])),
    instances: placed.map(([reference, matrix], i) => ({ id: `${reference}-${i}`, reference, matrix, colorCode: "4", sourcePath: [],
      part: { ldrawId: reference.replace(".dat", ""), status: "resolved" as const } })),
  };
}
const shifted = (format?: ImportedModel["format"]) => model([
  ["plate.dat", at(0, 0, 0)], ["shifted.dat", at(0, 0, 0)], ["wall.dat", at(-10, 0, 30)], ["wall.dat", at(10, 0, 30)],
], format);
const turned = () => model([
  ["bar.dat", at(0, 0, 0)], ["turned.dat", at(0, 0, 0)], ["wall.dat", at(-20, 0, 0)], ["wall.dat", at(20, 0, 0)],
]);
const pairs = async (source: ImportedModel) =>
  (await collisionWarnings([], source, new AbortController().signal)).pairs.length;
const applied = (source: ImportedModel): ImportedModel =>
  ({ ...source, resources: { ...source.resources }, geometryFrames: inferStudioFrames(source) });

describe("part origins that differ between Studio and the LDraw library", () => {
  it("finds a displacement, and moves geometry, connectors and collisions along", async () => {
    const source = shifted(), before = structuredClone(source);
    expect(await pairs(source)).toBe(2);
    expect(activeConnections(source, "shifted.dat-1")).toHaveLength(0);
    const next = applied(source);
    expect(next.geometryFrames).toEqual({ "shifted.dat": at(0, 0, -10) });
    const depth = compilePart(next, "shifted.dat", "16").flatMap(s => [...s.positions].filter((_, i) => i % 3 === 2));
    expect([Math.min(...depth), Math.max(...depth)]).toEqual([-20, 20]);
    expect(activeConnections(next, "shifted.dat-1")).toHaveLength(4);
    expect(await pairs(next)).toBe(0);
    expect(source).toEqual(before);
    expect(next.instances).toEqual(before.instances);
  });
  it("finds a quarter turn in place, including normals", async () => {
    const source = turned();
    expect(await pairs(source)).toBe(2);
    const next = applied(source), frame = next.geometryFrames!["turned.dat"];
    expect([Math.abs(frame[2]), Math.abs(frame[8]), frame[0], frame[10], frame[3], frame[7], frame[11]]).toEqual([1, 1, 0, 0, 0, 0, 0]);
    for (const { positions, normals } of compilePart(next, "turned.dat", "16")) for (let i = 0; i < positions.length; i += 9) {
      const [u, v] = [3, 6].map(o => [0, 1, 2].map(axis => positions[i + o + axis] - positions[i + axis]));
      for (const edge of [u, v]) expect(edge[0] * normals[i] + edge[1] * normals[i + 1] + edge[2] * normals[i + 2]).toBeCloseTo(0, 5);
    }
    expect(await pairs(next)).toBe(0);
  });
  it("needs every occurrence to agree", () => {
    const source = shifted();
    // A second, unconnected occurrence that collides wherever the first one fits.
    const more = model([["wall.dat", at(-10, 0, 230)], ["wall.dat", at(10, 0, 230)], ["shifted.dat", at(0, 0, 200)]]);
    source.instances.push(...more.instances.map(instance => ({ ...instance, id: `more-${instance.id}` })));
    expect(inferStudioFrames(source)).toEqual({});
  });
  it("keeps connected parts, real collisions and other sources unchanged", () => {
    expect(inferStudioFrames(shifted("ldr"))).toEqual({});
    const embedded = shifted();
    embedded.resources["parts/shifted.dat"].license = "Project-source";
    expect(inferStudioFrames(embedded)).toEqual({});
    // Without a collision there is no evidence.
    const free = shifted(); free.instances.length = 2;
    expect(inferStudioFrames(free)).toEqual({});
    // Blocked in every position: a real collision stays visible.
    const blocked = shifted(); blocked.instances.push({ ...blocked.instances[2], id: "blocker", matrix: at(0, 0, 0) });
    expect(inferStudioFrames(blocked)).toEqual({});
    // One connected occurrence shows that the origins agree.
    const connected = shifted();
    connected.instances.push({ ...connected.instances[0], id: "p2", matrix: at(300, 0, 10) },
      { ...connected.instances[1], id: "s2", matrix: at(300, 0, 0) });
    expect(inferStudioFrames(connected)).toEqual({});
  });
  it("rechecks collisions and compiled geometry when only the origins change", async () => {
    const source = shifted(), index = new CollisionPairIndex(), signal = new AbortController().signal;
    expect((await collisionWarnings([], source, signal, 0, undefined, index)).pairs).toHaveLength(2);
    const next = { ...source, geometryFrames: inferStudioFrames(source) };
    reuseGeometryCache(source, next);
    expect(compilePart(next, "shifted.dat", "16")).not.toBe(compilePart(source, "shifted.dat", "16"));
  });
  it("updates a stored project once with its undo steps, and survives a backup", async () => {
    const document = { ...createEmptyDocument(), imported: shifted() }, step = { ...document, name: "Earlier" };
    const [next, earlier] = await withStudioFrames(document, step);
    expect(next.imported!.geometryFrames).toEqual({ "shifted.dat": at(0, 0, -10) });
    expect(earlier.imported!.geometryFrames).toBe(next.imported!.geometryFrames);
    expect(earlier.imported!.resources).toBe(next.imported!.resources);
    expect((await withStudioFrames(next))[0]).toBe(next);
    expect(importInternal(exportInternal(next)).imported!.geometryFrames).toEqual(next.imported!.geometryFrames);
    const broken = structuredClone(next); broken.imported!.geometryFrames!["shifted.dat"][0] = 0.5;
    expect(() => importInternal(exportInternal(broken))).toThrow();
  });
});
