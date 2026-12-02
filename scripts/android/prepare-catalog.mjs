import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function verifyCatalog(bytes, manifest) {
  if (bytes.length !== manifest.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== manifest.sha256) {
    throw new Error("Reviewed catalog integrity mismatch: check the snapshot and manifest.");
  }
  return bytes;
}

export async function prepareCatalog(root, output) {
  const app = resolve(root, "artifacts/brickbuilder-mobile");
  const manifest = JSON.parse(await readFile(resolve(app, "src/features/catalog/manifest.json"), "utf8"));
  if (!/^[a-f0-9]{64}$/.test(manifest.sha256)) throw new Error("Invalid catalog digest.");
  const bytes = verifyCatalog(
    await readFile(resolve(app, "snapshots", `catalog-${manifest.sha256}.bin`)), manifest,
  );
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, bytes);
  console.log(`Prepared reviewed offline catalog: ${bytes.length} bytes, SHA-256 ${manifest.sha256}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  await prepareCatalog(root, resolve(process.env.ANDROID_CATALOG_PATH ||
    resolve(root, "generated-artifacts/android-inputs/catalog.bin")));
}
