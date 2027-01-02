import { importLDraw } from "../../formats/ldraw/import";
import { requireGeometryPermission } from "../../privacy/geometry-consent";
import { ThumbnailQueue } from "./queue";
import { cachedThumbnailSource } from "./snapshot-source";
import { getImportPartFailures } from "../../formats/import-failures";

const VALID_ID = /^[a-z0-9_-]+$/i;

/** Importing a list of parts stores the geometry of all complete ones in the offline cache. */
async function importParts(
  ldrawIds: readonly string[], signal: AbortSignal, timeout: number, options: { online: boolean; retry: boolean },
) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(() => controller.abort(new Error("Zeitlimit beim Laden der Vorschaugeometrie.")), timeout);
  try {
    const bytes = new TextEncoder().encode(
      `0 Catalog preview\n${ldrawIds.map(id => `1 16 0 0 0 1 0 0 0 1 0 0 0 1 ${id}.dat\n`).join("")}`);
    const document = await importLDraw(bytes, "preview.ldr", "ldr", bytes, { signal: controller.signal, ...options });
    controller.signal.throwIfAborted();
    return document.imported;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

// Share one acquisition lane across visible catalog rows, independently of color.
// Results live in IndexedDB, not a second in-memory success cache.
const acquisitions = new ThumbnailQueue<string>(async (ldrawId, signal) => {
  requireGeometryPermission();
  if (!VALID_ID.test(ldrawId)) throw new Error("Ungültige LDraw-Teilenummer.");
  const imported = await importParts([ldrawId], signal, 30_000, { online: true, retry: true });
  if (imported?.instances[0]?.part.status !== "resolved") {
    const reasons = imported
      ? [...new Set(getImportPartFailures(imported).flatMap(failure => failure.reasons))].slice(0, 3).join(" ") : "";
    throw new Error(`Vorschaugeometrie für LDraw ${ldrawId} konnte nicht vollständig geladen werden. ${reasons}`.trim());
  }
  if (!await cachedThumbnailSource(ldrawId)) {
    throw new Error("Vorschaugeometrie konnte nicht offline gespeichert werden. Speicherplatz prüfen und erneut versuchen.");
  }
  return "ready";
}, 0, 0);

export function acquireThumbnailGeometry(ldrawId: string, signal: AbortSignal) {
  return acquisitions.request(ldrawId, ldrawId, signal);
}

/**
 * Gets several parts from the package that comes with the app, which is large
 * and therefore unpacked only once. Never contacts a server: the user has agreed
 * to that for building, importing and searching, not for work in the background.
 */
export async function acquireBundledGeometry(ldrawIds: readonly string[], signal: AbortSignal): Promise<void> {
  const valid = ldrawIds.filter(id => VALID_ID.test(id));
  if (valid.length) await importParts(valid, signal, 60_000, { online: false, retry: false });
}
