#!/usr/bin/env bash
# Code-only GitHub snapshots; never push Replit checkpoint history.
set -euo pipefail

# Subjects and optional details must describe the changes in English.
COMMIT_SUBJECT="${1:-}"
COMMIT_BODY="${2:-}"
if (( ${#COMMIT_SUBJECT} < 12 )) || [[ "$COMMIT_SUBJECT" == *$'\n'* || "$COMMIT_SUBJECT" == *$'\r'* ]]; then
  echo "Usage: bash scripts/backup-github.sh 'Describe the actual changes in English' ['Optional English details']" >&2
  echo "A specific English single-line commit subject of at least 12 characters is required." >&2
  exit 2
fi
case "${COMMIT_SUBJECT,,}" in
  'back up brickbuilder'*|'git commit prior to merge'*|'checkpoint'*|'autosave'*|backup|update|updates|changes|wip|'chore: updates'|'chore: backup')
    echo "GitHub backup stopped: replace the generic commit subject with the actual changes." >&2
    exit 2
    ;;
esac

if grep -Fxq "No-Android-Release: true" <<< "$COMMIT_BODY"; then
  if grep -Eq '^Release-Notes-(DE|EN)(-Complete)?:' <<< "$COMMIT_BODY"; then
    echo "GitHub backup stopped: no-release commits must not include release-note trailers." >&2
    exit 2
  fi
  echo "GitHub backup: Android build only; production release is explicitly skipped."
else
  node - "$COMMIT_BODY" <<'NODE'
const body = process.argv[2] ?? "";
for (const language of ["DE", "EN"]) {
  const trailer = new RegExp(`^Release-Notes-${language}(?:-Complete)?:\\s*(.*?)\\s*$`, "gm");
  const matches = [...body.matchAll(trailer)];
  if (matches.length !== 1 || !matches[0][1].trim()) {
    console.error(`GitHub backup stopped: add exactly one Release-Notes-${language} or Release-Notes-${language}-Complete trailer.`);
    process.exit(2);
  }
  const note = matches[0][1].trim();
  if ([...note].length > 500) {
    console.error(`GitHub backup stopped: ${language} release notes exceed Google's 500-character limit.`);
    process.exit(2);
  }
  if (/\bpwa\b|progressive web app/i.test(note)) {
    console.error("GitHub backup stopped: Android release notes must not mention the PWA.");
    process.exit(2);
  }
}
NODE
fi

ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
REPOSITORY="https://github.com/Blackfishbox/BrickBuilder.git"
BACKUP_BRANCH="${BRICKBUILDER_BACKUP_BRANCH:-main}"
git check-ref-format --branch "$BACKUP_BRANCH" >/dev/null
if [[ "$(git branch --show-current)" != main && -z "${BRICKBUILDER_BACKUP_BRANCH:-}" ]]; then
  echo "Set BRICKBUILDER_BACKUP_BRANCH explicitly when working outside main." >&2
  exit 2
fi
BRANCH_REF="refs/heads/$BACKUP_BRANCH"
TRACKING_REF="refs/brickbuilder-backup/$BACKUP_BRANCH"
export GIT_TERMINAL_PROMPT=0
PENDING_STATUS="$ROOT/.local/github-backup-pending.json"

# Use a separate index and reference; leave the workspace branch/index intact.
GIT_DIRECTORY=$(git rev-parse --git-dir)
exec 9>"$GIT_DIRECTORY/brickbuilder-github-backup.lock"
if ! flock -n 9; then
  echo "GitHub backup is already running. Retry after it finishes." >&2
  exit 1
fi
TEMP_DIRECTORY=$(mktemp -d)
trap 'rm -rf "$TEMP_DIRECTORY"' EXIT

node - "$TEMP_DIRECTORY/paths" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const output = process.argv[2];
const candidates = execFileSync("git", [
  "ls-files", "--cached", "--others", "--exclude-standard", "-z",
]).toString().split("\0").filter(Boolean);
const excludedDirectories = new Set([
  ".git", ".agents", ".local", ".cache", ".ssh", ".aws",
  "attached_assets", "generated-artifacts", "node_modules",
  "dist", "build", "coverage", ".next", ".expo", ".turbo",
]);
const excludedFiles = new Set([
  "artifacts/brickbuilder/docs/io-reference-analysis.md",
  "artifacts/brickbuilder/docs/legacy-io-reference.md",
  "artifacts/brickbuilder/scripts/build-import-snapshot.mjs",
  "docs/instruction-export-evidence.md",
]);
const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /AKIA[0-9A-Z]{16}/,
  /sk_live_[A-Za-z0-9]{20,}/,
];
const approved = [];
for (const name of [...new Set(candidates)].sort()) {
  const segments = name.split("/");
  const base = path.posix.basename(name);
  if (excludedFiles.has(name)) continue;
  if (segments.some(segment => excludedDirectories.has(segment))) continue;
  if (/^\.env(?:\.|$)/i.test(base) && base !== ".env.example") continue;
  if (/\.(?:io|pem|p12|pfx|key|jks|keystore|tsbuildinfo)$/i.test(base)) continue;
  if (base === "keystore.properties" || base === "local.properties") continue;
  if (/^(?:id_rsa|id_ed25519|credentials(?:\..*)?)$/i.test(base)) continue;
  let info;
  try { info = fs.lstatSync(name); }
  catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new Error(`Backup stopped: inspect symbolic link ${name}.`);
  }
  if (!info.isFile()) continue;
  if (info.size > 5 * 1024 * 1024) {
    throw new Error(`Backup stopped: ${name} exceeds the 5 MiB source-file limit.`);
  }
  const text = fs.readFileSync(name).toString("utf8");
  if (credentialPatterns.some(pattern => pattern.test(text))) {
    throw new Error(`Backup stopped: possible embedded credential in ${name}.`);
  }
  if (base === ".npmrc" && text.split(/\r?\n/).some(line =>
    /(?:_authToken|_auth|password)\s*=/i.test(line) && !line.includes("${")
  )) {
    throw new Error(`Backup stopped: inspect authentication settings in ${name}.`);
  }
  approved.push(name);
}
if (!approved.includes("package.json")) {
  throw new Error("Backup stopped: workspace package.json is missing.");
}
fs.writeFileSync(output, approved.join("\0") + "\0");
console.log(`GitHub backup: ${approved.length} source files passed exclusion checks.`);
NODE

