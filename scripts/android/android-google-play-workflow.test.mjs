import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(
  new URL("../../.github/workflows/android-google-play.yml", import.meta.url),
  "utf8",
);

test("alpha publication requires a manual opt-in", () => {
  assert.match(workflow, /publish_alpha:\s*\n\s+description:[^\n]+\n\s+required: false\n\s+default: false\n\s+type: boolean/);
  assert.match(
    workflow,
    /publish:\s*\n\s+name: Publish closed test \(alpha\)\s*\n\s+needs: android\s*\n\s+if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && inputs\.publish_alpha == true/,
  );
  assert.match(workflow, /production:\s*\n\s+name: Publish production release\s*\n\s+needs: \[android, publish\]/);
});
