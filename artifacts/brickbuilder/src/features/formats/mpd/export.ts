import type { BuilderDocument } from "@/features/editor/model";
import { structuredMPD } from "./structure";
import { exportInstructionMPD } from "@/features/instructions/export";
import { effectiveInstructions, instructionExportNeeded } from "@/features/instructions/model";
import { groupsChanged } from "@/features/editor/groups";
import { groupedMPD } from "./grouped";
export function exportMPD(document: BuilderDocument): Uint8Array {
  // Changed groups define the submodels; the source hierarchy no longer applies.
  if (groupsChanged(document)) {
    const plan = document.imported || document.instructions ? effectiveInstructions(document) : undefined;
    const stepped = plan && (plan.steps.length > 1 || instructionExportNeeded(document));
    return new TextEncoder().encode(groupedMPD(document, stepped ? plan : undefined));
  }
  if (instructionExportNeeded(document)) return exportInstructionMPD(document);
  // Untouched source remains byte-for-byte text compatible.
  if (document.imported && !document.imported.edited && !document.bricks.length) return new TextEncoder().encode(document.imported.sourceText);
  return new TextEncoder().encode(structuredMPD(document));
}
