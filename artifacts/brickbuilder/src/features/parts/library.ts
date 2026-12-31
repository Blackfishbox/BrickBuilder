import { partOrder } from "./part-order";
import { z } from "zod";
import { gunzipSync } from "fflate";
import { builderDatabase } from "@/storage/database";
import catalog from "./catalog.json";
import type { PackageManifest, PackagePayload, LibraryPart } from "./types";
import { mappingEvidenceSchema } from "./mapping-schema";
import { matchesPartSearchText, normalizePartSearchText } from "./search-normalize";
import { resolvePartMapping } from "./bricklink-evidence";
import packageFallbacks from "virtual:brickbuilder/package-fallbacks";

export const PART_PACKAGES = catalog as PackageManifest[];

export interface PartPackageFetchDiagnostics {
  packageId: string;
  reason: string;
  url: string;
  origin: string;
  frame: "top-level" | "embedded" | "unknown";
  serviceWorker: string;
}

export class PartPackageFetchError extends TypeError {
  readonly code = "PART_PACKAGE_FETCH_FAILED";

  constructor(readonly diagnostics: PartPackageFetchDiagnostics) {
    super("Part package could not be fetched.");
    this.name = "PartPackageFetchError";
  }
}

const safePath = z.string().regex(/^(parts|p)\/[a-z0-9_/-]+\.dat$/);
const payloadSchema = z.object({
  id: z.string(),
  version: z.string(),
  parts: z.array(z.object({
    id: z.string(), packageId: z.string(), ldrawId: z.string().regex(/^[a-z0-9_-]+$/),
    name: z.string(), category: z.string(), keywords: z.array(z.string()), file: safePath,
    mappings: z.array(mappingEvidenceSchema).optional(),
  })),
  files: z.array(z.object({
    path: safePath, sourceUrl: z.string().url(), author: z.string().min(1),
    license: z.enum(["CC-BY-4.0", "CC0-1.0"]), content: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    byteLength: z.number().int().nonnegative().optional(),
  })),
  legalDocuments: z.array(z.object({
    name: z.string(), sourceUrl: z.string().url(), content: z.string().min(1),
  })),
});

export function validatePayload(input: unknown, manifest: PackageManifest): PackagePayload {
  const payload = payloadSchema.parse(input);
  if (payload.id !== manifest.id || payload.version !== manifest.version ||
      payload.parts.length !== manifest.partCount || payload.files.length !== manifest.fileCount) {
    throw new Error("Paket stimmt nicht mit dem Katalog überein.");
  }
  const paths = new Set(payload.files.map(file => file.path));
  if (payload.files.some(file => file.license === "CC0-1.0") &&
      !payload.legalDocuments.some(doc => doc.name.includes("CC0") && doc.content.includes("Creative Commons"))) {
    throw new Error("CC0-Lizenztext fehlt im Paket.");
  }
  for (const name of ["CAreadme.txt", "CAlicense4.txt"]) {
    if (!payload.legalDocuments.some(doc => doc.name === name &&
      doc.sourceUrl === `https://library.ldraw.org/library/official/${name}`)) {
      throw new Error("Lizenztext fehlt im Paket.");
    }
    if (payload.files.some(file => file.sourceUrl.startsWith("https://library.ldraw.org/library/unofficial/")) &&
        !payload.legalDocuments.some(doc => doc.name === name &&
          doc.sourceUrl === `https://library.ldraw.org/library/unofficial/${name}`)) {
      throw new Error("Inoffizieller Lizenztext fehlt im Paket.");
    }
  }
  if (paths.size !== payload.files.length ||
      new Set(payload.parts.map(part => part.id)).size !== payload.parts.length) {
    throw new Error("Doppelte Einträge im Teilepaket.");
  }
  for (const part of payload.parts) {
    if (part.packageId !== payload.id || part.id !== `${payload.id}:${part.ldrawId}` ||
        part.file !== `parts/${part.ldrawId}.dat` || !paths.has(part.file)) {
      throw new Error("Ungültige Teilezuordnung.");
    }
    for (const evidence of part.mappings ?? []) {
      const file = payload.files.find(f => f.path === part.file)!;
      const explicitIds = [...evidence.sourceLine.matchAll(/\bBrickLink\s+([a-z0-9_-]+)/gi)].map(m => m[1]);
      if (evidence.ldrawId !== part.ldrawId || evidence.sourceUrl !== file.sourceUrl ||
          evidence.author !== file.author || evidence.license !== file.license ||
          !/^0 !KEYWORDS /i.test(evidence.sourceLine) ||
          !file.content.split(/\r?\n/).includes(evidence.sourceLine) ||
          !explicitIds.includes(evidence.brickLinkId)) throw new Error("Unbelegte BrickLink-Zuordnung.");
    }
  }
  for (const file of payload.files) {
    const licenseHeader = file.license === "CC-BY-4.0"
      ? "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt"
      : "0 !LICENSE Licensed under CC0 : see CAreadme.txt";
    const licensed = file.content.split(/\r?\n/).some(line => line === licenseHeader ||
      (file.license === "CC-BY-4.0" &&
       line === "0 !LICENSE Licensed under CC BY 2.0 and CC BY 4.0 : see CAreadme.txt"));
    if (![ "official", "unofficial" ].some(source =>
          file.sourceUrl === `https://library.ldraw.org/library/${source}/${file.path}`) ||
        !licensed) throw new Error("Lizenz oder Quelle nicht freigegeben.");
    for (const line of file.content.split(/\r?\n/)) {
      if (!/^1\s/.test(line)) continue;
      const ref = line.trim().split(/\s+/).slice(14).join(" ").replaceAll("\\", "/").toLowerCase();
      if (ref.includes("..") || !(paths.has(`parts/${ref}`) || paths.has(`p/${ref}`))) {
        throw new Error(`Fehlendes Unterteil: ${ref}`);
      }
    }
  }
  return payload;
}

