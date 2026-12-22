import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { gunzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Matrix4 } from "three";
import { createEmptyDocument, type Brick } from "../editor/model";
import { builderDatabase, createImportedProject, loadCurrentProject, loadProject, saveProject } from "@/storage/database";
import { activeNativeBrickConnections } from "../connections/engine";
import { connectionFixture, partLine } from "../connections/fixtures";
import { affine } from "../connections/description";
import type { ImportedModel } from "./types";
import { importIO } from "./io/import";
import { importLDraw } from "./ldraw/import";
import { parseLDraw, multiply, IDENTITY } from "./ldraw/parser";
import { readZip, writeZip } from "./zip";
import { importInternal, exportInternal } from "./internal/adapter";
import { exportLDR } from "./ldraw/export";
import { exportMPD } from "./mpd/export";
import { exportIO } from "./io/export";
import { compilePart, worldMatrix } from "../engine/ldraw-geometry";
import { resolveColor } from "./colors";
import manifest from "./geometry-manifest.json";

const encode = (s: string) => new TextEncoder().encode(s);
const ref = "1 4 10 20 30 1 0 0 0 1 0 0 0 1 3001.dat";
// Use a part in the reviewed import snapshot; 3001 requires the optional bricks package.
const syntheticIO = () => writeZip({ "model.ldr": encode(`0 FILE main.ldr\n${ref.replace("3001.dat", "11211.dat")}`) });
describe("bounded ZIP and model parser", () => {
  it("roundtrips stored/deflated data and rejects corrupt CRC, encryption and unsafe paths", () => {
    const bytes = writeZip({ "model.ldr": encode(ref) });
    expect(new TextDecoder().decode(readZip(bytes)["model.ldr"])).toBe(ref);
    expect(() => readZip(writeZip({ "../model.ldr": encode(ref) }))).toThrow(/Pfad/);
    expect(() => readZip(writeZip({ "model.ldr": encode(ref), "MODEL.LDR": encode(ref) }))).toThrow(/Pfad/);
    const encrypted = bytes.slice();
    encrypted[6] |= 1;
    expect(() => readZip(encrypted)).toThrow();
    const corrupt = bytes.slice();
    const view = new DataView(corrupt.buffer);
    for (let i = 0; i < corrupt.length - 4; i++) {
      if (view.getUint32(i, true) === 0x02014b50) { corrupt[i + 16] ^= 1; break; }
    }
    expect(() => readZip(corrupt)).toThrow(/Prüfsumme/);
    expect(() => readZip(bytes.subarray(0, bytes.length - 1))).toThrow();
    expect(() => readZip(new Uint8Array(33 * 1024 * 1024))).toThrow(/Größe/);
  });
  it("preserves submodel names, inheritance, reflection, shear and translation", () => {
    const parsed = parseLDraw(`0 FILE main.ldr
1 72 10 20 30 1 0.5 0 0 -1 0 0 0 2 child with spaces.ldr
0 FILE child with spaces.ldr
1 16 4 5 6 0 0 1 0 1 0 -1 0 0 3001.dat`);
    expect(parsed.instances).toHaveLength(1);
    const instance = parsed.instances[0];
    expect(instance.colorCode).toBe("72");
    expect(instance.matrix).toEqual([0, 0.5, 1, 16.5, 0, -1, 0, 15, -2, 0, 0, 42]);
    expect(instance.sourcePath).toContain("child with spaces.ldr");
    expect(multiply(IDENTITY, instance.matrix)).toEqual(instance.matrix);
    expect(worldMatrix(instance.matrix).elements[13]).toBe(-0.75);
  });
  it("rejects cycles, malformed matrices, empty files and excessive expansion", () => {
    expect(() => parseLDraw("0 FILE a\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a")).toThrow(/Zykl/);
    expect(() => parseLDraw(ref.replace("10", "NaN"))).toThrow(/Matrix/);
    expect(() => parseLDraw("0 empty")).toThrow(/keine Teile/);
    expect(() => parseLDraw(Array(10002).fill(ref).join("\n"))).toThrow(/10.000/);
    const lines = Array.from({ length: 50 }, (_, n) => `0 FILE m${n}\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 m${n + 1}`).join("\n");
    expect(() => parseLDraw(lines)).toThrow(/tief/);
  });
});

