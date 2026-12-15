import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(
  new URL("../../.github/workflows/android-google-play.yml", import.meta.url),
  "utf8",
);

test("main pushes publish to alpha automatically", () => {
  assert.match(workflow, /push:\s*\n\s+branches:\s*\[main\]/);
  assert.match(
    workflow,
    /publish:\s*\n\s+name: Publish closed test \(alpha\)\s*\n\s+needs: android\s*\n\s+if: github\.ref == 'refs\/heads\/main'/,
  );
  assert.doesNotMatch(workflow, /publish_alpha:/);
  assert.match(workflow, /production:\s*\n\s+name: Publish production release\s*\n\s+needs: \[android, publish\]/);
  assert.match(workflow, /environment: production/);
});