export async function installPackage(id: string, signal?: AbortSignal): Promise<void> {
  const manifest = PART_PACKAGES.find(pkg => pkg.id === id);
  if (!manifest) throw new Error("Unbekanntes Teilepaket.");
  const appUrl = typeof window === "undefined" ? "http://localhost/" : window.location.href;
  const packageUrl = new URL(`${import.meta.env.BASE_URL}${manifest.url}`, appUrl).href;
  // Default caching permits the PWA precache and Capacitor asset handler offline.
  let response: Response | undefined;
  let networkError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await fetch(packageUrl, {
        credentials: "same-origin",
        signal,
        ...(attempt === 1 ? { cache: "reload" as RequestCache } : {}),
      });
      break;
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
      networkError = error;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 180));
    }
  }
  let bytes: ArrayBuffer;
  if (response) {
    if (!response.ok) throw new Error(`Download fehlgeschlagen (HTTP ${response.status}).`);
    bytes = await response.arrayBuffer();
  } else if (manifest.bundled && packageFallbacks[manifest.id]) {
    // Public part assets are also available as on-demand app chunks. If the
    // preview proxy cannot fetch one, installation still works from the same
    // reviewed bytes, with the normal length/hash/licence validation intact.
    try {
      const packageBase64 = await packageFallbacks[manifest.id]();
      const binary = atob(packageBase64);
      const fallbackBytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) {
        fallbackBytes[index] = binary.charCodeAt(index);
      }
      bytes = fallbackBytes.buffer;
    } catch (fallbackError) {
      const reason = networkError instanceof Error ? networkError.message : "Unbekannter Netzwerkfehler";
      const fallbackReason = fallbackError instanceof Error ? fallbackError.message : "Unbekannter Fallback-Fehler";
      const origin = typeof window === "undefined" ? "unknown" : window.location.origin;
      const frame: PartPackageFetchDiagnostics["frame"] = typeof window === "undefined"
        ? "unknown" : window.top === window.self ? "top-level" : "embedded";
      const serviceWorker = typeof navigator === "undefined"
        ? "unknown" : navigator.serviceWorker?.controller?.scriptURL ?? "none";
      throw new PartPackageFetchError({
        packageId: manifest.id,
        reason: `${reason}; local fallback failed: ${fallbackReason}`,
        url: packageUrl,
        origin,
        frame,
        serviceWorker,
      });
    }
  } else {
    const reason = networkError instanceof Error ? networkError.message : "Unbekannter Netzwerkfehler";
    const origin = typeof window === "undefined" ? "unknown" : window.location.origin;
    const frame: PartPackageFetchDiagnostics["frame"] = typeof window === "undefined"
      ? "unknown" : window.top === window.self ? "top-level" : "embedded";
    const serviceWorker = typeof navigator === "undefined"
      ? "unknown" : navigator.serviceWorker?.controller?.scriptURL ?? "none";
    throw new PartPackageFetchError({
      packageId: manifest.id, reason, url: packageUrl, origin, frame, serviceWorker,
    });
  }
  if (bytes.byteLength !== manifest.bytes) throw new Error("Unvollständiger Paketdownload.");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== manifest.sha256) throw new Error("Die Prüfsumme des Pakets ist ungültig.");
  const decoded = manifest.compression === "gzip" ? gunzipSync(new Uint8Array(bytes)) : new Uint8Array(bytes);
  const payload = validatePayload(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded)), manifest);
  for (const file of payload.files) {
    if (!file.sha256) continue;
    const encoded = new TextEncoder().encode(file.content);
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (actual !== file.sha256 || encoded.length !== file.byteLength) throw new Error("Datei-Prüfsumme stimmt nicht.");
  }
  for (const part of payload.parts) {
    for (const evidence of part.mappings ?? []) {
      const file = payload.files.find(f => f.path === part.file)!;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.content));
      const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      if (actual !== evidence.sourceSha256) throw new Error("Zuordnungsquelle: Prüfsumme stimmt nicht.");
    }
  }
  signal?.throwIfAborted();
  await builderDatabase.transaction("rw",
    builderDatabase.partPackages, builderDatabase.libraryParts, builderDatabase.libraryFiles, async () => {
      await builderDatabase.libraryParts.where("packageId").equals(id).delete();
      await builderDatabase.libraryFiles.where("packageId").equals(id).delete();
      await builderDatabase.libraryParts.bulkPut(payload.parts);
      await builderDatabase.libraryFiles.bulkPut(payload.files.map(file => ({
        ...file, id: `${id}:${file.path}`, packageId: id,
      })));
      await builderDatabase.partPackages.put({
        ...manifest, installedAt: new Date().toISOString(), legalDocuments: payload.legalDocuments,
      });
    });
}

