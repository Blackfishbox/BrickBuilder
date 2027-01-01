import { useCallback, useEffect } from "react";
import type { BuilderCore } from "./useBuilderCore";
import {
  installPackage,
  searchLocalParts,
} from "../parts/library";
import type { LibraryPart } from "../parts/types";
import { resolveStoredInventory } from "../catalog/client";
import { resolveColor } from "../formats/colors";
import {
  placePreparedPartBatch,
  placeInventoryBatch,
  prepareLibraryPart,
  type PreparedPart,
} from "./ldraw-editing";
import { changeParts, requiredParts, type PartChange } from "./split-merge";
import { inheritStackingBounds } from "../engine/stacking";
import type { Inventory, InventoryChoice } from "../inventory/types";
import {
  allocatedCounts,
  inventorySpreadCandidates,
  MAX_INVENTORY_SPREAD_UNITS,
  replaceInventory,
  requireAvailable,
  type InventorySpreadRequest,
  type InventorySpreadResult,
} from "../inventory/accounting";
import { playSoundEffect } from "@/platform/sound-effects";

export function useBuilderParts(core: BuilderCore) {
  const {
    t, documentRef, selectedColor, selectedColorCode, partLoading, setPartLoading, setPartError,
    setSelectedId, setSelectedType, setSelectedColorValue, setSelectedColorCode,
    setPreparedPart, setSelectedInventory, placementRef, defaultBuildPartRef, defaultBuildPartLoadRef,
    lastPlacedPartRef, resumeBuildRef, resumeBuildRequestRef, partControllerRef, spreadControllerRef,
    defaultBuildPartRequest, isReady, toolMode, setToolMode, updateDocument, isLocked,
  } = core;
  const projectId = core.history.document.id;

  const selectLibraryPart = useCallback(async (part: LibraryPart) => {
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    placementRef.current = null;
    setPreparedPart(null);
    setSelectedInventory(null);
    const controller = new AbortController();
    partControllerRef.current = controller;
    setPartLoading(true);
    setPartError(null);
    try {
      const prepared = await prepareLibraryPart(part, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      setPreparedPart(prepared);
      placementRef.current = { prepared };
      setSelectedId(null);
      setToolMode("build");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, [partControllerRef, placementRef, resumeBuildRequestRef, setPartError, setPartLoading, setPreparedPart, setSelectedId, setSelectedInventory, setToolMode]);

  const placeLibraryQuantity = useCallback(async (part: LibraryPart, quantity: number) => {
    if (partLoading) return false;
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    const controller = new AbortController();
    partControllerRef.current = controller;
    const projectId = documentRef.current.id;
    setPartLoading(true);
    setPartError(null);
    try {
      const prepared = await prepareLibraryPart(part, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      if (documentRef.current.id !== projectId) throw new Error(t("project.changed"));
      playSoundEffect("brickPlacement");
      let lastId = "";
      updateDocument(document => {
        if (document.id !== projectId) throw new Error(t("project.changed"));
        const next = placePreparedPartBatch(document, prepared, quantity, selectedColor, selectedColorCode);
        inheritStackingBounds(document.imported, next.imported!);
        lastId = next.imported!.instances.at(-1)!.id;
        return next;
      });
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      placementRef.current = { prepared };
      lastPlacedPartRef.current = { prepared, color: selectedColor, colorCode: selectedColorCode, projectId };
      setPreparedPart(prepared);
      setSelectedInventory(null);
      setSelectedId(lastId);
      setToolMode("select");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, [documentRef, lastPlacedPartRef, partControllerRef, partLoading, placementRef, resumeBuildRequestRef, selectedColor, selectedColorCode, setPartError, setPartLoading, setPreparedPart, setSelectedId, setSelectedInventory, setToolMode, t, updateDocument]);

  /** Merges or splits parts as one undoable change; returns the IDs of the new parts. */
  const changeSelectedParts = useCallback(async (ids: readonly string[], change: PartChange, signal: AbortSignal) => {
    if (isLocked(ids)) return [];
    setPartError(null);
    try {
      const prepared = await Promise.all(requiredParts(documentRef.current, ids, change)
        .map(part => prepareLibraryPart(part, signal)));
      if (signal.aborted) return [];
      let newIds: string[] = [];
      updateDocument(document => {
        // The parts are checked again, because the model may have changed meanwhile.
        const changed = changeParts(document, ids, change, prepared);
        if (!changed) return document;
        inheritStackingBounds(document.imported, changed.document.imported!);
        newIds = changed.ids;
        return changed.document;
      });
      if (newIds.length) playSoundEffect("brickPlacement");
      else setPartError(t("selection.changeOutdated"));
      return newIds;
    } catch (error) {
      if (!signal.aborted) setPartError(error instanceof Error ? error.message : String(error));
      return [];
    }
  }, [documentRef, isLocked, setPartError, t, updateDocument]);

  const selectInventoryPart = useCallback(async (
    choice: InventoryChoice,
    colorOverride?: { hex: string; code?: string },
  ) => {
    resumeBuildRequestRef.current++;
    partControllerRef.current?.abort();
    const controller = new AbortController();
    partControllerRef.current = controller;
    placementRef.current = null;
    setPreparedPart(null);
    setSelectedInventory(null);
    setPartLoading(true);
    setPartError(null);
    const projectId = documentRef.current.id;
    try {
      const row = requireAvailable(documentRef.current, choice);
      const preview = await resolveStoredInventory(documentRef.current.inventory!);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      const resolution = preview.resolutions[row.id];
      const candidate = resolution?.parts.find(part => part.ldrawId === choice.ldrawId);
      if (!candidate || !resolution.colors.some(color => color.ldrawCode === choice.colorCode)) {
        throw new Error(t("inventory.selectionChanged", { part: row.partId, color: row.colorId }));
      }
      const prepared = await prepareLibraryPart({
        id: `inventory:${choice.listId}:${choice.rowId}`, packageId: "catalog",
        ldrawId: candidate.ldrawId, brickLinkId: row.partId, name: candidate.name,
        category: "Teileliste", keywords: [], file: `parts/${candidate.ldrawId}.dat`,
      }, controller.signal);
      if (partControllerRef.current !== controller || controller.signal.aborted) return false;
      if (documentRef.current.id !== projectId) return false;
      requireAvailable(documentRef.current, choice);
      const color = resolveColor(choice.colorCode);
      if (!color) throw new Error(t("inventory.colorUnavailable", { color: row.colorId }));
      placementRef.current = { prepared, inventory: { ...choice } };
      setPreparedPart(prepared);
      setSelectedInventory({ ...choice });
      setSelectedColorValue(colorOverride?.hex ?? color.hex);
      setSelectedColorCode(colorOverride?.code ?? choice.colorCode);
      setSelectedId(null);
      setToolMode("build");
      return true;
    } catch (error) {
      if (partControllerRef.current === controller && !controller.signal.aborted) {
        setPartError(error instanceof Error ? error.message : String(error));
      }
      return false;
    } finally {
      if (partControllerRef.current === controller && !controller.signal.aborted) setPartLoading(false);
    }
  }, [documentRef, partControllerRef, placementRef, resumeBuildRequestRef, setPartError, setPartLoading, setPreparedPart, setSelectedColorCode, setSelectedColorValue, setSelectedId, setSelectedInventory, setToolMode, t]);

  const replacePartsInventory = useCallback((inventory: Inventory, expectedProjectId: string) => {
    resumeBuildRequestRef.current++;
    updateDocument(document => {
      if (document.id !== expectedProjectId) throw new Error(t("project.changed"));
      return replaceInventory(document, inventory);
    });
    lastPlacedPartRef.current = null;
    partControllerRef.current?.abort();
    placementRef.current = null;
    setPreparedPart(null);
    setSelectedInventory(null);
    setPartLoading(false);
  }, [lastPlacedPartRef, partControllerRef, placementRef, resumeBuildRequestRef, setPartLoading, setPreparedPart, setSelectedInventory, t, updateDocument]);

  resumeBuildRef.current = () => {
    const last = lastPlacedPartRef.current;
    if (!last || placementRef.current) return false;
    if (documentRef.current.id !== last.projectId) {
      lastPlacedPartRef.current = null;
      return false;
    }
    if (!last.inventory) {
      placementRef.current = { prepared: last.prepared };
      setPreparedPart(last.prepared);
      setSelectedInventory(null);
      setSelectedColorValue(last.color);
      setSelectedColorCode(last.colorCode);
      setSelectedId(null);
      setPartError(null);
      core.setToolModeState("build");
      return true;
    }

    const document = documentRef.current;
    const inventory = document.inventory;
    if (!inventory || inventory.id !== last.inventory.listId) {
      lastPlacedPartRef.current = null;
      return false;
    }
    const row = inventory.rows.find(value => value.id === last.inventory!.rowId);
    const used = allocatedCounts(document).get(last.inventory.rowId) ?? 0;
    if (row?.itemType === "P" && used < row.quantity) {
      void selectInventoryPart(last.inventory, { hex: last.color, code: last.colorCode });
      return true;
    }

    const request = ++resumeBuildRequestRef.current;
    const controller = new AbortController();
    partControllerRef.current?.abort();
    partControllerRef.current = controller;
    setPartLoading(true);
    setPartError(null);
    const projectId = document.id;
    void (async () => {
      try {
        const resolved = await resolveStoredInventory(inventory);
        const current = documentRef.current;
        if (
          partControllerRef.current !== controller ||
          controller.signal.aborted ||
          request !== resumeBuildRequestRef.current ||
          current.id !== projectId ||
          current.inventory?.id !== inventory.id
        ) return;
        const candidates = inventorySpreadCandidates(current, resolved.resolutions, {});
        const rows = inventory.rows;
        const previousIndex = rows.findIndex(value => value.id === last.inventory!.rowId);
        const mapped = candidates.filter(candidate => candidate.choice);
        const next = mapped.find(candidate =>
          rows.findIndex(value => value.id === candidate.rowId) > previousIndex,
        ) ?? mapped[0];
        if (!next?.choice) {
          setPartError(candidates.length ? t("inventory.noMappedAvailable") : t("inventory.noAvailableParts"));
          partControllerRef.current = null;
          setPartLoading(false);
          return;
        }
        controller.abort();
        partControllerRef.current = null;
        await selectInventoryPart(next.choice);
      } catch (error) {
        if (partControllerRef.current === controller && !controller.signal.aborted) {
          setPartError(error instanceof Error ? error.message : String(error));
          partControllerRef.current = null;
          setPartLoading(false);
        }
      }
    })();
    return true;
  };

  useEffect(() => {
    if (!isReady || toolMode !== "build" || placementRef.current ||
        defaultBuildPartRef.current || defaultBuildPartLoadRef.current) return;
    const requestProjectId = projectId;
    const controller = new AbortController();
    defaultBuildPartLoadRef.current = controller;
    partControllerRef.current?.abort();
    partControllerRef.current = controller;
    setPartLoading(true);
    setPartError(null);
    void (async () => {
      try {
        let part = (await searchLocalParts("3001")).find(candidate => candidate.ldrawId === "3001");
        if (!part) {
          await installPackage("ldraw-bricks", controller.signal);
          part = (await searchLocalParts("3001")).find(candidate => candidate.ldrawId === "3001");
        }
        controller.signal.throwIfAborted();
        if (!part) throw new Error(t("parts.defaultUnavailable"));
        const prepared = await prepareLibraryPart(part, controller.signal);
        if (
          controller.signal.aborted ||
          partControllerRef.current !== controller ||
          documentRef.current.id !== requestProjectId
        ) return;
        defaultBuildPartRef.current = prepared;
        placementRef.current = { prepared };
        setPreparedPart(prepared);
        setSelectedInventory(null);
        setSelectedType("brick-2x4");
        setPartError(null);
      } catch (error) {
        if (!controller.signal.aborted && partControllerRef.current === controller) {
          setPartError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (defaultBuildPartLoadRef.current === controller) defaultBuildPartLoadRef.current = null;
        if (partControllerRef.current === controller) {
          partControllerRef.current = null;
          setPartLoading(false);
        }
      }
    })();
    return () => {
      if (defaultBuildPartLoadRef.current === controller) {
        controller.abort();
        defaultBuildPartLoadRef.current = null;
      }
    };
  }, [defaultBuildPartRequest, defaultBuildPartLoadRef, defaultBuildPartRef, documentRef, isReady, partControllerRef, placementRef, projectId, setPartError, setPartLoading, setPreparedPart, setSelectedInventory, setSelectedType, t, toolMode]);

  const cancelPartPreparation = useCallback(() => {
    partControllerRef.current?.abort();
    setPartLoading(false);
  }, [partControllerRef, setPartLoading]);

  const spreadInventoryParts = useCallback(async (
    requests: InventorySpreadRequest[],
    onProgress: (progress: { stage: "mapping" | "geometry" | "placing"; completed: number; total: number }) => void,
    signal?: AbortSignal,
  ): Promise<InventorySpreadResult> => {
    if (requests.some(request => !Number.isSafeInteger(request.quantity) || request.quantity < 1)) {
      throw new Error(t("inventory.quantityInvalid"));
    }
    const initial = documentRef.current;
    const projectId = initial.id;
    const initialInventory = initial.inventory;
    const inventoryId = initialInventory?.id;
    if (!initialInventory || !inventoryId) throw new Error(t("inventory.listUnavailable"));
    const assertCurrentProjectAndInventory = () => {
      const current = documentRef.current;
      if (current.id !== projectId || current.inventory !== initialInventory || current.inventory?.id !== inventoryId) {
        throw new Error(t("inventory.listChanged"));
      }
    };
    if (!requests.length) throw new Error(t("inventory.noMappedAvailable"));
    const controller = new AbortController();
    spreadControllerRef.current?.abort();
    spreadControllerRef.current = controller;
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      controller.signal.throwIfAborted();
      onProgress({ stage: "mapping", completed: 0, total: requests.length });
      const preview = await resolveStoredInventory(initial.inventory!);
      controller.signal.throwIfAborted();
      assertCurrentProjectAndInventory();
      const totalRequested = requests.reduce((sum, request) => sum + request.quantity, 0);
      const limit = Math.min(totalRequested, MAX_INVENTORY_SPREAD_UNITS);
      let remainingLimit = limit;
      const accepted: InventorySpreadRequest[] = [];
      for (const request of requests) {
        if (!Number.isSafeInteger(request.quantity) || request.quantity < 1) continue;
        const quantity = Math.min(request.quantity, remainingLimit);
        if (quantity > 0) accepted.push({ choice: { ...request.choice }, quantity });
        remainingLimit -= quantity;
        if (!remainingLimit) break;
      }
      if (!accepted.length) throw new Error(t("inventory.noAvailableParts"));
      for (const { choice } of accepted) {
        const row = initial.inventory!.rows.find(value => value.id === choice.rowId);
        const resolution = preview.resolutions[choice.rowId];
        if (choice.listId !== inventoryId || !row || row.itemType !== "P" ||
          !resolution?.parts.some(part => part.ldrawId === choice.ldrawId) ||
          !resolution.colors.some(color => color.ldrawCode === choice.colorCode)) {
          throw new Error(t("inventory.mappingNoLongerConfirmed", { part: row?.partId ?? choice.rowId }));
        }
      }
      onProgress({ stage: "mapping", completed: accepted.length, total: accepted.length });
      const partIds = [...new Set(accepted.map(request => request.choice.ldrawId))];
      const preparedByPart = new Map<string, PreparedPart>();
      const failedByPart = new Map<string, string>();
      onProgress({ stage: "geometry", completed: 0, total: partIds.length });
      for (const [index, ldrawId] of partIds.entries()) {
        controller.signal.throwIfAborted();
        assertCurrentProjectAndInventory();
        const mapped = accepted.find(request => request.choice.ldrawId === ldrawId)!;
        const row = initial.inventory!.rows.find(value => value.id === mapped.choice.rowId)!;
        const part = preview.resolutions[row.id].parts.find(value => value.ldrawId === ldrawId)!;
        try {
          const prepared = await prepareLibraryPart({
            id: `inventory:${inventoryId}:${row.id}`, packageId: "catalog", ldrawId,
            brickLinkId: row.partId, name: part.name, category: "Teileliste", keywords: [],
            file: `parts/${ldrawId}.dat`,
          }, controller.signal);
          controller.signal.throwIfAborted();
          assertCurrentProjectAndInventory();
          preparedByPart.set(ldrawId, prepared);
        } catch (error) {
          controller.signal.throwIfAborted();
          assertCurrentProjectAndInventory();
          if (error && typeof error === "object" && "name" in error && error.name === "AbortError") throw error;
          failedByPart.set(ldrawId, error instanceof Error ? error.message : String(error));
        }
        onProgress({ stage: "geometry", completed: index + 1, total: partIds.length });
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      controller.signal.throwIfAborted();
      assertCurrentProjectAndInventory();
      const placeable = accepted.filter(request => !failedByPart.has(request.choice.ldrawId));
      const placed = placeable.reduce((sum, request) => sum + request.quantity, 0);
      const skipped = accepted.reduce((sum, request) =>
        sum + (failedByPart.has(request.choice.ldrawId) ? request.quantity : 0), 0);
      const failures = [...failedByPart].map(([ldrawId, reason]) => ({
        ldrawId,
        quantity: accepted.reduce((sum, request) =>
          sum + (request.choice.ldrawId === ldrawId ? request.quantity : 0), 0),
        reason,
      }));
      if (placeable.length) {
        onProgress({ stage: "placing", completed: 0, total: placed });
        updateDocument(document => {
          if (document.id !== projectId || document.inventory !== initialInventory) {
            throw new Error(t("inventory.listChanged"));
          }
          return placeInventoryBatch(document, placeable, preparedByPart);
        });
        playSoundEffect("inventorySpread");
        onProgress({ stage: "placing", completed: placed, total: placed });
      }
      return { placed, skipped, deferred: totalRequested - limit, failures };
    } finally {
      signal?.removeEventListener("abort", abort);
      if (spreadControllerRef.current === controller) spreadControllerRef.current = null;
    }
  }, [documentRef, spreadControllerRef, t, updateDocument]);

  return {
    selectLibraryPart, placeLibraryQuantity, selectInventoryPart, replacePartsInventory, changeSelectedParts,
    cancelPartPreparation, spreadInventoryParts,
  };
}
