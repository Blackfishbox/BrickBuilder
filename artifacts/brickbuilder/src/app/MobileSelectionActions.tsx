import type { CSSProperties } from 'react';
import { Box } from 'lucide-react';
import JointMenu from './JointMenu';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { EditorPanels } from './use-editor-panels';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { RotationControls } from './use-rotation-controls';
import type { SelectedPart } from './use-selected-part';
import type { SubmodelVisibility } from './use-submodel-visibility';
import type { ThemePreference } from './use-theme-preference';
import FinePositionControls from '@/features/editor/FinePositionControls';
import TiltControls from '@/features/editor/TiltControls';
import { useCompactLandscape } from '@/features/editor/use-compact-landscape';
import { BRICK_DEFINITIONS } from '@/features/editor/model';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { resolveColor } from '@/features/formats/colors';
import PreparedPartThumbnail from '@/features/parts/PreparedPartThumbnail';
import { useI18n } from '@/i18n/I18nProvider';

interface MobileSelectionActionsProps {
  editor: Editor;
  appearance: ThemePreference;
  drawers: EditorDrawers;
  tour: GettingStartedTourState;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
  selectedPart: SelectedPart;
  rotation: RotationControls;
  colors: ColorTool;
  panels: EditorPanels;
  onNudge: (delta: { x: number; y: number; z: number }, onGrid?: boolean) => void;
}

/** Actions for the selected parts below the 3D view on phones. */
export default function MobileSelectionActions({
  editor, appearance, drawers, tour, premiumAccess, submodels, selection, selectedPart, rotation, colors,
  panels, onNudge,
}: MobileSelectionActionsProps) {
  const { theme } = appearance;
  const { openColorDrawer } = drawers;
  const { mobileTourLayout, tourStep } = tour;
  const { rotationTargetIds } = selection;
  const { selectedLegacy, selectedPartNumber, selectedPartName, selectedPartPreviewModel } = selectedPart;
  const {
    rotationPivot, setRotationPivot, availableRotationAnchors, rotationControlValue, tiltXControlValue,
    tiltZControlValue, beginRotationMenuEdit, finishRotationMenuEdit, applyRotationControl, applyTiltControl,
  } = rotation;
  const { selectedDisplayColorName } = colors;
  const { finePositionOpen, setFinePositionOpen, tiltControlsOpen, setTiltControlsOpen } = panels;
  const { t } = useI18n();
  const deleteSelection = () => editor.deleteSelected(rotationTargetIds);
  const changeSelectionHeight = (delta: number) => editor.changeHeight(delta, rotationTargetIds);
  // The same actions are in the tool rail then. Its panels must not open twice.
  if (useCompactLandscape()) return null;
  return (
    <div className="mobile-selection-actions" data-testid="mobile-selection-actions">
      <button type="button" className="mobile-selection-label" onClick={event => openColorDrawer(event.currentTarget)}
        aria-label={`${t("editor.partColor")}: ${selectedPartName}, ${selectedPartNumber ?? t("editor.stone")} · ${selectedDisplayColorName}`}
        data-testid="mobile-selected-part-color"
        data-tour-target={tourStep === 6 && mobileTourLayout ? "true" : undefined}>
        {selectedPartPreviewModel && editor.selectedInstance
          ? <span className="mobile-selection-thumbnail" data-testid="mobile-selected-part-preview">
              <PreparedPartThumbnail
                model={selectedPartPreviewModel}
                partId={editor.selectedInstance.part.ldrawId}
                color={editor.selectedInstance.color?.hex ?? resolveColor(editor.selectedInstance.colorCode)?.hex ?? "#888888"}
                colorCode={editor.selectedInstance.colorCode}
              />
            </span>
          : selectedLegacy
            ? <span className={`mobile-selected-brick-preview ${selectedLegacy.type}`}
                style={{ "--brick-color": selectedLegacy.color } as CSSProperties} aria-hidden="true">
                {Array.from({ length: BRICK_DEFINITIONS[selectedLegacy.type].studsX * BRICK_DEFINITIONS[selectedLegacy.type].studsZ },
                  (_, index) => <i key={index} />)}
              </span>
            : <Box size={14} aria-hidden="true" />}
        <span className="mobile-selection-text">
          <strong data-testid="mobile-selection-name">{selectedPartName}</strong>
          <small data-testid="mobile-selection-number">{selectedPartNumber ?? t("editor.stone")} · {selectedDisplayColorName}</small>
        </span>
      </button>
      <button type="button" onClick={() => changeSelectionHeight(0.4)} aria-label={t("editor.higherOnePlate")} title={t("editor.placeHigher")}><CONTROL_SYMBOLS.heightUp /><span className="mobile-action-label">{t("editor.higher")}</span></button>
      <button type="button" onClick={() => changeSelectionHeight(-0.4)} aria-label={t("editor.lowerOnePlate")} title={t("editor.placeLower")}><CONTROL_SYMBOLS.heightDown /><span className="mobile-action-label">{t("editor.lower")}</span></button>
      <FinePositionControls key={`fine-${editor.selectedId}-${editor.toolMode}`} onNudge={onNudge}
        onOpenChange={setFinePositionOpen} open={finePositionOpen} portalOnMobile label={t("editor.short.fine")}
        onHoldChange={holding => (holding ? editor.beginSelectedRotationEdit : editor.endSelectedRotationEdit)()} />
      <TiltControls key={`tilt-${editor.selectedId}-${editor.toolMode}`} tiltX={tiltXControlValue}
        tiltZ={tiltZControlValue}
        rotationY={rotationControlValue}
        darkMode={theme === 'dark'}
        onRotate={applyRotationControl} onTilt={applyTiltControl}
        onRotateStart={beginRotationMenuEdit} onRotateEnd={finishRotationMenuEdit}
        open={tiltControlsOpen} onOpenChange={setTiltControlsOpen}
        portalOnMobile label={t("editor.short.rotate")}
        anchors={availableRotationAnchors} rotationPivot={rotationPivot} onPivotChange={setRotationPivot} />
      <JointMenu
        appearance={appearance} premiumAccess={premiumAccess} submodels={submodels} selection={selection}
        panels={panels} portalOnMobile label={t("editor.short.joint")} />
      <button type="button" onClick={() => selection.duplicateParts(rotationTargetIds)}
        aria-label={t("selection.duplicate", { count: rotationTargetIds.length })} data-testid="mobile-button-copy-selected">
        <CONTROL_SYMBOLS.duplicate size={17} /><span className="mobile-action-label">{t("editor.short.copy")}</span></button>
      <button type="button" onClick={deleteSelection} aria-label={t("editor.deleteSelected")} data-testid="mobile-button-delete-selected"><CONTROL_SYMBOLS.removePart size={17} /><span className="mobile-action-label">{t("editor.deleteMode")}</span></button>
    </div>
  );
}
