import { readFile } from "node:fs/promises";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderReleasePrivacy } from "./release-privacy.mjs";

const template = await readFile(new URL("./privacy.html", import.meta.url), "utf8");
const pwaPolicy = await readFile(new URL("../../artifacts/brickbuilder-mobile/public/privacy.html", import.meta.url), "utf8");
const websitePolicy = await readFile(new URL("../../landing-page/privacy.html", import.meta.url), "utf8");
const fixture = {
  PRIVACY_CONTROLLER_NAME: 'Example & <script>"Name"</script>',
  PRIVACY_CONTROLLER_CO: "c/o Example & Co.",
  PRIVACY_CONTROLLER_STREET: "Example street 1",
  PRIVACY_CONTROLLER_POSTAL_CITY: "12345 Example City",
  PRIVACY_CONTROLLER_COUNTRY: "Example Country",
};
test("renders all five fields as escaped text without altering source or unrelated content", () => {
  const result = renderReleasePrivacy(template, fixture);
  assert.ok(result.includes("Example &amp; &lt;script&gt;&quot;Name&quot;&lt;/script&gt;"));
  assert.ok(result.includes("c/o Example &amp; Co."));
  assert.ok(result.includes("Example street 1"));
  assert.ok(result.indexOf("c/o Example &amp; Co.") > result.indexOf("Example &amp; &lt;script&gt;"));
  assert.ok(result.indexOf("c/o Example &amp; Co.") < result.indexOf("Example street 1"));
  assert.ok(result.includes("12345 Example City"));
  assert.ok(result.includes("Example Country"));
  assert.ok(result.includes("support@blackfishbox.de"));
  assert.ok(template.includes("[Name des Verantwortlichen]"));
  assert.ok(!result.includes("[Name des Verantwortlichen]"));
  assert.ok(!result.includes('Example & <script>"Name"</script>'));
  assert.doesNotMatch(result, /\bpwa\b|progressive web app/i);
});
test("fails closed for every missing release field", () => {
  for (const key of Object.keys(fixture).filter(key => key !== "PRIVACY_CONTROLLER_CO")) {
    assert.throws(() => renderReleasePrivacy(template, { ...fixture, [key]: "" }),
      error => error.message === `Missing or invalid release secret: ${key}`);
  }
});
test("omits the optional c/o line when its secret is blank", () => {
  const result = renderReleasePrivacy(template, { ...fixture, PRIVACY_CONTROLLER_CO: "" });
  assert.ok(!result.includes("[c/o Zeile]"));
  assert.ok(!result.includes("data-privacy-controller-co"));
  assert.ok(!result.includes("<br>\n        <br>"));
  assert.ok(result.includes("Example street 1"));
});
test("rejects invalid optional c/o values", () => {
  for (const value of ["[c/o Zeile]", "Invalid\nValue", "x".repeat(301)]) {
    assert.throws(() => renderReleasePrivacy(template, { ...fixture, PRIVACY_CONTROLLER_CO: value }),
      error => error.message === "Missing or invalid release secret: PRIVACY_CONTROLLER_CO");
  }
});
test("rejects placeholders, control characters and oversized values without logging them", () => {
  for (const value of ["[Name]", "PRIVATE\nVALUE", "x".repeat(301)]) {
    assert.throws(() => renderReleasePrivacy(template, { ...fixture, PRIVACY_CONTROLLER_NAME: value }),
      error => error.message === "Missing or invalid release secret: PRIVACY_CONTROLLER_NAME");
  }
});
test("rejects missing or duplicate source placeholders", () => {
  assert.throws(() => renderReleasePrivacy(template.replace("[Land]", ""), fixture), /exactly one/);
  assert.throws(() => renderReleasePrivacy(template + "[Land]", fixture), /exactly one/);
});

test("keeps Android release notice scoped while the PWA policy also covers Android", () => {
  assert.match(pwaPolicy, /\bPWA\b/);
  assert.match(pwaPolicy, /Android, Google Play, and Premium/);
  assert.match(pwaPolicy, /Google Play Billing/);
  assert.match(pwaPolicy, /RevenueCat/);
  assert.match(pwaPolicy, /On Android, online geometry loading is available only with Premium and is off by default/);
  assert.match(template, /Google Play Billing/);
  assert.match(template, /RevenueCat/);
  assert.doesNotMatch(template, /\bPWA\b|progressive web app/i);
});

test("uses the BrickBuilder perspective consistently in German and English", () => {
  for (const policy of [template, pwaPolicy, websitePolicy]) {
    assert.doesNotMatch(policy, /\b(?:ich|mich|mir|mein(?:e|er|es|en|em)?|wir|uns|unser(?:e|er|es|en|em)?|I|me|my|we|our)\b/i);
    assert.match(policy, /erreichst du BrickBuilder unter/);
    assert.doesNotMatch(policy, /vom Verantwortlichen des Servers|not undertaken by the server operator/);
  }
  for (const policy of [template, pwaPolicy]) {
    assert.match(policy, /who is the controller under data protection law/);
    assert.match(policy, /Diese ist datenschutzrechtlich verantwortlich/);
    assert.match(policy, /\[Name des Verantwortlichen\]/);
    assert.match(policy, /data-copy="controllerText"/);
  }
});
