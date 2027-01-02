import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  appendSupplementalNote, previousPublishedCommit, releaseNotesSince, summarizeCommitMessages, validateNotes,
  writeGooglePlayNoteFiles,
} from "./play-release-notes.mjs";

test("uses concrete German commit trailers in history order", () => {
  assert.equal(summarizeCommitMessages([
    "Soften faded instruction colors\n\nRelease-Notes-DE: Bereits verbaute Anleitungsteile erscheinen jetzt mit fast unveränderten Farben.",
    "Expand 3D building area\n\nRelease-Notes-DE: Der Boden wächst jetzt mit dem Modell, wenn es über den bisherigen Rand hinausragt.",
  ]), "• Bereits verbaute Anleitungsteile erscheinen jetzt mit fast unveränderten Farben.\n• Der Boden wächst jetzt mit dem Modell, wenn es über den bisherigen Rand hinausragt.");
});

test("aggregates German and English release notes independently", () => {
  const messages = [
    "Warn before offline imports\n\nRelease-Notes-DE: Android warnt beim Import, wenn Online-Nachladen deaktiviert ist.\nRelease-Notes-EN: Android warns during import when online geometry loading is disabled.",
    "Add an English Play listing\n\nRelease-Notes-DE: Eine englische Play-Store-Beschreibung und zweisprachige Versionshinweise werden ergänzt.\nRelease-Notes-EN: Added an English Play Store listing and bilingual release notes.",
  ];
  assert.equal(summarizeCommitMessages(messages, "de"),
    "• Android warnt beim Import, wenn Online-Nachladen deaktiviert ist.\n• Eine englische Play-Store-Beschreibung und zweisprachige Versionshinweise werden ergänzt.");
  assert.equal(summarizeCommitMessages(messages, "en"),
    "• Android warns during import when online geometry loading is disabled.\n• Added an English Play Store listing and bilingual release notes.");
});

test("deduplicates identical notes from multiple commits without inventing summaries", () => {
  assert.equal(summarizeCommitMessages([
    "First commit\n\nRelease-Notes-DE: Teilefarben bleiben besser erkennbar.",
    "Retry after failed workflow\n\nRelease-Notes-DE: Teilefarben bleiben besser erkennbar.",
  ]), "• Teilefarben bleiben besser erkennbar.");
});

test("a complete release note summarizes a batch with missing or oversized historical trailers", () => {
  const summary = "Mehrfachauswahl lässt sich gemeinsam bewegen und drehen. Kurzes Tippen wählt Teile aus; langes Drücken dreht die Kamera.";
  const oversizedHistoricalNote = "x".repeat(510);
  assert.equal(summarizeCommitMessages([
    "Older change without a release trailer",
    `Recent change\n\nRelease-Notes-DE: ${oversizedHistoricalNote}`,
    `Prepare release\n\nRelease-Notes-DE-Complete: ${summary}`,
  ]), summary);
  assert.equal(summarizeCommitMessages([
    "First summary\n\nRelease-Notes-EN-Complete: Older failed-run summary.",
    "Second summary\n\nRelease-Notes-EN-Complete: Newest complete summary.",
    "Later fix\n\nRelease-Notes-EN: A follow-up change after the summary.",
  ], "en"), "Newest complete summary.\n• A follow-up change after the summary.");
  assert.throws(() => summarizeCommitMessages([
    "Duplicate summaries\n\nRelease-Notes-EN-Complete: First.\nRelease-Notes-EN-Complete: Second.",
  ], "en"), /at most one/);
  assert.equal(summarizeCommitMessages([
    "Older commit without English notes",
    "Localization rollout\n\nRelease-Notes-EN-Complete: Added an English store listing and bilingual change notes.",
  ], "en"), "Added an English store listing and bilingual change notes.");
});

test("requires a precise note in every included commit", () => {
  assert.throws(() => summarizeCommitMessages(["Adjust workflow", "Fix camera\n\nRelease-Notes-DE: Die Ansicht bleibt beim Drehen erhalten."]), /Adjust workflow.*must contain exactly one/s);
  assert.throws(() => summarizeCommitMessages(["Missing trailer"]), /Release-Notes-DE/);
  assert.throws(() => summarizeCommitMessages([]), /No commits/);
});

