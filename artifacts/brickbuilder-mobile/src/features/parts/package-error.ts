import { translate, type Locale } from "@/i18n/messages";
import { PartPackageFetchError } from "./library";

export function formatPartPackageFetchError(error: unknown, locale: Locale): string | null {
  if (!(error instanceof PartPackageFetchError)) return null;
  const { packageId, reason, url, origin, frame, serviceWorker } = error.diagnostics;
  return translate(locale, "parts.packageFetchFailed", {
    id: packageId,
    reason,
    url,
    origin,
    frame: translate(locale, frame === "top-level"
      ? "parts.frameTopLevel"
      : frame === "embedded" ? "parts.frameEmbedded" : "parts.frameUnknown"),
    serviceWorker: serviceWorker === "none"
      ? translate(locale, "parts.serviceWorkerNone")
      : serviceWorker,
  });
}
