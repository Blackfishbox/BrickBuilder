import { useMemo } from 'react';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { PartSelection } from './use-part-selection';
import EvidencedColorPicker from '@/features/catalog/EvidencedColorPicker';

interface ColorPickerProps {
  editor: Editor;
  drawers: EditorDrawers;
  tour: GettingStartedTourState;
  selection: PartSelection;
  colors: ColorTool;
  mobile?: boolean;
}

/** Color picker for the selection or the next part. */
export default function ColorPicker({ editor, drawers, tour, selection, colors, mobile = false }: ColorPickerProps) {
  const { closeColorDrawer } = drawers;
  const { mobileTourLayout, tourStep, advanceTour } = tour;
  const { rotationTargetIds } = selection;
  const {
    COLORS, colorToolMode, setColorToolMode, setSampledColor, colorReferences, currentColors,
    pickerCurrentColors,
  } = colors;
  // Trying out colors on the same selection must not move them around in the list.
  const modelCodes = useMemo(() => {
    const codes = new Set(editor.imported?.instances.map(instance => instance.colorCode));
    for (const brick of editor.document.bricks) {
      const color = COLORS.find(entry => entry.value.toLowerCase() === brick.color.toLowerCase());
      if (color) codes.add(color.ldrawCode);
    }
    return [...codes];
  }, [editor.document.id, editor.selectedId]);
  return <EvidencedColorPicker palette={COLORS} current={pickerCurrentColors} modelCodes={modelCodes}
    references={colorReferences} locked={false} mobile={mobile}
    colorToolMode={colorToolMode}
    onStartColorSampling={() => {
      setSampledColor(null);
      setColorToolMode("sample");
      if (mobile) closeColorDrawer();
    }}
    highlightFirstColor={tourStep === 6 && mobile === mobileTourLayout}
    onChange={(color, bypassEvidence) => {
      if (tourStep === 6 && currentColors.every(current => current.ldrawCode === color.ldrawCode)) return;
      setColorToolMode(null);
      setSampledColor(null);
      if (bypassEvidence) editor.setSelectedColor(color.value, color.ldrawCode, rotationTargetIds, true);
      else editor.setSelectedColor(color.value, color.ldrawCode, rotationTargetIds);
      if (tourStep === 6) advanceTour();
      if (mobile) closeColorDrawer();
    }} />;
}
