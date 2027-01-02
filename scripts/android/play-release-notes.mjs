import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const workflowName = "Build Android App and Deploy to Google Play Store";
const productionPublishJobName = "Publish production release";
const outputDirectory = "generated-artifacts/google-play/whatsnew";
const githubPageSize = 100;
const githubMaxPages = 10;
const playNoteLimit = 500;

const LANGUAGES = {
  de: { locale: "de-DE", label: "German", trailer: "Release-Notes-DE", completeTrailer: "Release-Notes-DE-Complete" },
  en: { locale: "en-US", label: "English", trailer: "Release-Notes-EN", completeTrailer: "Release-Notes-EN-Complete" },
};
const RELEASE_AUTOMATION_FILES = new Set([
  ".github/workflows/android-google-play.yml",
  ".github/workflows/dependency-advisories.yml",
  ".sonarcloud.properties",
  "README.md",
  "artifacts/brickbuilder/android/build.gradle",
  "artifacts/brickbuilder/android/variables.gradle",
  "scripts/android/android-google-play-workflow.test.mjs",
  "scripts/android/play-release-notes.mjs",
  "scripts/android/play-release-notes.test.mjs",
  "scripts/android/changelog.mjs",
  "scripts/android/changelog.test.mjs",
  "artifacts/brickbuilder/src/features/changelog/changelog.json",
  "scripts/android/version-name.mjs",
  "scripts/android/version-name.test.mjs",
  "scripts/android/promote-google-play.test.mjs",
  "docs/android-google-play.md",
]);

/** Tests are never part of the app. */
const APP_TEST_FILE = /^artifacts\/brickbuilder\/src\/.+\.test\.tsx?$/;

/** Every non-merge commit since the previous successful Play release must state its actual user-visible change. */
export function summarizeCommitMessages(messages, language = "de", limit = playNoteLimit) {
  const locale = LANGUAGES[language];
  if (!locale) throw new Error(`Unsupported release-note language: ${language}`);
  if (!messages.length) {
    throw new Error(`No commits found for this release. Add ${locale.label} release notes or provide them manually.`);
  }
  let lastCompleteIndex = -1;
  let completeSummary = "";
  messages.forEach((message, index) => {
    const subject = message.split(/\r?\n/, 1)[0].trim() || "(commit without subject)";
    const completeNotes = [...message.matchAll(new RegExp(`^${locale.completeTrailer}:\\s*(.*?)\\s*$`, "gim"))];
    if (completeNotes.length > 1) {
      throw new Error(`Commit "${subject}" must contain at most one ${locale.completeTrailer} trailer.`);
    }
    if (completeNotes.length === 1) {
      completeSummary = completeNotes[0][1].trim();
      if (!completeSummary) throw new Error(`Commit "${subject}" has an empty ${locale.completeTrailer} trailer.`);
      lastCompleteIndex = index;
    }
  });
  const notes = [], seen = new Set();
  if (completeSummary) {
    const note = validateNotes(completeSummary, language);
    notes.push(note);
    seen.add(note.replace(/\s+/g, " ").toLocaleLowerCase(locale.locale));
  }
  for (const message of messages.slice(lastCompleteIndex + 1)) {
    const subject = message.split(/\r?\n/, 1)[0].trim() || "(commit without subject)";
    const trailers = [...message.matchAll(new RegExp(`^${locale.trailer}:\\s*(.*?)\\s*$`, "gim"))];
    // Replit task merges can add generated metadata-only commits without user-written trailers.
    if (trailers.length === 0 && /^Replit-Task-Id:\s*\S+/im.test(message) &&
        /^Replit-Merge-Attempt:\s*\S+/im.test(message)) continue;
    if (trailers.length !== 1 || !trailers[0][1].trim()) {
      throw new Error(
        `Commit "${subject}" must contain exactly one "${locale.trailer}: <concrete ${locale.label.toLowerCase()} change>" trailer. ` +
        "Do not substitute a generic summary based only on changed file paths.",
      );
    }
    // The list adds its own bullet.
    const note = validateNotes(trailers[0][1].replace(/^•\s*/u, ""), language);
    if (note.includes("\n")) {
      throw new Error(`Release note for "${subject}" must fit on one line.`);
    }
    const key = note.replace(/\s+/g, " ").toLocaleLowerCase(locale.locale);
    if (!seen.has(key)) { seen.add(key); notes.push(note); }
  }
  if (notes.length === 0) throw new Error(`No concrete ${locale.label} release notes found. Add a ${locale.trailer} trailer.`);
  const result = [
    ...(completeSummary ? [notes[0]] : []),
    ...notes.slice(completeSummary ? 1 : 0).map(note => `• ${note}`),
  ].join("\n");
  if ([...result].length > limit) {
    throw new Error(
      `Combined ${locale.label} release notes are ${[...result].length} characters; Google Play allows ${limit}. ` +
      `Shorten or deduplicate the ${locale.trailer} trailers.`,
    );
  }
  return validateNotes(result, language, limit);
}

