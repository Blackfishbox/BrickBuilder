import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import manifest from "./catalog-manifest.json" with { type: "json" };
import { readVerifiedCatalog } from "./catalog-snapshot.ts";

test("reads and integrity-checks the pinned catalog directly from the development checkout", async () => {
  const path = resolve(process.cwd(),
    `../brickbuilder-mobile/snapshots/catalog-${manifest.sha256}.bin`);
  const bytes = await readVerifiedCatalog(path, manifest);
  assert.equal(bytes.length, 2_183_934);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.sha256);
});

test("rejects local catalog snapshots with the wrong size or digest", async () => {
  const folder = await mkdtemp(resolve(tmpdir(), "brickbuilder-catalog-"));
  const path = resolve(folder, "catalog.bin");
  try {
    await writeFile(path, Buffer.from("wrong bytes"));
    await assert.rejects(readVerifiedCatalog(path, manifest), /integrity check failed/);
    const bytes = Buffer.from("valid fixture");
    await assert.rejects(readVerifiedCatalog(bytes, { bytes: bytes.length, sha256: "0".repeat(64) }),
      /integrity check failed/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
