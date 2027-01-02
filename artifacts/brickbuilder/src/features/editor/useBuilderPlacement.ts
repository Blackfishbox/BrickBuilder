import { useCallback, useEffect } from "react";
import { snapFloorCoordinate } from "../engine/floor-snapping";
import {
  snapPosition,
  type Position3,
} from "./model";
import { brickBounds, clampBrickToGround } from "./brick-transform";
import {
  editImported,
  moveImported,
  placePreparedPart,
  turnedPart,
  placeInventoryPart,
} from "./ldraw-editing";
import { inheritStackingBounds, localPartBounds, stackingBounds } from "../engine/stacking";
import { worldMatrix } from "../engine/ldraw-geometry";
import { activeConnections, constructionTransform } from "../connections/engine";
import type { Affine, ImportedModel } from "../formats/types";
import { groundedTransform } from "./positioning";
import { resolveColor } from "../formats/colors";
import { playSoundEffect } from "@/platform/sound-effects";
import { deleteSelectionDocument } from "./builder-document";
import { duplicateSelectionDocument } from "./duplicate-selection";
import type { BuilderCore } from "./useBuilderCore";

function shouldPlayPlacementSound(model: ImportedModel, id: string, ground: number): boolean {
  if (activeConnections(model, id).length > 0) return true;
  const bounds = stackingBounds(model).get(id);
  return !!bounds && bounds.min.y <= ground + 0.01;
}