export function validateNotes(text, language = "de", limit = playNoteLimit) {
  const locale = LANGUAGES[language];
  if (!locale) throw new Error(`Unsupported release-note language: ${language}`);
  const trimmed = text.trim();
  if (!trimmed || [...trimmed].length > limit) {
    throw new Error(`${locale.label} release notes must contain 1–${limit} characters.`);
  }
  if (/\bpwa\b|progressive web app/i.test(trimmed)) {
    throw new Error("Google Play release notes must not mention the PWA.");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(trimmed)) {
    throw new Error("Release notes contain unsupported control characters.");
  }
  return trimmed;
}

export function appendSupplementalNote(automaticNotes, supplementalNote, language = "de", limit = playNoteLimit) {
  const automatic = validateNotes(automaticNotes, language, limit);
  if (!supplementalNote?.trim()) return automatic;

  const supplemental = validateNotes(supplementalNote, language)
    .replace(/\s+/gu, " ")
    .replace(/^\s*•\s*/u, "");
  const locale = LANGUAGES[language].locale;
  const normalize = note => note.replace(/^\s*•\s*/u, "").replace(/\s+/gu, " ")
    .trim().toLocaleLowerCase(locale);
  if (automatic.split(/\r?\n/).some(note => normalize(note) === normalize(supplemental))) {
    return automatic;
  }
  return validateNotes(`${automatic}\n• ${supplemental}`, language, limit);
}

export function writeGooglePlayNoteFiles(notes, directory = outputDirectory) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(`${directory}/whatsnew-de-DE`, validateNotes(notes.de, "de"));
  writeFileSync(`${directory}/whatsnew-en-US`, validateNotes(notes.en, "en"));
}

export async function previousPublishedCommit(env, fetchImpl = fetch) {
  if (!env.GH_TOKEN || !env.GITHUB_REPOSITORY || !env.GITHUB_RUN_NUMBER) {
    throw new Error("GitHub Actions context and GH_TOKEN are required to identify the previous release.");
  }
  for await (const release of publishedReleases(env, fetchImpl)) {
    if (release.runNumber > Number(env.GITHUB_RUN_NUMBER)) {
      throw new Error("A newer workflow has already published. Refusing to publish an older version.");
    }
    return release.sha;
  }
  return null;
}

