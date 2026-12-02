/** Explicit maintenance command; uploads approved public data, never app deployments. */
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import manifest from "./lib/catalog-manifest.json";
import { approvedSnapshot } from "./lib/ldraw-snapshot";
import { ldrawStorage } from "./lib/ldraw-storage";
import { logger } from "./lib/logger";

const root = new URL("../../brickbuilder-mobile/snapshots/", import.meta.url);
const bytes = await readFile(new URL(`catalog-${manifest.sha256}.bin`, root));
if (bytes.length !== manifest.bytes || createHash("sha256").update(bytes).digest("hex") !== manifest.sha256) throw new Error("Unapproved catalog bytes");
const bucket = ldrawStorage.bucket(approvedSnapshot.bucket);
await bucket.file(manifest.object).save(bytes, { resumable: false, contentType: "application/octet-stream" });
const [verified] = await bucket.file(manifest.object).download();
if (createHash("sha256").update(verified).digest("hex") !== manifest.sha256) throw new Error("Stored snapshot mismatch");
logger.info({ version: manifest.version, sha256: manifest.sha256, bytes: bytes.length }, "Catalog uploaded and verified");
