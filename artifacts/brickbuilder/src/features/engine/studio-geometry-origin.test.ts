import { afterEach, describe, expect, it, vi } from "vitest";
import { Box3, Vector3 } from "three";
import { compilePart, reuseGeometryCache, sameSceneSources, worldMatrix } from "./ldraw-geometry";
import { IDENTITY } from "../formats/ldraw/parser";
import type { ImportedModel } from "../formats/types";
import { prepareGeometry } from "./prepare-geometry";
import { studioGeometryFrame } from "./studio-geometry-origin";
import { localPartBounds, stackingBounds } from "./stacking";

function model(format: ImportedModel["format"] = "io"): ImportedModel {
  // Synthetic asymmetric library geometry, not an uploaded assembly.
  const content = [
    "0 Synthetic arch-origin fixture", "0 Name: 70681.dat", "0 !LDRAW_ORG Part UPDATE 2023-03",
    "3 16 -10 -4 -50 10 24 10 -10 24 10",
    "2 24 -10 -4 -50 10 24 10",
  ].join("\n");
  return { version: 1, format, sourceName: "synthetic.io", sourceText: "unchanged source", originalBytes: [1, 2, 3],
    root: "main.ldr", sections: {}, instances: [], issues: [], legalDocuments: [],
    resources: { "parts/70681.dat": {
      path: "parts/70681.dat", sourceUrl: "https://library.ldraw.org/library/official/parts/70681.dat",
      author: "Synthetic fixture", license: "CC-BY-4.0", content,
    } } };
}
function bounds(source: ImportedModel) {
  const box = new Box3(), vertex = new Vector3();
  for (const surface of compilePart(source, "70681.dat", "16")) {
    for (let i = 0; i < surface.positions.length; i += 3) box.expandByPoint(vertex.fromArray(surface.positions, i));
  }
  return box;
}
afterEach(() => vi.unstubAllGlobals());

