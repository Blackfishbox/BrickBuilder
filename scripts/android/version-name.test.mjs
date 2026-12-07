import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAndroidVersionName } from "./version-name.mjs";

test("uses the version code as the third component by default", () => {
  assert.equal(resolveAndroidVersionName(372), "1.0.372");
});

test("keeps explicit manual version-name overrides", () => {
  assert.equal(resolveAndroidVersionName(372, "  1.1.0  "), "1.1.0");
});

test("rejects invalid codes and overrides", () => {
  for (const code of [0, -1, 2_100_000_001, 1.5, Number.NaN]) {
    assert.throws(() => resolveAndroidVersionName(code), /version code/);
  }
  assert.throws(() => resolveAndroidVersionName(372, "1.0"), /version name/);
});
