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
    /production:\s*\n\s+name: Publish production release\s*\n\s+needs: android\s*\n\s+if: \$\{\{ github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /name: Publish the signed bundle directly to production/);
  assert.match(workflow, /tracks: production/);
  assert.doesNotMatch(workflow, /name: Publish closed test \(alpha\)|tracks: alpha|publish_alpha:/);
});

test("a no-Android-release commit still builds but skips the production job", () => {
  assert.match(
    workflow,
    /if: \$\{\{ github\.ref == 'refs\/heads\/main' && !?\(?[^\\n]*github\.event_name == 'push'[^\\n]*contains\(github\.event\.head_commit\.message, 'No-Android-Release: true'\)/,
  );
  assert.match(workflow, /jobs:\s*\n\s+android:/);
});
