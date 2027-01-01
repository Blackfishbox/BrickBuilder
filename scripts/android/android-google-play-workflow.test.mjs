import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(
  new URL("../../.github/workflows/android-google-play.yml", import.meta.url),
  "utf8",
);

test("main pushes wait for production approval and upload directly to production", () => {
  assert.match(workflow, /push:\s*\n\s+branches:\s*\[main\]/);
  assert.match(
    workflow,
    /production:\s*\n\s+name: Publish production release\s*\n\s+needs: \[android, tests, webgl-tests\]\s*\n\s+if: "\$\{\{ github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /name: Publish the signed bundle directly to production/);
  assert.match(workflow, /tracks: production/);
  assert.doesNotMatch(workflow, /name: Publish closed test \(alpha\)|tracks: alpha|publish_alpha:/);
});

test("a no-Android-release commit still builds but skips the production job", () => {
  assert.match(
    workflow,
    /if: "\$\{\{ github\.ref == 'refs\/heads\/main' && !contains\(github\.event\.head_commit\.message, 'No-Android-Release: true'\) \}\}"/,
  );
  assert.match(workflow, /jobs:\s*\n\s+android:/);
});

test("production waits for every part of the complete app test suite", () => {
  const parts = JSON.parse(/part: (\[[\d, ]+\])/.exec(workflow)[1]);
  const shards = Number(/--shard=\$\{\{ matrix\.part \}\}\/(\d+)/.exec(workflow)[1]);
  assert.deepEqual(parts, Array.from({ length: shards }, (_, index) => index + 1));
  // No path filter: a new test file must never be left out.
  assert.match(workflow, /exec vitest run --shard=\S+ \S+ \S+ --testTimeout=\d+\n/);
});

test("production waits for the WebGL tests in a real browser", () => {
  const job = /\n {2}webgl-tests:\n([\s\S]*?)\n {2}\w[\w-]*:\n/.exec(workflow)[1];
  assert.match(job, /command -v google-chrome \|\| command -v chromium/);
  assert.match(job, /pnpm --filter @workspace\/brickbuilder run test:webgl\n/);
  assert.doesNotMatch(job, /continue-on-error/);
});

test("repeating only the production job finds the bundle of the attempt that built it", () => {
  assert.match(workflow, /outputs:\s*\n(?:\s+.*\n)*?\s+build_attempt: \$\{\{ github\.run_attempt \}\}/);
  const production = workflow.slice(workflow.indexOf("\n  production:"));
  const downloads = [...production.matchAll(/uses: actions\/download-artifact@\S+\s+with:\s+name: (.+)/g)].map(match => match[1]);
  assert.equal(downloads.length, 2);
  for (const name of downloads) assert.match(name, /-\$\{\{ needs\.android\.outputs\.build_attempt \}\}$/);
});

test("actions of other publishers are pinned to a commit, because a tag can be moved", () => {
  const advisories = readFileSync(new URL("../../.github/workflows/dependency-advisories.yml", import.meta.url), "utf8");
  const foreign = [...`${workflow}\n${advisories}`.matchAll(/uses: (\S+)/g)].map(match => match[1])
    .filter(name => !name.startsWith("actions/"));
  assert.ok(foreign.length >= 7);
  for (const name of foreign) assert.match(name, /@[0-9a-f]{40}$/);
});

test("the changelog is extended from the complete history before the app is built", () => {
  const build = workflow.slice(workflow.indexOf("\n  android:"), workflow.indexOf("\n  tests:"));
  assert.match(build, /uses: actions\/checkout@\S+\s+with:\s+fetch-depth: 0/);
  const extend = build.indexOf("run: node scripts/android/changelog.mjs");
  assert.ok(extend > build.indexOf("id: release") && extend < build.indexOf("android:prepare"));
});
