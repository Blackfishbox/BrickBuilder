import type { BuilderDocument } from "@/features/editor/model";
import { importInternal, exportInternal } from "./internal/adapter";
import { importLDraw, preflightLDraw } from "./ldraw/import";
import { exportLDR } from "./ldraw/export";
import { importMPD } from "./mpd/import";
import { exportMPD } from "./mpd/export";
import { importIO, preflightIO } from "./io/import";
import { exportIO } from "./io/export";
import type { ResolveOptions } from "./online-geometry";
import type { ModelImportPreflight } from "./preflight";
import { exportBrickLink } from "./bricklink/export";
import { ensureCatalog } from "../catalog/client";

export function validateImportFile(file: Pick<File, "name" | "size">): void {
  const format = file.name.split(".").pop()?.toLowerCase();
  if (!["json", "ldr", "mpd", "io"].includes(format ?? "")) throw new Error("Unterstützte Dateien: JSON, LDR, MPD, IO.");
  // A full JSON backup expands upload bytes into number arrays and includes
  // project-owned resources. The source-file transport limit cannot apply to it;
  // importInternal still enforces the decoded model and resource limits.
  if (format !== "json" && file.size > 32 * 1024 * 1024) throw new Error("Die Datei überschreitet 32 MiB.");
}

/** Inspect LDR, MPD or IO files without fetching or resolving geometry. Returns null for JSON backups. */
export async function preflightModelFile(
  file: File,
  options: { signal?: AbortSignal } = {},
): Promise<ModelImportPreflight | null> {
  options.signal?.throwIfAborted();
  validateImportFile(file);
  const format = file.name.split(".").pop()?.toLowerCase();
  if (format === "json") return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  options.signal?.throwIfAborted();
  switch (format) {
    case "io": return preflightIO(bytes, file.name);
    case "mpd": return preflightLDraw(bytes, file.name, "mpd");
    default: return preflightLDraw(bytes, file.name, "ldr");
  }
}

export async function importModelFile(file: File, options: ResolveOptions = {}): Promise<BuilderDocument> {
  validateImportFile(file);
  const format = file.name.split(".").pop()?.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  switch (format) {
    case "json": return importInternal(bytes);
    case "io": return importIO(bytes, file.name, options);
    case "mpd": return importMPD(bytes, file.name, options);
    default: return importLDraw(bytes, file.name, "ldr", bytes, options);
  }
}
export async function exportModel(document: BuilderDocument, format: "json" | "ldr" | "mpd" | "io" | "bricklink",
  { skipUnknownParts = false }: { skipUnknownParts?: boolean } = {}) {
  if (format === "bricklink") {
    // Saved verified evidence still works offline if the optional catalog is unavailable.
    try { await ensureCatalog(); } catch { /* The exporter explicitly blocks unresolved IDs. */ }
    return { bytes: exportBrickLink(document, skipUnknownParts),
      filename: `${document.name.replace(/[^a-z0-9äöüß_-]/gi, "_") || "Modell"}-bricklink.xml`,
      mime: "application/xml;charset=utf-8" };
  }
  const bytes = format === "json" ? exportInternal(document) : format === "ldr" ? exportLDR(document) : format === "mpd" ? exportMPD(document) : exportIO(document);
  return { bytes, filename: `${document.name.replace(/[^a-z0-9äöüß_-]/gi, "_") || "Modell"}.${format}`, mime: format === "json" ? "application/json" : format === "io" ? "application/zip" : "text/plain" };
}
