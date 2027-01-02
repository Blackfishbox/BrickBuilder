// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import { candidates, inspectFile, normalizePath, normalizeReference } from "@workspace/ldraw-source";
import { builderDatabase, loadProject, saveProject } from "@/storage/database";
import { createEmptyDocument } from "@/features/editor/model";
import { compilePart, worldMatrix } from "../engine/ldraw-geometry";
import { resolveGeometry } from "./geometry-resolver";
import { hashBytes, OnlineGeometry } from "./online-geometry";
import { importLDraw } from "./ldraw/import";
import { importIO } from "./io/import";
import { importInternal, exportInternal } from "./internal/adapter";
import { getImportPartFailures } from "./import-failures";
import manifest from "./geometry-manifest.json";
import catalogManifest from "../catalog/manifest.json";
import { prepareLibraryPart } from "../editor/ldraw-editing";
import { acquireBundledGeometry, acquireThumbnailGeometry } from "../parts/thumbnails/acquire";
import { cachedThumbnailSource } from "../parts/thumbnails/snapshot-source";
import { thumbnailModel } from "../parts/thumbnails/model";
import { importDiagnostics } from "./import-diagnostics";
import { sourceInstructionPlan } from "@/features/instructions/model";
import { writeStudioInstructions, readStudioInstructions } from "@/features/instructions/studio";
import { exportInstructionPDF } from "@/features/instructions/pdf";
import { exportStudioLayoutPDF } from "@/features/instructions/studio-pdf";
import type { InstructionImageRenderer } from "@/features/instructions/render";
import { writeZip } from "./zip";

const encode = (text: string) => new TextEncoder().encode(text);
const licensed = (body = "3 16 0 0 0 20 0 0 0 20 0") =>
  `0 Synthetic fixture\n0 Author: Test Author\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n${body}\n`;
const ref = (name: string) => `1 4 12 24 36 -1 0 0 0 1 0 0 0 1 ${name}`;
const legal = "Creative Commons Legal Code\n" + "Original legal fixture for standalone tests. ".repeat(10);
const snapshotBytes = new Uint8Array(await readFile(new FileURL(`../../../public/${manifest.url}`, import.meta.url)));
async function sourceResponse(bytes: Uint8Array, snapshot = "official-live-v1") {
  return new Response(bytes as BodyInit, { headers: {
    "X-LDraw-SHA256": await hashBytes(bytes), "X-LDraw-Snapshot": snapshot,
    "Content-Type": "application/octet-stream",
  } });
}
function serve(files: Record<string, string | number>, calls: string[] = []) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes(manifest.url)) return new Response(snapshotBytes);
    const path = new URL(url, "https://test.invalid").searchParams.get("path")!;
    calls.push(path);
    if (/^(CAreadme|CAlicense4|CC0-1.0)\.txt$/.test(path)) return sourceResponse(encode(legal));
    const data = files[path] ?? 404;
    return typeof data === "number" ? new Response("", { status: data }) : sourceResponse(encode(data));
  });
}
beforeEach(async () => { await builderDatabase.open(); });
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); await builderDatabase.delete(); });

