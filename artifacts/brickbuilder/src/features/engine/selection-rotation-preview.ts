import { useEffect, type MutableRefObject } from "react";
import { BufferAttribute, Group, InstancedMesh, Matrix4, Mesh } from "three";
import type { Brick } from "@/features/editor/model";
import type { ImportedModel } from "../formats/types";
import { brickTransformMatrix } from "../editor/brick-transform";
import { rotateSelectionMembersAroundAxis } from "../editor/ldraw-editing";
import { previewSoftware, type SoftwareScene } from "./software-scene";
import { InstanceIndex, instanceIndex } from "./instance-index";
import type { RotationAxis } from "./selection-rotation-gizmo";

type LocalPreviewSlot = { draw: InstancedMesh | Mesh; index: number };

export type SelectionRotationPreview = {
  sourceBricks: readonly Brick[];
  sourceImported?: ImportedModel;
  selectedIds: string[];
  bricks: Brick[];
  imported?: ImportedModel;
  localSlots: Map<string, LocalPreviewSlot[]>;
  unculledDraws: Map<InstancedMesh | Mesh, boolean>;
  lastDeltaDegrees: number;
};

export type RotationPreviewController = {
  begin(ids: readonly string[]): void;
  previewMembers(bricks: readonly Brick[], imported?: ImportedModel): void;
  end(): void;
};

interface SelectionRotationPreviewOptions {
  getSelection(): { bricks: readonly Brick[]; imported?: ImportedModel; selectedId: string | null; selectedIds?: readonly string[] };
  brickRootRef: MutableRefObject<Group | null>;
  importedRootRef: MutableRefObject<Group | null>;
  softwareSceneRef: MutableRefObject<SoftwareScene | undefined>;
  previewRef: MutableRefObject<SelectionRotationPreview | null>;
  controllerRef?: MutableRefObject<RotationPreviewController | null>;
  invalidate(): void;
}

function indexLocalPreviewSlots(root: Group | null, selectedIds: ReadonlySet<string>): Map<string, LocalPreviewSlot[]> {
  const slots = new Map<string, LocalPreviewSlot[]>();
  if (!root) return slots;
  root.traverse(object => {
    if (!(object instanceof InstancedMesh || object instanceof Mesh)) return;
    const ids = object.userData.brickIds as string[] | undefined;
    if (!ids) return;
    ids.forEach((id, index) => {
      if (!selectedIds.has(id)) return;
      const matches = slots.get(id) ?? [];
      matches.push({ draw: object, index });
      slots.set(id, matches);
    });
  });
  return slots;
}

function writeLocalPreviewMatrix(slot: LocalPreviewSlot, matrix: Matrix4): void {
  const { draw, index } = slot;
  if (draw instanceof InstancedMesh) {
    draw.setMatrixAt(index, matrix);
    draw.instanceMatrix.addUpdateRange(index * 16, 16);
    draw.instanceMatrix.needsUpdate = true;
    return;
  }
  const elements = matrix.elements;
  for (let row = 0; row < 3; row++) {
    const attribute = draw.geometry.getAttribute(`instanceRow${row}`) as BufferAttribute | undefined;
    if (!attribute) continue;
    attribute.setXYZW(index, elements[row], elements[4 + row], elements[8 + row], elements[12 + row]);
    attribute.addUpdateRange(index * 4, 4);
    attribute.needsUpdate = true;
  }
}

export function useSelectionRotationPreview({
  getSelection,
  brickRootRef,
  importedRootRef,
  softwareSceneRef,
  previewRef,
  controllerRef,
  invalidate,
}: SelectionRotationPreviewOptions): {
  begin(idsOverride?: readonly string[]): void;
  applyMembers(bricks: readonly Brick[], imported?: ImportedModel): void;
  rotate(axis: RotationAxis, deltaDegrees: number, pivot: [number, number, number], importedOffset: number): void;
  end(): void;
} {
  const begin = (idsOverride?: readonly string[]) => {
    const current = getSelection();
    const selectedIds = [...new Set(current.selectedIds?.length
      ? idsOverride ?? current.selectedIds
      : current.selectedId ? [current.selectedId] : [])];
    const selected = new Set(selectedIds);
    const imported = current.imported
      ? { ...current.imported, instances: current.imported.instances.filter(instance => selected.has(instance.id)) }
      : undefined;
    previewRef.current = {
      sourceBricks: current.bricks,
      sourceImported: current.imported,
      selectedIds,
      bricks: current.bricks.filter(brick => selected.has(brick.id)),
      imported,
      localSlots: indexLocalPreviewSlots(brickRootRef.current, selected),
      unculledDraws: new Map(),
      lastDeltaDegrees: 0,
    };
  };

  const applyMembers = (bricks: readonly Brick[], imported?: ImportedModel) => {
    const preview = previewRef.current;
    if (!preview) return;
    const unchangedBricks = bricks.length === preview.bricks.length &&
      bricks.every((brick, index) => brick === preview.bricks[index]);
    const previousInstances = preview.imported?.instances ?? [];
    const nextInstances = imported?.instances ?? [];
    const unchangedImported = nextInstances.length === previousInstances.length &&
      nextInstances.every((instance, index) => instance === previousInstances[index]);
    preview.lastDeltaDegrees = unchangedBricks && unchangedImported ? 0 : 1;
    for (const brick of bricks) {
      const slots = preview.localSlots.get(brick.id);
      if (!slots) continue;
      const matrix = brickTransformMatrix(brick);
      for (const slot of slots) {
        if (!preview.unculledDraws.has(slot.draw)) {
          preview.unculledDraws.set(slot.draw, slot.draw.frustumCulled);
          slot.draw.frustumCulled = false;
        }
        writeLocalPreviewMatrix(slot, matrix);
      }
    }
    const root = importedRootRef.current;
    const index = root ? instanceIndex(root) : undefined;
    const software = softwareSceneRef.current;
    for (const instance of imported?.instances ?? []) {
      if (index) index.preview(instance.id, instance.matrix);
      else if (software) previewSoftware(software, instance.id, instance.matrix);
    }
    invalidate();
  };

  const rotate = (
    axis: RotationAxis,
    deltaDegrees: number,
    pivot: [number, number, number],
    importedOffset: number,
  ) => {
    const preview = previewRef.current;
    if (!preview || Math.abs(deltaDegrees) < 1e-6) return;
    preview.lastDeltaDegrees = deltaDegrees;
    const rotated = rotateSelectionMembersAroundAxis(
      preview.bricks, preview.imported, preview.selectedIds, axis, deltaDegrees, pivot, importedOffset,
    );
    applyMembers(rotated.bricks, rotated.imported);
  };

  const end = () => {
    const preview = previewRef.current;
    if (!preview || Math.abs(preview.lastDeltaDegrees) >= 1e-6) return;
    for (const [draw, frustumCulled] of preview.unculledDraws) draw.frustumCulled = frustumCulled;
    previewRef.current = null;
  };

  useEffect(() => {
    if (!controllerRef) return;
    const controller: RotationPreviewController = {
      begin: ids => begin(ids),
      previewMembers: (bricks, imported) => applyMembers(bricks, imported),
      end,
    };
    controllerRef.current = controller;
    return () => {
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [controllerRef]);

  return { begin, applyMembers, rotate, end };
}
