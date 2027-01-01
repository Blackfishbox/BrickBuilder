import { expect, it } from "vitest";
import { RELEASES, mergeReleases, type Release } from "./releases";

const release = (versionCode: number, note: string): Release =>
  ({ version: `1.0.${versionCode}`, versionCode, date: "2027-01-01T00:00:00Z", de: [note], en: [note] });

it("lists every release once, newest first, and prefers the later list", () => {
  expect(mergeReleases([release(3, "old"), release(1, "first")], [release(4, "new"), release(3, "corrected")]))
    .toEqual([release(4, "new"), release(3, "corrected"), release(1, "first")]);
});

it("contains the releases from the first version on", () => {
  expect(RELEASES.length).toBeGreaterThanOrEqual(34);
  expect(RELEASES.at(-1)?.version).toBe("1.0.0");
});
