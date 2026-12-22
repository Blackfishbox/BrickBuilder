import { isAndroidBuild } from "../privacy/geometry-consent";
import { ViewExportError } from "../engine/view-export-job";
import { premiumActive } from "./store";

export function canExportPhoto(): boolean {
  return !isAndroidBuild() || premiumActive();
}

/** Recheck at the export boundary, not just at the purchase button. */
export function requirePhotoExportAccess(): void {
  if (!canExportPhoto()) throw new ViewExportError("premium");
}