describe("Studio and LDraw part-origin alignment", () => {
  it("centers the IO footprint by moving actual faces and complete edges, not masking their overlap", () => {
    const source = model(), original = structuredClone(source), surface = compilePart(source, "70681.dat", "16")[0];
    expect(bounds(source).min.z).toBe(-30);
    expect(bounds(source).max.z).toBe(30);
    expect(Array.from(surface.edges)).toEqual([-10, -4, -30, 10, 24, 30]);
    expect(surface.positions.length).toBe(9);
    expect(surface.edges.length).toBe(6);
    expect(source).toEqual(original);
    expect(compilePart(source, "70681.dat", "16")[0]).toBe(surface);
    expect(studioGeometryFrame(compilePart(source, "70681.dat", "16"))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 20]);
  });
  it.each(["ldr", "mpd"] as const)("does not change ordinary %s coordinate conventions", format => {
    expect(studioGeometryFrame(compilePart(model(format), "70681.dat", "16"))).toBeUndefined();
    expect(bounds(model(format)).min.z).toBe(-50);
    expect(bounds(model(format)).max.z).toBe(10);
  });
  it("does not re-center embedded Studio meshes or future already-centered library revisions", () => {
    const embedded = model();
    embedded.resources["parts/70681.dat"].license = "Project-source";
    expect(bounds(embedded).min.z).toBe(-50);
    const centered = model();
    centered.resources["parts/70681.dat"].content =
      centered.resources["parts/70681.dat"].content.replaceAll("-50", "-30").replace("10 24 10", "10 24 30");
    expect(bounds(centered).min.z).toBe(-30);
  });
  it("adds a frame recognized from the model to the reviewed one", () => {
    // Half a turn about Y after the reviewed shift, then 5 LDU along X.
    const source = { ...model(), geometryFrames: { "70681.dat": [-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, -1, 0] as typeof IDENTITY } };
    const surfaces = compilePart(source, "70681.dat", "16");
    expect(studioGeometryFrame(surfaces)).toEqual([-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, -1, -20]);
    expect(Array.from(surfaces[0].edges)).toEqual([15, -4, 30, -5, 24, -30]);
  });
  it("preserves outward separation after arbitrary occurrence rotations", () => {
    const io = model(), ldraw = model("ldr");
    for (const yaw of [0, 90, 180, 270]) {
      const a = yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const transform: typeof IDENTITY = [c, 0, s, 80, 0, 1, 0, 0, -s, 0, c, 0];
      const before = bounds(ldraw).applyMatrix4(worldMatrix(transform)).getCenter(new Vector3());
      const after = bounds(io).applyMatrix4(worldMatrix(transform)).getCenter(new Vector3());
      expect(after.x - before.x).toBeCloseTo(s);
      expect(after.y).toBeCloseTo(before.y);
      expect(after.z - before.z).toBeCloseTo(c);
    }
  });
  it("does not share compiled geometry across incompatible IO and LDraw coordinate conventions", () => {
    const io = model(), ldr = { ...io, format: "ldr" as const };
    compilePart(io, "70681.dat", "16");
    reuseGeometryCache(io, ldr);
    expect(bounds(ldr).min.z).toBe(-50);
    expect(sameSceneSources(io, ldr)).toBe(false);
    const next = { ...io };
    reuseGeometryCache(io, next);
    expect(compilePart(next, "70681.dat", "16")).toBe(compilePart(io, "70681.dat", "16"));
  });
  it("retains alignment when restoring an existing IO project from JSON", () => {
    expect(bounds(JSON.parse(JSON.stringify(model()))).min.z).toBe(-30);
  });
  it("keeps broad-phase collision bounds consistent with each source format", () => {
    const io = model();
    io.instances = [{ id: "synthetic", reference: "70681.dat", matrix: [...IDENTITY], colorCode: "15",
      sourcePath: [], part: { ldrawId: "70681", status: "resolved" } }];
    const ldr = { ...io, format: "ldr" as const };
    expect(localPartBounds(ldr, "70681.dat").min.z).toBe(-50);
    expect(localPartBounds(io, "70681.dat").min.z).toBe(-30);
    expect(stackingBounds(ldr).get("synthetic")!.min.z).toBe(-2.5);
    expect(stackingBounds(io).get("synthetic")!.min.z).toBe(-1.5);
  });
  it("does not reuse library-coordinate buffers for an authoritative embedded mesh", () => {
    const library = model();
    compilePart(library, "70681.dat", "16");
    const embedded = { ...library, resources: structuredClone(library.resources) };
    embedded.resources["parts/70681.dat"].license = "Project-source";
    reuseGeometryCache(library, embedded);
    expect(bounds(embedded).min.z).toBe(-50);
    expect(sameSceneSources(library, embedded)).toBe(false);
  });
  it("passes the source format to background geometry preparation", async () => {
    const postMessage = vi.fn(function(this: { onmessage?: (event: unknown) => void }) {
      queueMicrotask(() => this.onmessage?.({ data: { kind: "done" } }));
    });
    vi.stubGlobal("Worker", class { postMessage = postMessage; terminate() {} });
    const source = model();
    source.instances = [{ id: "synthetic", reference: "70681.dat", matrix: [...IDENTITY], colorCode: "15",
      sourcePath: [], part: { ldrawId: "70681", status: "resolved" } }];
    await prepareGeometry(source);
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ format: "io", references: ["70681.dat"] }));
  });
  it("uses the same origin correction inside the actual background compiler", async () => {
    const postMessage = vi.fn();
    const scope: { onmessage?: (event: unknown) => void; postMessage: typeof postMessage } = { postMessage };
    vi.stubGlobal("self", scope);
    await import("./geometry-preparation.worker");
    scope.onmessage!({ data: { references: ["70681.dat"], resources: model().resources, format: "io" } });
    expect(postMessage.mock.calls[0][0].kind).toBe("part");
    expect(postMessage.mock.calls[0][0].surfaces[0].positions[2]).toBe(-30);
  });
});
