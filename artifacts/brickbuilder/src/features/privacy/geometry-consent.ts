import { premiumActive } from "../premium/store";
import { REMOTE_GEOMETRY_KEY as KEY } from "./geometry-consent-key";
import { supportedLocales, translate, type Locale } from "../../i18n/messages";

export const GEOMETRY_API = "https://brickbuilder.blackfishbox.de/api";
export const isAndroidBuild = () => import.meta.env.VITE_NATIVE_ANDROID === "true";
/** The saved opt-in. Fail closed when device storage is unavailable; no network on first launch. */
export function storedGeometryConsent(): boolean {
  try { return localStorage.getItem(KEY) === "enabled"; } catch { return false; }
}
/** On Android, online loading is only ever active with Premium. */
export function remoteGeometryEnabled(): boolean {
  return storedGeometryConsent() && (!isAndroidBuild() || premiumActive());
}
export function setRemoteGeometryEnabled(enabled: boolean): boolean {
  try {
    localStorage.setItem(KEY, enabled ? "enabled" : "disabled");
    return storedGeometryConsent() === enabled;
  } catch { return false; }
}
export function requireGeometryPermission() {
  if (isAndroidBuild() && !storedGeometryConsent()) {
    throw new Error("Online-Nachladen ist deaktiviert. Unter Datenschutz kannst du es optional aktivieren und den Import erneut versuchen.");
  }
  if (isAndroidBuild() && !premiumActive()) {
    let locale: Locale = "en";
    try {
      const stored = localStorage.getItem("brickbuilder-language");
      if (supportedLocales.includes(stored as Locale)) locale = stored as Locale;
    } catch { /* Use the application's default language when storage is blocked. */ }
    throw new Error(translate(locale, "premium.required"));
  }
}