REMOTE_STATUS=0
REMOTE_OUTPUT=$(timeout 25s git -c credential.interactive=never \
  ls-remote --exit-code "$REPOSITORY" "$BRANCH_REF") || REMOTE_STATUS=$?
if [[ "$REMOTE_STATUS" != 0 && "$REMOTE_STATUS" != 2 ]]; then
  echo "GitHub backup failed: repository could not be read." >&2
  exit "$REMOTE_STATUS"
fi
REMOTE_COMMIT=$(printf '%s' "$REMOTE_OUTPUT" | awk 'NR == 1 { print $1 }')
EXPECTED_COMMIT=$(git rev-parse --verify "$TRACKING_REF" 2>/dev/null || true)
if [[ "$REMOTE_COMMIT" != "$EXPECTED_COMMIT" ]]; then
  echo "GitHub backup stopped: remote history differs from the last verified backup." >&2
  echo "Review the remote changes before updating the backup tracking reference." >&2
  exit 1
fi

export GIT_INDEX_FILE="$TEMP_DIRECTORY/index"
export DANGEROUSLY_ALLOW_GIT=1
git read-tree --empty
git add -f --pathspec-from-file="$TEMP_DIRECTORY/paths" --pathspec-file-nul
TREE=$(git write-tree)
PARENT_ARGUMENTS=()
if [[ -z "$REMOTE_COMMIT" && -n "${BRICKBUILDER_BACKUP_BASE:-}" ]]; then
  BASE=$(git rev-parse --verify "${BRICKBUILDER_BACKUP_BASE}^{commit}")
  VERIFIED_MAIN=$(timeout 25s git -c credential.interactive=never ls-remote "$REPOSITORY" refs/heads/main | awk 'NR == 1 { print $1 }')
  if [[ "$BACKUP_BRANCH" == main || "$BASE" != "$VERIFIED_MAIN" ]]; then
    echo "New backup branches must fork from the currently verified sanitized main commit." >&2
    exit 1
  fi
  PARENT_ARGUMENTS=(-p "$BASE")
fi
if [[ -n "$REMOTE_COMMIT" ]]; then
  PREVIOUS_TREE=$(git show -s --format=%T "$REMOTE_COMMIT")
  if [[ "$TREE" == "$PREVIOUS_TREE" ]]; then
    rm -f -- "$PENDING_STATUS"
    echo "GitHub backup is already up to date."
    exit 0
  fi
  PARENT_ARGUMENTS=(-p "$REMOTE_COMMIT")
fi
COMMIT=$(printf '%s\n\n%s\n' "$COMMIT_SUBJECT" "$COMMIT_BODY" \
  | git commit-tree "$TREE" "${PARENT_ARGUMENTS[@]}")

if command -v gh >/dev/null 2>&1; then
  REPO_SLUG="${REPOSITORY#https://github.com/}"
  REPO_SLUG="${REPO_SLUG#https://github.replit.internal/}"
  REPO_SLUG="${REPO_SLUG%.git}"
  if [[ "$REPO_SLUG" == */* ]]; then
    ACTIVE_RUNS=$(timeout 25s gh api "repos/$REPO_SLUG/actions/runs?branch=$BACKUP_BRANCH&per_page=30" \
      --jq '.workflow_runs[] | select(.status == "in_progress" or .status == "queued" or .status == "waiting" or .status == "pending" or .status == "requested") | .id' 2>/dev/null || true)
    for RUN_ID in $ACTIVE_RUNS; do
      echo "GitHub backup: cancelling active workflow run $RUN_ID on $BACKUP_BRANCH..."
      timeout 25s gh api -X POST "repos/$REPO_SLUG/actions/runs/$RUN_ID/cancel" >/dev/null 2>&1 || true
    done
  fi
fi

# A normal fast-forward push rejects concurrent remote changes.
timeout 90s git -c credential.interactive=never push \
  "$REPOSITORY" "$COMMIT:$BRANCH_REF"
VERIFIED=$(timeout 25s git -c credential.interactive=never \
  ls-remote "$REPOSITORY" "$BRANCH_REF" | awk 'NR == 1 { print $1 }')
if [[ "$VERIFIED" != "$COMMIT" ]]; then
  echo "GitHub backup verification failed; inspect the remote branch." >&2
  exit 1
fi
git update-ref "$TRACKING_REF" "$COMMIT"
rm -f -- "$PENDING_STATUS"
echo "GitHub backup verified: $COMMIT"
