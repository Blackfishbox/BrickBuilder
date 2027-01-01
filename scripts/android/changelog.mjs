import { readFile, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appendSupplementalNote, publishedReleases, releaseNotesSince } from "./play-release-notes.mjs";
import { resolveAndroidVersionName } from "./version-name.mjs";

const directory = resolve(dirname(fileURLToPath(import.meta.url)), "../../artifacts/brickbuilder/src/features/changelog");
/** Notes of earlier releases exactly as they were published. */
const committedFile = resolve(directory, "changelog.json");
/** Later releases, written for each build and not part of the repository. */
const generatedFile = resolve(directory, "changelog.generated.json");

const noteLines = text => text.split(/\r?\n/).map(line => line.replace(/^\s*•\s*/u, "").trim()).filter(Boolean);

function changelogEntry({ version, versionCode, date, base, head, supplements = {} }, git) {
  const notes = language => {
    // Notes of a release still waiting for approval may come on top, so Play's limit does not apply here.
    const automatic = releaseNotesSince(base, git, language, { head, limit: Infinity });
    return noteLines(appendSupplementalNote(automatic, supplements[language], language, Infinity));
  };
  return { version, versionCode, date, de: notes("de"), en: notes("en") };
}

/**
 * The releases published after the newest one in the repository, newest first.
 * With `current`, the release being built comes on top of them.
 */
export async function laterReleases(committed, env, { current, offset = 0, fetchImpl = fetch, git } = {}) {
  const newestCode = Math.max(...committed.map(entry => entry.versionCode));
  const published = [];
  let known = false;
  for await (const release of publishedReleases(env, fetchImpl)) {
    const versionCode = offset + release.runNumber;
    if (current && versionCode >= current.versionCode) continue;
    published.push({ ...release, versionCode });
    if (versionCode <= newestCode) { known = true; break; }
  }
  if (!known) throw new Error("The newest release of changelog.json was not found among the published workflow runs.");
  const entries = published.slice(0, -1).map((release, index) => changelogEntry({
    version: resolveAndroidVersionName(release.versionCode), versionCode: release.versionCode,
    date: release.publishedAt, base: published[index + 1].sha, head: release.sha,
  }, git));
  return current ? [changelogEntry({ ...current, base: published[0].sha, head: "HEAD" }, git), ...entries] : entries;
}

async function main() {
  const env = { ...process.env, GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY || "Blackfishbox/BrickBuilder" };
  const committed = JSON.parse(await readFile(committedFile, "utf8"));
  const code = Number(env.CHANGELOG_VERSION_CODE || 0);
  const current = code ? {
    version: resolveAndroidVersionName(code, env.CHANGELOG_VERSION_NAME || ""), versionCode: code,
    date: new Date().toISOString(),
    supplements: { de: env.PLAY_RELEASE_NOTES_DE, en: env.PLAY_RELEASE_NOTES_EN },
  } : undefined;
  const entries = await laterReleases(committed, env, { current, offset: Number(env.VERSION_CODE_OFFSET || 0) });
  const update = process.argv.includes("--update-committed");
  await writeFile(update ? committedFile : generatedFile,
    `${JSON.stringify(update ? [...entries, ...committed] : entries, null, 2)}\n`);
  console.log(entries.length
    ? `Changelog extended by ${entries.map(entry => entry.version).join(", ")}.`
    : "The changelog already contains every published release.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
