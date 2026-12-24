import type { BuilderDocument } from "./model";
import { recolorImported } from "./ldraw-editing";

export interface ModelAnalysis {
  count: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  overlapCount: number;
}

export function recolorSelectionDocument(
  document: BuilderDocument, selectedIds: readonly string[], color: string, code?: string,
): BuilderDocument {
  const ids = new Set(selectedIds);
  const recoloredImported = document.imported?.instances.reduce((next, instance) =>
    ids.has(instance.id) ? recolorImported(next, instance.id, color, code) : next, document) ?? document;
  return {
    ...recoloredImported,
    updatedAt: new Date().toISOString(),
    bricks: recoloredImported.bricks.map(brick => ids.has(brick.id) ? { ...brick, color } : brick),
  };
}

export function deleteSelectionDocument(
  document: BuilderDocument,
  selectedIds: readonly string[],
): BuilderDocument {
  const ids = new Set(selectedIds);
  if (!ids.size) return document;
  const bricks = document.bricks.filter(brick => !ids.has(brick.id));
  const importedInstances = document.imported?.instances.filter(instance => !ids.has(instance.id));
  const importedChanged = importedInstances !== undefined &&
    importedInstances.length !== document.imported!.instances.length;
  if (bricks.length === document.bricks.length && !importedChanged) return document;

  return {
    ...document,
    updatedAt: new Date().toISOString(),
    bricks,
    ...(document.imported && importedChanged
      ? { imported: { ...document.imported, edited: true, instances: importedInstances! } }
      : {}),
  };
}

