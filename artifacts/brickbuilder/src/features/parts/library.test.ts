import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { gunzipSync } from "node:zlib";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builderDatabase, loadCurrentProject, saveProject } from "@/storage/database";
import { createEmptyDocument } from "@/features/editor/model";
import type { CatalogIndex } from "../catalog/data";
import { installCatalogIndex } from "../catalog/state";
import {
  getLocalPartFiles, installPackage, listInstalledPackages,
  PART_PACKAGES, searchLocalParts, validatePayload,
} from "./library";

async function packageBytes(index = 0) {
  return readFile(new URL(`../../../public/${PART_PACKAGES[index].url}`, import.meta.url));
}

function mockPackageDownload(bytes: Uint8Array) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(new Uint8Array(bytes))));
}

describe("offline LDraw packages", () => {
  beforeEach(async () => {
    await builderDatabase.open();
  });
  afterEach(async () => {
    installCatalogIndex();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await builderDatabase.delete();
  });

  it("searches confirmed mapping names but excludes ambiguous and unknown names", async () => {
    const parts = [
      {
        id: "test:confirmed-catalog", packageId: "test", ldrawId: "3001",
        name: "Local brick fixture", category: "Steine", keywords: [], file: "parts/3001.dat",
      },
      {
        id: "test:ambiguous-catalog", packageId: "test", ldrawId: "3002",
        name: "Local plate fixture", category: "Platten", keywords: [], file: "parts/3002.dat",
      },
      {
        id: "test:unknown-catalog", packageId: "test", ldrawId: "3003",
        name: "Local tile fixture", category: "Fliesen", keywords: [], file: "parts/3003.dat",
        brickLinkId: "unverified-mapping-name",
      },
      {
        id: "test:confirmed-explicit", packageId: "test", ldrawId: "3023a",
        name: "Local pin fixture", category: "Platten", keywords: [], file: "parts/3023a.dat",
      },
    ];
    const catalogIndex: CatalogIndex = {
      parts: {
        "3001": [{ rb: "confirmed-row", name: "Confirmed Catalog Name", bl: ["confirmed-id"] }],
        "3002": [{ rb: "ambiguous-row", name: "Ambiguous Catalog Name", bl: ["first-id", "second-id"] }],
      },
      colors: {},
      allColors: [],
      coverage: {
        parts: 0, colors: 0, partRows: 0, colorRows: 0,
        ldrawParts: 0, confirmedParts: 0, ambiguousParts: 0, unknownParts: 0,
        ldrawColors: 0, confirmedColors: 0, ambiguousColors: 0, unknownColors: 0,
      },
    };
    await builderDatabase.libraryParts.bulkPut(parts);
    installCatalogIndex(catalogIndex);

    expect(await searchLocalParts("Confirmed Catalog Name")).toEqual([parts[0]]);
    expect(await searchLocalParts("Ambiguous Catalog Name")).toEqual([]);
    expect(await searchLocalParts("unverified-mapping-name")).toEqual([]);
    expect(await searchLocalParts("Flat Pin")).toEqual([parts[3]]);
    expect(await searchLocalParts("3023a")).toEqual([parts[3]]);
    expect(await searchLocalParts("Local pin fixture")).toEqual([parts[3]]);
  });

  it("orders exact part-name matches before broader contains matches", async () => {
    const exact = {
      id: "test:exact-baseplate", packageId: "test", ldrawId: "exact",
      name: "Baseplate", category: "Platten", keywords: [], file: "parts/exact.dat",
    };
    const contains = {
      id: "test:contains-baseplate", packageId: "test", ldrawId: "contains",
      name: "Baseplate with Clips", category: "Platten", keywords: [], file: "parts/contains.dat",
    };
    await builderDatabase.libraryParts.bulkPut([contains, exact]);

    expect(await searchLocalParts("baseplate")).toEqual([exact, contains]);
  });

  it("ships complete packages with verified hashes, attribution, and original license headers", async () => {
    for (let index = 0; index < PART_PACKAGES.length; index++) {
      const manifest = PART_PACKAGES[index];
      const bytes = await packageBytes(index);
      expect(bytes.byteLength).toBe(manifest.bytes);
      const hash = Buffer.from(await webcrypto.subtle.digest("SHA-256", bytes)).toString("hex");
      expect(hash).toBe(manifest.sha256);
      const payload = validatePayload(JSON.parse((manifest.compression === "gzip" ? gunzipSync(bytes) : bytes).toString()), manifest);
      expect(new Set(payload.legalDocuments.map(doc => doc.name))).toEqual(new Set(["CAreadme.txt", "CAlicense4.txt"]));
      for (const file of payload.files) {
        expect(manifest.attribution).toContain(file.author);
        expect(file.content).toMatch(/0 !LICENSE Licensed under CC BY (?:2.0 and CC BY )?4.0/);
      }
      expect(payload.parts.every(part => !("brickLinkId" in part))).toBe(true);
    }
  });

  it("downloads packages separately and searches persisted parts with no network after reopening", async () => {
    mockPackageDownload(await packageBytes());
    await installPackage("ldraw-bricks");
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(PART_PACKAGES[0].url), expect.anything());
    expect((await listInstalledPackages()).map(pkg => pkg.id)).toEqual(["ldraw-bricks"]);
    expect(await searchLocalParts("", "Platten")).toHaveLength(0);
    expect(await getLocalPartFiles("ldraw-bricks")).toHaveLength(PART_PACKAGES[0].fileCount);
    builderDatabase.close();
    await builderDatabase.open();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await searchLocalParts("3001"))[0]).toMatchObject({
      id: "ldraw-bricks:3001", ldrawId: "3001", packageId: "ldraw-bricks",
    });
    expect(await searchLocalParts("bRiCk 2 x 4", "Steine")).toHaveLength(1);
    expect(await searchLocalParts("BRICK 2X4", "Steine")).toHaveLength(1);
    expect(await searchLocalParts("brick 2×4", "Steine")).toHaveLength(1);
    expect(await searchLocalParts("Stein 2 x 4", "Steine")).toHaveLength(1);
    expect(await searchLocalParts("Steine 2×4", "Steine")).toHaveLength(1);
    expect(await searchLocalParts("brick 2 x 4", "Platten")).toHaveLength(0);
    expect(await searchLocalParts("Stein 2 x 4", "Platten")).toHaveLength(0);
    expect((await listInstalledPackages())[0].legalDocuments[1].content).toContain("Attribution");
    expect(fetch).not.toHaveBeenCalled();
    mockPackageDownload(await packageBytes(1));
    await installPackage("ldraw-plates");
    expect(await searchLocalParts()).toHaveLength(12);
    expect(await searchLocalParts("Platten")).toHaveLength(6);
    expect(await searchLocalParts("Platte 2 x 2", "Platten")).toHaveLength(1);
    expect(await searchLocalParts("Fliese 2x2", "Platten")).toHaveLength(0);
    expect(await searchLocalParts("nonexistent")).toHaveLength(0);
    expect(await listInstalledPackages()).toHaveLength(2);

    const tile = {
      id: "test-tiles:tile", packageId: "test-tiles", ldrawId: "tile",
      name: "Tile 2 x 2", category: "Fliesen", keywords: [], file: "parts/tile.dat",
    };
    await builderDatabase.libraryParts.put(tile);
    expect(await searchLocalParts("Fliese 2×2", "Fliesen")).toEqual([tile]);
  });

  it("keeps existing installations and projects intact on interrupted, corrupt, or failed downloads", async () => {
    const bytes = await packageBytes();
    const project = createEmptyDocument("Nicht verlieren");
    await saveProject(project);
    mockPackageDownload(bytes);
    await installPackage("ldraw-bricks");
    mockPackageDownload(bytes.subarray(0, 100));
    await expect(installPackage("ldraw-bricks")).rejects.toThrow("Unvollständiger");
    const corrupt = new Uint8Array(bytes);
    corrupt[0] ^= 1;
    mockPackageDownload(corrupt);
    await expect(installPackage("ldraw-bricks")).rejects.toThrow("Prüfsumme");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 503 })));
    await expect(installPackage("ldraw-plates")).rejects.toThrow("503");
    mockPackageDownload(bytes);
    const controller = new AbortController();
    controller.abort();
    await expect(installPackage("ldraw-bricks", controller.signal)).rejects.toThrow();
    expect(await searchLocalParts()).toHaveLength(6);
    expect(await listInstalledPackages()).toHaveLength(1);
    expect((await loadCurrentProject())?.id).toBe(project.id);
  });

  it("retries failed requests and installs bundled packages from verified local chunks", async () => {
    const bytes = await packageBytes();
    const transientFailure = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
    vi.stubGlobal("fetch", transientFailure);

    await installPackage("ldraw-bricks");
    expect(transientFailure).toHaveBeenCalledTimes(2);
    expect(transientFailure).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(PART_PACKAGES[0].url),
      expect.objectContaining({ cache: "reload", credentials: "same-origin" }),
    );
    expect(await searchLocalParts()).toHaveLength(PART_PACKAGES[0].partCount);

    const persistentFailure = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", persistentFailure);
    await installPackage("ldraw-bricks");
    expect(persistentFailure).toHaveBeenCalledTimes(2);
    expect(await searchLocalParts()).toHaveLength(PART_PACKAGES[0].partCount);

    const platesFailure = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", platesFailure);
    await installPackage("ldraw-plates");
    expect(platesFailure).toHaveBeenCalledTimes(2);
    expect(await searchLocalParts()).toHaveLength(12);

    const binaryFailure = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", binaryFailure);
    await installPackage("ldraw-default-bricks");
    expect(binaryFailure).toHaveBeenCalledTimes(2);
    expect(await searchLocalParts()).toHaveLength(48);
  });

  it("rolls back all package changes when IndexedDB fails mid-transaction", async () => {
    mockPackageDownload(await packageBytes());
    await installPackage("ldraw-bricks");
    const before = await getLocalPartFiles("ldraw-bricks");
    vi.spyOn(builderDatabase.libraryFiles, "bulkPut").mockRejectedValueOnce(new Error("QuotaExceededError"));
    await expect(installPackage("ldraw-bricks")).rejects.toThrow("QuotaExceededError");
    expect(await searchLocalParts()).toHaveLength(6);
    expect(await getLocalPartFiles("ldraw-bricks")).toEqual(before);
    expect(await listInstalledPackages()).toHaveLength(1);
  });

  it("rejects wrong package identities, unknown licenses and missing dependencies", async () => {
    const payload = JSON.parse((await packageBytes()).toString());
    expect(() => validatePayload({ ...payload, id: "other" }, PART_PACKAGES[0])).toThrow();
    const invalidLicense = structuredClone(payload);
    invalidLicense.files[0].license = "proprietary";
    expect(() => validatePayload(invalidLicense, PART_PACKAGES[0])).toThrow();
    const missing = structuredClone(payload);
    missing.files[0].content += "\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 missing.dat\n";
    expect(() => validatePayload(missing, PART_PACKAGES[0])).toThrow("Fehlendes Unterteil");
    expect(() => validatePayload({ ...payload, legalDocuments: [] }, PART_PACKAGES[0])).toThrow("Lizenztext");
    await expect(installPackage("unknown")).rejects.toThrow("Unbekanntes");
  });

  it("upgrades v1 storage without losing a project or its active selection", async () => {
    await builderDatabase.delete();
    const oldDatabase = new Dexie("brickbuilder-mobile");
    oldDatabase.version(1).stores({ projects: "id, name, updatedAt", metadata: "key" });
    const project = createEmptyDocument("Vor dem Upgrade");
    await oldDatabase.table("projects").put(project);
    await oldDatabase.table("metadata").put({ key: "activeProjectId", value: project.id });
    oldDatabase.close();
    await builderDatabase.open();
    expect((await loadCurrentProject())?.id).toBe(project.id);
    expect(await listInstalledPackages()).toEqual([]);
  });
});
