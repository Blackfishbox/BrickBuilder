import type { MessageId } from "@/i18n/messages";
import type { ImportIssue } from "./types";

const issueMessages: Record<string, MessageId> = {
  "missing-part": "import.issue.missingPart",
  "geometry-fallback": "import.issue.geometryFallback",
  "geometry-invalid": "import.issue.invalidGeometry",
  "missing-bl-part": "import.issue.partMapping",
  "ambiguous-bl-part": "import.issue.ambiguousPartMapping",
  "missing-color": "import.issue.missingColor",
  "missing-bl-color": "import.issue.missingBricklinkColor",
  "ambiguous-bl-color": "import.issue.ambiguousBricklinkColor",
  "geometry-color": "import.issue.geometryColor",
  "geometry-cache": "import.issue.geometryCache",
  "geometry-download": "import.issue.geometryDownload",
  "geometry-cancelled": "import.issue.geometryCancelled",
  textures: "import.issue.textures",
  "io-scope": "import.issue.ioScope",
  "io-geometry-file-limit": "import.issue.ioGeometryFileLimit",
  "io-geometry-total-limit": "import.issue.ioGeometryTotalLimit",
  "io-instructions-limit": "import.issue.ioInstructionsLimit",
  "preflight-large-model": "import.issue.preflightLargeModel",
  "preflight-large-file": "import.issue.preflightLargeFile",
};

const knownImportErrors: [RegExp, MessageId][] = [
  [/^Unterstützte Dateien: JSON, LDR, MPD, IO\.$/i, "format.error.unsupportedFormat"],
  [/^Die Datei überschreitet 32 MiB\.$/i, "format.error.fileTooLarge"],
  [/^IO-Variante ohne model\.ldr wird nicht unterstützt\.$/i, "format.error.ioMissingModel"],
  [/^Ungültige ZIP-Größe/i, "format.error.zipInvalidSize"],
  [/^ZIP-Endverzeichnis fehlt\.$/i, "format.error.zipCorrupt"],
  [/^ZIP64, mehrteilige oder zu große Archive werden nicht unterstützt\.$/i, "format.error.zipUnsupportedArchive"],
  [/^Beschädigtes ZIP-Verzeichnis\.$/i, "format.error.zipCorrupt"],
  [/^ZIP-Eintrag zu groß, verschlüsselt oder nicht unterstützt\.$/i, "format.error.zipUnsupportedEntry"],
  [/^ZIP-Dateinamen müssen ASCII oder UTF-8 verwenden\.$/i, "format.error.zipInvalidName"],
  [/^Unsicherer oder doppelter ZIP-Pfad\.$/i, "format.error.zipUnsafePath"],
  [/^ZIP-Kopf stimmt nicht überein\.$/i, "format.error.zipCorrupt"],
  [/^Ungültige ZIP-Datengrenzen\.$/i, "format.error.zipCorrupt"],
  [/^Verschlüsselter ZIP-Kopf fehlt\.$/i, "format.error.zipCorrupt"],
  [/^ZIP-Verzeichnislänge stimmt nicht\.$/i, "format.error.zipCorrupt"],
  [/^Überlappende ZIP-Einträge\.$/i, "format.error.zipCorrupt"],
  [/^ZIP-Prüfsumme oder Größe ungültig:/i, "format.error.zipChecksum"],
  [/^ZIP-Eintrag zu groß \(maximal 32 MiB/i, "format.error.zipEntryTooLarge"],
  [/^Gelesene ZIP-Daten überschreiten das Speicherbudget/i, "format.error.zipMemoryBudget"],
  [/^Modelldatei zu groß oder ungültig\.$/i, "format.error.modelTooLargeOrInvalid"],
  [/^Doppeltes Untermodell\.$/i, "format.error.duplicateSubmodel"],
  [/^Zu viele Untermodelle\.$/i, "format.error.tooManySubmodels"],
  [/^Zyklische Untermodellreferenz:/i, "format.error.cyclicSubmodel"],
  [/^Untermodellhierarchie zu tief\.$/i, "format.error.submodelTooDeep"],
  [/^Maximal 10\.000 Teileinstanzen\.$/i, "format.error.tooManyInstances"],
  [/^Das Modell enthält keine Teileinstanzen\.$/i, "format.error.emptyModel"],
  [/^Ungültige LDraw-Referenzzeile\.$/i, "format.error.invalidReference"],
  [/^Ungültige LDraw-Matrix\.$/i, "format.error.invalidMatrix"],
  [/^Ungültiger LDraw-Farbcode\.$/i, "format.error.invalidColor"],
  [/^Unsichere Teilreferenz\.$/i, "format.error.unsafeReference"],
  [/^Transformation außerhalb sicherer Grenzen\.$/i, "format.error.invalidMatrix"],
  [/^Unsicherer Baugruppenname im IO-Archiv\.$/i, "format.error.unsafeReference"],
];

export function localizedImportError(
  error: unknown,
  t: (id: MessageId, values?: Record<string, string | number>) => string,
): string {
  if (error instanceof TypeError && /utf-?8|encoded data/i.test(error.message)) {
    return t("format.error.invalidUtf8");
  }
  if (error instanceof Error) {
    for (const [pattern, key] of knownImportErrors) {
      if (pattern.test(error.message)) return t(key);
    }
    if (error.message) return error.message;
  }
  return t("format.readFailure");
}

export function localizedImportIssue(
  issue: Pick<ImportIssue, "code" | "reference" | "fallbackReference" | "count" | "candidateIds">,
  t: (id: MessageId, values?: Record<string, string | number>) => string,
  fallback?: string,
): string {
  const lineType = issue.code.startsWith("line-") ? issue.code.slice("line-".length) : undefined;
  const message = lineType ? "import.issue.lineType" : issueMessages[issue.code];
  if (!message) return fallback ?? "";
  return t(message, {
    reference: issue.reference ?? "",
    fallbackReference: issue.fallbackReference ?? "",
    count: issue.count ?? 0,
    candidateIds: issue.candidateIds?.join(", ") ?? "",
    type: lineType ?? "",
  });
}

export function localizedImportFailureDetail(
  reasons: readonly string[],
  t: (id: MessageId, values?: Record<string, string | number>) => string,
): string | undefined {
  const detail = reasons.join(" ");
  const status = detail.match(/\bHTTP\s+(\d{3})\b/i)?.[1];
  if (status === "429") return t("import.issue.rateLimited");
  if (status === "404") return t("import.issue.sourceMissing");
  if (status) return t("import.issue.httpFailure", { status });
  if (/failed to fetch|networkerror|network request failed|xhr-netzwerkfehler|netzwerkfehler|net::err_/i.test(detail)) {
    return t("import.issue.networkFailure");
  }
  if (/timeout|timed out|zeitüberschreit|zeitlimit/i.test(detail)) {
    return t("import.issue.requestTimeout");
  }
  if (/keine lokale geometrie verfügbar|online geometry (?:is )?disabled|no local geometry available/i.test(detail)) {
    return t("import.issue.onlineDisabled");
  }
  if (/Prüfsumme fehlt|Quellherkunft fehlt|checksum (?:is )?missing|provenance (?:is )?missing/i.test(detail)) {
    return t("import.issue.unexpectedResponse");
  }
  if (/download.?budget|file.?budget|datei.?budget|32\s*MiB|überschreitet 2 MiB/i.test(detail)) {
    return t("import.issue.downloadLimit");
  }
  if (/LDraw-Datei nicht verfügbar|geometry .* unavailable|geometry is unavailable/i.test(detail)) {
    return t("import.issue.sourceMissing");
  }
  return undefined;
}