test("skips only generated task-merge metadata without a release note", () => {
  assert.equal(summarizeCommitMessages([
    "Merge task results\n\nReplit-Task-Id: task-123\nReplit-Merge-Attempt: MergeTask:task-123",
    "Improve inventory import\n\nRelease-Notes-DE: Teilelisten zeigen nach dem Prüfen die Übernehmen-Schaltfläche direkt oben.",
  ]), "• Teilelisten zeigen nach dem Prüfen die Übernehmen-Schaltfläche direkt oben.");
  assert.throws(() => summarizeCommitMessages([
    "Merge task results\n\nReplit-Task-Id: task-123\nReplit-Merge-Attempt: MergeTask:task-123",
  ]), /No concrete German release notes/);
});

test("does not double a bullet written in the commit message", () => {
  assert.equal(summarizeCommitMessages(["Change\n\nRelease-Notes-DE: • Neuer Knopf."]), "• Neuer Knopf.");
});

test("enforces the 500-character limit instead of truncating release notes", () => {
  assert.equal([...summarizeCommitMessages([`Change\n\nRelease-Notes-DE: ${"x".repeat(498)}`])].length, 500);
  assert.throws(() => summarizeCommitMessages([`Change\n\nRelease-Notes-DE: ${"x".repeat(499)}`]), /allows 500/);
  assert.throws(() => summarizeCommitMessages([
    `Change one\n\nRelease-Notes-DE: ${"a".repeat(250)}`,
    `Change two\n\nRelease-Notes-DE: ${"b".repeat(250)}`,
  ]), /Shorten or deduplicate/);
});

test("custom notes are bounded, trimmed and reject controls", () => {
  assert.equal(validateNotes("  Bessere Teileauswahl. \n"), "Bessere Teileauswahl.");
  assert.equal(validateNotes("  Better part selection. \n", "en"), "Better part selection.");
  assert.throws(() => validateNotes(" "), /1–500/);
  assert.throws(() => validateNotes("a".repeat(501)), /1–500/);
  assert.throws(() => validateNotes("a\u0000b"), /control/);
});

test("manual notes are appended without replacing changes since the last production release", () => {
  const generated = "• Die Änderungen seit dem letzten Produktions-Release.";
  assert.equal(appendSupplementalNote(generated, "Zusätzlicher Hinweis."),
    `${generated}\n• Zusätzlicher Hinweis.`);
  assert.equal(appendSupplementalNote(generated, "Die Änderungen seit dem letzten Produktions-Release."), generated);
  assert.equal(appendSupplementalNote(generated, "", "en"), generated);
  assert.throws(() => appendSupplementalNote("x".repeat(490), "Extra note"), /1–500/);
});

test("rejects PWA references from Android release notes in both languages", () => {
  for (const [note, language] of [
    ["Die PWA wurde verbessert.", "de"],
    ["Progressive Web App changes.", "en"],
  ]) {
    assert.throws(() => validateNotes(note, language), /must not mention the PWA/);
  }
});

