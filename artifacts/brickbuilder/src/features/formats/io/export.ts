import type { BuilderDocument } from "@/features/editor/model";
import { exportMPD } from "../mpd/export";
import { groupsChanged } from "@/features/editor/groups";
import { readZip, writeZip } from "../zip";
import { effectiveInstructions, instructionExportNeeded } from "@/features/instructions/model";
import { writeStudioInstructions } from "@/features/instructions/studio";
import { isBuilderResourceAlias } from "../ldraw/resource-alias";
import { applyStudioLayout } from "@/features/instructions/studio-layout";
export function exportIO(document: BuilderDocument): Uint8Array {
  const model = document.imported;
  const regrouped = groupsChanged(document);
  // Studio's page layout refers to the submodel structure, so regrouping rebuilds it.
  const rebuildInstructions = instructionExportNeeded(document) || (regrouped && !!model);
  const layout = document.instructions?.studioLayout;
  const layoutChanged = Boolean(layout?.edits.length);
  if (layoutChanged && (model?.format !== "io" || model.edited || rebuildInstructions || document.bricks.length)) {
    throw new Error("Studio-Layoutänderungen können noch nicht mit Modell- oder Bauschrittänderungen als IO kombiniert werden. Bitte als JSON-Projekt sichern oder die Layoutänderungen zurücksetzen. Es wird kein Layout stillschweigend verworfen.");
  }
  if (model?.format === "io" && !model.edited && !rebuildInstructions && !document.bricks.length && !layoutChanged) {
    return new Uint8Array(model.originalBytes);
  }
  const entries = model?.format === "io"
    ? readZip(new Uint8Array(model.originalBytes), { studioEncryption: true })
    : Object.create(null) as Record<string, Uint8Array>;
  const encode = (text: string) => new TextEncoder().encode(text);
  const aliasedResources = Object.entries(model?.resources ?? {})
    .filter(([path, file]) => isBuilderResourceAlias(path) && file.license !== "Project-source");
  for (const [path, file] of aliasedResources) {
    const archivePath = `CustomParts/${path}`;
    const existing = entries[archivePath];
    if (existing && new TextDecoder().decode(existing) !== file.content) {
      throw new Error(`IO-Export: gleichnamige Projektgeometrie kann nicht sicher ersetzt werden: ${archivePath}`);
    }
    entries[archivePath] ??= encode(file.content);
  }
  if (aliasedResources.length && model) {
    for (const legal of model.legalDocuments) {
      const existingName = Object.keys(entries).find(name => name.toLowerCase() === legal.name.toLowerCase());
      if (!existingName) entries[legal.name] = encode(legal.content);
    }
  }
  if (layoutChanged && layout) {
    const instructionName = Object.keys(entries).find(key => key.toLowerCase() === "model.ins");
    if (!instructionName || new TextDecoder("utf-8", { fatal: true }).decode(entries[instructionName]) !== layout.sourceXml) {
      throw new Error("Die Studio-Layoutquelle stimmt nicht mit dem Originalarchiv überein. Bitte das ursprüngliche IO erneut importieren; das JSON-Projekt bleibt als Sicherung nutzbar.");
    }
    const xml = applyStudioLayout(layout);
    entries["BrickBuilder/original/model.ins"] ??= entries[instructionName];
    entries[instructionName] = encode(xml);
    // Keep every model variant, image and unknown entry byte-identical. Only the
    // requested attributes in model.ins change; native indices stay meaningful.
    const bytes = writeZip(entries);
    readZip(bytes, { names: ["model.ins"] });
    return bytes;
  }
  const modified = model?.edited || rebuildInstructions || document.bricks.length;
  // Studio's derived model variants must never silently override the edited model.
  for (const key of Object.keys(entries)) {
    if (modified && /^(modelv2\.ldr|model2\.ldr|model\.lxfml)$/i.test(key)) {
      const backup = `BrickBuilder/original/${key}`;
      if (!entries[backup]) entries[backup] = entries[key];
      delete entries[key];
    }
    if (key.toLowerCase() === "model.ldr") {
      if (modified) entries[`BrickBuilder/original/${key}`] ??= entries[key];
      delete entries[key];
    }
    if (rebuildInstructions && key.toLowerCase() === "model.ins") {
      entries["BrickBuilder/original/model.ins"] ??= entries[key];
      delete entries[key];
    }
  }
  entries["model.ldr"] = exportMPD(document);
  if (rebuildInstructions || !Object.keys(entries).some(name => name.toLowerCase() === "model.ins")) {
    entries["model.ins"] = encode(writeStudioInstructions(effectiveInstructions(document)));
  }
  entries["BrickBuilder/export.json"] = encode(JSON.stringify({
    application: "BrickBuilder",
    exportScope: rebuildInstructions
      ? "Edited occurrence-specific hierarchical LDraw construction steps and a regenerated one-step-per-page instruction layout. Inline geometry is retained once per occurrence. Original source sections and superseded Studio files are retained as backups."
      : "Edited LDraw assembly with original instruction layout preserved. Derived Studio model variants are retained as backups, not as active models.",
    limitations: "Not a lossless Studio page-designer round trip. Callouts, buffer exchanges and proprietary layout operations are not editable in BrickBuilder.",
  }));
  if (!Object.keys(entries).some(name => name.toLowerCase() === ".info")) {
    entries[".info"] = encode(JSON.stringify({ application: "BrickBuilder" }));
  }
  const bytes = writeZip(entries);
  // Apply our ordinary archive safety/size limits to generated files too.
  readZip(bytes, { names: ["model.ldr"] });
  return bytes;
}
