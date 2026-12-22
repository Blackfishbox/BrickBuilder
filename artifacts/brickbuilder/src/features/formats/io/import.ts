import { inspectZip, readZip } from "../zip";
import { importLDraw } from "../ldraw/import";
import { parseLDraw } from "../ldraw/parser";
import type { ResolveOptions } from "../online-geometry";
import { readStudioInstructions } from "@/features/instructions/studio";
import { createIOEntrySkipPolicy, includeIOAssemblies, readIOAssemblies, readIOGeometry, type IOSkipReason } from "./assemblies";
import { buildPreflightAdvisories, type ModelImportPreflight } from "../preflight";
import type { ImportIssue } from "../types";
import { inspectLocalGeometryAvailability } from "../geometry-resolver";

/** Inspect a Studio IO archive and model.ldr without fetching or resolving part geometry. */
export async function preflightIO(bytes: Uint8Array, filename: string): Promise<ModelImportPreflight> {
  const archiveEntries = inspectZip(bytes, { studioEncryption: true });
  const modelEntry = archiveEntries.find(entry => entry.name.toLowerCase() === "model.ldr");
  if (!modelEntry) throw new Error("IO-Variante ohne model.ldr wird nicht unterstützt.");

  const skipEntry = createIOEntrySkipPolicy();
  const skippedByName = new Map<string, IOSkipReason>();
  const skippedIssues: ImportIssue[] = [];
  let hasInstructions = false;
  let instructionsBytes = 0;
  let instructionsSkipped = false;
  let customPartCount = 0;
  let customPartBytes = 0;
  let skippedCustomPartCount = 0;
  let otherEntryCount = 0;

  for (const entry of archiveEntries) {
    const lower = entry.name.toLowerCase();
    const isModel = lower === "model.ldr";
    const isInstructions = lower === "model.ins";
    const isCustomPart = /^CustomParts\/.+\.dat$/i.test(entry.name);

    if (isInstructions) {
      hasInstructions = true;
      instructionsBytes = entry.size;
    } else if (isCustomPart) {
      customPartCount++;
      customPartBytes += entry.size;
    } else if (!isModel) {
      otherEntryCount++;
    }

    if (!isInstructions && !isCustomPart) continue;
    const reason = skipEntry(entry.name, entry.size);
    if (!reason) continue;
    skippedByName.set(lower, reason);
    if (reason === "io-geometry-file-limit" || reason === "io-geometry-total-limit") {
      skippedCustomPartCount++;
      skippedIssues.push({
        code: reason,
        reference: entry.name.slice("CustomParts/".length),
        message: `CustomParts-Geometrie übersprungen: ${entry.name} (${reason}). Quelldatei und übriges Modell bleiben erhalten.`,
      });
    } else if (reason === "io-instructions-limit") {
      instructionsSkipped = true;
      skippedIssues.push({
        code: reason,
        message: `Studio-Anleitungsdaten überschreiten ${8} MiB und wurden übersprungen; das Modell wurde importiert.`,
      });
    }
  }

  // Decompress the model and eligible embedded geometry only; availability
  // inspection must include project-owned resources without resolving online.
  const entries = readZip(bytes, {
    names: ["model.ldr"],
    select: name => /^CustomParts\/.+\.dat$/i.test(name),
    studioEncryption: true,
    skipEntry: name => skippedByName.get(name.toLowerCase()),
  });
  const modelName = Object.keys(entries).find(name => name.toLowerCase() === "model.ldr");
  if (!modelName) throw new Error("IO-Variante ohne model.ldr wird nicht unterstützt.");
  const assemblies = readIOAssemblies(entries);
  const embeddedGeometry = readIOGeometry(entries, assemblies, (archivePath, reason) => {
    skippedIssues.push({
      code: reason,
      reference: archivePath.slice("CustomParts/".length),
      message: `CustomParts-Geometrie übersprungen: ${archivePath} (${reason}). Quelldatei und übriges Modell bleiben erhalten.`,
    });
  });
  const expandedModel = includeIOAssemblies(entries[modelName], assemblies);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(expandedModel);
  const parsed = parseLDraw(text);
  const availability = await inspectLocalGeometryAvailability(
    parsed.instances.map(instance => instance.reference),
    embeddedGeometry,
  );

  return {
    format: "io",
    fileName: filename,
    fileSizeBytes: bytes.byteLength,
    instanceCount: parsed.instances.length,
    ...availability,
    submodelCount: Object.keys(parsed.sections).length,
    issues: [
      ...parsed.issues,
      ...skippedIssues,
      ...buildPreflightAdvisories(parsed.instances.length, bytes.byteLength),
    ],
    archive: {
      entryCount: archiveEntries.length,
      hasInstructions,
      instructionsBytes,
      instructionsSkipped,
      customPartCount,
      customPartBytes,
      embeddedAssemblyCount: Object.keys(assemblies).length,
      skippedCustomPartCount,
      otherEntryCount,
    },
  };
}

