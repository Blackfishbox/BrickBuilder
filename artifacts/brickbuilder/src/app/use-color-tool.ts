import { useEffect, useState } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { SelectedPart } from './use-selected-part';
import { displayColorName } from '@/features/catalog/color-evidence';
import { appearanceCode } from '@/features/editor/ldraw-editing';
import { BRICK_DEFINITIONS } from '@/features/editor/model';
import { catalogPalette, resolveColor } from '@/features/formats/colors';
import { useI18n } from '@/i18n/I18nProvider';

interface UseColorToolOptions {
  editor: Editor;
  selection: PartSelection;
  selectedPart: SelectedPart;
}

/** Colors of the selection and the tool that samples and paints colors in the 3D view. */
export function useColorTool({ editor, selection, selectedPart }: UseColorToolOptions) {
  const { selectionIdSet } = selection;
  const { selectedLegacy } = selectedPart;
  const { t } = useI18n();
  const COLORS = catalogPalette().map(color => ({ name: color.name, value: color.hex, ldrawCode: color.ldrawCode }));
  const [colorToolMode, setColorToolMode] = useState<"sample" | "paint" | null>(null);
  const [sampledColor, setSampledColor] = useState<{ name: string; value: string; ldrawCode: string } | null>(null);
  const colorInstances = editor.imported?.instances.filter(instance => selectionIdSet.has(instance.id)) ?? [];
  const colorBricks = editor.document.bricks.filter(brick => selectionIdSet.has(brick.id));
  useEffect(() => {
    setColorToolMode(null);
    setSampledColor(null);
  }, [editor.document.id]);
  const colorReferences = [
    ...colorInstances.map(instance => instance.part.ldrawId),
    ...colorBricks.map(brick => BRICK_DEFINITIONS[brick.type].ldrawId),
  ];
  if (!colorReferences.length && editor.selectedPart?.ldrawId) colorReferences.push(editor.selectedPart.ldrawId);
  const currentColors = colorInstances.length || colorBricks.length ? [
    ...colorInstances.map(instance => ({
    ldrawCode: instance.colorCode, name: instance.color?.name ?? resolveColor(instance.colorCode)?.name ?? `LDraw ${instance.colorCode}`,
    value: instance.color?.hex ?? resolveColor(instance.colorCode)?.hex ?? "#ff00ff",
    })),
    ...colorBricks.map(brick => ({
      ldrawCode: `0x2${brick.color.replace("#", "").toUpperCase()}`,
      name: displayColorName(COLORS.find(color => color.value.toLowerCase() === brick.color.toLowerCase())?.name ?? t("color.custom")),
      value: brick.color,
    })),
  ] : [{ name: resolveColor(editor.selectedColorCode ?? "")?.name ?? t("color.custom"),
    value: editor.selectedColor, ldrawCode: editor.selectedColorCode ?? "" }];
  const pickerCurrentColors = colorToolMode && sampledColor ? [sampledColor] : currentColors;
  const handleColorToolTap = (id: string) => {
    if (colorToolMode === "sample") {
      const instance = editor.document.imported?.instances.find(item => item.id === id);
      const brick = editor.document.bricks.find(item => item.id === id);
      const value = instance
        ? instance.color?.hex ?? resolveColor(instance.colorCode)?.hex
        : brick?.color;
      if (!value) return;
      const code = instance
        ? instance.colorCode
        : appearanceCode(value, COLORS.find(color => color.value.toLowerCase() === value.toLowerCase())?.ldrawCode);
      const name = instance
        ? instance.color?.name ?? resolveColor(code)?.name ?? `LDraw ${code}`
        : displayColorName(COLORS.find(color => color.value.toLowerCase() === value.toLowerCase())?.name ?? t("color.custom"));
      const nextColor = { name, value, ldrawCode: code };
      editor.setColorDraft(value, code);
      setSampledColor(nextColor);
      setColorToolMode("paint");
      return;
    }
    if (colorToolMode === "paint" && sampledColor) {
      editor.setSelectedColor(sampledColor.value, sampledColor.ldrawCode, [id], true);
    }
  };
  const selectedColor = COLORS.find(color => color.ldrawCode === editor.selectedColorCode) ??
    COLORS.find((color) => color.value.toLowerCase() === editor.selectedColor.toLowerCase()) ?? { name: t("color.custom"), value: editor.selectedColor, ldrawCode: "" };
  const selectedDisplayColorName = displayColorName(editor.selectedInstance
    ? editor.selectedInstance.color?.name ?? resolveColor(editor.selectedInstance.colorCode)?.name ?? `LDraw ${editor.selectedInstance.colorCode}`
    : selectedLegacy
      ? COLORS.find(color => color.value.toLowerCase() === selectedLegacy.color.toLowerCase())?.name ?? selectedColor.name
      : selectedColor.name);
  return {
    COLORS, colorToolMode, setColorToolMode, sampledColor, setSampledColor, colorReferences, currentColors,
    pickerCurrentColors, handleColorToolTap, selectedColor, selectedDisplayColorName,
  };
}

export type ColorTool = ReturnType<typeof useColorTool>;
