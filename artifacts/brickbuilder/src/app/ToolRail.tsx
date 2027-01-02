import { useEffect, useRef } from 'react';
import { errorText } from "@/i18n/error-text";
import { Box, ChevronDown, Command, Download, Settings2 } from 'lucide-react';
import { isFullStorage } from './CanvasNotice';
import ColorPicker from './ColorPicker';
import JointMenu from './JointMenu';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { EditorPanels } from './use-editor-panels';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { ProjectActions } from './use-project-actions';
import type { RotationControls } from './use-rotation-controls';
import type { SelectedPart } from './use-selected-part';
import type { SubmodelVisibility } from './use-submodel-visibility';
import type { ThemePreference } from './use-theme-preference';
import { displayColorName } from '@/features/catalog/color-evidence';
import FinePositionControls from '@/features/editor/FinePositionControls';
import TiltControls from '@/features/editor/TiltControls';
import { type ToolMode } from '@/features/editor/model';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { resolveColor } from '@/features/formats/colors';
import PreparedPartThumbnail from '@/features/parts/PreparedPartThumbnail';
import { useI18n } from '@/i18n/I18nProvider';

interface ToolRailProps {
  editor: Editor;
  appearance: ThemePreference;
  drawers: EditorDrawers;
  projects: ProjectActions;
  tour: GettingStartedTourState;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
  selectedPart: SelectedPart;
  rotation: RotationControls;
  colors: ColorTool;
  panels: EditorPanels;
  onNudge: (delta: { x: number; y: number; z: number }, onGrid?: boolean) => void;
  onSetMode: (mode: ToolMode) => void;
}

