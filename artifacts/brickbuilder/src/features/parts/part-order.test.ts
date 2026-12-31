import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import evidenceManifest from "../catalog/color-evidence-manifest.json";
import { COMMON_PARTS, partOrder } from "./part-order";

it("lists common parts by the number of colors in the color evidence", () => {
  const evidence = JSON.parse(gunzipSync(readFileSync(resolve("public", evidenceManifest.url))).toString()) as {
    ldParts: [string, string][]; pairs: Record<string, string[]>;
  };
  const colors = new Map<string, number>();
  for (const [id, part] of evidence.ldParts) {
    colors.set(id, Math.max(colors.get(id) ?? 0, evidence.pairs[part]?.length ?? 0));
  }
  const counts = COMMON_PARTS.map(id => colors.get(id === "3023" ? "3023b" : id) ?? 0);
  expect(counts).toEqual([...counts].sort((a, b) => b - a));
  expect(Math.min(...counts)).toBeGreaterThanOrEqual(20);
  expect(new Set(COMMON_PARTS).size).toBe(COMMON_PARTS.length);
});

it("puts every other part after the common ones", () => {
  expect(partOrder("3001")).toBe(0);
  expect(partOrder("69962")).toBe(COMMON_PARTS.length);
});