/** Every release that reached production, newest first. The public repository can also be read without a token. */
export async function* publishedReleases(env, fetchImpl = fetch) {
  const base = env.GITHUB_API_URL || "https://api.github.com";
  const headers = {
    ...(env.GH_TOKEN ? { Authorization: `Bearer ${env.GH_TOKEN}` } : {}),
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const fetchJson = async (url, description) => {
    const response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Cannot identify previous published release: GitHub HTTP ${response.status}.`);
    const result = await response.json();
    if (!result || typeof result !== "object") {
      throw new Error(`Unexpected GitHub ${description} response.`);
    }
    return result;
  };
  for (let page = 1; page <= githubMaxPages; page += 1) {
    const url = new URL(`${base}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/android-google-play.yml/runs`);
    url.search = new URLSearchParams({
      branch: "main", per_page: String(githubPageSize), page: String(page),
      sort: "created", direction: "desc",
    }).toString();
    const { workflow_runs: runs } = await fetchJson(url, "workflow");
    if (!Array.isArray(runs)) throw new Error("Unexpected GitHub workflow response.");
    for (const run of runs) {
      if (run.name !== workflowName || String(run.id) === env.GITHUB_RUN_ID) continue;
      if (!/^\d+$/.test(String(run.id)) || !Number.isSafeInteger(Number(run.run_number))) {
        throw new Error("Unexpected GitHub workflow run metadata.");
      }
      if (run.status !== "completed" || run.conclusion !== "success") continue;

      // Production publication is the release boundary. A build-only run or a
      // production job waiting for approval does not advance the notes baseline.
      let published;
      for (let jobsPage = 1; jobsPage <= githubMaxPages; jobsPage += 1) {
        const jobsUrl = new URL(
          `${base}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${run.id}/jobs`,
        );
        jobsUrl.search = new URLSearchParams({
          per_page: String(githubPageSize), page: String(jobsPage),
        }).toString();
        const { jobs } = await fetchJson(jobsUrl, "job");
        if (!Array.isArray(jobs)) throw new Error("Unexpected GitHub job response.");
        published = jobs.find(job => job.name === productionPublishJobName && job.conclusion === "success");
        if (published) break;
        if (jobs.length < githubPageSize) break;
        if (jobsPage === githubMaxPages) {
          throw new Error("Production publish job not found within 1,000 jobs. Review the release baseline.");
        }
      }
      if (!published) continue;
      if (!/^[0-9a-f]{40}$/.test(run.head_sha)) throw new Error("Invalid previous release commit.");
      yield { sha: run.head_sha, runNumber: Number(run.run_number), publishedAt: published.completed_at };
    }
    if (runs.length < githubPageSize) return;
  }
  throw new Error("Previous published release not found within 1,000 workflow runs. Review the release baseline.");
}

const runGit = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export function releaseNotesSince(base, git = runGit, language = "de", { head = "HEAD", limit = playNoteLimit } = {}) {
  const locale = LANGUAGES[language];
  if (!locale) throw new Error(`Unsupported release-note language: ${language}`);
  // Follow main's first-parent history. Merge trailers summarize incorporated
  // changes; traversing second parents could replay unrelated older history.
  // Failed manual runs remain on this path and must be included.
  let output;
  if (!base) {
    output = git("log", "--first-parent", "-1", "--format=%H%x00%B%x00", head, "--");
  } else {
    try {
      output = git("log", "--first-parent", "--reverse", "--format=%H%x00%B%x00", `${base}..${head}`, "--");
    } catch (error) {
      const failure = `${error?.stderr ?? ""}\n${error?.message ?? error}`;
      if (!/invalid revision range|unknown revision|bad revision/i.test(failure)) throw error;
      const latest = git("log", "-1", "--format=%H%x00%B%x00", head, "--");
      const fields = latest.split("\0");
      const latestMessage = fields[1]?.trim() ?? "";
      const completeTrailer = new RegExp(`^${locale.completeTrailer}:\\s*\\S`, "im");
      if (!completeTrailer.test(latestMessage)) {
        throw new Error(
          `Previous release commit ${base} is missing from this history. ` +
          `Add one ${locale.completeTrailer} trailer to the latest commit to summarize changes after a history rewrite.`,
        );
      }
      console.warn(
        `Previous release commit ${base} is no longer in this history; using the latest ${locale.completeTrailer} summary.`,
      );
      output = latest;
    }
  }
  const fields = output.split("\0");
  const messages = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const sha = fields[index].trim();
    const message = fields[index + 1].trim();
    if (!sha || !message) continue;

    const hasReleaseNote = new RegExp(
      `^(?:${locale.trailer}|${locale.completeTrailer}):\\s*\\S`, "im",
    ).test(message);
    if (!hasReleaseNote) {
      const files = git("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha, "--")
        .split(/\r?\n/).map(file => file.trim()).filter(Boolean);
      // Internal agent memory, tests and release-pipeline maintenance do not
      // belong in Play's user-facing changelog. Keep requiring trailers for app changes.
      if (files.length > 0 && files.every(file =>
        RELEASE_AUTOMATION_FILES.has(file) || file.startsWith(".agents/memory/") ||
        APP_TEST_FILE.test(file))) continue;
    }
    messages.push(message);
  }
  return summarizeCommitMessages(messages, language, limit);
}

async function main() {
  // Resolve the baseline even for custom notes, to prevent stale-run uploads.
  let base = await previousPublishedCommit(process.env);
  if (!base) {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    if (/^[0-9a-f]{40}$/.test(event.before || "") && !/^0+$/.test(event.before)) base = event.before;
    console.log("No earlier automated Play release: using this push's first commit as the note baseline.");
  }
  const notes = {
    de: appendSupplementalNote(
      releaseNotesSince(base, undefined, "de"), process.env.PLAY_RELEASE_NOTES_DE, "de",
    ),
    en: appendSupplementalNote(
      releaseNotesSince(base, undefined, "en"), process.env.PLAY_RELEASE_NOTES_EN, "en",
    ),
  };
  writeGooglePlayNoteFiles(notes);
  console.log(`German release notes:\n${notes.de}\nEnglish release notes:\n${notes.en}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Google Play release notes · Production\n\n### German · de-DE\n\n${notes.de}\n\n### English · en-US\n\n${notes.en}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