describe("geometry, formats and storage", () => {
  beforeEach(async () => {
    await builderDatabase.open();
    const bytes = await readFile(new URL(`../../../public/${manifest.url}`, import.meta.url));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(bytes))));
  });
  afterEach(async () => {
    vi.unstubAllGlobals(); vi.restoreAllMocks();
    await builderDatabase.delete();
  });
  it("ships a checksum-pinned, recursively complete, credited geometry snapshot", async () => {
    const bytes = await readFile(new URL(`../../../public/${manifest.url}`, import.meta.url));
    expect(bytes.length).toBe(manifest.bytes);
    expect(Buffer.from(await webcrypto.subtle.digest("SHA-256", bytes)).toString("hex")).toBe(manifest.sha256);
    const snapshot = JSON.parse(new TextDecoder().decode(gunzipSync(bytes)));
    expect(snapshot.parts).toHaveLength(manifest.partCount);
    expect(snapshot.files).toHaveLength(manifest.fileCount);
    for (const file of snapshot.files) {
      expect(file.author.length).toBeGreaterThan(0);
      expect([
        `https://library.ldraw.org/library/official/${file.path}`,
        `https://library.ldraw.org/library/unofficial/${file.path}`,
      ]).toContain(file.sourceUrl);
      expect(file.content).toMatch(/0 !LICENSE Licensed under CC (?:BY (?:2\.0 and CC BY )?4\.0|0) : see CAreadme.txt/);
    }
    expect(snapshot.legalDocuments.some((doc: { name: string }) => doc.name === "CAlicense4.txt")).toBe(true);
  });
  it("keeps old projects and active pointer untouched on parse/storage failure, saves and reopens offline", async () => {
    const previous = createEmptyDocument("Unverändert");
    await saveProject(previous);
    await expect(importIO(encode("broken"), "bad.io")).rejects.toThrow();
    expect((await loadCurrentProject())?.id).toBe(previous.id);
    const imported = await importIO(syntheticIO(), "synthetic.io");
    const fail = vi.spyOn(builderDatabase.metadata, "put").mockRejectedValueOnce(new Error("quota"));
    await expect(createImportedProject(previous, imported)).rejects.toThrow("quota");
    expect(await loadProject(imported.id)).toBeNull();
    expect((await loadCurrentProject())?.id).toBe(previous.id);
    fail.mockRestore();
    await createImportedProject(previous, imported);
    expect((await loadProject(previous.id))?.name).toBe("Unverändert");
    builderDatabase.close();
    await builderDatabase.open();
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("offline"); }));
    const reopened = await loadCurrentProject();
    expect(reopened?.imported).toEqual(imported.imported);
    expect(compilePart(reopened!.imported!, imported.imported!.instances[0].reference, "0").length).toBeGreaterThan(0);
  });
  it("keeps legacy pin IDs and exclusive connector ownership after browser storage reload", async () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const offsetPinMatrix = (offset: number) => {
      const matrix = pinMatrix.clone();
      matrix.elements[12] += offset;
      return affine(matrix);
    };
    const fixture = connectionFixture(Array.from({ length: 4 }, () => partLine("2780")).join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const legacyPins = fixture.instances.map((instance, index) => {
      const { sourceOccurrence: _sourceOccurrence, ...legacyPin } = instance;
      const ids = ["legacy-pin-a", "legacy-pin-b", "legacy-pin-nearby", "legacy-pin-available"];
      const offsets = [0, 0, 1, 100];
      return {
        ...legacyPin,
        id: ids[index],
        matrix: offsetPinMatrix(offsets[index]),
        part: { ...instance.part, status: "missing" as const },
      };
    });
    const imported: ImportedModel = {
      ...fixture,
      // Put the duplicate and available pins first to ensure ownership comes
      // from stable occurrence IDs, not the saved instance order.
      instances: [legacyPins[1], legacyPins[3], legacyPins[2], legacyPins[0]],
    };
    const bricks: Brick[] = [
      { id: "first-native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-pin", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    const project = { ...createEmptyDocument("Legacy pin ownership"), imported, bricks };
    const expectedIds = imported.instances.map(instance => instance.id);

    await saveProject(project);
    builderDatabase.close();
    await builderDatabase.open();
    const reopened = await loadProject(project.id);
    expect(reopened?.imported).toBeDefined();
    const reopenedModel = reopened!.imported!;
    expect(reopenedModel.instances.map(instance => instance.id)).toEqual(expectedIds);
    expect(reopenedModel.instances.every(instance => instance.sourceOccurrence === undefined)).toBe(true);

    const ownership = new Map(reopenedModel.instances.map(instance => [
      instance.id,
      activeNativeBrickConnections(reopenedModel, instance.id, reopened!.bricks),
    ]));
    expect(ownership.get("legacy-pin-a")).toEqual(["first-native-pin"]);
    expect(ownership.get("legacy-pin-b")).toEqual([]);
    expect(ownership.get("legacy-pin-nearby")).toEqual([]);
    expect(ownership.get("legacy-pin-available")).toEqual(["second-native-pin"]);
    for (const nativeId of ["first-native-pin", "second-native-pin"]) {
      expect(reopenedModel.instances.filter(instance =>
        ownership.get(instance.id)?.includes(nativeId),
      )).toHaveLength(1);
    }
  });
  it("retains missing references/colors without replacements or data loss; no download is required to reopen JSON", async () => {
    const doc = await importLDraw(encode(ref.replace("4 10", "987654 10").replace("3001.dat", "unknown.dat")), "unknown.ldr");
    expect(doc.imported?.instances).toHaveLength(1);
    expect(doc.imported?.instances[0].part.status).toBe("missing");
    expect(doc.imported?.instances[0].color).toBeUndefined();
    expect(doc.imported?.issues.map(i => i.code)).toContain("missing-color");
    const json = exportInternal(doc);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("offline"); }));
    const reopened = importInternal(json);
    expect(reopened.id).not.toBe(doc.id);
    expect(reopened.imported?.instances[0].reference).toBe("unknown.dat");
    expect(reopened.imported?.instances[0].colorCode).toBe("987654");
    expect(reopened.imported?.originalBytes).toEqual(doc.imported?.originalBytes);
  });
  it("retains conflicting evidence but leaves the BrickLink ID empty independently of geometry", async () => {
    const { BRICKLINK_EVIDENCE } = await import("../parts/bricklink-evidence");
    await builderDatabase.libraryParts.put({
      id: "test:60897", packageId: "test", ldrawId: "60897", name: "Clip", category: "",
      keywords: [], file: "parts/60897.dat",
      mappings: [{ ...BRICKLINK_EVIDENCE.find(e => e.ldrawId === "60897")!, brickLinkId: "4085x" }],
    });
    const doc = await importLDraw(encode(ref.replace("3001.dat", "60897.dat")), "conflict.ldr");
    expect(doc.imported?.instances[0].part).toMatchObject({ status: "resolved", mapping: { status: "ambiguous" } });
    expect(doc.imported?.instances[0].part.brickLinkId).toBeUndefined();
    expect(doc.imported?.issues.some(i => i.code === "ambiguous-bl-part")).toBe(true);
    const reopened = importInternal(exportInternal(doc));
    expect(reopened.imported?.instances[0].part).toEqual(doc.imported?.instances[0].part);
  });
  it("roundtrips a self-authored model through JSON/LDR/MPD/minimal IO without private uploads", async () => {
    const doc = await importIO(syntheticIO(), "synthetic.io");
    expect(doc.imported?.instances).toHaveLength(1);
    expect(doc.imported?.instances[0].part.status).toBe("resolved");
    expect(compilePart(doc.imported!, "11211.dat", "4").length).toBeGreaterThan(0);
    const expected = doc.imported!.instances.map(i => [i.reference, i.colorCode, i.matrix]);
    const json = importInternal(exportInternal(doc));
    expect(json.imported?.resources).toEqual(doc.imported?.resources);
    expect(json.imported?.instances.map(i => [i.reference, i.colorCode, i.matrix])).toEqual(expected);
    expect(parseLDraw(new TextDecoder().decode(exportLDR(doc))).instances.map(i => [i.reference, i.colorCode, i.matrix])).toEqual(expected);
    expect(new TextDecoder().decode(exportMPD(doc))).toBe(doc.imported?.sourceText);
    const io = await importIO(exportIO(doc), "synthetic-roundtrip.io");
    expect(io.imported?.instances.map(i => [i.reference, i.colorCode, i.matrix])).toEqual(expected);
    expect(() => importInternal(encode('{"schemaVersion":2}'))).toThrow();
    expect(() => importInternal(encode(JSON.stringify({ ...createEmptyDocument(), bricks: [{ type: "fake" }] })))).toThrow();
  });
  it("does not confuse LDraw, Studio and BrickLink color namespaces", () => {
    expect(resolveColor("0")?.brickLinkId).toBe(11);
    expect(resolveColor("72")?.brickLinkId).toBe(85);
    expect(resolveColor("179")?.name).toBe("Pearl_Silver");
    expect(resolveColor("47")?.alpha).toBe(128);
    expect(resolveColor("16")).toBeUndefined();
    expect(resolveColor("0x2FF00AA")?.hex).toBe("#FF00AA");
  });
});
