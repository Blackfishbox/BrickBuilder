import { createEmptyDocument } from "@/features/editor/model";
import type { ImportedModel, ModelGeometryFile } from "../types";
import { parseLDraw } from "./parser";
import { inspectLocalGeometryAvailability, resolveGeometry } from "../geometry-resolver";
import type { ResolveOptions } from "../online-geometry";
import { sourceInstructionPlan } from "@/features/instructions/model";
import { buildPreflightAdvisories, type ModelImportPreflight } from "../preflight";

/** Inspect LDR/MPD structure and limits without fetching or resolving part geometry. */
export async function preflightLDraw(
  bytes: Uint8Array,
  filename: string,
  format: "ldr" | "mpd" = "ldr",
): Promise<ModelImportPreflight> {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed = parseLDraw(text);
  const availability = await inspectLocalGeometryAvailability(parsed.instances.map(instance => instance.reference));
  return {
    format,
    fileName: filename,
    fileSizeBytes: bytes.byteLength,
    instanceCount: parsed.instances.length,
    ...availability,
    submodelCount: Object.keys(parsed.sections).length,
    issues: [...parsed.issues, ...buildPreflightAdvisories(parsed.instances.length, bytes.byteLength)],
  };
}

export async function importLDraw(bytes: Uint8Array, filename: string, format: ImportedModel["format"] = "ldr", originalBytes = bytes, options: ResolveOptions = {}, resources: Record<string, ModelGeometryFile> = Object.create(null)) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed = parseLDraw(text);
  const imported: ImportedModel = {
    version: 1, format, sourceName: filename,
    originalBytes: originalBytes instanceof Uint8Array ? originalBytes : Uint8Array.from(originalBytes),
    sourceText: text,
    ...parsed, resources, legalDocuments: [],
  };
  await resolveGeometry(imported, options);
  const document = createEmptyDocument(filename.replace(/\.[^.]+$/, ""));
  document.imported = imported;
  document.instructions = sourceInstructionPlan(imported);
  return document;
}