export function useBuilderPlacement(core: BuilderCore) {
  const {
    t, history, historyRef, documentRef, selectedId, setSelectedId, selectedColor, selectedColorCode,
    setSelectedColorValue, setSelectedColorCode, partLoading, setPartError,
    placementRef, placementTurns, lastPlacedPartRef, toolMode, setToolMode,
    constructionGround, updateDocument, isLocked,
  } = core;

  const place = useCallback(
    (position: Position3, previewTransform?: Affine, options?: { stayInBuildMode?: boolean; floorSnap?: boolean }) => {
      if (toolMode === "delete" || partLoading) return;
      const selection = placementRef.current;
      if (!selection) { setPartError(t("inventory.chooseFirst")); return; }
      try {
        const prepared = turnedPart(selection.prepared, placementTurns);
        let playPlacementSound = false;
        let id: string | null = null;
        updateDocument(document => {
          let next = selection.inventory
            ? placeInventoryPart(document, prepared, position, selection.inventory, { hex: selectedColor, code: selectedColorCode })
            : placePreparedPart(document, prepared, position, selectedColor, selectedColorCode);
          id = next.imported!.instances.at(-1)!.id;
          inheritStackingBounds(document.imported, next.imported!);
          const instance = next.imported!.instances.at(-1)!;
          const origin = { x: position.x, y: -instance.matrix[7] / 20, z: position.z };
          const matrix = previewTransform ?? constructionTransform(next.imported!, id, origin, options?.floorSnap).matrix;
          next = moveImported(next, id, { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, false, matrix);
          playPlacementSound = shouldPlayPlacementSound(next.imported!, id!, constructionGround(next.imported!));
          return next;
        });
        if (playPlacementSound) playSoundEffect("brickPlacement");
        lastPlacedPartRef.current = {
          prepared: selection.prepared,
          inventory: selection.inventory ? { ...selection.inventory } : undefined,
          color: selectedColor,
          colorCode: selectedColorCode,
          projectId: documentRef.current.id,
        };
        setPartError(null);
        if (options?.stayInBuildMode) {
          setSelectedId(null);
        } else {
          setSelectedId(id);
          setToolMode("select");
        }
      } catch (error) { setPartError(error instanceof Error ? error.message : String(error)); }
    },
    [selectedColor, selectedColorCode, placementTurns, partLoading, toolMode, updateDocument, setToolMode, constructionGround, t],
  );

  const move = useCallback(
    (id: string, position: Position3, transform?: Affine) => {
      if (isLocked([id])) return;
      const currentDocument = historyRef.current.document;
      const importedPart = currentDocument.imported?.instances.find(instance => instance.id === id);
      if (importedPart) {
        const changed = transform
          ? transform.some((value, index) => Math.abs(value - importedPart.matrix[index]) > 1e-10)
          : Math.abs(importedPart.matrix[3] / 20 - position.x) > 1e-10 ||
            Math.abs(-importedPart.matrix[7] / 20 - position.y) > 1e-10 ||
            Math.abs(importedPart.matrix[11] / 20 - position.z) > 1e-10;
        if (changed) playSoundEffect("brickPlacement");
        try { updateDocument(document => {
          const model = document.imported!;
          const matrix = groundedTransform(model, id, position, constructionGround(model), transform);
          const original = model.instances.find(instance => instance.id === id)!;
          if (matrix.every((value, index) => Math.abs(value - original.matrix[index]) < 1e-10)) return document;
          return moveImported(document, id, position, false, matrix);
        }); } catch (error) { setPartError(error instanceof Error ? error.message : String(error)); }
        return;
      }
      const existing = currentDocument.bricks.find(brick => brick.id === id);
      if (!existing) return;
      if (Math.abs(existing.x - position.x) > 1e-10 ||
        Math.abs(existing.y - position.y) > 1e-10 ||
        Math.abs(existing.z - position.z) > 1e-10) playSoundEffect("brickPlacement");
      updateDocument(document => {
        const current = document.bricks.find(brick => brick.id === id);
        if (!current) return document;
        const snapped = snapPosition(position);
        const bounds = brickBounds(current);
        if (Math.abs(bounds.min.y + position.y - current.y) < 0.05 && !current.tiltX && !current.tiltZ) {
          snapped.x = snapFloorCoordinate(position.x, bounds.min.x, current.x);
          snapped.z = snapFloorCoordinate(position.z, bounds.min.z, current.z);
        }
        const next = clampBrickToGround({ ...current, ...snapped });
        if (next.x === current.x && next.y === current.y && next.z === current.z) return document;
        return {
          ...document, updatedAt: new Date().toISOString(),
          bricks: document.bricks.map(brick => brick.id === id ? next : brick),
        };
      });
    },
    [updateDocument, constructionGround, isLocked],
  );

  const moveGroup = useCallback((ids: readonly string[], delta: Position3) => {
    if (![delta.x, delta.y, delta.z].every(Number.isFinite) ||
      Math.abs(delta.x) + Math.abs(delta.y) + Math.abs(delta.z) < 1e-10) return;
    const requested = new Set(ids);
    if (requested.size < 2 || isLocked([...requested])) return;
    playSoundEffect("brickPlacement");
    updateDocument(document => {
      const bricks = document.bricks.filter(brick => requested.has(brick.id));
      const instances = document.imported?.instances.filter(instance => requested.has(instance.id)) ?? [];
      if (bricks.length + instances.length < 2) return document;
      let next = document;
      const brickIds = new Set(bricks.map(brick => brick.id));
      next = {
        ...next,
        bricks: next.bricks.map(brick => brickIds.has(brick.id)
          ? { ...brick, x: brick.x + delta.x, y: brick.y + delta.y, z: brick.z + delta.z }
          : brick),
      };
      for (const instance of instances) {
        const matrix = [...instance.matrix] as Affine;
        matrix[3] += delta.x * 20;
        matrix[7] -= delta.y * 20;
        matrix[11] += delta.z * 20;
        next = moveImported(next, instance.id, {
          x: instance.matrix[3] / 20 + delta.x,
          y: -instance.matrix[7] / 20 + delta.y,
          z: instance.matrix[11] / 20 + delta.z,
        }, false, matrix);
      }
      let lift = 0;
      for (const brick of next.bricks) {
        if (brickIds.has(brick.id)) lift = Math.max(lift, -brickBounds(brick).min.y);
      }
      const importedIds = new Set(instances.map(instance => instance.id));
      if (next.imported) {
        const floor = constructionGround(document.imported!);
        for (const instance of next.imported.instances) {
          if (!importedIds.has(instance.id)) continue;
          try {
            const bounds = localPartBounds(next.imported, instance.reference)
              .clone().applyMatrix4(worldMatrix(instance.matrix));
            if (!bounds.isEmpty()) lift = Math.max(lift, floor - bounds.min.y);
          } catch {
            // Keep unresolved parts movable without inventing geometry for their floor bounds.
          }
        }
      }
      lift = Math.max(0, lift);
      if (lift > 1e-9) {
        next = {
          ...next,
          bricks: next.bricks.map(brick => brickIds.has(brick.id)
            ? { ...brick, y: brick.y + lift } : brick),
        };
        for (const id of importedIds) {
          const instance = next.imported?.instances.find(value => value.id === id);
          if (instance) {
            const matrix = [...instance.matrix] as Affine;
            matrix[7] -= lift * 20;
            next = moveImported(next, id, {
              x: instance.matrix[3] / 20,
              y: -instance.matrix[7] / 20 + lift,
              z: instance.matrix[11] / 20,
            }, false, matrix);
          }
        }
      }
      return next === document ? document : { ...next, updatedAt: new Date().toISOString() };
    });
  }, [constructionGround, updateDocument, isLocked]);

  const remove = useCallback((id: string) => {
    if (isLocked([id])) return;
    if (historyRef.current.document.imported?.instances.some(instance => instance.id === id)) {
      updateDocument(document => editImported(document, id, () => null));
      setSelectedId(current => current === id ? null : current);
      return;
    }
    updateDocument(document => ({
      ...document,
      updatedAt: new Date().toISOString(),
      bricks: document.bricks.filter(brick => brick.id !== id),
    }));
    setSelectedId(current => current === id ? null : current);
  }, [historyRef, updateDocument, isLocked, setSelectedId]);

  const nudgeSelected = useCallback((delta: Position3, ids: readonly string[] = selectedId ? [selectedId] : []) => {
    if (!selectedId || ![delta.x, delta.y, delta.z].every(Number.isFinite)) return;
    if (ids.length > 1) { moveGroup(ids, delta); return; }
    const document = historyRef.current.document;
    const instance = document.imported?.instances.find(value => value.id === selectedId);
    const brick = document.bricks.find(value => value.id === selectedId);
    if (instance) {
      const matrix = [...instance.matrix] as Affine;
      for (const [index, amount] of [[3, delta.x * 20], [7, -delta.y * 20], [11, delta.z * 20]]) {
        if (amount) matrix[index] = Number((matrix[index] + amount).toFixed(10));
      }
      move(selectedId, { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, matrix);
    } else if (brick) {
      const next = {
        ...brick, x: Number((brick.x + delta.x).toFixed(10)), y: Math.max(0, Number((brick.y + delta.y).toFixed(10))),
        z: Number((brick.z + delta.z).toFixed(10)),
      };
      const grounded = clampBrickToGround(next);
      if (grounded.x === brick.x && grounded.y === brick.y && grounded.z === brick.z) return;
      updateDocument(current => ({
        ...current, updatedAt: new Date().toISOString(),
        bricks: current.bricks.map(value => value.id === selectedId ? grounded : value),
      }));
    }
  }, [selectedId, move, moveGroup, updateDocument, historyRef]);
  const changeHeight = useCallback((delta: number, ids?: readonly string[]) =>
    nudgeSelected({ x: 0, y: delta, z: 0 }, ids), [nudgeSelected]);

  const select = useCallback((id: string | null, inspect = false) => {
    if (toolMode === "delete" && id && !inspect) {
      remove(id);
      return;
    }
    if (inspect) setToolMode("select");
    setSelectedId(id);
    setPartError(null);
    const instance = historyRef.current.document.imported?.instances.find(item => item.id === id);
    if (instance) {
      const color = resolveColor(instance.colorCode);
      if (color) { setSelectedColorValue(color.hex); setSelectedColorCode(instance.colorCode); }
    } else {
      const brick = historyRef.current.document.bricks.find(item => item.id === id);
      if (brick) { setSelectedColorValue(brick.color); setSelectedColorCode(`0x2${brick.color.replace("#", "").toUpperCase()}`); }
    }
  }, [remove, toolMode, setToolMode, historyRef, setSelectedColorValue, setSelectedColorCode, setSelectedId, setPartError]);

  useEffect(() => {
    const instance = history.document.imported?.instances.find(item => item.id === selectedId);
    if (!instance) return;
    setSelectedColorValue(resolveColor(instance.colorCode)?.hex ?? "#ff00ff");
    setSelectedColorCode(instance.colorCode);
  }, [history.document.imported, selectedId, setSelectedColorCode, setSelectedColorValue]);

  const deleteSelected = useCallback((ids: readonly string[] = selectedId ? [selectedId] : []) => {
    const requested = new Set(ids);
    if (!requested.size || isLocked([...requested])) return;
    updateDocument(document => deleteSelectionDocument(document, [...requested]));
    setSelectedId(current => current && requested.has(current) ? null : current);
  }, [selectedId, updateDocument, isLocked, setSelectedId]);

  const duplicateSelected = useCallback((ids: readonly string[]) => {
    let copiedIds: string[] = [];
    updateDocument(document => {
      const duplicated = duplicateSelectionDocument(document, ids);
      copiedIds = duplicated.ids;
      return duplicated.document;
    });
    return copiedIds;
  }, [updateDocument]);

  return { place, move, moveGroup, changeHeight, nudgeSelected, select, deleteSelected, duplicateSelected };
}