export async function importIO(bytes: Uint8Array, filename: string, options: ResolveOptions = {}) {
  const skippedEntries: { name: string; reason: string }[] = [];
  const skipEntry = createIOEntrySkipPolicy();
  const entries = readZip(bytes, { names: ["model.ldr", "model.ins"],
    select: name => /^CustomParts\/.+\.dat$/i.test(name), studioEncryption: true,
    skipEntry: (name, size) => skipEntry(name, size),
    onSkippedEntry: (name, _size, reason) => skippedEntries.push({ name, reason }),
  });
  const modelName = Object.keys(entries).find(name => name.toLowerCase() === "model.ldr");
  if (!modelName) throw new Error("IO-Variante ohne model.ldr wird nicht unterstützt.");
  const assemblies = readIOAssemblies(entries);
  const skippedGeometry = new Map<string, IOSkipReason>();
  const resources = readIOGeometry(entries, assemblies, (archivePath, reason) => skippedGeometry.set(archivePath, reason));
  const document = await importLDraw(includeIOAssemblies(entries[modelName], assemblies), filename, "io", bytes, options,
    resources);
  for (const skipped of skippedEntries) {
    if (skipped.reason === "io-geometry-file-limit" || skipped.reason === "io-geometry-total-limit") {
      document.imported!.issues.push({
        code: skipped.reason,
        reference: skipped.name.slice("CustomParts/".length),
        message: `CustomParts-Geometrie übersprungen: ${skipped.name} (${skipped.reason}). Quelldatei und übriges Modell bleiben erhalten.`,
      });
    } else if (skipped.reason === "io-instructions-limit") {
      document.imported!.issues.push({
        code: skipped.reason,
        message: `Studio-Anleitungsdaten überschreiten ${8} MiB und wurden übersprungen; das Modell wurde importiert.`,
      });
    }
  }
  for (const [archivePath, reason] of skippedGeometry) {
    document.imported!.issues.push({
      code: reason,
      reference: archivePath.slice("CustomParts/".length),
      message: `CustomParts-Geometrie übersprungen: ${archivePath} (${reason}). Quelldatei und übriges Modell bleiben erhalten.`,
    });
  }
  const instructionName = Object.keys(entries).find(name => name.toLowerCase() === "model.ins");
  if (instructionName && document.instructions) {
    try {
      document.instructions = readStudioInstructions(new TextDecoder("utf-8", { fatal: true }).decode(entries[instructionName]), document.instructions);
    } catch (error) {
      document.instructions.warnings.push(error instanceof Error ? error.message : "Studio-Anleitung konnte nicht ausgewertet werden.");
    }
  }
  document.imported!.issues.push({
    code: "io-scope", message: `IO: Bauschritte aus model.ldr sind bearbeitbar.${Object.keys(assemblies).length ? ` ${Object.keys(assemblies).length} eingebettete Referenz-Baugruppen wurden erschlossen.` : ""} Studio-Seitenlayouts, LXFML und zusätzliche Ressourcen bleiben im Originalarchiv erhalten. Studio-Layoutfunktionen werden nicht vollständig nachgebildet.`,
  });
  return document;
}
