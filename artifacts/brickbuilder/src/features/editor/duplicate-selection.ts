import { Box3, Vector3 } from "three";
import type { BuilderDocument, Brick } from "./model";
import type { Affine, ImportedInstance } from "../formats/types";
import { brickBounds } from "./brick-transform";
import { stackingBounds } from "../engine/stacking";

export interface DuplicatedSelection {
  document: BuilderDocument;
  ids: string[];
}

function importedFallbackBounds(instance: ImportedInstance): Box3 {
  const center = new Vector3(instance.matrix[3] / 20, -instance.matrix[7] / 20, instance.matrix[11] / 20);
  return new Box3(center.clone().addScalar(-0.5), center.clone().addScalar(0.5));
}

function translated(box: Box3, x: number, z: number): Box3 {
  return box.clone().translate(new Vector3(x, 0, z));
}

function overlaps(box: Box3, obstacle: Box3): boolean {
  const clearance = 0.04;
  return box.min.x < obstacle.max.x - clearance && box.max.x > obstacle.min.x + clearance &&
    box.min.y < obstacle.max.y - clearance && box.max.y > obstacle.min.y + clearance &&
    box.min.z < obstacle.max.z - clearance && box.max.z > obstacle.min.z + clearance;
}

function freeOffset(selected: Box3[], obstacles: Box3[]): { x: number; z: number } {
  const bounds = selected.reduce((combined, box) => combined.union(box.clone()), new Box3());
  const width = Math.max(bounds.max.x - bounds.min.x, 0.5);
  const depth = Math.max(bounds.max.z - bounds.min.z, 0.5);
  const stepX = width + 0.5;
  const stepZ = depth + 0.5;
  const candidates: { x: number; z: number }[] = [];
  for (let ring = 1; ring <= 32; ring++) {
    candidates.push(
      { x: stepX * ring, z: 0 },
      { x: -stepX * ring, z: 0 },
      { x: 0, z: stepZ * ring },
      { x: 0, z: -stepZ * ring },
      { x: stepX * ring, z: stepZ * ring },
      { x: stepX * ring, z: -stepZ * ring },
      { x: -stepX * ring, z: stepZ * ring },
      { x: -stepX * ring, z: -stepZ * ring },
    );
    const ringCandidates = candidates.splice(0);
    ringCandidates.sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z);
    for (const candidate of ringCandidates) {
      const copies = selected.map(box => translated(box, candidate.x, candidate.z));
      if (!copies.some(copy => obstacles.some(obstacle => overlaps(copy, obstacle)))) return candidate;
    }
  }

  const rightmost = obstacles.reduce((max, box) => Math.max(max, box.max.x), bounds.max.x);
  return { x: rightmost + 0.5 - bounds.min.x, z: 0 };
}

/** Find nearby floor space for a new placement without moving any existing parts. */
export function findFreeFloorOffset(document: BuilderDocument, candidateBounds: Box3): { x: number; z: number } {
  if (candidateBounds.isEmpty()) return { x: 0, z: 0 };
  const importedBounds = document.imported ? stackingBounds(document.imported) : new Map();
  const obstacles: Box3[] = document.bricks.map(brick => brickBounds(brick));
  for (const instance of document.imported?.instances ?? []) {
    obstacles.push(importedBounds.get(instance.id)?.clone() ?? importedFallbackBounds(instance));
  }
  if (!obstacles.length) return { x: 0, z: 0 };
  return freeOffset([candidateBounds], obstacles);
}

function shiftedAffine(source: Affine | undefined, x: number, z: number): Affine | undefined {
  if (!source) return undefined;
  const matrix = [...source] as Affine;
  matrix[3] += x * 20;
  matrix[11] += z * 20;
  return matrix;
}

