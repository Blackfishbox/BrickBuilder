import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { laterReleases } from "./changelog.mjs";

const env = { GITHUB_REPOSITORY: "owner/repository" };
const committed = [{ version: "1.0.10", versionCode: 10, date: "2026-01-01T00:00:00Z", de: ["Alt."], en: ["Old."] }];
const sha = number => String(number).padStart(40, "0");

/** Workflow runs with the commits `sha(run number)`; only the listed ones reached production. */
function api(runNumbers, published) {
  return async url => ({ ok: true, json: async () => url.pathname.endsWith("/jobs")
    ? { jobs: [{ name: "Publish production release", completed_at: `2026-02-${url.pathname.split("/").at(-2)}T08:00:00Z`,
      conclusion: published.includes(Number(url.pathname.split("/").at(-2))) ? "success" : "skipped" }] }
    : { workflow_runs: runNumbers.map(number => ({
      id: number, run_number: number, name: "Build Android App and Deploy to Google Play Store",
      status: "completed", conclusion: "success", head_sha: sha(number),
    })) } });
}

function history(ranges) {
  return (...args) => {
    const range = args.find(argument => argument.includes(".."));
    assert.ok(range in ranges, `Unexpected range ${range}`);
    return ranges[range].map((message, index) => `${sha(index + 90)}\0${message}\0`).join("");
  };
}

test("adds later releases and the release being built, newest first", async () => {
  const entries = await laterReleases(committed, env, {
    fetchImpl: api([14, 13, 12, 11, 10, 9], [13, 11, 10, 9]),
    current: { version: "1.0.15", versionCode: 15, date: "2026-02-15T09:00:00Z", supplements: { de: "Von Hand.", en: "By hand." } },
    git: history({
      [`${sha(13)}..HEAD`]: ["New\n\nRelease-Notes-DE: Neu.\nRelease-Notes-EN: New."],
      [`${sha(11)}..${sha(13)}`]: [
        "First\n\nRelease-Notes-DE: Eins.\nRelease-Notes-EN: One.",
        "Second\n\nRelease-Notes-DE: Zwei.\nRelease-Notes-EN: Two.",
      ],
      [`${sha(10)}..${sha(11)}`]: ["All\n\nRelease-Notes-DE-Complete: Alles.\nRelease-Notes-EN-Complete: Everything."],
    }),
  });
  assert.deepEqual(entries, [
    { version: "1.0.15", versionCode: 15, date: "2026-02-15T09:00:00Z", de: ["Neu.", "Von Hand."], en: ["New.", "By hand."] },
    { version: "1.0.13", versionCode: 13, date: "2026-02-13T08:00:00Z", de: ["Eins.", "Zwei."], en: ["One.", "Two."] },
    { version: "1.0.11", versionCode: 11, date: "2026-02-11T08:00:00Z", de: ["Alles."], en: ["Everything."] },
  ]);
});

test("has nothing to add for the web app right after the committed releases", async () => {
  assert.deepEqual(await laterReleases(committed, env, { fetchImpl: api([11, 10], [10]), git: history({}) }), []);
});

test("respects an offset of the version code", async () => {
  const entries = await laterReleases([{ ...committed[0], versionCode: 110 }], env, {
    offset: 100, fetchImpl: api([11, 10], [11, 10]),
    git: history({ [`${sha(10)}..${sha(11)}`]: ["New\n\nRelease-Notes-DE: Neu.\nRelease-Notes-EN: New."] }),
  });
  assert.deepEqual(entries.map(entry => entry.version), ["1.0.111"]);
});

test("keeps collected notes that are too long for a single Play release", async () => {
  const long = letter => letter.repeat(400);
  const [entry] = await laterReleases(committed, env, {
    fetchImpl: api([10], [10]), current: { version: "1.0.12", versionCode: 12, date: "2026-02-12T09:00:00Z" },
    git: history({ [`${sha(10)}..HEAD`]: ["a", "b"].map(letter =>
      `Change ${letter}\n\nRelease-Notes-DE: ${long(letter)}\nRelease-Notes-EN: ${long(letter)}`) }),
  });
  assert.deepEqual(entry.de, [long("a"), long("b")]);
});

test("refuses to leave a gap after the committed releases", async () => {
  await assert.rejects(laterReleases(committed, env, { fetchImpl: api([12], [12]), git: history({}) }), /not found/);
});

test("the committed changelog is complete and sorted", () => {
  const file = new URL("../../artifacts/brickbuilder/src/features/changelog/changelog.json", import.meta.url);
  const entries = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(entries.length >= 34);
  assert.equal(entries.at(-1).version, "1.0.0");
  entries.forEach((entry, index) => {
    if (index) assert.ok(entry.versionCode < entries[index - 1].versionCode && entry.date < entries[index - 1].date);
    assert.ok(entry.de.length && entry.de.length === entry.en.length);
    for (const note of [...entry.de, ...entry.en]) assert.doesNotMatch(note, /^•|\bPWA\b|^\s*$/u);
  });
});
