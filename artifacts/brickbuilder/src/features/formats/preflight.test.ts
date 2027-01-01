import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preflightIO } from "./io/import";
import { preflightLDraw } from "./ldraw/import";
import { preflightModelFile } from "./adapters";
import { IO_GEOMETRY_LIMITS } from "./io/assemblies";
import { inspectZip, writeZip } from "./zip";
import { localizedImportError } from "./issue-message";
import { translate } from "@/i18n/messages";
import { builderDatabase } from "@/storage/database";

const encode = (text: string) => new TextEncoder().encode(text);
const ref = (part: string, color = "4") => `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 ${part}`;

beforeEach(async () => { await builderDatabase.open(); });

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await builderDatabase.delete();
});

describe("model import preflight without geometry resolution", () => {
  it("inspects valid LDR and MPD files without fetching geometry", async () => {
    const fetchSpy = vi.fn(() => { throw new Error("preflight must not fetch geometry"); });
    vi.stubGlobal("fetch", fetchSpy);

    const ldrBytes = encode(`0 Synthetic LDR\n${ref("3001.dat")}\n${ref("3001.dat", "14")}\n${ref("3003.dat")}`);
    const ldr = await preflightLDraw(ldrBytes, "house.ldr", "ldr");
    expect(ldr).toMatchObject({
      format: "ldr",
      fileName: "house.ldr",
      fileSizeBytes: ldrBytes.byteLength,
      instanceCount: 3,
      uniquePartCount: 2,
      locallyAvailablePartCount: 2,
      requiresOnlineLookupPartCount: 0,
      submodelCount: 1,
      issues: [],
    });

    const mpdBytes = encode([
      "0 FILE main.ldr",
      ref("sub.ldr"),
      "3 16 0 0 0 10 0 0 0 10 0",
      "0 FILE sub.ldr",
      ref("3022.dat"),
    ].join("\n"));
    const mpd = await preflightLDraw(mpdBytes, "multi.mpd", "mpd");
    expect(mpd).toMatchObject({
      format: "mpd",
      fileName: "multi.mpd",
      fileSizeBytes: mpdBytes.byteLength,
      instanceCount: 1,
      uniquePartCount: 1,
      locallyAvailablePartCount: 1,
      requiresOnlineLookupPartCount: 0,
      submodelCount: 2,
    });
    expect(mpd.issues.map(issue => issue.code)).toContain("line-3");
    expect(fetchSpy).not.toHaveBeenCalled();

    const jsonFile = new File(["{}"], "backup.json", { type: "application/json" });
    expect(await preflightModelFile(jsonFile)).toBeNull();
  });

  it("summarizes IO archive contents, embedded assemblies and non-model entries without fetching geometry", async () => {
    const fetchSpy = vi.fn(() => { throw new Error("preflight must not fetch geometry"); });
    vi.stubGlobal("fetch", fetchSpy);

    const assembly = `0 FILE group.dat\n0 CustomBrick\n${ref("11211.dat")}\n${ref("3001.dat", "14")}`;
    const bytes = writeZip({
      "model.ldr": encode(ref("group.dat")),
      "model.ins": encode('{"pages":[]}'),
      "CustomParts/group.dat": encode(assembly),
      "CustomParts/mesh.dat": encode("0 Custom mesh\n3 16 0 0 0 10 0 0 0 10 0"),
      "thumbnail.png": encode("png-placeholder"),
    });

    const entries = inspectZip(bytes, { studioEncryption: true });
    expect(entries.map(entry => entry.name)).toHaveLength(5);

    const summary = await preflightIO(bytes, "studio-model.io");
    expect(summary).toMatchObject({
      format: "io",
      fileName: "studio-model.io",
      fileSizeBytes: bytes.byteLength,
      instanceCount: 2,
      uniquePartCount: 2,
      locallyAvailablePartCount: 2,
      requiresOnlineLookupPartCount: 0,
      submodelCount: 2,
      issues: [],
      archive: {
        entryCount: 5,
        hasInstructions: true,
        instructionsSkipped: false,
        customPartCount: 2,
        embeddedAssemblyCount: 1,
        skippedCustomPartCount: 0,
        otherEntryCount: 1,
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports IO embedded-geometry and instruction limit skips before geometry loading", async () => {
    const bytes = writeZip({
      "model.ldr": encode(ref("oversized.dat")),
      "model.ins": new Uint8Array(IO_GEOMETRY_LIMITS.instructionsBytes + 1),
      "CustomParts/oversized.dat": new Uint8Array(IO_GEOMETRY_LIMITS.perFileBytes + 1),
    });

    const summary = await preflightIO(bytes, "limits.io");
    expect(summary.archive).toMatchObject({
      hasInstructions: true,
      instructionsSkipped: true,
      customPartCount: 1,
      skippedCustomPartCount: 1,
    });
    expect(summary.issues).toContainEqual(expect.objectContaining({
      code: "io-geometry-file-limit",
      reference: "oversized.dat",
    }));
    expect(summary.issues).toContainEqual(expect.objectContaining({
      code: "io-instructions-limit",
    }));
  }, 30_000);

  it("counts only locally complete dependency closures without network access or database writes", async () => {
    const root = `0 Part\n${ref("child.dat")}`;
    const child = "0 Child\n3 16 0 0 0 10 0 0 0 10 0";
    await builderDatabase.libraryFiles.add({
      id: "fixture:parts/3001.dat", packageId: "fixture",
      path: "parts/3001.dat", sourceUrl: "https://library.ldraw.org/library/official/parts/3001.dat",
      author: "Fixture", license: "CC0-1.0", content: root,
    });
    await builderDatabase.geometrySnapshots.add({
      version: 1, id: "fixture-snapshot", createdAt: "2026-01-01T00:00:00.000Z",
      roots: ["3001.dat"], graph: { "parts/3001.dat": ["parts/child.dat"], "parts/child.dat": [] },
      files: [{
        path: "parts/child.dat", sourceUrl: "https://library.ldraw.org/library/official/parts/child.dat",
        author: "Fixture", license: "CC0-1.0", content: child,
      }],
      legalDocuments: [],
    });
    const fetchSpy = vi.fn(() => { throw new Error("preflight must not fetch geometry"); });
    vi.stubGlobal("fetch", fetchSpy);
    const source = encode(`${ref("3001.dat")}\n${ref("3001.dat", "14")}\n${ref("4000.dat")}`);
    const beforeFiles = await builderDatabase.libraryFiles.count();
    const beforeSnapshots = await builderDatabase.geometrySnapshots.count();
    const summary = await preflightLDraw(source, "mixed.ldr", "ldr");
    expect(summary).toMatchObject({
      uniquePartCount: 2,
      locallyAvailablePartCount: 1,
      requiresOnlineLookupPartCount: 1,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await builderDatabase.libraryFiles.count()).toBe(beforeFiles);
    expect(await builderDatabase.geometrySnapshots.count()).toBe(beforeSnapshots);
  });

  it("counts IO CustomParts as locally available geometry", async () => {
    const assembly = `0 FILE group.dat\n0 CustomBrick\n${ref("mesh.dat")}\n${ref("3001.dat")}`;
    const bytes = writeZip({
      "model.ldr": encode(ref("group.dat")),
      "CustomParts/group.dat": encode(assembly),
      "CustomParts/mesh.dat": encode("0 Project mesh\n3 16 0 0 0 10 0 0 0 10 0"),
    });
    const summary = await preflightIO(bytes, "embedded.io");
    expect(summary).toMatchObject({
      uniquePartCount: 2,
      locallyAvailablePartCount: 2,
      requiresOnlineLookupPartCount: 0,
    });
  });

  it("reports a large-model advisory at 1,000 or more instances", async () => {
    const lines = Array.from({ length: 1000 }, () => ref("3001.dat")).join("\n");
    const summary = await preflightLDraw(encode(lines), "large.ldr", "ldr");
    expect(summary.instanceCount).toBe(1000);
    expect(summary.issues).toContainEqual(expect.objectContaining({
      code: "preflight-large-model",
      count: 1000,
    }));
  });

  it("rejects malformed files and localizes errors in German and English", async () => {
    const badZip = new File([encode("not a zip")], "broken.io");
    await expect(preflightModelFile(badZip)).rejects.toThrow(/ZIP/);

    const missingModel = writeZip({ "other.txt": encode("hello") });
    await expect(preflightIO(missingModel, "missing-model.io")).rejects.toThrow(/model\.ldr/);

    const cyclic = encode("0 FILE a\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a");
    await expect(preflightLDraw(cyclic, "cycle.mpd", "mpd")).rejects.toThrow(/Zykl/);

    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x00, 0x80]);
    const utf8Error = await preflightLDraw(invalidUtf8, "binary.ldr", "ldr").catch(error => error);
    expect(localizedImportError(utf8Error, (id, values) => translate("de", id, values))).toBe("Der Text in der Datei lässt sich nicht lesen.");
    expect(localizedImportError(utf8Error, (id, values) => translate("en", id, values))).toBe("The text in the file cannot be read.");

    const missingErr = new Error("IO-Variante ohne model.ldr wird nicht unterstützt.");
    expect(localizedImportError(missingErr, (id, values) => translate("en", id, values)))
      .toBe("This IO file does not contain model.ldr and is not supported.");
    expect(localizedImportError(missingErr, (id, values) => translate("de", id, values)))
      .toBe("IO-Variante ohne model.ldr wird nicht unterstützt.");
  });
});
