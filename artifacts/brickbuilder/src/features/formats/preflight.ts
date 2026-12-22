import type { ImportIssue } from "./types";

export const PREFLIGHT_ADVISORY_THRESHOLDS = {
  largeModelInstances: 1000,
  largeFileBytes: 8 * 1024 * 1024,
} as const;

export interface IOArchivePreflightSummary {
  entryCount: number;
  hasInstructions: boolean;
  instructionsBytes: number;
  instructionsSkipped: boolean;
  customPartCount: number;
  customPartBytes: number;
  embeddedAssemblyCount: number;
  skippedCustomPartCount: number;
  otherEntryCount: number;
}

export interface ModelImportPreflight {
  format: "io" | "ldr" | "mpd";
  fileName: string;
  fileSizeBytes: number;
  instanceCount: number;
  uniquePartCount: number;
  locallyAvailablePartCount: number;
  requiresOnlineLookupPartCount: number;
  submodelCount: number;
  issues: ImportIssue[];
  archive?: IOArchivePreflightSummary;
}

export function buildPreflightAdvisories(
  instanceCount: number,
  fileSizeBytes: number,
): ImportIssue[] {
  const issues: ImportIssue[] = [];
  if (instanceCount >= PREFLIGHT_ADVISORY_THRESHOLDS.largeModelInstances) {
    issues.push({
      code: "preflight-large-model",
      count: instanceCount,
      message: `Großes Modell mit ${instanceCount} Teileinstanzen: Das Laden der Geometrien kann länger dauern.`,
    });
  }
  if (fileSizeBytes >= PREFLIGHT_ADVISORY_THRESHOLDS.largeFileBytes) {
    issues.push({
      code: "preflight-large-file",
      count: Math.round((fileSizeBytes / (1024 * 1024)) * 10) / 10,
      message: `Große Datei (${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MiB): Import und Geometrieprüfung können mehr Zeit und Speicher benötigen.`,
    });
  }
  return issues;
}

export function formatPreflightBytes(bytes: number, locale: string): string {
  const formatter = (fractionDigits: number) =>
    new Intl.NumberFormat(locale === "de" ? "de-DE" : "en-US", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${formatter(1).format(bytes / 1024)} KiB`;
  return `${formatter(2).format(bytes / (1024 * 1024))} MiB`;
}
