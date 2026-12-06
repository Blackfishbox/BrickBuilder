import { createSign } from "node:crypto";
import { pathToFileURL } from "node:url";

const publisherScope = "https://www.googleapis.com/auth/androidpublisher";
const publisherApiRoot = "https://androidpublisher.googleapis.com/androidpublisher/v3";

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function readServiceAccount(value) {
  if (!value) throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is required.");

  let account;
  try {
    account = JSON.parse(value);
  } catch {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON must be valid service-account JSON.");
  }
  if (
    account?.type !== "service_account" ||
    typeof account.client_email !== "string" ||
    typeof account.private_key !== "string" ||
    typeof account.token_uri !== "string"
  ) {
    throw new Error("Google Play credentials must contain a service account email, private key and token URI.");
  }
  const tokenUrl = new URL(account.token_uri);
  if (tokenUrl.protocol !== "https:") {
    throw new Error("Google Play token URI must use HTTPS.");
  }
  return account;
}

export function createServiceAccountAssertion(account, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = base64UrlJson({
    iss: account.client_email,
    scope: publisherScope,
    aud: account.token_uri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  });
  const unsigned = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(account.private_key.replace(/\\n/g, "\n"), "base64url");
  return `${unsigned}.${signature}`;
}

async function parseResponse(response, operation) {
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`${operation} returned invalid JSON (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    const message = data.error?.message ?? data.error_description ?? response.statusText ?? "unknown error";
    throw new Error(`${operation} failed (HTTP ${response.status}): ${message}`);
  }
  return data;
}

async function createAccessToken(account, fetchImpl) {
  const assertion = createServiceAccountAssertion(account);
  const response = await fetchImpl(account.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const token = await parseResponse(response, "Google OAuth token request");
  if (typeof token.access_token !== "string" || !token.access_token) {
    throw new Error("Google OAuth token response did not include an access token.");
  }
  return token.access_token;
}

async function publisherRequest(fetchImpl, accessToken, path, { method = "GET", body } = {}) {
  const response = await fetchImpl(`${publisherApiRoot}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  return parseResponse(response, `Google Play ${method} ${path}`);
}

function codeList(track) {
  return (track.releases ?? []).flatMap(release =>
    (release.versionCodes ?? []).map(code => BigInt(String(code))),
  );
}

export async function promoteAlphaRelease({
  serviceAccountJson,
  packageName,
  versionCode,
  fetchImpl = fetch,
}) {
  if (!packageName || typeof packageName !== "string") {
    throw new Error("GOOGLE_PLAY_PACKAGE_NAME is required.");
  }
  if (!/^[1-9][0-9]*$/.test(String(versionCode))) {
    throw new Error("GOOGLE_PLAY_VERSION_CODE must be a positive integer.");
  }
  const targetVersionCode = BigInt(String(versionCode));
  const account = readServiceAccount(serviceAccountJson);
  const accessToken = await createAccessToken(account, fetchImpl);
  const appPath = `/applications/${encodeURIComponent(packageName)}/edits`;

  const edit = await publisherRequest(fetchImpl, accessToken, appPath, {
    method: "POST",
    body: {},
  });
  if (typeof edit.id !== "string" || !edit.id) {
    throw new Error("Google Play did not return an edit ID.");
  }

  const editPath = `${appPath}/${encodeURIComponent(edit.id)}`;
  const [alphaTrack, productionTrack] = await Promise.all([
    publisherRequest(fetchImpl, accessToken, `${editPath}/tracks/alpha`),
    publisherRequest(fetchImpl, accessToken, `${editPath}/tracks/production`),
  ]);

  const alphaRelease = (alphaTrack.releases ?? []).find(release =>
    (release.versionCodes ?? []).some(code => BigInt(String(code)) === targetVersionCode),
  );
  if (!alphaRelease) {
    throw new Error(`Alpha track does not contain version code ${targetVersionCode}; production was not changed.`);
  }
  if (alphaRelease.status !== "completed") {
    throw new Error(`Alpha version code ${targetVersionCode} is not a completed release; production was not changed.`);
  }

  const unfinishedProductionRelease = (productionTrack.releases ?? []).find(
    release => release.status && release.status !== "completed",
  );
  if (unfinishedProductionRelease) {
    throw new Error(
      `Production has an unfinished ${unfinishedProductionRelease.status} release; refusing to replace that rollout.`,
    );
  }

  const currentProductionCodes = codeList(productionTrack);
  if (currentProductionCodes.some(code => code >= targetVersionCode)) {
    throw new Error(`Production already contains version code ${targetVersionCode} or newer; refusing to replace it.`);
  }

  const promotedRelease = {
    ...(alphaRelease.name ? { name: alphaRelease.name } : {}),
    versionCodes: [String(targetVersionCode)],
    status: "completed",
    ...(alphaRelease.releaseNotes?.length ? { releaseNotes: alphaRelease.releaseNotes } : {}),
    ...(Number.isInteger(alphaRelease.inAppUpdatePriority)
      ? { inAppUpdatePriority: alphaRelease.inAppUpdatePriority }
      : {}),
  };
  await publisherRequest(fetchImpl, accessToken, `${editPath}/tracks/production`, {
    method: "PUT",
    body: { track: "production", releases: [promotedRelease] },
  });

  const commitQuery = new URLSearchParams({
    changesNotSentForReview: "false",
    changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
  });
  await publisherRequest(fetchImpl, accessToken, `${editPath}:commit?${commitQuery}`, {
    method: "POST",
  });

  return {
    editId: edit.id,
    versionCode: String(targetVersionCode),
    releaseName: promotedRelease.name ?? null,
  };
}

async function main() {
  const result = await promoteAlphaRelease({
    serviceAccountJson: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
    packageName: process.env.GOOGLE_PLAY_PACKAGE_NAME,
    versionCode: process.env.GOOGLE_PLAY_VERSION_CODE,
  });
  console.log(
    `Promoted existing alpha version code ${result.versionCode} to production` +
    (result.releaseName ? ` as "${result.releaseName}".` : "."),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
