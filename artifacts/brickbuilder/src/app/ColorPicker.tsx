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
  return <EvidencedColorPicker palette={COLORS} current={pickerCurrentColors}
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
