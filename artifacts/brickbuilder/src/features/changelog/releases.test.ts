import { expect, it } from "vitest";
import { RELEASES, mergeReleases, releasesByDay, type Release } from "./releases";

const release = (versionCode: number, note: string): Release =>
  ({ version: `1.0.${versionCode}`, versionCode, date: "2027-01-01T00:00:00Z", de: [note], en: [note] });

it("lists every release once, newest first, and prefers the later list", () => {
  expect(mergeReleases([release(3, "old"), release(1, "first")], [release(4, "new"), release(3, "corrected")]))
    .toEqual([release(4, "new"), release(3, "corrected"), release(1, "first")]);
});

it("lists all changes of one day under its highest version", () => {
  const on = (versionCode: number, date: string, ...notes: string[]): Release =>
    ({ ...release(versionCode, ""), date, de: notes, en: notes });
  const days = releasesByDay([
    on(7, "2027-01-02T09:00:00Z", "seven"), on(6, "2027-01-01T20:00:00Z", "six", "shared"),
    on(4, "2027-01-01T08:00:00Z", "shared", "four"), on(5, "2027-01-01T12:00:00Z", "five"),
  ], date => date.toISOString().slice(0, 10));
  expect(days.map(({ version, de }) => [version, de])).toEqual([
    ["1.0.7", ["seven"]], ["1.0.6", ["six", "shared", "five", "four"]],
  ]);
});

it("contains the releases from the first version on", () => {
  expect(RELEASES.length).toBeGreaterThanOrEqual(34);
  expect(RELEASES.at(-1)?.version).toBe("1.0.0");
});
