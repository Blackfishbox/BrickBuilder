import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { candidates, dependencies } from "@workspace/ldraw-source";
import { expect, it } from "vitest";
import list from "./bundled-geometry-files.json";
import { bundledGeometryPaths } from "./bundled-geometry";
import manifest from "./geometry-manifest.json";

it("lists exactly the files of the bundled package, all with their dependencies", async () => {
  // Outdated? Run: node scripts/list-bundled-geometry.mjs
  expect(list.sha256).toBe(manifest.sha256);
  const { files } = JSON.parse(gunzipSync(readFileSync(`public/${manifest.url}`)).toString()) as {
    files: { path: string; content: string }[];
  };
  const paths = await bundledGeometryPaths();
  expect(paths.size).toBe(manifest.fileCount);
  expect(files.filter(file => !paths.has(file.path))).toEqual([]);
  const incomplete = files.filter(file =>
    dependencies(file.content).some(reference => !candidates(reference).some(path => paths.has(path))));
  expect(incomplete.map(file => file.path)).toEqual([]);
}, 30_000);
