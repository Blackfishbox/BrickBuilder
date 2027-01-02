import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import type { PremiumAccess } from './use-premium-access';
import type { SubmodelVisibility } from './use-submodel-visibility';
import { useCatalog } from '@/features/catalog/client';
import { displayColorName } from '@/features/catalog/color-evidence';
import { connectedPartComponent } from '@/features/connections/connected-move';
import type { GroupSelectionTarget } from '@/features/editor/GroupSelectionItem';
import { type PartChange, splitMergeOptions } from '@/features/editor/split-merge';
import { BRICK_DEFINITIONS } from '@/features/editor/model';
import {
  type SelectionOperation, applySelectionOperation, invertedSelectionIds, matchingPartIds,
} from '@/features/engine/selection-state';
import { catalogPalette, resolveColor } from '@/features/formats/colors';
import { importedInstructionPart, legacyInstructionPart } from '@/features/instructions/parts';
import { useI18n } from '@/i18n/I18nProvider';

interface UsePartSelectionOptions {
  editor: Editor;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
}

/** The selected parts: an anchor kept by the editor plus additional parts. */
export function usePartSelection({ editor, premiumAccess, submodels }: UsePartSelectionOptions) {
  const { submodelAccess } = premiumAccess;
  const { submodelGroups, setHiddenSubmodelIds, setIsolatedHiddenPartIds, hiddenPartIds } = submodels;
  const { locale, t } = useI18n();
  const catalog = useCatalog();
  const [groupSelectionOpen, setGroupSelectionOpen] = useState(false);
  const [additionalSelectionIds, setAdditionalSelectionIds] = useState<string[]>([]);
  const [selectionContextMenu, setSelectionContextMenu] = useState<{
    x: number; y: number; ids: string[];
  } | null>(null);
  const [changingParts, setChangingParts] = useState(false);
  const partChangeRef = useRef<AbortController | null>(null);
  const [rotationTargetQuery, setRotationTargetQuery] = useState("");
  const selectionMenuAnchorUpdateRef = useRef(false);
  useEffect(() => {
    setSelectionContextMenu(null);
    if (selectionMenuAnchorUpdateRef.current) {
      selectionMenuAnchorUpdateRef.current = false;
      return;
    }
    setGroupSelectionOpen(false);
    setAdditionalSelectionIds([]);
  }, [editor.selectedId, editor.toolMode]);
  useEffect(() => { setAdditionalSelectionIds([]); setRotationTargetQuery(""); }, [editor.document.id]);
  // Closing the menu stops a change whose parts are still being loaded.
  useEffect(() => () => { partChangeRef.current?.abort(); }, [selectionContextMenu]);
  const selectionChanges = useMemo(() => selectionContextMenu
    ? splitMergeOptions(editor.document, selectionContextMenu.ids) : null, [selectionContextMenu, editor.document]);
  useEffect(() => {
    if (!hiddenPartIds.size) return;
    setAdditionalSelectionIds(ids => ids.some(id => hiddenPartIds.has(id)) ? ids.filter(id => !hiddenPartIds.has(id)) : ids);
    if (editor.selectedId && hiddenPartIds.has(editor.selectedId)) editor.select(null);
  }, [hiddenPartIds, editor.selectedId]);
  useEffect(() => { setRotationTargetQuery(""); }, [editor.selectedId]);
  const availableRotationTargets = useMemo<GroupSelectionTarget[]>(() => {
    const palette = catalogPalette();
    const localTargets: GroupSelectionTarget[] = editor.document.bricks.map(brick => {
      const definition = BRICK_DEFINITIONS[brick.type];
      const name = t(brick.type === "brick-2x4" ? "brick.classic" :
        brick.type === "brick-2x2" ? "brick.square" : "brick.narrow");
      const color = palette.find(entry => entry.hex.toLowerCase() === brick.color.toLowerCase());
      const colorName = displayColorName(color?.name ?? t("color.custom"));
      return {
        id: brick.id, number: definition.ldrawId, name, colorName, colorHex: brick.color,
        searchText: `${definition.ldrawId} ${name} ${colorName}`, imageEntry: legacyInstructionPart(brick),
      };
    });
    const importedTargets: GroupSelectionTarget[] = (editor.document.imported?.instances ?? []).map(instance => {
      const resolvedColor = instance.color ?? resolveColor(instance.colorCode);
      const colorName = displayColorName(resolvedColor?.name ?? instance.colorCode);
      const colorHex = resolvedColor?.hex ?? "#ff00ff";
      const name = instance.part.name?.trim() || t("editor.part");
      return {
        id: instance.id, number: instance.part.ldrawId, name, colorName, colorHex,
        searchText: `${instance.part.ldrawId} ${instance.part.brickLinkId ?? ""} ${name} ${colorName}`,
        imageEntry: importedInstructionPart(instance),
      };
    });
    return [...localTargets, ...importedTargets];
  }, [catalog, editor.document, locale]);
  const rotationTargetIds = useMemo(() => editor.selectedId
    ? [editor.selectedId, ...additionalSelectionIds.filter(id =>
      id !== editor.selectedId && availableRotationTargets.some(target => target.id === id))]
    : [], [editor.selectedId, additionalSelectionIds, availableRotationTargets]);
  const selectionIdSet = useMemo(() => new Set(rotationTargetIds), [rotationTargetIds]);
  const applySelectionIds = (requestedIds: readonly string[], operation: SelectionOperation = "replace") => {
    const visibleIds = new Set(availableRotationTargets
      .filter(target => !hiddenPartIds.has(target.id))
      .map(target => target.id));
    const current = rotationTargetIds.filter(id => visibleIds.has(id));
    const requested = requestedIds.filter(id => visibleIds.has(id));
    const nextIds = applySelectionOperation(current, requested, operation);
    const anchor = nextIds[0] ?? null;
    setAdditionalSelectionIds(nextIds.slice(1));
    if (anchor !== editor.selectedId) {
      // An open part list stays open, also when an area without parts clears the selection.
      selectionMenuAnchorUpdateRef.current = true;
      editor.select(anchor, Boolean(anchor));
    }
  };
  const invertSelection = () => {
    const unselected = invertedSelectionIds(availableRotationTargets
      .filter(target => !hiddenPartIds.has(target.id))
      .map(target => target.id), selectionIdSet);
    applySelectionIds(unselected);
  };
  const selectConnectedAssembly = () => {
    applySelectionIds([...connectedPartComponent(editor.imported, editor.document.bricks, rotationTargetIds)]);
  };
  const selectMatchingParts = (includeColor: boolean) => {
    const selected = availableRotationTargets.find(target => target.id === editor.selectedId);
    const matches = matchingPartIds(availableRotationTargets, selected, includeColor)
      .filter(id => !hiddenPartIds.has(id));
    applySelectionIds(matches);
  };
  const clearSelection = () => applySelectionIds([]);
  const selectSubmodelParts = (partIds: readonly string[], selected: boolean) => {
    if (!submodelAccess) return;
    const requested = new Set(partIds);
    const nextIds = selected
      ? [...new Set([...rotationTargetIds, ...partIds])]
      : rotationTargetIds.filter(id => !requested.has(id));
    // Reveal selected placements (including hidden ancestors) so selection stays visible.
    if (selected) setHiddenSubmodelIds(current => {
      const next = new Set(current);
      submodelGroups.forEach(group => {
        if (group.partIds.some(id => requested.has(id))) next.delete(group.id);
      });
      return next;
    });
    if (selected) setIsolatedHiddenPartIds(current => new Set([...current].filter(id => !requested.has(id))));
    const anchor = nextIds[0] ?? null;
    if (anchor !== editor.selectedId) {
      selectionMenuAnchorUpdateRef.current = Boolean(anchor);
      if (!anchor) setGroupSelectionOpen(false);
      if (anchor) editor.select(anchor);
      else editor.select(null, false);
    }
    setAdditionalSelectionIds(nextIds.slice(1));
  };
  const toggleSelectionTarget = (id: string, checked: boolean) => {
    const nextIds = checked
      ? [...new Set([...rotationTargetIds, id])]
      : rotationTargetIds.filter(selectedId => selectedId !== id);
    if (checked && !editor.selectedId) {
      applySelectionIds(nextIds);
      return;
    }
    if (id === editor.selectedId && !checked) {
      if (!nextIds.length) return;
      selectionMenuAnchorUpdateRef.current = true;
      setAdditionalSelectionIds(nextIds.slice(1));
      editor.select(nextIds[0]);
      return;
    }
    setAdditionalSelectionIds(nextIds.filter(selectedId => selectedId !== editor.selectedId));
  };
  /** A tap in the 3D view. The open part list follows it, and a tap beside the model only closes the list. */
  const selectInView = (id: string | null) => {
    if (!groupSelectionOpen) {
      editor.select(id);
      return;
    }
    if (id === null) {
      setGroupSelectionOpen(false);
      return;
    }
    if (id !== editor.selectedId) selectionMenuAnchorUpdateRef.current = true;
    setAdditionalSelectionIds([]);
    editor.select(id);
  };
  const toggleCanvasSelection = (id: string | null) => {
    if (id === null && groupSelectionOpen) {
      setGroupSelectionOpen(false);
      return;
    }
    if (id === null) {
      setAdditionalSelectionIds([]);
      editor.select(null);
      return;
    }
    if (!selectionIdSet.has(id)) {
      if (!editor.selectedId) {
        selectInView(id);
        return;
      }
      setAdditionalSelectionIds([...rotationTargetIds, id].filter(selectedId => selectedId !== editor.selectedId));
      return;
    }
    const nextIds = rotationTargetIds.filter(selectedId => selectedId !== id);
    if (id === editor.selectedId) {
      if (!nextIds.length) {
        setAdditionalSelectionIds([]);
        editor.select(null);
        return;
      }
      selectionMenuAnchorUpdateRef.current = true;
      setAdditionalSelectionIds(nextIds.slice(1));
      editor.select(nextIds[0]);
      return;
    }
    setAdditionalSelectionIds(nextIds.filter(selectedId => selectedId !== editor.selectedId));
  };
  /** Selects the copies, so that they can be moved right away. */
  const duplicateParts = (ids: readonly string[]) => {
    const copiedIds = editor.duplicateSelected(ids);
    if (!copiedIds.length) return;
    selectionMenuAnchorUpdateRef.current = true;
    setAdditionalSelectionIds(copiedIds.slice(1));
    editor.select(copiedIds[0]);
  };
  const duplicateLongPressedSelection = () => {
    if (!selectionContextMenu) return;
    duplicateParts(selectionContextMenu.ids);
    setSelectionContextMenu(null);
  };
  const changeLongPressedSelection = async (change: PartChange) => {
    if (!selectionContextMenu || changingParts) return;
    const controller = new AbortController();
    partChangeRef.current = controller;
    setChangingParts(true);
    const newIds = await editor.changeSelectedParts(selectionContextMenu.ids, change, controller.signal);
    setChangingParts(false);
    if (controller.signal.aborted) return;
    partChangeRef.current = null;
    setSelectionContextMenu(null);
    if (!newIds.length) return;
    selectionMenuAnchorUpdateRef.current = true;
    setAdditionalSelectionIds(newIds.slice(1));
    editor.select(newIds[0]);
  };
  const inspectPart = (id: string) => {
      setAdditionalSelectionIds([]);
      editor.select(id, true);
  };
  /** Selects several parts at once; returns false without any. */
  const inspectParts = (ids: readonly string[]) => {
      const [first, ...rest] = ids;
      if (!first) return false;
      if (first !== editor.selectedId || editor.toolMode !== "select") {
        selectionMenuAnchorUpdateRef.current = true;
      }
      setGroupSelectionOpen(false);
      setAdditionalSelectionIds(rest);
      editor.select(first, true);
    return true;
  };
  return {
    groupSelectionOpen, setGroupSelectionOpen, selectionContextMenu, setSelectionContextMenu,
    rotationTargetQuery, setRotationTargetQuery, availableRotationTargets, rotationTargetIds, selectionIdSet,
    applySelectionIds, invertSelection, selectConnectedAssembly, selectMatchingParts, clearSelection,
    selectSubmodelParts, toggleSelectionTarget, toggleCanvasSelection, selectInView, duplicateParts, duplicateLongPressedSelection,
    selectionChanges, changingParts, changeLongPressedSelection,
    inspectPart, inspectParts,
  };
}

export type PartSelection = ReturnType<typeof usePartSelection>;
