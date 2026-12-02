import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { prepareCatalog, verifyCatalog } from "./prepare-catalog.mjs";

test("rejects truncated and modified catalogs before writing native inputs", () => {
  const bytes = Buffer.from("reviewed snapshot");
  const manifest = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  assert.equal(verifyCatalog(bytes, manifest), bytes);
  assert.throws(() => verifyCatalog(bytes.subarray(1), manifest), /integrity mismatch/);
  assert.throws(() => verifyCatalog(Buffer.alloc(bytes.length), manifest), /integrity mismatch/);
});

test("prepares the pinned repository snapshot without any server download", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const temporary = await mkdtemp(resolve(tmpdir(), "brickbuilder-catalog-"));
  try {
    const output = resolve(temporary, "nested/catalog.bin");
    await prepareCatalog(root, output);
    const manifest = JSON.parse(await readFile(resolve(root,
      "artifacts/brickbuilder-mobile/src/features/catalog/manifest.json"), "utf8"));
    assert.equal((await readFile(output)).length, manifest.bytes);
    verifyCatalog(await readFile(output), manifest);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
