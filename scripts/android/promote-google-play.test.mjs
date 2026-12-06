import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import {
  createServiceAccountAssertion,
  promoteAlphaRelease,
} from "./promote-google-play.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
const serviceAccount = {
  type: "service_account",
  client_email: "play-publisher@example.test",
  private_key: privateKeyPem,
  token_uri: "https://oauth2.example.test/token",
};
const serviceAccountJson = JSON.stringify(serviceAccount);
const packageName = "example.brickbuilder";
const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "content-type": "application/json" },
});

function makeFetch({ alphaTrack, productionTrack }) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const requestUrl = new URL(url);
    calls.push({ url: requestUrl, options });
    if (requestUrl.href === serviceAccount.token_uri) {
      const form = new URLSearchParams(options.body);
      const assertion = form.get("assertion");
      assert.ok(assertion);
      const [header, payload, signature] = assertion.split(".");
      const signedBytes = Buffer.from(`${header}.${payload}`);
      assert.equal(verify("RSA-SHA256", signedBytes, publicKey, Buffer.from(signature, "base64url")), true);
      assert.equal(JSON.parse(Buffer.from(payload, "base64url").toString()).scope,
        "https://www.googleapis.com/auth/androidpublisher");
      return jsonResponse({ access_token: "test-access-token" });
    }
    const path = requestUrl.pathname;
    if (path.endsWith("/applications/example.brickbuilder/edits") && options.method === "POST") {
      return jsonResponse({ id: "edit-123" });
    }
    if (path.endsWith("/edits/edit-123/tracks/alpha") && options.method === "GET") {
      return jsonResponse(alphaTrack);
    }
    if (path.endsWith("/edits/edit-123/tracks/production") && options.method === "GET") {
      return jsonResponse(productionTrack);
    }
    if (path.endsWith("/edits/edit-123/tracks/production") && options.method === "PUT") {
      return jsonResponse(JSON.parse(options.body));
    }
    if (path.endsWith("/edits/edit-123:commit") && options.method === "POST") {
      return jsonResponse({ id: "edit-123" });
    }
    throw new Error(`Unexpected Google Play API request: ${options.method} ${requestUrl}`);
  };
  return { fetchImpl, calls };
}

const alphaRelease = {
  name: "1.0.0 (365)",
  versionCodes: ["365"],
  status: "completed",
  releaseNotes: [
    { language: "de-DE", text: "Projekte werden vor dem Schließen gespeichert." },
    { language: "en-US", text: "Projects are saved before the app closes." },
  ],
};

test("signs a short-lived Google service-account assertion for the publisher scope", () => {
  const now = 1_800_000_000;
  const assertion = createServiceAccountAssertion(serviceAccount, now);
  const [headerPart, payloadPart, signaturePart] = assertion.split(".");
  const input = Buffer.from(`${headerPart}.${payloadPart}`);
  const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString());

  assert.equal(JSON.parse(Buffer.from(headerPart, "base64url").toString()).alg, "RS256");
  assert.equal(payload.iss, serviceAccount.client_email);
  assert.equal(payload.aud, serviceAccount.token_uri);
  assert.equal(payload.scope, "https://www.googleapis.com/auth/androidpublisher");
  assert.equal(payload.iat, now);
  assert.equal(payload.exp, now + 3600);
  assert.equal(verify("RSA-SHA256", input, publicKey, Buffer.from(signaturePart, "base64url")), true);
});

test("promotes the existing completed alpha version without uploading its bundle again", async () => {
  const { fetchImpl, calls } = makeFetch({
    alphaTrack: { track: "alpha", releases: [alphaRelease] },
    productionTrack: { track: "production", releases: [{ versionCodes: ["364"], status: "completed" }] },
  });
  const result = await promoteAlphaRelease({
    serviceAccountJson,
    packageName,
    versionCode: "365",
    fetchImpl,
  });

  const productionUpdate = calls.find(call =>
    call.options.method === "PUT" && call.url.pathname.endsWith("/tracks/production"),
  );
  const body = JSON.parse(productionUpdate.options.body);
  assert.deepEqual(body, {
    track: "production",
    releases: [{
      name: "1.0.0 (365)",
      versionCodes: ["365"],
      status: "completed",
      releaseNotes: alphaRelease.releaseNotes,
    }],
  });
  assert.ok(calls.some(call => call.url.pathname.endsWith("/edits/edit-123:commit")));
  assert.ok(!calls.some(call => call.url.pathname.includes("/bundles") || call.url.pathname.includes("/apks")));
  const commit = calls.find(call => call.url.pathname.endsWith("/edits/edit-123:commit"));
  assert.equal(commit.url.searchParams.get("changesNotSentForReview"), "false");
  assert.equal(commit.url.searchParams.get("changesInReviewBehavior"), "ERROR_IF_IN_REVIEW");
  assert.deepEqual(result, { editId: "edit-123", versionCode: "365", releaseName: "1.0.0 (365)" });
});

test("refuses production changes when the requested code is absent from alpha", async () => {
  const { fetchImpl, calls } = makeFetch({
    alphaTrack: { track: "alpha", releases: [{ ...alphaRelease, versionCodes: ["366"] }] },
    productionTrack: { track: "production", releases: [] },
  });
  await assert.rejects(
    promoteAlphaRelease({ serviceAccountJson, packageName, versionCode: "365", fetchImpl }),
    /Alpha track does not contain version code 365/,
  );
  assert.ok(!calls.some(call => call.options.method === "PUT"));
  assert.ok(!calls.some(call => call.url.pathname.endsWith(":commit")));
});

test("refuses to replace a production release with an older or already-live code", async () => {
  const { fetchImpl } = makeFetch({
    alphaTrack: { track: "alpha", releases: [alphaRelease] },
    productionTrack: { track: "production", releases: [{ versionCodes: ["365"], status: "completed" }] },
  });
  await assert.rejects(
    promoteAlphaRelease({ serviceAccountJson, packageName, versionCode: "365", fetchImpl }),
    /Production already contains version code 365 or newer/,
  );
});

test("refuses to replace an unfinished production rollout", async () => {
  const { fetchImpl, calls } = makeFetch({
    alphaTrack: { track: "alpha", releases: [alphaRelease] },
    productionTrack: { track: "production", releases: [{
      versionCodes: ["364"],
      status: "inProgress",
      userFraction: 0.2,
    }] },
  });
  await assert.rejects(
    promoteAlphaRelease({ serviceAccountJson, packageName, versionCode: "365", fetchImpl }),
    /Production has an unfinished inProgress release/,
  );
  assert.ok(!calls.some(call => call.options.method === "PUT"));
  assert.ok(!calls.some(call => call.url.pathname.endsWith(":commit")));
});

test("requires a positive decimal version code before making network calls", async () => {
  const { fetchImpl, calls } = makeFetch({
    alphaTrack: { track: "alpha", releases: [alphaRelease] },
    productionTrack: { track: "production", releases: [] },
  });
  await assert.rejects(
    promoteAlphaRelease({ serviceAccountJson, packageName, versionCode: "0", fetchImpl }),
    /positive integer/,
  );
  assert.equal(calls.length, 0);
});