let initialization: Promise<void> | undefined;
/** Only metadata/source text is installed; no mesh compilation or online resolver. */
export function ensureBundledPackages(): Promise<void> {
  if (initialization) return initialization;
  initialization = (async () => {
    for (const manifest of PART_PACKAGES.filter(pkg => pkg.bundled)) {
      const installed = await builderDatabase.partPackages.get(manifest.id);
      // Do not downgrade separately installed newer versions.
      if (installed && (installed.version > manifest.version ||
          (installed.version === manifest.version && installed.sha256 === manifest.sha256))) continue;
      await installPackage(manifest.id);
    }
  })().finally(() => { initialization = undefined; });
  return initialization;
}

export async function listInstalledPackages() {
  return builderDatabase.partPackages.toArray();
}

/** LDraw names the predecessor of a renamed part only "~Moved to …"; people know it by its name. */
const RENAMED_PARTS: Record<string, string> = { "3023": "Plate 1 x 2" };

export async function searchLocalParts(query = "", category = ""): Promise<LibraryPart[]> {
  // No network path here: installed catalogue remains available offline.
  const parts = (await builderDatabase.libraryParts.toArray()).map(part =>
    RENAMED_PARTS[part.ldrawId] && part.name.startsWith("~Moved to") ? { ...part, name: RENAMED_PARTS[part.ldrawId] } : part);
  const normalizedQuery = normalizePartSearchText(query.trim());
  const matching = parts.flatMap(part => {
    let confirmedNames = "";
    let confirmedExactNames: string[] = [];
    if (query.trim()) {
      const mapping = resolvePartMapping(part.ldrawId, [part]);
      if (mapping.status === "confirmed") {
        confirmedExactNames = mapping.candidates.map(candidate => candidate.name);
        confirmedNames = confirmedExactNames.join(" ");
      }
    }
    const text = `${part.name} ${part.ldrawId} ${part.category} ${part.keywords.join(" ")} ${confirmedNames}`;
    if ((category && part.category !== category) || !matchesPartSearchText(query, text)) return [];
    const filename = part.file.split(/[\\/]/).at(-1)?.replace(/\.dat$/i, "") ?? "";
    const exactFields = [part.name, part.ldrawId, filename, ...part.keywords, ...confirmedExactNames];
    const exact = normalizedQuery && exactFields.some(value =>
      normalizePartSearchText(value.trim()) === normalizedQuery);
    return [{ part, exact: Boolean(exact) }];
  });
  return matching
    .sort((a, b) => Number(b.exact) - Number(a.exact) ||
      partOrder(a.part.ldrawId) - partOrder(b.part.ldrawId) ||
      a.part.name.localeCompare(b.part.name, "de", { numeric: true }))
    .map(({ part }) => part);
}

export async function getLocalPartFiles(packageId: string) {
  return builderDatabase.libraryFiles.where("packageId").equals(packageId).toArray();
}
