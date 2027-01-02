import { useCallback } from "react";
import { clampRotationAngle, rotateQuarterTurn, type BuilderDocument } from "./model";
import { clampBrickToGround } from "./brick-transform";
import { commit } from "./history";
import {
  moveImported,
  rotateImported,
  rotateSelection,
  rotateSelectionAroundAxis,
  setImportedControlAngle,
  setSelectionTilt,
} from "./ldraw-editing";
import type { BuilderCore } from "./useBuilderCore";
import { groundedTransform } from "./positioning";

export function useBuilderRotation(core: BuilderCore) {
  const {
    selectedId, historyRef, documentRef, setHistory, setSelectedId, rotationEditRef,
    constructionGround, updateDocument, rejectLocked,
  } = core;

  const rotateSelected = useCallback(() => {
    if (!selectedId) return;
    if (historyRef.current.document.imported?.instances.some(instance => instance.id === selectedId)) {
      updateDocument(document => {
        const rotated = rotateImported(document, selectedId);
        const model = rotated.imported!;
        const instance = model.instances.find(value => value.id === selectedId)!;
        try {
          const matrix = groundedTransform(model, selectedId,
            { x: instance.matrix[3] / 20, y: -instance.matrix[7] / 20, z: instance.matrix[11] / 20 },
            constructionGround(document.imported!), instance.matrix);
          return moveImported(rotated, selectedId,
            { x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 }, false, matrix);
        } catch { return rotated; }
      });
      return;
    }
    updateDocument(document => ({
      ...document,
      updatedAt: new Date().toISOString(),
      bricks: document.bricks.map(brick =>
        brick.id === selectedId
          ? clampBrickToGround({ ...brick, rotation: rotateQuarterTurn(brick.rotation) })
          : brick,
      ),
    }));
  }, [selectedId, updateDocument, historyRef, constructionGround]);

  const setSelectedTilt = useCallback((axis: "x" | "z", angle: number, ids: readonly string[] = selectedId ? [selectedId] : []) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const transaction = rotationEditRef.current;
    const document = transaction?.document ?? historyRef.current.document;
    const targetIds = new Set(ids);
    const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
      document.imported?.instances.some(instance => instance.id === selectedId);
    const nextDocument = singleImported
      ? setImportedControlAngle(document, selectedId, axis, angle, undefined,
        document.imported ? constructionGround(document.imported) : 0)
      : setSelectionTilt(
        document, selectedId, axis, angle, ids,
        document.imported ? constructionGround(document.imported) : 0,
      );
    if (nextDocument === document || rejectLocked(document, nextDocument)) return;
    if (transaction) {
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, selectedId, updateDocument, rotationEditRef, historyRef, documentRef, setHistory, rejectLocked]);

  const beginSelectedRotationEdit = useCallback(() => {
    rotationEditRef.current ??= historyRef.current;
  }, [rotationEditRef, historyRef]);

  const endSelectedRotationEdit = useCallback(() => {
    const initial = rotationEditRef.current;
    if (!initial) return;
    rotationEditRef.current = null;
    const next = commit(initial, historyRef.current.document);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, [rotationEditRef, historyRef, documentRef, setHistory]);

  const setSelectedRotation = useCallback((
    angle: number,
    selectedIds: string[] = selectedId ? [selectedId] : [],
    rotationPivot?: [number, number, number] | null,
  ) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const rotationY = clampRotationAngle(Math.round(angle));
    const transaction = rotationEditRef.current;
    const targetIds = new Set(selectedIds);
    if (transaction) {
      const document = transaction.document;
      const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
        document.imported?.instances.some(instance => instance.id === selectedId);
      const nextDocument = singleImported
        ? setImportedControlAngle(document, selectedId, "y", rotationY, rotationPivot,
          document.imported ? constructionGround(document.imported) : 0)
        : rotateSelection(document, selectedIds, selectedId, rotationY,
          document.imported ? constructionGround(document.imported) : 0, rotationPivot);
      if (rejectLocked(document, nextDocument)) return;
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(document => {
      const singleImported = targetIds.size === 1 && targetIds.has(selectedId) &&
        document.imported?.instances.some(instance => instance.id === selectedId);
      return singleImported
        ? setImportedControlAngle(document, selectedId, "y", rotationY, rotationPivot,
          document.imported ? constructionGround(document.imported) : 0)
        : rotateSelection(
          document, selectedIds, selectedId, rotationY,
          document.imported ? constructionGround(document.imported) : 0,
          rotationPivot,
        );
    });
  }, [constructionGround, selectedId, updateDocument, rotationEditRef, historyRef, documentRef, setHistory, rejectLocked]);

  const setSelectedImportedControlAngle = useCallback((
    axis: "x" | "y" | "z",
    angle: number,
    ids: readonly string[] = selectedId ? [selectedId] : [],
    rotationPivot?: [number, number, number] | null,
  ) => {
    if (!selectedId || !Number.isFinite(angle)) return;
    const targets = new Set(ids);
    if (targets.size !== 1 || !targets.has(selectedId)) return;
    const transaction = rotationEditRef.current;
    const document = transaction?.document ?? historyRef.current.document;
    if (!document.imported?.instances.some(instance => instance.id === selectedId)) return;
    const nextDocument = setImportedControlAngle(
      document, selectedId, axis, angle, rotationPivot,
      document.imported ? constructionGround(document.imported) : 0,
    );
    if (nextDocument === document || rejectLocked(document, nextDocument)) return;
    if (transaction) {
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, selectedId, updateDocument, rotationEditRef, historyRef, documentRef, setHistory, rejectLocked]);

  const rotateSelectedAroundAxis = useCallback((
    axis: "x" | "y" | "z",
    deltaDegrees: number,
    pivot: [number, number, number],
    selectedIds: readonly string[],
    importedOffset = 0,
  ) => {
    const initialDocument = rotationEditRef.current?.document ?? historyRef.current.document;
    const nextDocument: BuilderDocument = rotateSelectionAroundAxis(
      initialDocument, selectedIds, axis, deltaDegrees, pivot, importedOffset,
      initialDocument.imported ? constructionGround(initialDocument.imported) : 0,
    );
    if (rejectLocked(initialDocument, nextDocument)) return;
    if (rotationEditRef.current) {
      const next = { ...rotationEditRef.current, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(() => nextDocument);
  }, [constructionGround, updateDocument, rotationEditRef, historyRef, documentRef, setHistory, rejectLocked]);

  /** Joint edits start from the document at the beginning of the gesture. */
  const applyJointEdit = useCallback((edit: (start: BuilderDocument) => BuilderDocument) => {
    const transaction = rotationEditRef.current;
    const document = transaction?.document ?? historyRef.current.document;
    const nextDocument = edit(document);
    if (rejectLocked(document, nextDocument)) return;
    if (transaction) {
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    if (nextDocument !== document) updateDocument(() => nextDocument);
  }, [updateDocument, rotationEditRef, historyRef, documentRef, setHistory, rejectLocked]);

  /** Changes the result of the last edit; undo then goes back to the state before that edit. */
  const correctJointEdit = useCallback((edit: (current: BuilderDocument) => BuilderDocument) => {
    const current = historyRef.current, nextDocument = edit(current.document);
    if (nextDocument === current.document || rejectLocked(current.document, nextDocument)) return;
    const next = { ...current, document: nextDocument };
    historyRef.current = next;
    documentRef.current = nextDocument;
    setHistory(next);
  }, [historyRef, documentRef, setHistory, rejectLocked]);

  return {
    applyJointEdit, correctJointEdit,
    rotateSelected, setSelectedTilt, beginSelectedRotationEdit, endSelectedRotationEdit,
    setSelectedRotation, setSelectedImportedControlAngle, rotateSelectedAroundAxis,
  };
}
