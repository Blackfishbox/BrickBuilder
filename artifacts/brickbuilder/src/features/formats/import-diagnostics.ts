import type { ImportedModel, ImportIssue } from "./types";

// Catalog evidence and supported format scope do not imply missing geometry.
const informationCodes = new Set(["missing-bl-part", "missing-bl-color", "io-scope", "geometry-fallback"]);
export function isImportWarning(issue: ImportIssue): boolean {
  return !informationCodes.has(issue.code);
}
export function importDiagnostics(model: ImportedModel) {
  return {
    warnings: model.issues.filter(isImportWarning),
    information: model.issues.filter(issue => !isImportWarning(issue)),
  };
}

/** Projects built in the app keep their library parts in the same form, but have no original file. */
export function isImportedFromFile(model?: ImportedModel): model is ImportedModel {
  return !!model?.originalBytes?.length;
}