/** Side column: tool mode, part and color, selected parts, save status. */
export default function ToolRail({
  editor, appearance, drawers, projects, tour, premiumAccess, submodels, selection, selectedPart, rotation,
  colors, panels, onNudge, onSetMode,
}: ToolRailProps) {
  const { theme } = appearance;
  const { partsOpen, openPartsDrawer, openColorDrawer } = drawers;
  const {
    projectMenu, setProjectMenu, projectMenuOpenerRef, restoreMessage, backupExporting, backupExportMessage,
    backupExportFailed, exportStorageFailureBackup,
  } = projects;
  const { mobileTourLayout, tourStep, tourSelectionModeChosen } = tour;
  const { rotationTargetIds } = selection;
  const { selectedPartNumber, selectedPartName, selectedPartPreviewModel } = selectedPart;
  const {
    rotationPivot, setRotationPivot, availableRotationAnchors, rotationControlValue, tiltXControlValue,
    tiltZControlValue, beginRotationMenuEdit, finishRotationMenuEdit, applyRotationControl, applyTiltControl,
  } = rotation;
  const { selectedColor, selectedDisplayColorName } = colors;
  const { finePositionOpen, setFinePositionOpen, tiltControlsOpen, setTiltControlsOpen } = panels;
  const { locale, t } = useI18n();
  const deleteSelection = () => editor.deleteSelected(rotationTargetIds);
  const changeSelectionHeight = (delta: number) => editor.changeHeight(delta, rotationTargetIds);
  const rail = useRef<HTMLElement>(null);
  // The colors follow the actions for the selected part, so on low screens the tour has to scroll to its target.
  useEffect(() => {
    if (tourStep !== null && !mobileTourLayout) {
      rail.current?.querySelector('[data-tour-target="true"]')?.scrollIntoView?.({ block: "nearest" });
    }
  }, [tourStep, mobileTourLayout]);
  const hasSelection = !!editor.selectedId && editor.toolMode !== 'view';
  const selectionSection = (
    <div className="rail-section selection-section">
      <div className="section-heading"><span>{hasSelection ? "02" : "03"}</span><h2>{t("editor.selected")}</h2></div>
      {hasSelection ? (
        <>
          <div className="selection-detail" role="status" data-testid="status-selected-brick">
            {selectedPartPreviewModel && editor.selectedInstance
              ? <span className="selection-thumbnail" data-testid="selected-part-preview">
                  <PreparedPartThumbnail
                    model={selectedPartPreviewModel}
                    partId={editor.selectedInstance.part.ldrawId}
                    color={editor.selectedInstance.color?.hex ?? resolveColor(editor.selectedInstance.colorCode)?.hex ?? "#888888"}
                    colorCode={editor.selectedInstance.colorCode}
                  />
                </span>
              : <span className="selection-mark selection-part-placeholder" aria-hidden="true">
                  <i /><i /><i /><i />
                </span>}
            <span><strong title={selectedPartName} data-testid="selected-part-name">{selectedPartName}</strong>
              <small data-testid="selected-part-number">{selectedPartNumber} · {selectedDisplayColorName}</small></span>
          </div>
          <div className="selection-control-row">
            <div className="selection-actions">
              <button type="button" className="selection-action" onClick={() => changeSelectionHeight(0.4)} aria-label={t("editor.higherOnePlate")}><CONTROL_SYMBOLS.heightUp /> {t("editor.higher")}</button>
              <button type="button" className="selection-action" onClick={() => changeSelectionHeight(-0.4)} aria-label={t("editor.lowerOnePlate")}><CONTROL_SYMBOLS.heightDown /> {t("editor.lower")}</button>
              <button type="button" className="selection-action" onClick={() => selection.duplicateParts(rotationTargetIds)}
                aria-label={t("selection.duplicate", { count: rotationTargetIds.length })} data-testid="button-copy-selected">
                <CONTROL_SYMBOLS.duplicate size={16} /> {t("editor.short.copy")}</button>
              <button type="button" className="selection-action danger-action" onClick={deleteSelection} data-testid="button-delete-selected">
                <CONTROL_SYMBOLS.removePart size={16} /><span>{t("editor.remove")}</span>
              </button>
            </div>
            <TiltControls key={`desktop-tilt-${editor.selectedId}-${editor.toolMode}`} label={t("editor.short.rotate")} tiltX={tiltXControlValue}
              tiltZ={tiltZControlValue}
              rotationY={rotationControlValue}
              darkMode={theme === 'dark'}
              onRotate={applyRotationControl} onTilt={applyTiltControl}
              onRotateStart={beginRotationMenuEdit} onRotateEnd={finishRotationMenuEdit}
              open={tiltControlsOpen} onOpenChange={setTiltControlsOpen}
              anchors={availableRotationAnchors} rotationPivot={rotationPivot} onPivotChange={setRotationPivot} />
            <JointMenu
              appearance={appearance} premiumAccess={premiumAccess} submodels={submodels}
              selection={selection} panels={panels} portalOnMobile={false} label={t("editor.short.joint")} />
            <FinePositionControls key={`desktop-fine-${editor.selectedId}-${editor.toolMode}`} onNudge={onNudge}
              onOpenChange={setFinePositionOpen} open={finePositionOpen} label={t("editor.short.fine")}
              onHoldChange={holding => (holding ? editor.beginSelectedRotationEdit : editor.endSelectedRotationEdit)()} />
          </div>
        </>
      ) : (
        <div className="selection-empty" data-testid="status-no-selection">
          <span className="empty-symbol"><Command size={16} /></span>
          <span>{t("editor.emptySelection")}</span>
        </div>
      )}
    </div>
  );
  return (
    <aside ref={rail} className="tool-rail" aria-label={t("editor.workspace")}>
      <div className="rail-section">
        <div className="section-heading"><span>01</span><h2>
          <span className="section-heading-portrait">{t("editor.tool")}</span>
          <span className="section-heading-landscape">{t("editor.mode")}</span>
        </h2></div>
        <div className="tool-segment">
          {([
            { mode: 'view' as const, icon: CONTROL_SYMBOLS.viewMode, label: t("editor.viewMode") },
            { mode: 'build' as const, icon: CONTROL_SYMBOLS.buildMode, label: t("editor.buildMode") },
            { mode: 'select' as const, icon: CONTROL_SYMBOLS.selectMode, label: t("editor.selectMode") },
            { mode: 'delete' as const, icon: CONTROL_SYMBOLS.deleteMode, label: t("editor.deleteMode") },
          ]).map(({ mode, icon: Icon, label }) => (
            <button
              key={mode}
              type="button"
              className={`tool-option ${editor.toolMode === mode ? 'active' : ''}`}
              onClick={() => onSetMode(mode)}
              aria-pressed={editor.toolMode === mode}
              data-testid={`button-tool-${mode}`}
              data-tour-target={
                tourStep === 3 && mode === "select" && !tourSelectionModeChosen && !mobileTourLayout
                  ? "true" : undefined
              }
            >
              <Icon size={18} /><span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Without a selection the hint comes last; with one, its actions are in reach without scrolling. */}
      {hasSelection && selectionSection}
      <div className="rail-section parts-section">
        <div className="section-heading"><span>{hasSelection ? "03" : "02"}</span><h2>{t("editor.part")}</h2></div>
        <button type="button" className="active-piece" onClick={(event) => openPartsDrawer(event.currentTarget)}
          data-testid="button-selected-piece"
          data-tour-target={tourStep === 0 && !partsOpen && !mobileTourLayout ? "true" : undefined}>
          {editor.selectedPart && editor.placementPreview?.model
            ? <PreparedPartThumbnail model={editor.placementPreview.model} partId={editor.selectedPart.ldrawId}
                color={editor.selectedColor} colorCode={editor.selectedColorCode} />
            : !editor.selectedPart && <span className="active-piece-visual" aria-hidden="true"><Box size={28} /></span>}
          <span className="piece-copy">
            {editor.selectedPart ? <>
              <strong className="piece-name">{editor.selectedPart.name}</strong>
              <small>
                <span className="piece-number-default">LDraw {editor.selectedPart.ldrawId}</span>
                <span className="piece-number-landscape">{editor.selectedPart.ldrawId}</span>
              </small>
            </> : <>
              <strong className="piece-empty-default">{t("editor.choosePart")}</strong>
              <strong className="piece-empty-landscape">{t("editor.chooseBrick")}</strong>
              <small>{t("editor.openOfflineLibrary")}</small>
            </>}
          </span>
          <ChevronDown size={16} className="piece-chevron" />
        </button>
        <div className="color-heading"><span>{t("editor.color")}</span><span className="color-name">{displayColorName(selectedColor.name)}</span></div>
        <ColorPicker editor={editor} drawers={drawers} tour={tour} selection={selection} colors={colors} />
        {rotationTargetIds.length > 1 && editor.toolMode !== "view" && <button type="button" className="selection-action"
          onClick={event => openColorDrawer(event.currentTarget)}>{t("editor.moreColors")}</button>}
      </div>

      {!hasSelection && selectionSection}

      <div className="rail-bottom">
        <div className="save-status" role="status" data-testid="status-save">
          <span className={`save-dot ${editor.isSaving ? 'busy' : ''}`} />
          <span>{(!editor.newProjectError && isFullStorage(editor.saveError ?? "") ? t("save.storageFull") : errorText(editor.newProjectError || editor.saveError || "", locale)) || (editor.isSaving ? t("save.inProgress") : editor.savedAt
            ? t("save.savedAt", { time: new Date(editor.savedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })
            : t("save.localNotice"))}</span>
          {editor.saveRetryAvailable && !editor.newProjectError && (
            <button type="button" className="save-retry-button" onClick={() => void editor.save().catch(() => undefined)}
              disabled={editor.isSaving} data-testid="button-retry-save">
              {t(editor.isSaving ? "save.retrying" : "save.retry")}
            </button>
          )}
          {(editor.saveRetryAvailable || editor.newProjectError) && (
            <button type="button" className="save-retry-button" onClick={() => void exportStorageFailureBackup()}
              disabled={backupExporting} data-testid="button-export-storage-backup">
              <Download size={13} aria-hidden="true" />
              {t(backupExporting ? "storage.running" : "storage.backupJson")}
            </button>
          )}
        </div>
        {backupExportMessage && <p className="toast-note" role={backupExportFailed ? "alert" : "status"}
          data-testid="status-storage-backup">{backupExportMessage}</p>}
        {restoreMessage && <div className="toast-note" role="status" data-testid="status-restore">{restoreMessage}</div>}
        <button
          type="button"
          className="more-controls"
          onClick={(event) => {
            projectMenuOpenerRef.current = event.currentTarget;
            setProjectMenu(true);
          }}
          aria-expanded={projectMenu}
          aria-controls="project-menu"
          data-testid="button-workshop-menu"
        >
          <Settings2 size={16} /><span>{t("editor.workshop")}</span><CONTROL_SYMBOLS.projectMenu size={15} />
        </button>
      </div>
    </aside>
  );
}
