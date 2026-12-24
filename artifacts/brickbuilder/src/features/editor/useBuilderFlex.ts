import { useCallback, useRef } from "react";
import type { BuilderCore } from "./useBuilderCore";
import { commit, type HistoryState } from "./history";
import {
  createFlexPart,
  placePreparedPart,
  prepareLibraryPart,
  updateFlexPart,
  type PreparedPart,
} from "./ldraw-editing";
import { FLEX_PRESETS } from "../flex/presets";
import type { FlexProfileId, FlexSpec } from "../flex/types";
import { inheritStackingBounds, stackingBounds } from "../engine/stacking";
import { findFreeFloorOffset } from "./duplicate-selection";

export function useBuilderFlex(core: BuilderCore) {
  const {
    documentRef, historyRef, setHistory, selectedColor, selectedColorCode, setSelectedId,
    setToolMode, updateDocument, rejectLocked,
  } = core;
  const flexEditRef = useRef<HistoryState | null>(null);

  const beginFlexEdit = useCallback(() => {
    flexEditRef.current ??= historyRef.current;
  }, [historyRef]);
  const endFlexEdit = useCallback(() => {
    const initial = flexEditRef.current;
    if (!initial) return;
    flexEditRef.current = null;
    if (historyRef.current.document === initial.document) return;
    const next = commit(initial, historyRef.current.document);
    historyRef.current = next;
    documentRef.current = next.document;
    setHistory(next);
  }, [historyRef, documentRef, setHistory]);

  const addFlexPart = useCallback(async (profile: FlexProfileId): Promise<string | null> => {
    const preset = FLEX_PRESETS[profile];
    const projectId = documentRef.current.id;
    let prepared: PreparedPart | null = null;
    try {
      prepared = await prepareLibraryPart({
        id: `flex:${profile}:${preset.ldrawFallbackId}`,
        packageId: "catalog",
        ldrawId: preset.ldrawFallbackId,
        brickLinkId: preset.brickLinkId,
        name: preset.ldrawPartName,
        category: "Hose",
        keywords: [],
        file: `parts/${preset.ldrawFallbackId}.dat`,
      });
    } catch {
      prepared = null;
    }
    if (documentRef.current.id !== projectId) return null;

    let createdId: string | null = null;
    updateDocument(document => {
      if (document.id !== projectId) return document;
      if (prepared) {
        const placed = placePreparedPart(document, prepared, { x: 0, y: 0, z: 0 }, selectedColor, selectedColorCode);
        const imported = placed.imported;
        const inserted = imported?.instances.at(-1);
        if (!imported || !inserted) return placed;
        createdId = inserted.id;
        inheritStackingBounds(document.imported, imported);
        const bounds = stackingBounds(imported).get(inserted.id);
        if (!bounds) return placed;
        const offset = findFreeFloorOffset(document, bounds);
        if (offset.x === 0 && offset.z === 0) return placed;
        return {
          ...placed,
          imported: {
            ...imported,
            instances: imported.instances.map(instance => instance.id === inserted.id
              ? {
                ...instance,
                matrix: [
                  instance.matrix[0], instance.matrix[1], instance.matrix[2], instance.matrix[3] + offset.x * 20,
                  instance.matrix[4], instance.matrix[5], instance.matrix[6], instance.matrix[7],
                  instance.matrix[8], instance.matrix[9], instance.matrix[10], instance.matrix[11] + offset.z * 20,
                ],
              }
              : instance),
          },
        };
      }

      const created = createFlexPart(document, profile, selectedColor, selectedColorCode);
      createdId = created.id;
      const imported = created.document.imported;
      const bounds = imported ? stackingBounds(imported).get(created.id) : undefined;
      if (!imported || !bounds) return created.document;
      const offset = findFreeFloorOffset(document, bounds);
      if (offset.x === 0 && offset.z === 0) return created.document;
      return {
        ...created.document,
        imported: {
          ...imported,
          instances: imported.instances.map(instance => instance.id === created.id
            ? {
              ...instance,
              matrix: [
                instance.matrix[0], instance.matrix[1], instance.matrix[2], instance.matrix[3] + offset.x * 20,
                instance.matrix[4], instance.matrix[5], instance.matrix[6], instance.matrix[7],
                instance.matrix[8], instance.matrix[9], instance.matrix[10], instance.matrix[11] + offset.z * 20,
              ],
            }
            : instance),
        },
      };
    });
    if (createdId) {
      setSelectedId(createdId);
      setToolMode("select");
    }
    return createdId;
  }, [documentRef, selectedColor, selectedColorCode, setSelectedId, setToolMode, updateDocument]);

  const updateFlex = useCallback((id: string, updater: (spec: FlexSpec) => FlexSpec) => {
    const transaction = flexEditRef.current;
    if (transaction) {
      const currentDocument = historyRef.current.document;
      const nextDocument = updateFlexPart(currentDocument, id, updater);
      if (nextDocument === currentDocument || rejectLocked(currentDocument, nextDocument)) return;
      const next = { ...transaction, document: nextDocument };
      historyRef.current = next;
      documentRef.current = nextDocument;
      setHistory(next);
      return;
    }
    updateDocument(document => updateFlexPart(document, id, updater));
  }, [documentRef, historyRef, rejectLocked, setHistory, updateDocument]);

  return { addFlexPart, updateFlex, beginFlexEdit, endFlexEdit };
}
