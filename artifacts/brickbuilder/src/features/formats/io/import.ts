import { createPauses, stepsWithPauses } from "@/lib/time-slices";
import { inspectZip, readZip, zipSteps } from "../zip";
import { importLDraw } from "../ldraw/import";
import { parseLDraw } from "../ldraw/parser";
import type { ResolveOptions } from "../online-geometry";
import { readStudioInstructions } from "@/features/instructions/studio";
import { MAX_WARNING_LENGTH } from "@/features/instructions/types";
import { createIOEntrySkipPolicy, includeIOAssemblies, readIOAssemblies, readIOGeometry, type IOSkipReason } from "./assemblies";
import { buildPreflightAdvisories, type ModelImportPreflight } from "../preflight";
import type { ImportIssue, ImportedModel } from "../types";
import { inspectLocalGeometryAvailability, resolveGeometry } from "../geometry-resolver";
import { ensureCatalog } from "../../catalog/client";
import { readStudioGeometry, restoreMissingStudioSubmodels } from "./studio-geometry";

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
    const isModel = /\.ldr$/i.test(entry.name);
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

    const isSupplementalLDraw = /\.ldr$/i.test(entry.name) && !/^model\.ldr$/i.test(entry.name);
    if (!isInstructions && !isCustomPart && !isSupplementalLDraw) continue;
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
    } else if (reason === "io-submodel-file-limit" || reason === "io-submodel-total-limit") {
      skippedIssues.push({
        code: reason,
        reference: entry.name,
        message: `LDraw-Ergänzungsdatei übersprungen: ${entry.name} (${reason}). Das Hauptmodell bleibt erhalten.`,
      });
    }
  }

  // Decompress the model and eligible embedded geometry only; availability
  // inspection must include project-owned resources without resolving online.
  const entries = readZip(bytes, {
    names: ["model.ldr"],
    select: name => /^CustomParts\/.+\.dat$/i.test(name) || (/\.ldr$/i.test(name) && !/^model\.ldr$/i.test(name)),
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
  const alternateSources = Object.entries(entries)
    .filter(([name]) => /\.ldr$/i.test(name) && !/^model\.ldr$/i.test(name))
    .map(([name, content]) => ({ name, bytes: content }));
  const restored = restoreMissingStudioSubmodels(expandedModel, alternateSources, { mapStudioColors: false });
  const text = new TextDecoder("utf-8", { fatal: true }).decode(restored.bytes);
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
      ...restored.issues,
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

/** Use the meshes inside the archive for parts no other source could supply. */
async function addStudioGeometry(
  model: ImportedModel,
  bytes: Uint8Array,
  options: ResolveOptions,
  loadedEntries?: Record<string, Uint8Array>,
) {
  const missing = model.instances.filter(instance => instance.part.status === "missing");
  // Without the bundled package standard parts only look missing; a retry must
  // be able to use the library for them instead of project-owned copies.
  if (!missing.length || options.signal?.aborted || model.issues.some(issue => issue.code === "geometry-download")) return;
  try {
    // BrickBuilder's own IO exports keep the superseded Studio file as a backup.
    const names = ["model2.ldr", "BrickBuilder/original/model2.ldr"];
    const entries = loadedEntries ?? readZip(bytes, { names, studioEncryption: true });
    const source = names.map(name => Object.entries(entries).find(([entry]) =>
      entry.toLowerCase() === name.toLowerCase())?.[1]).find(Boolean);
    const files = source && readStudioGeometry(source, missing);
    if (!files || !Object.keys(files).length) return;
    // A part file can take the place of a primitive with the same name.
    if (options.session && Object.keys(files).some(path => model.resources[path.replace(/^parts\//, "p/")] && !model.resources[path])) {
      options.session.compiled = false;
    }
    model.resources = { ...files, ...model.resources };
  } catch {
    model.issues.push({ code: "io-embedded-geometry", message: "Die in der Studio-Datei eingebettete Geometrie konnte nicht gelesen werden. Fehlende Teile bleiben erhalten." });
    return;
  }
  await resolveGeometry(model, options);
}

export async function importIO(bytes: Uint8Array, filename: string, requested: ResolveOptions = {}) {
  const options: ResolveOptions = { ...requested, session: {} };
  const skippedEntries: { name: string; reason: string }[] = [];
  const skipEntry = createIOEntrySkipPolicy();
  const pause = createPauses();
  const entries = await stepsWithPauses(zipSteps(bytes, { names: ["model.ldr", "model.ins"],
    select: name => /^CustomParts\/.+\.dat$/i.test(name) || (/\.ldr$/i.test(name) && !/^model\.ldr$/i.test(name)), studioEncryption: true,
    skipEntry: (name, size) => skipEntry(name, size),
    onSkippedEntry: (name, _size, reason) => skippedEntries.push({ name, reason }),
  }), pause);
  const modelName = Object.keys(entries).find(name => name.toLowerCase() === "model.ldr");
  if (!modelName) throw new Error("IO-Variante ohne model.ldr wird nicht unterstützt.");
  const assemblies = readIOAssemblies(entries);
  const skippedGeometry = new Map<string, IOSkipReason>();
  await pause();
  const resources = readIOGeometry(entries, assemblies, (archivePath, reason) => skippedGeometry.set(archivePath, reason));
  await pause();
  const expandedModel = includeIOAssemblies(entries[modelName], assemblies);
  const alternateSources = Object.entries(entries)
    .filter(([name]) => /\.ldr$/i.test(name) && !/^model\.ldr$/i.test(name))
    .map(([name, content]) => ({ name, bytes: content }));
  if (typeof Worker !== "undefined") await ensureCatalog().catch(() => undefined);
  await pause();
  const restored = restoreMissingStudioSubmodels(expandedModel, alternateSources);
  const document = await importLDraw(restored.bytes, filename, "io", bytes, options,
    resources);
  await addStudioGeometry(document.imported!, bytes, options, entries);
  document.imported!.issues.push(...restored.issues);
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
    } else if (skipped.reason === "io-submodel-file-limit" || skipped.reason === "io-submodel-total-limit") {
      document.imported!.issues.push({
        code: skipped.reason,
        reference: skipped.name,
        message: `LDraw-Ergänzungsdatei übersprungen: ${skipped.name} (${skipped.reason}). Das Hauptmodell bleibt erhalten.`,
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
  await pause();
  const instructionName = Object.keys(entries).find(name => name.toLowerCase() === "model.ins");
  if (instructionName && document.instructions) {
    try {
      document.instructions = readStudioInstructions(new TextDecoder("utf-8", { fatal: true }).decode(entries[instructionName]), document.instructions);
    } catch (error) {
      document.instructions.warnings.push(error instanceof Error
        ? error.message.slice(0, MAX_WARNING_LENGTH) : "Studio-Anleitung konnte nicht ausgewertet werden.");
    }
  }
  document.imported!.issues.push({
    code: "io-scope", message: `IO: Bauschritte aus model.ldr sind bearbeitbar.${Object.keys(assemblies).length ? ` ${Object.keys(assemblies).length} eingebettete Referenz-Baugruppen wurden erschlossen.` : ""} Fehlende Untermodell-Definitionen aus enthaltenen LDraw-Dateien wurden, sofern eindeutig und renderbar, ergänzt. Studio-Seitenlayouts, LXFML und zusätzliche Ressourcen bleiben im Originalarchiv erhalten. Studio-Layoutfunktionen werden nicht vollständig nachgebildet.`,
  });
  return document;
}