describe("approved recursive acquisition", () => {
  it("preserves the actual source failure in the visible preview error", async () => {
    vi.stubGlobal("fetch", serve({ "parts/catalog-blocked.dat": 403 }));
    await expect(acquireThumbnailGeometry("catalog-blocked", new AbortController().signal))
      .rejects.toThrow("HTTP 403");
  });
  it("loads a catalog preview with validated dependencies and renders its stored geometry offline", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({
      "parts/catalog-preview.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 preview-child.dat"),
      "p/preview-child.dat": licensed(),
    }, calls));
    await acquireThumbnailGeometry("catalog-preview", new AbortController().signal);
    expect(calls).toContain("parts/catalog-preview.dat");
    expect(calls).toContain("p/preview-child.dat");
    const cached = await cachedThumbnailSource("catalog-preview");
    expect(cached).toBeDefined();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));
    const model = await thumbnailModel(cached!.part, cached!.revision, new AbortController().signal);
    expect(compilePart(model, cached!.part.file, "4").length).toBeGreaterThan(0);
    await acquireThumbnailGeometry("catalog-preview", new AbortController().signal);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("restores bundled parts in the background without asking a server for the others", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({ "parts/catalog-preview.dat": licensed() }, calls));
    await acquireBundledGeometry(["3004", "catalog-preview", "../invalid"], new AbortController().signal);
    expect(calls).toEqual([]);
    expect(await cachedThumbnailSource("3004")).toBeDefined();
    expect(await cachedThumbnailSource("catalog-preview")).toBeUndefined();
  });
  const inventoryPart = (ldrawId: string) => ({
    id: `inventory:${ldrawId}`, packageId: "catalog", ldrawId, name: ldrawId,
    category: "Teileliste", keywords: [], file: `parts/${ldrawId}.dat`,
  });
  it("prepares inventory part 3004 and its complete bundled closure again without any network", async () => {
    vi.stubGlobal("fetch", serve({}));
    const prepared = await prepareLibraryPart(inventoryPart("3004"));
    expect(prepared.model.instances[0].part.status).toBe("resolved");
    const stored = await builderDatabase.geometrySnapshots.toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0].files.length).toBeGreaterThan(1);
    expect(stored[0].files.every(file => file.sha256 && file.byteLength)).toBe(true);
    const offline = vi.fn().mockRejectedValue(new TypeError("Offline"));
    vi.stubGlobal("fetch", offline);
    const restored = await prepareLibraryPart(inventoryPart("3004"));
    expect(restored.model.instances[0].part.status).toBe("resolved");
    expect(Object.keys(restored.model.resources).sort()).toEqual(Object.keys(prepared.model.resources).sort());
    for (const [path, file] of Object.entries(prepared.model.resources)) {
      expect(restored.model.resources[path].content).toBe(file.content);
      expect(restored.model.resources[path].sourceUrl).toBe(file.sourceUrl);
    }
    expect(offline).not.toHaveBeenCalled();
  });
  it("downloads an inventory root and recursive dependencies, then reuses them offline", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({
      "parts/inventory-download.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 inventory-child.dat"),
      "p/inventory-child.dat": licensed(),
    }, calls));
    const prepared = await prepareLibraryPart(inventoryPart("inventory-download"));
    expect(prepared.model.resources["p/inventory-child.dat"]).toBeDefined();
    expect(calls).toContain("parts/inventory-download.dat");
    expect(calls).toContain("p/inventory-child.dat");
    const offline = vi.fn().mockRejectedValue(new TypeError("Offline"));
    vi.stubGlobal("fetch", offline);
    expect((await prepareLibraryPart(inventoryPart("inventory-download"))).model.instances[0].part.status).toBe("resolved");
    expect(offline).not.toHaveBeenCalled();
  });
  it("retries ordinary inventory download failures on the next explicit selection", async () => {
    vi.stubGlobal("fetch", serve({ "parts/inventory-retry.dat": 404 }));
    await expect(prepareLibraryPart(inventoryPart("inventory-retry"))).rejects.toThrow("inventory-retry.dat");
    vi.stubGlobal("fetch", serve({ "parts/inventory-retry.dat": licensed() }));
    expect((await prepareLibraryPart(inventoryPart("inventory-retry"))).model.instances[0].part.status).toBe("resolved");
  });
  it("retries cached file-import geometry failures when the user imports again", async () => {
    vi.stubGlobal("Worker", undefined);
    const source = encode(ref("file-import-retry.dat"));
    vi.stubGlobal("fetch", serve({ "parts/file-import-retry.dat": 404 }));
    const failed = await importLDraw(source, "file-import-retry.ldr");
    expect(failed.imported!.instances[0].part.status).toBe("missing");

    vi.stubGlobal("fetch", serve({ "parts/file-import-retry.dat": licensed() }));
    const retried = await importLDraw(source, "file-import-retry.ldr", "ldr", source, { retry: true });
    expect(retried.imported!.instances[0].part.status).toBe("resolved");
  });
  it("continues a Studio IO import after one part stays offline and retries it on reimport", async () => {
    vi.stubGlobal("Worker", undefined);
    const calls: string[] = [];
    const normalFetch = serve({
      "parts/39793.dat": licensed(),
      "parts/48989.dat": licensed(),
      "parts/43093.dat": licensed(),
    }, calls);
    let failedRootAttempts = 2;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const path = new URL(url, "https://test.invalid").searchParams.get("path");
      if (path === "parts/39793.dat" && failedRootAttempts > 0) {
        failedRootAttempts--;
        throw new TypeError("Failed to fetch");
      }
      return normalFetch(input);
    }));
    const refs = ["39793.dat", "48989.dat", "43093.dat", "43093.dat"];
    const archive = writeZip({
      "model.ldr": encode(refs.map(reference => ref(reference)).join("\n")),
    });

    const first = await importIO(archive, "synthetic-tgx.io", { retry: true });
    expect(first.imported!.instances.map(instance => instance.part.status)).toEqual([
      "missing", "resolved", "resolved", "resolved",
    ]);
    expect(first.imported!.issues.find(issue => issue.reference === "39793.dat")?.message)
      .toContain("Failed to fetch");
    expect(calls).toContain("parts/48989.dat");
    expect(calls).toContain("parts/43093.dat");

    const retried = await importIO(archive, "synthetic-tgx.io", { retry: true });
    expect(retried.imported!.instances.every(instance => instance.part.status === "resolved")).toBe(true);
  });
  it("retries one transient Studio IO geometry fetch within the same import", async () => {
    vi.stubGlobal("Worker", undefined);
    const normalFetch = serve({ "parts/39793.dat": licensed() });
    let failedAttempts = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), "https://test.invalid").searchParams.get("path");
      if (path === "parts/39793.dat" && failedAttempts > 0) {
        failedAttempts--;
        throw new TypeError("Failed to fetch");
      }
      return normalFetch(input);
    }));
    const archive = writeZip({ "model.ldr": encode(ref("39793.dat")) });

    const imported = await importIO(archive, "synthetic-tgx-retry.io", { retry: true });
    expect(imported.imported!.instances[0].part.status).toBe("resolved");
    expect(imported.imported!.issues.some(issue => issue.code === "missing-part")).toBe(false);
  });
  it("normalizes without accepting URLs, traversal, encoded paths or arbitrary namespaces", () => {
    expect(normalizeReference(" S\\Test.DAT ")).toBe("s/test.dat");
    expect(candidates("48\\edge.dat")).toEqual(["parts/48/edge.dat", "p/48/edge.dat"]);
    expect(candidates("parts/s/test.dat")).toEqual(["parts/s/test.dat"]);
    for (const path of ["../test.dat", "parts//x.dat", "/parts/x.dat", "https://host/x.dat", "parts/%2e.dat", "parts/./x.dat"]) {
      expect(() => normalizePath(path)).toThrow();
    }
    expect(() => normalizePath("textures/a.dat")).toThrow();
  });
  it("requires original accepted licenses and credits, finite geometry, and safe dependencies", () => {
    for (const text of [licensed().replace("CC BY 4.0", "CC BY 2.0"), "<html>error</html>",
      licensed().replace("Test Author", ""), licensed("3 16 NaN 0 0 1 0 0 0 1 0"),
      licensed("3 16 0 0 0 20 0 0 0 20 0 0.1 0.2 0.3"),
      licensed(ref("../bad.dat")), licensed("9 nonsense")]) {
      expect(() => inspectFile("parts/test.dat", encode(text))).toThrow();
    }
    expect(inspectFile("parts/test.dat", encode(licensed())).author).toBe("Test Author");
  });
  it("deduplicates normalized instances, resolves primitives, compiles colors/transforms, caches atomically and reuses offline", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({
      "parts/network-root.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/network-child.dat"),
      "parts/s/network-child.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 network-primitive.dat"),
      "p/network-primitive.dat": licensed(),
    }, calls));
    const doc = await importLDraw(encode(ref("NETWORK-ROOT.DAT") + "\n" + ref("network-root.dat")), "fixture.ldr");
    const model = doc.imported!;
    expect(model.instances.map(i => i.part.status)).toEqual(["resolved", "resolved"]);
    expect(calls.filter(p => p === "parts/network-root.dat")).toHaveLength(1);
    expect(model.instances[0].part.brickLinkId).toBeUndefined();
    expect(compilePart(model, "network-root.dat", "4")[0].colorCode).toBe("4");
    const matrix = worldMatrix(model.instances[0].matrix);
    expect(matrix.elements[12]).toBeCloseTo(0.6);
    expect(matrix.elements[13]).toBeCloseTo(-1.2);
    expect(model.resources["p/network-primitive.dat"].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(1);
    await saveProject(doc);
    builderDatabase.close(); await builderDatabase.open();
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("offline"); }));
    const reopened = (await loadProject(doc.id))!;
    expect(compilePart(reopened.imported!, "network-root.dat", "4")[0].positions).toHaveLength(9);
    const next = await importLDraw(encode(ref("network-root.dat")), "next.ldr");
    expect(next.imported!.instances[0].part.status).toBe("resolved");
    const roundtrip = importInternal(exportInternal(reopened)).imported!;
    expect(roundtrip.resources["parts/network-root.dat"].sha256).toBe(model.resources["parts/network-root.dat"].sha256);
    expect(roundtrip.retrievalSnapshots![0].graph).toEqual(model.retrievalSnapshots![0].graph);
    expect(Array.from(roundtrip.originalBytes)).toEqual(Array.from(model.originalBytes));
  });
  it("renders Studio custom triangles that append UV coordinates", async () => {
    const triangle = "3 16 0 0 0 20 0 0 0 20 0 -0.1 0.2 0.3 0.4 0.5 0.6";
    expect(inspectFile("parts/studio-uv-triangle.dat", encode(licensed(triangle))).content).toContain(triangle);
    vi.stubGlobal("fetch", serve({ "parts/studio-uv-triangle.dat": licensed(triangle) }));
    const doc = await importLDraw(encode(ref("studio-uv-triangle.dat")), "studio-uv.ldr");
    const model = doc.imported!;
    expect(model.instances[0].part.status).toBe("resolved");
    const surfaces = compilePart(model, "studio-uv-triangle.dat", "4");
    expect(surfaces[0].positions).toHaveLength(9);
    expect(surfaces[0].normals).toHaveLength(9);
  });
  it("never overwrites installed or project geometry and needs no service for complete local roots", async () => {
    const doc = createEmptyDocument();
    doc.imported = (await importLDraw(encode(ref("3001.dat")), "local.ldr", "ldr", undefined, { online: false })).imported;
    const original = { path: "parts/local-only.dat", sourceUrl: "https://library.ldraw.org/library/official/parts/local-only.dat",
      author: "Test Author", license: "CC-BY-4.0" as const, content: licensed() };
    doc.imported!.resources = { [original.path]: original };
    doc.imported!.instances[0].reference = "local-only.dat";
    const fetcher = vi.fn(() => { throw new Error("must not fetch"); }); vi.stubGlobal("fetch", fetcher);
    await resolveGeometry(doc.imported!);
    expect(fetcher).not.toHaveBeenCalled();
    expect(doc.imported!.resources[original.path]).toEqual(original);
  });
  it("rejects cycles, incomplete graphs, unsupported licenses and malformed bytes without cache admission", async () => {
    vi.stubGlobal("fetch", serve({
      "parts/cycle-root.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 cycle-root.dat"),
      "parts/incomplete-root.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 absent-child.dat"),
      "parts/license-root.dat": licensed().replace("CC BY 4.0", "CC BY 2.0"),
      "parts/malformed-root.dat": licensed("3 16 1 2 NaN"),
    }));
    for (const name of ["cycle-root", "incomplete-root", "license-root", "malformed-root"]) {
      const doc = await importLDraw(encode(ref(name + ".dat")), "bad.ldr");
      expect(getImportPartFailures(doc.imported)).toHaveLength(1);
      expect(Array.from(doc.imported!.originalBytes)).toEqual(Array.from(encode(ref(name + ".dat"))));
    }
    expect(await builderDatabase.geometrySnapshots.count()).toBe(0);
  });
  it("exhausts the bundled snapshot for dependencies even when the root already exists locally", async () => {
    const doc = await importLDraw(encode(ref("3001.dat")), "local.ldr", "ldr", undefined, { online: false });
    const model = doc.imported!;
    model.instances[0].reference = "local-with-bundled-child.dat";
    model.resources = { "parts/local-with-bundled-child.dat": {
      path: "parts/local-with-bundled-child.dat",
      sourceUrl: "https://library.ldraw.org/library/official/parts/local-with-bundled-child.dat",
      author: "Test Author", license: "CC-BY-4.0", content: licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat"),
    } };
    const fetcher = serve({}); vi.stubGlobal("fetch", fetcher);
    await resolveGeometry(model);
    expect(model.instances[0].part.status).toBe("resolved");
    expect(fetcher.mock.calls.every(([url]) => String(url).includes(manifest.url))).toBe(true);
  });
  it("loads imported geometry from the approved local bundle when Replit cannot fetch its binary asset", async () => {
    vi.stubGlobal("fetch", serve({}));
    const doc = await importLDraw(encode(ref("3001.dat")), "bundle-fallback.ldr", "ldr", undefined, { online: false });
    const model = doc.imported!;
    model.resources = {};
    model.instances[0].part.status = "missing";
    await builderDatabase.geometrySnapshots.clear();

    const fetcher = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("Worker", undefined);
    await resolveGeometry(model, { online: false });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0][0])).toContain(manifest.url);
    expect(model.instances[0].part.status).toBe("resolved");
    expect(model.resources["parts/3001.dat"]).toBeDefined();
    expect(model.issues.some(issue => issue.code === "geometry-download")).toBe(false);
  });
  it("renders an unprinted base shape when a printed BrickLink reference is unavailable", async () => {
    const original = encode(ref("bl_3070pb001.dat"));
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({
      "parts/3070.dat": licensed(),
    }, calls));
    const doc = await importLDraw(original, "printed-reference.ldr");
    const model = doc.imported!;
    const instance = model.instances[0];
    expect(instance.reference).toBe("bl_3070pb001.dat");
    expect(instance.part.status).toBe("resolved");
    expect(model.geometryFallbacks).toEqual({ "bl_3070pb001.dat": "3070.dat" });
    expect(Object.keys(model.resources)).toContain("parts/3070.dat");
    expect(compilePart(model, instance.reference, instance.colorCode)[0].positions.length).toBeGreaterThan(0);
    expect(Array.from(model.originalBytes)).toEqual(Array.from(original));
    expect(getImportPartFailures(model)).toEqual([]);
    expect(importDiagnostics(model).warnings.some(issue => issue.code === "geometry-fallback")).toBe(false);
    expect(importDiagnostics(model).information).toContainEqual(expect.objectContaining({
      code: "geometry-fallback", reference: "bl_3070pb001.dat", fallbackReference: "3070.dat",
    }));
    expect(calls).toContain("parts/bl_3070pb001.dat");
    expect(calls).toContain("parts/3070.dat");

    await saveProject(doc);
    builderDatabase.close(); await builderDatabase.open();
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("must reopen without network"); }));
    const reopened = (await loadProject(doc.id))!;
    expect(compilePart(reopened.imported!, instance.reference, instance.colorCode)[0].positions.length).toBeGreaterThan(0);
    const roundtrip = importInternal(exportInternal(reopened)).imported!;
    expect(compilePart(roundtrip, instance.reference, instance.colorCode)[0].positions.length).toBeGreaterThan(0);
  });
  it("uses a catalog-confirmed printed LDraw file before trying the unprinted base", async () => {
    const calls: string[] = [];
    const printed = licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 printed-child.dat");
    vi.stubGlobal("fetch", serve({
      "parts/25269p02.dat": printed,
      "parts/printed-child.dat": licensed(),
      "parts/25269.dat": licensed("3 16 0 0 0 40 0 0 0 40 0"),
    }, calls));
    const doc = await importLDraw(encode(ref("bl_25269pb003.dat")), "printed-reference.ldr");
    const model = doc.imported!;
    expect(model.instances[0].part.status).toBe("resolved");
    expect(model.geometryFallbacks).toEqual({ "bl_25269pb003.dat": "25269p02.dat" });
    expect(calls).toContain("parts/bl_25269pb003.dat");
    expect(calls).toContain("parts/25269p02.dat");
    expect(calls).toContain("parts/printed-child.dat");
    expect(calls).not.toContain("parts/25269.dat");
    expect(model.resources["parts/25269p02.dat"]).toMatchObject({
      sourceUrl: "https://library.ldraw.org/library/official/parts/25269p02.dat",
      author: "Test Author", license: "CC-BY-4.0", content: printed,
    });
    expect(model.resources["parts/printed-child.dat"]).toMatchObject({
      sourceUrl: "https://library.ldraw.org/library/official/parts/printed-child.dat",
      author: "Test Author", license: "CC-BY-4.0",
    });
    expect(model.retrievalSnapshots?.[0]).toMatchObject({
      roots: ["25269p02.dat"],
      graph: {
        "parts/25269p02.dat": ["parts/printed-child.dat"],
      },
    });
    expect(model.legalDocuments.some(document => document.name === "CAlicense4.txt")).toBe(true);
    expect(model.legalDocuments.some(document =>
      document.name === `ldraw-printed-bricklink-${catalogManifest.version}-Rebrickable-attribution.txt` &&
      document.content.includes("25269pr0004,LD,25269p02,True,True"),
    )).toBe(true);
    expect(importDiagnostics(model).information.some(issue => issue.code === "geometry-fallback")).toBe(false);
    const printedSurfaces = compilePart(model, "bl_25269pb003.dat", "4")
      .map(surface => [...surface.positions]);
    await saveProject(doc);
    builderDatabase.close(); await builderDatabase.open();
    const offline = vi.fn(() => { throw new Error("saved printed geometry must reopen without network"); });
    vi.stubGlobal("fetch", offline);
    const reopened = (await loadProject(doc.id))!;
    const restored = reopened.imported!;
    expect(restored.geometryFallbacks).toEqual({ "bl_25269pb003.dat": "25269p02.dat" });
    expect(restored.instances[0].reference).toBe("bl_25269pb003.dat");
    expect(compilePart(restored, restored.instances[0].reference, restored.instances[0].colorCode)
      .map(surface => [...surface.positions])).toEqual(printedSurfaces);
    expect(Object.keys(restored.resources).sort()).toEqual([
      "parts/25269p02.dat", "parts/printed-child.dat",
    ]);
    for (const [path, file] of Object.entries(model.resources)) {
      expect(restored.resources[path]).toMatchObject({
        path, sourceUrl: file.sourceUrl, author: file.author, license: file.license, content: file.content,
      });
    }
    expect(restored.retrievalSnapshots?.[0].graph).toEqual(model.retrievalSnapshots?.[0].graph);
    expect(restored.legalDocuments).toEqual(model.legalDocuments);
    expect(offline).not.toHaveBeenCalled();

    const roundtrip = importInternal(exportInternal(reopened));
    expect(roundtrip.imported?.geometryFallbacks).toEqual({ "bl_25269pb003.dat": "25269p02.dat" });
    expect(compilePart(roundtrip.imported!, "bl_25269pb003.dat", "4")
      .map(surface => [...surface.positions])).toEqual(printedSurfaces);

    const attribution = structuredClone(restored.legalDocuments);
    const renderedSurfaces: number[][][] = [];
    let partImage = "";
    const createRenderer = async (pdfDocument: typeof reopened): Promise<InstructionImageRenderer> => {
      const imported = pdfDocument.imported!;
      const surfaces = compilePart(imported, "bl_25269pb003.dat", "4");
      renderedSurfaces.push(surfaces.map(surface => [...surface.positions]));
      const vertices = surfaces.flatMap(surface => Array.from(surface.positions));
      const xs = vertices.filter((_, index) => index % 3 === 0);
      const ys = vertices.filter((_, index) => index % 3 === 1);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const scale = 240 / Math.max(maxX - minX, maxY - minY, 1);
      const polygons = surfaces.map(surface => {
        const points = Array.from({ length: surface.positions.length / 3 }, (_, index) =>
          `${8 + (surface.positions[index * 3] - minX) * scale},${248 - (surface.positions[index * 3 + 1] - minY) * scale}`,
        ).join(" ");
        return `<polygon points="${points}" fill="#e03030" stroke="#171717" stroke-width="2"/>`;
      }).join("");
      const png = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">${polygons}</svg>`)
        .render().asPng();
      const image = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
      partImage = image;
      return { image: () => image, dispose: vi.fn() };
    };
    const instructions = sourceInstructionPlan(restored);
    const standardPdf = await exportInstructionPDF(reopened, instructions, { locale: "en" }, createRenderer);
    expect(Buffer.from(standardPdf).toString("latin1")).toMatch(/\/Subtype\s*\/Image/);
    expect(renderedSurfaces.at(-1)).toEqual(printedSurfaces);
    expect(restored.legalDocuments).toEqual(attribution);

    const studioPlan = readStudioInstructions(writeStudioInstructions(instructions), instructions);
    reopened.imported!.format = "io";
    reopened.instructions = studioPlan;
    const studioPdf = await exportStudioLayoutPDF(
      reopened, studioPlan, { locale: "en" }, createRenderer, async () => partImage,
    );
    expect(Buffer.from(studioPdf).toString("latin1")).toMatch(/\/Subtype\s*\/Image/);
    expect(renderedSurfaces.at(-1)).toEqual(printedSurfaces);
    expect(restored.resources["parts/25269p02.dat"]).toMatchObject({
      author: "Test Author", license: "CC-BY-4.0",
    });
    expect(restored.legalDocuments).toEqual(attribution);
    expect(offline).not.toHaveBeenCalled();
  });
  it("uses the exact 973pb0322 print before its generic torso base", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({
      "parts/973p9y.dat": licensed(),
      "parts/973.dat": licensed("3 16 0 0 0 40 0 0 0 40 0"),
    }, calls));
    const doc = await importLDraw(encode(ref("bl_973pb0322.dat")), "printed-torso.ldr");
    const model = doc.imported!;
    expect(model.instances[0].part.status).toBe("resolved");
    expect(model.geometryFallbacks).toEqual({ "bl_973pb0322.dat": "973p9y.dat" });
    expect(calls).toContain("parts/973p9y.dat");
    expect(calls).not.toContain("parts/973.dat");
    expect(model.resources["parts/973p9y.dat"]).toMatchObject({
      sourceUrl: "https://library.ldraw.org/library/official/parts/973p9y.dat",
      author: "Test Author", license: "CC-BY-4.0",
    });
    expect(model.legalDocuments.some(document =>
      document.name === `ldraw-printed-bricklink-${catalogManifest.version}-Rebrickable-attribution.txt` &&
      document.content.includes("973pb0322,BL,973pb0322,True,True") &&
      document.content.includes("0 !KEYWORDS Bricklink 973pb0322, Set 10158"),
    )).toBe(true);
  });
  it("uses only the reviewed sprue-mark fallback for 4079b", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({ "parts/4079.dat": licensed() }, calls));
    const doc = await importLDraw(encode(ref("4079b.dat")), "molding-variant.ldr");
    expect(doc.imported!.instances[0].part.status).toBe("resolved");
    expect(doc.imported!.geometryFallbacks).toEqual({ "4079b.dat": "4079.dat" });
    expect(calls).toContain("parts/4079.dat");
  });
  it("does not strip mold-variant suffixes when the exact reference is unavailable", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({}, calls));
    const doc = await importLDraw(encode(ref("62821b.dat")), "mold-variant.ldr");
    expect(doc.imported!.instances[0].part.status).toBe("missing");
    expect(doc.imported!.geometryFallbacks).toEqual({});
    expect(calls).not.toContain("parts/62821.dat");
  });
  it("preserves BOM and CRLF in source hashes and supports in-flight deduplication", async () => {
    const text = "\uFEFF" + licensed().replaceAll("\n", "\r\n");
    const calls: string[] = [];
    vi.stubGlobal("fetch", serve({ "parts/byte-fixture.dat": text }, calls));
    const first = new OnlineGeometry({}), second = new OnlineGeometry({});
    const [a, b] = await Promise.all([first.get("parts/byte-fixture.dat"), second.get("parts/byte-fixture.dat")]);
    expect(a.content).toBe(text); expect(a.sha256).toBe(await hashBytes(encode(text)));
    // Callers share transport bytes, not necessarily the same completion millisecond.
    const { retrievedAt: firstTime, ...firstData } = a;
    const { retrievedAt: secondTime, ...secondData } = b;
    expect(firstData).toEqual(secondData);
    expect(Number.isFinite(Date.parse(firstTime!))).toBe(true);
    expect(Number.isFinite(Date.parse(secondTime!))).toBe(true);
    expect(calls.filter(p => p === "parts/byte-fixture.dat")).toHaveLength(1);
  });
  it("keeps original project and source data on quota failure while reporting the failed cache write", async () => {
    const previous = createEmptyDocument("Previous");
    await saveProject(previous);
    vi.stubGlobal("fetch", serve({ "parts/quota-root.dat": licensed() }));
    vi.spyOn(builderDatabase.geometrySnapshots, "add").mockRejectedValue(new DOMException("Quota exceeded", "QuotaExceededError"));
    const doc = await importLDraw(encode(ref("quota-root.dat")), "quota.ldr");
    expect(doc.imported!.instances[0].part.status).toBe("resolved");
    expect(doc.imported!.issues.some(i => i.code === "geometry-cache")).toBe(true);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(0);
    expect((await loadProject(previous.id))!.name).toBe("Previous");
    expect(Array.from(doc.imported!.originalBytes)).toEqual(Array.from(encode(ref("quota-root.dat"))));
  });
  it("cancels acquisition without destroying the current project or dropping original bytes, then retries", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", serve({ "parts/cancel-root.dat": licensed() }));
    const doc = await importLDraw(encode(ref("cancel-root.dat")), "cancel.ldr", "ldr", undefined, {
      signal: controller.signal, onProgress: () => controller.abort(),
    });
    expect(doc.imported!.issues.some(i => i.code === "geometry-cancelled")).toBe(true);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(0);
    const original = doc.imported!.originalBytes;
    await resolveGeometry(doc.imported!, { retry: true });
    expect(doc.imported!.instances[0].part.status).toBe("resolved");
    expect(Array.from(doc.imported!.originalBytes)).toEqual(Array.from(original));
    expect(doc.imported!.issues.some(i => i.code === "geometry-cancelled")).toBe(false);
  });
  it("gives up early without a connection and keeps the source", async () => {
    vi.stubGlobal("Worker", undefined);
    const names = (kind: string) => Array.from({ length: 30 }, (_, i) => `offline-${kind}${i}.dat`);
    const load = async (kind: string) => {
      const fetcher = vi.fn(async (input: string | URL | Request): Promise<Response> => {
        if (String(input).includes(manifest.url)) return new Response(snapshotBytes);
        throw new TypeError("Failed to fetch");
      });
      vi.stubGlobal("fetch", fetcher);
      const imported = (await importLDraw(encode(names(kind).map(ref).join("\n")), "offline.ldr")).imported!;
      return { imported, requests: fetcher.mock.calls.filter(([url]) => !String(url).includes(manifest.url)).length };
    };
    const unknown = await load("unknown");
    expect(unknown.imported.instances.map(instance => instance.part.status)).toEqual(Array(30).fill("missing"));
    expect(unknown.imported.issues.filter(issue => issue.code === "missing-part")).toHaveLength(30);
    expect(unknown.requests).toBeLessThanOrEqual(8);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect((await load("known")).requests).toBeLessThanOrEqual(4);
  });
  it("requests missing files side by side and plain part numbers only as parts", async () => {
    vi.stubGlobal("Worker", undefined);
    const calls: string[] = [];
    const files = serve({
      "parts/990001.dat": licensed("1 16 0 0 0 1 0 0 0 1 0 0 0 1 side-child.dat"), "p/side-child.dat": licensed(),
      "parts/990003.dat": licensed(),
    }, calls);
    let running = 0, most = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setTimeout(resolve, 5));
      try { return await files(input); } finally { running--; }
    }));
    const progress: number[] = [];
    const source = encode(["990001.dat", "990002.dat", "990003.dat"].map(ref).join("\n"));
    const { imported } = await importLDraw(source, "side.ldr", "ldr", source, { onProgress: value => progress.push(value.roots) });
    expect(imported!.instances.map(instance => instance.part.status)).toEqual(["resolved", "missing", "resolved"]);
    expect(most).toBeGreaterThan(1);
    expect(calls).toContain("p/side-child.dat");
    expect(calls).not.toContain("p/990002.dat");
    expect(new Set(calls).size).toBe(calls.length);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(3);
  });
  it("negative-caches a 404 and does not retry a timeout indefinitely", async () => {
    const fetcher = serve({}); vi.stubGlobal("fetch", fetcher);
    await expect(new OnlineGeometry({}).get("parts/negative-fixture.dat")).rejects.toThrow(/404/);
    const count = fetcher.mock.calls.length;
    await expect(new OnlineGeometry({}).get("parts/negative-fixture.dat")).rejects.toThrow(/404/);
    expect(fetcher.mock.calls.length).toBe(count);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("Timeout", "TimeoutError"); }));
    await expect(new OnlineGeometry({}).get("parts/timeout-fixture.dat")).rejects.toThrow(/Timeout/);
  });
});
