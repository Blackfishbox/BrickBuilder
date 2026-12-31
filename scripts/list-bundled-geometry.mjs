/**
 * List the files of the bundled geometry package, so that the import preview can
 * tell what works offline without unpacking several megabytes on a phone.
 * Run after replacing the package: node scripts/list-bundled-geometry.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";

const app = resolve(import.meta.dirname, "../artifacts/brickbuilder");
const formats = resolve(app, "src/features/formats");
const manifest = JSON.parse(await readFile(resolve(formats, "geometry-manifest.json"), "utf8"));
const { files } = JSON.parse(gunzipSync(await readFile(resolve(app, "public", manifest.url))));
const folders = {};
for (const path of files.map(file => file.path).sort()) {
  const cut = path.lastIndexOf("/");
  (folders[path.slice(0, cut)] ??= []).push(path.slice(cut + 1).replace(/\.dat$/, ""));
}
const list = Object.fromEntries(Object.entries(folders).map(([folder, names]) => [folder, names.join(" ")]));
await writeFile(resolve(formats, "bundled-geometry-files.json"),
  `${JSON.stringify({ sha256: manifest.sha256, folders: list }, null, 2)}\n`);
