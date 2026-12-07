const maximumVersionCode = 2_100_000_000;

export function resolveAndroidVersionName(versionCode, override = "") {
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > maximumVersionCode) {
    throw new Error("Android version code must be an integer from 1 to 2100000000.");
  }
  const versionName = override.trim() || `1.0.${versionCode}`;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$/.test(versionName)) {
    throw new Error("Invalid Android version name.");
  }
  return versionName;
}