test("writes Google Play notes without adding a character beyond the 500-character limit", () => {
  const directory = mkdtempSync(join(tmpdir(), "play-release-notes-"));
  const notes = { de: "d".repeat(500), en: "e".repeat(477) };
  try {
    writeGooglePlayNoteFiles(notes, directory);
    const german = readFileSync(join(directory, "whatsnew-de-DE"), "utf8");
    const english = readFileSync(join(directory, "whatsnew-en-US"), "utf8");
    assert.equal(german, notes.de);
    assert.equal(english, notes.en);
    assert.equal([...german].length, 500);
    assert.equal([...english].length, 477);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const env = {
  GH_TOKEN: "test-only", GITHUB_REPOSITORY: "example/app",
  GITHUB_RUN_NUMBER: "20", GITHUB_RUN_ID: "200",
};
const release = {
  id: 190, run_number: 19, name: "Build Android App and Deploy to Google Play Store",
  head_sha: "a".repeat(40), status: "completed", conclusion: "success",
};
const apiResponse = payload => ({ ok: true, json: async () => payload });
const githubApi = ({ runs = [], jobs = {} } = {}) => async url => {
  if (url.pathname.endsWith("/actions/workflows/android-google-play.yml/runs")) {
    return apiResponse({ workflow_runs: runs });
  }
  const runId = url.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/)?.[1];
  if (runId) return apiResponse({ jobs: jobs[runId] ?? [] });
  throw new Error(`Unexpected GitHub API URL: ${url}`);
};
const successfulProduction = [{ name: "Publish production release", conclusion: "success" }];

test("uses only a successful production upload as the release baseline", async () => {
  const run = { ...release, id: 190 };
  const sha = await previousPublishedCommit(env, async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer test-only");
    if (url.pathname.endsWith("/actions/workflows/android-google-play.yml/runs")) {
      assert.equal(url.searchParams.get("branch"), "main");
      assert.equal(url.searchParams.get("status"), null);
      assert.equal(url.searchParams.get("sort"), "created");
      assert.equal(url.searchParams.get("direction"), "desc");
      return apiResponse({ workflow_runs: [run] });
    }
    if (url.pathname.endsWith(`/actions/runs/${run.id}/jobs`)) {
      return apiResponse({ jobs: successfulProduction });
    }
    throw new Error(`Unexpected GitHub API URL: ${url}`);
  });
  assert.equal(sha, release.head_sha);
});

test("uses only a completed successful production workflow as the release baseline", async () => {
  const pending = { ...release, id: 191, run_number: 20, status: "in_progress", conclusion: null };
  const failed = { ...release, id: 192, run_number: 19, conclusion: "failure" };
  const publishedThenFailed = { ...release, id: 194, run_number: 19, head_sha: "d".repeat(40), conclusion: "failure" };
  const previous = { ...release, id: 193, run_number: 18, head_sha: "c".repeat(40) };
  const sha = await previousPublishedCommit(env, githubApi({
    runs: [pending, failed, publishedThenFailed, previous],
    jobs: {
      [pending.id]: [
        { name: "Publish closed test (alpha)", conclusion: "success" },
        { name: "Publish production release", conclusion: null },
      ],
      [failed.id]: [{ name: "Publish production release", conclusion: "failure" }],
      [publishedThenFailed.id]: successfulProduction,
      [previous.id]: successfulProduction,
    },
  }));
  assert.equal(sha, previous.head_sha);
});

test("ignores build-only runs and retains successful production commit provenance", async () => {
  const buildOnly = { ...release, id: 195, name: "Build signed Google Play AAB" };
  const sha = await previousPublishedCommit(env, githubApi({
    runs: [buildOnly, release],
    jobs: { [release.id]: successfulProduction },
  }));
  assert.equal(sha, release.head_sha);
});

test("first release has no invented history baseline", async () => {
  assert.equal(await previousPublishedCommit(env, githubApi()), null);
});

test("rejects a newer production publication but ignores a newer unpublished run", async () => {
  const newer = { ...release, id: 210, run_number: 21, head_sha: "b".repeat(40) };
  await assert.rejects(previousPublishedCommit(env, githubApi({
    runs: [newer],
    jobs: { [newer.id]: successfulProduction },
  })), /newer/);

  const failedNewer = { ...newer, id: 211 };
  assert.equal(await previousPublishedCommit(env, githubApi({
    runs: [failedNewer, release],
    jobs: {
      [failedNewer.id]: [{ name: "Publish production release", conclusion: "failure" }],
      [release.id]: successfulProduction,
    },
  })), release.head_sha);
});

test("paginates workflow runs and production publishing jobs", async () => {
  const irrelevantRuns = Array.from({ length: 100 }, (_, index) => ({
    ...release, id: 300 + index, name: "Build signed Google Play AAB",
  }));
  const calls = [];
  const sha = await previousPublishedCommit(env, async url => {
    calls.push(url.toString());
    if (url.pathname.endsWith("/actions/workflows/android-google-play.yml/runs")) {
      return apiResponse({
        workflow_runs: url.searchParams.get("page") === "1" ? irrelevantRuns : [release],
      });
    }
    if (url.pathname.endsWith(`/actions/runs/${release.id}/jobs`)) {
      const jobs = url.searchParams.get("page") === "1"
        ? Array.from({ length: 100 }, (_, index) => ({ name: `Unrelated job ${index}`, conclusion: "success" }))
        : successfulProduction;
      return apiResponse({ jobs });
    }
    throw new Error(`Unexpected GitHub API URL: ${url}`);
  });
  assert.equal(sha, release.head_sha);
  assert(calls.some(url => new URL(url).searchParams.get("page") === "2" &&
    new URL(url).pathname.endsWith("/actions/workflows/android-google-play.yml/runs")));
  assert(calls.some(url => new URL(url).searchParams.get("page") === "2" &&
    new URL(url).pathname.endsWith(`/actions/runs/${release.id}/jobs`)));
});

test("API failures and invalid GitHub responses fail closed", async () => {
  await assert.rejects(previousPublishedCommit(env, async () => ({ ok: false, status: 403 })), /403/);
  await assert.rejects(previousPublishedCommit(env, async () => apiResponse({ workflow_runs: {} })), /workflow response/);
  await assert.rejects(previousPublishedCommit(env, async url => {
    if (url.pathname.endsWith("/actions/workflows/android-google-play.yml/runs")) {
      return apiResponse({ workflow_runs: [release] });
    }
    return { ok: false, status: 503 };
  }), /503/);
  await assert.rejects(previousPublishedCommit(env, async url => {
    if (url.pathname.endsWith("/actions/workflows/android-google-play.yml/runs")) {
      return apiResponse({ workflow_runs: [release] });
    }
    return apiResponse({ jobs: {} });
  }), /job response/);
  await assert.rejects(previousPublishedCommit({}, githubApi()), /context/);
});

test("reads first-parent messages since the last release, including merge notes and failed attempts", () => {
  const calls = [];
  const commits = [
    ["b".repeat(40), "Merge current main\n\nRelease-Notes-DE: Importierte Anleitungen zeigen Drehungen und Callouts."],
    ["c".repeat(40), "Fix retry\n\nRelease-Notes-DE: Importierte Anleitungen zeigen Drehungen und Callouts."],
  ];
  assert.equal(releaseNotesSince("a".repeat(40), (...args) => {
    calls.push(args);
    if (args[0] === "log") return commits.map(([sha, message]) => `${sha}\0${message}\0`).join("");
    return "";
  }), "• Importierte Anleitungen zeigen Drehungen und Callouts.");
  assert.deepEqual(calls[0], ["log", "--first-parent", "--reverse", "--format=%H%x00%B%x00", `${"a".repeat(40)}..HEAD`, "--"]);
});

test("uses a complete summary when a history rewrite removed the previous release SHA", () => {
  const base = "a".repeat(40);
  const latest = `${"b".repeat(40)}\0Rewrite-safe release\n\nRelease-Notes-DE-Complete: Der aktuelle Stand ist vollständig zusammengefasst.\nRelease-Notes-EN-Complete: The current release changes are fully summarized.\0`;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = message => warnings.push(message);
  try {
    const git = (...args) => {
      if (args[0] === "log" && args.includes(`${base}..HEAD`)) {
        const error = new Error(`fatal: Invalid revision range ${base}..HEAD`);
        error.stderr = error.message;
        throw error;
      }
      if (args[0] === "log" && args.includes("-1")) return latest;
      throw new Error(`Unexpected git command: ${args.join(" ")}`);
    };
    assert.equal(releaseNotesSince(base, git, "de"), "Der aktuelle Stand ist vollständig zusammengefasst.");
    assert.equal(releaseNotesSince(base, git, "en"), "The current release changes are fully summarized.");
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 2);
});

test("reports a missing rewritten baseline when the latest commit has no complete summary", () => {
  const base = "a".repeat(40);
  const git = (...args) => {
    if (args[0] === "log" && args.includes(`${base}..HEAD`)) {
      const error = new Error(`fatal: Invalid revision range ${base}..HEAD`);
      error.stderr = error.message;
      throw error;
    }
    if (args[0] === "log" && args.includes("-1")) {
      return `${"b".repeat(40)}\0Recent change\n\nRelease-Notes-DE: A short note.\0`;
    }
    throw new Error(`Unexpected git command: ${args.join(" ")}`);
  };
  assert.throws(
    () => releaseNotesSince(base, git, "de"),
    /Previous release commit .* is missing.*Add one Release-Notes-DE-Complete/,
  );
});

test("requires both locales for commits unless a complete localized batch note is supplied", () => {
  assert.throws(() => summarizeCommitMessages([
    "A user-visible change\n\nRelease-Notes-DE: Importhinweis ergänzt.",
  ], "en"), /Release-Notes-EN/);
  assert.equal(releaseNotesSince("a".repeat(40), (...args) => {
    if (args[0] === "log") {
      return `${"b".repeat(40)}\0Localized change\n\nRelease-Notes-DE: Warnung ergänzt.\nRelease-Notes-EN: Added a warning.\0`;
    }
    return "";
  }, "en"), "• Added a warning.");
});

test("skips only unannotated release-pipeline changes, not app changes", () => {
  const messages = [
    ["b".repeat(40), "Adjust Play workflow retries"],
    ["c".repeat(40), "Improve mobile selection\n\nRelease-Notes-DE: Die Teileauswahl ist auf kleinen Displays besser erreichbar."],
  ];
  const git = (...args) => {
    if (args[0] === "log") return messages.map(([sha, message]) => `${sha}\0${message}\0`).join("");
    if (args[0] === "diff-tree" && args[5] === "b".repeat(40)) {
      return ".github/workflows/android-google-play.yml\n";
    }
    return "artifacts/brickbuilder/src/App.tsx\n";
  };
  assert.equal(releaseNotesSince("a".repeat(40), git),
    "• Die Teileauswahl ist auf kleinen Displays besser erreichbar.");

  const pipelineCommit = "d".repeat(40);
  const userChangeCommit = "e".repeat(40);
  assert.equal(releaseNotesSince("a".repeat(40), (...args) => {
    if (args[0] === "log") {
      return [
        [pipelineCommit, "Update Android version naming"],
        [userChangeCommit, "Improve mobile selection\n\nRelease-Notes-DE: Die Auswahl bleibt übersichtlich."],
      ].map(([sha, message]) => `${sha}\0${message}\0`).join("");
    }
    if (args[0] === "diff-tree" && args[5] === pipelineCommit) {
      return [
        ".github/workflows/android-google-play.yml",
        "README.md",
        "docs/android-google-play.md",
        "scripts/android/android-google-play-workflow.test.mjs",
        "scripts/android/version-name.mjs",
        "scripts/android/version-name.test.mjs",
        "scripts/android/promote-google-play.test.mjs",
      ].join("\n") + "\n";
    }
    return "artifacts/brickbuilder/src/App.tsx\n";
  }), "• Die Auswahl bleibt übersichtlich.");

  const appCommit = "d".repeat(40);
  assert.throws(() => releaseNotesSince("a".repeat(40), (...args) => {
    if (args[0] === "log") return `${appCommit}\0Change mobile behavior\0`;
    return "artifacts/brickbuilder/src/App.tsx\n";
  }), /must contain exactly one/);
});

test("skips unannotated changes to app tests, but not together with app code", () => {
  const testCommit = "b".repeat(40), appCommit = "c".repeat(40);
  const history = files => (...args) => {
    if (args[0] === "log") {
      return `${appCommit}\0Improve selection\n\nRelease-Notes-DE: Die Auswahl bleibt übersichtlich.\0${testCommit}\0Stabilize a test\0`;
    }
    return args[5] === testCommit ? `${files.join("\n")}\n` : "artifacts/brickbuilder/src/App.tsx\n";
  };
  const testFile = "artifacts/brickbuilder/src/features/editor/JointControls.test.tsx";
  assert.equal(releaseNotesSince("a".repeat(40), history([testFile])), "• Die Auswahl bleibt übersichtlich.");
  assert.throws(() => releaseNotesSince("a".repeat(40),
    history([testFile, "artifacts/brickbuilder/src/features/editor/JointControls.tsx"])), /must contain exactly one/);
});

test("skips unannotated internal memory updates but still requires app change notes", () => {
  const metadataCommit = "e".repeat(40);
  const appCommit = "f".repeat(40);
  const messages = [
    [metadataCommit, "Update privacy scope documentation\n\nReplit-Commit-Author: Agent"],
    [appCommit, "Compact Android privacy dialog\n\nRelease-Notes-DE: Android-Datenschutzeinstellungen zeigen mehr von der Erklärung.\nRelease-Notes-EN: Android privacy settings show more of the policy."],
  ];
  const git = (...args) => {
    if (args[0] === "log") return messages.map(([sha, message]) => `${sha}\0${message}\0`).join("");
    if (args[0] === "diff-tree" && args[5] === metadataCommit) return ".agents/memory/privacy-scope.md\n";
    return "artifacts/brickbuilder/src/features/privacy/PrivacyDialog.tsx\n";
  };
  assert.equal(releaseNotesSince("a".repeat(40), git),
    "• Android-Datenschutzeinstellungen zeigen mehr von der Erklärung.");

  const brokenAppHistory = (...args) => {
    if (args[0] === "log") return `${appCommit}\0Compact Android privacy dialog\0`;
    return "artifacts/brickbuilder/src/features/privacy/PrivacyDialog.tsx\n";
  };
  assert.throws(() => releaseNotesSince("a".repeat(40), brokenAppHistory), /must contain exactly one/);
});

test("uses only the latest commit as baseline for an initial manual release", () => {
  const calls = [];
  const notes = releaseNotesSince(null, (...args) => {
    calls.push(args);
    return "a".repeat(40) + "\0Publish Android improvements\n\nRelease-Notes-DE: Android-Installation und Teilevorschau wurden verbessert.\0";
  });
  assert.equal(notes, "• Android-Installation und Teilevorschau wurden verbessert.");
  assert.deepEqual(calls[0], ["log", "--first-parent", "-1", "--format=%H%x00%B%x00", "HEAD", "--"]);
});
