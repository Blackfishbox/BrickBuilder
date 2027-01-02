import { getImportPartFailures } from "./import-failures";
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

// The model looks as intended: only an export needs a decision, or the parts will be loaded again.
const withoutVisibleEffect = new Set(["ambiguous-bl-part", "ambiguous-bl-color", "geometry-cache"]);
/** Something the user should see before the project opens. Everything else waits in the project info. */
export function importNeedsReview(model?: ImportedModel): boolean {
  return !!model && (getImportPartFailures(model).length > 0 ||
    importDiagnostics(model).warnings.some(issue => !withoutVisibleEffect.has(issue.code)));
}

/** Projects built in the app keep their library parts in the same form, but have no original file. */
export function isImportedFromFile(model?: ImportedModel): model is ImportedModel {
  return !!model?.originalBytes?.length;
}
