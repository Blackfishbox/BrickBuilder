import { readFile } from "node:fs/promises";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderReleasePrivacy } from "./release-privacy.mjs";

const template = await readFile(new URL("./privacy.html", import.meta.url), "utf8");
const pwaPolicy = await readFile(new URL("../../artifacts/brickbuilder/public/privacy.html", import.meta.url), "utf8");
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

test("keeps PWA and Android privacy notices separate", () => {
  assert.match(pwaPolicy, /\bPWA\b/);
  assert.doesNotMatch(pwaPolicy, /Android|Google Play|RevenueCat|Premium/i);
  assert.match(pwaPolicy, /This policy applies to the BrickBuilder PWA in which it is opened/);
  assert.match(pwaPolicy, /Diese Erklärung gilt für die BrickBuilder-PWA, in der sie geöffnet wird/);
  assert.match(template, /Google Play Billing/);
  assert.match(template, /RevenueCat/);
  assert.match(template, /Downloading additional, missing parts geometry online is available only while Premium is unlocked/);
  assert.doesNotMatch(template, /\bPWA\b|progressive web app/i);
});

test("dates the Android notice and assigns API server access to BrickBuilder", () => {
  assert.match(template, /Updated: 23 December 2026/);
  assert.match(template, /Stand: 23\. Dezember 2026/);
  assert.match(template, /Ultahost has no access to the server/);
  assert.match(template, /Ultahost hat keinen Zugriff auf den Server/);
  assert.match(template, /BrickBuilder retains the server's access and error logs for <strong>30 days<\/strong> and then deletes them/);
  assert.match(template, /BrickBuilder bewahrt die Zugriffs- und Fehlerprotokolle des Servers <strong>30 Tage<\/strong> auf und löscht sie anschließend/);
  assert.doesNotMatch(template, /hosting provider receives connection data/i);
  assert.doesNotMatch(template, /Hosting-Dienstleister von BrickBuilder erhält.*Verbindungsdaten/i);
  assert.match(template, /Without Premium, normal and Studio instruction PDFs are limited to 10 content pages/);
  assert.match(template, /Ohne Premium sind normale und Studio-Anleitungs-PDFs auf insgesamt 10 Inhaltsseiten begrenzt/);
});

test("uses the BrickBuilder perspective consistently in German and English", () => {
  for (const policy of [template, pwaPolicy]) {
    assert.doesNotMatch(policy, /\b(?:ich|mich|mir|mein(?:e|er|es|en|em)?|wir|uns|unser(?:e|er|es|en|em)?|I|me|my|we|our)\b/i);
    assert.match(policy, /erreichst du BrickBuilder unter/);
    assert.doesNotMatch(policy, /vom Verantwortlichen des Servers|not undertaken by the server operator/);
  }
  assert.match(template, /who is the controller under data protection law/);
  assert.match(template, /Diese ist datenschutzrechtlich verantwortlich/);
  assert.match(pwaPolicy, /The person named above is the controller for the processing described in this policy/);
  assert.match(pwaPolicy, /Die oben genannte Person ist für die in dieser Erklärung beschriebenen Verarbeitungen datenschutzrechtlich verantwortlich/);
  for (const policy of [template, pwaPolicy]) {
    assert.match(policy, /\[Name des Verantwortlichen\]/);
    assert.match(policy, /data-copy="controllerText"/);
  }
});