function copyImported(instance: ImportedInstance, x: number, z: number): ImportedInstance {
  const { allocation: _allocation, ...source } = instance;
  return {
    ...source,
    id: `ldraw:${crypto.randomUUID()}`,
    sourcePath: ["BrickBuilder"],
    sourceOccurrence: undefined,
    matrix: shiftedAffine(instance.matrix, x, z)!,
    ...(instance.rotationBaseMatrix
      ? { rotationBaseMatrix: shiftedAffine(instance.rotationBaseMatrix, x, z) }
      : {}),
    ...(instance.tiltBaseMatrix
      ? { tiltBaseMatrix: shiftedAffine(instance.tiltBaseMatrix, x, z) }
      : {}),
  };
}

/** Copy selected placements together, keeping their offsets and finding nearby free floor space. */
export function duplicateSelectionDocument(
  document: BuilderDocument,
  selectedIds: readonly string[],
): DuplicatedSelection {
  const requested = new Set(selectedIds);
  const bricks = document.bricks.filter(brick => requested.has(brick.id));
  const instances = document.imported?.instances.filter(instance => requested.has(instance.id)) ?? [];
  if (!bricks.length && !instances.length) return { document, ids: [] };

  const importedBounds = document.imported ? stackingBounds(document.imported) : new Map();
  const boundsById = new Map<string, Box3>();
  for (const brick of document.bricks) boundsById.set(brick.id, brickBounds(brick));
  for (const instance of document.imported?.instances ?? []) {
    boundsById.set(instance.id, importedBounds.get(instance.id)?.clone() ?? importedFallbackBounds(instance));
  }
  const selectedBounds = selectedIds.flatMap(id => {
    const bounds = boundsById.get(id);
    return bounds ? [bounds] : [];
  });
  const obstacleBounds = [...boundsById.values()];
  const offset = freeOffset(selectedBounds, obstacleBounds);

  const copiedBricks: Brick[] = bricks.map(brick => ({
    ...brick,
    id: crypto.randomUUID(),
    x: brick.x + offset.x,
    z: brick.z + offset.z,
  }));
  const copiedInstances = instances.map(instance => copyImported(instance, offset.x, offset.z));
  const copiedResources = document.imported ? { ...document.imported.resources } : undefined;
  if (copiedResources) {
    copiedInstances.forEach((copy, index) => {
      const original = instances[index];
      if (!original.flex) return;
      const oldPath = `parts/${original.reference.toLowerCase().replace(/^parts\//, "")}`;
      const existing = copiedResources[oldPath];
      const nextRef = `flex-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}.dat`;
      const nextPath = `parts/${nextRef}`;
      copy.reference = nextRef;
      copy.flex = {
        ...original.flex,
        anchors: original.flex.anchors.map(anchor => [...anchor] as [number, number, number]),
      };
      if (existing) {
        const archivePath = `CustomParts/${nextRef}`;
        copiedResources[nextPath] = existing.license === "Project-source"
          ? {
            ...existing,
            path: nextPath,
            sourceUrl: `urn:brickbuilder:io:${encodeURIComponent(archivePath)}`,
            sourceArchivePath: archivePath,
            content: existing.content.replace(/^0 Name:\s*.+$/m, `0 Name: ${nextRef}`),
          }
          : {
            ...existing,
            path: nextPath,
            content: existing.content.replace(/^0 Name:\s*.+$/m, `0 Name: ${nextRef}`),
          };
      }
    });
  }
  const newIdByOriginal = new Map<string, string>();
  bricks.forEach((brick, index) => newIdByOriginal.set(brick.id, copiedBricks[index].id));
  instances.forEach((instance, index) => newIdByOriginal.set(instance.id, copiedInstances[index].id));
  const ids = selectedIds.flatMap(id => {
    const copyId = newIdByOriginal.get(id);
    return copyId ? [copyId] : [];
  });

  return {
    document: {
      ...document,
      updatedAt: new Date().toISOString(),
      bricks: [...document.bricks, ...copiedBricks],
      ...(document.imported && copiedInstances.length
        ? {
          imported: {
            ...document.imported,
            edited: true,
            resources: copiedResources ?? document.imported.resources,
            instances: [...document.imported.instances, ...copiedInstances],
          },
        }
        : {}),
    },
    ids,
  };
}
