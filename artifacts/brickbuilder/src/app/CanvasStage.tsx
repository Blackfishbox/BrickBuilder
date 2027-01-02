import { errorText } from "@/i18n/error-text";
import { type MutableRefObject, Suspense, lazy, useRef, useState } from 'react';
import CanvasNotice from './CanvasNotice';
import UnknownColorNotice from './UnknownColorNotice';
import ColorToolStatus from './ColorToolStatus';
import FlexToggle from './FlexToggle';
import MobileSelectionActions from './MobileSelectionActions';
import SelectionListPanel from './SelectionListPanel';
import SubmodelMenu from './SubmodelMenu';
import type { Editor } from './editor-types';
import type { ColorTool } from './use-color-tool';
import type { EditorDrawers } from './use-editor-drawers';
import type { EditorPanels } from './use-editor-panels';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { ModelImport } from './use-model-import';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { ProjectActions } from './use-project-actions';
import type { RotationControls } from './use-rotation-controls';
import type { SelectedPart } from './use-selected-part';
import type { SubmodelVisibility } from './use-submodel-visibility';
import type { ThemePreference } from './use-theme-preference';
import { ensureCatalog, useCatalog } from '@/features/catalog/client';
import type { CameraGroundBasis } from '@/features/engine/camera-views';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { type EdgeMode, readEdgeModePreference } from '@/features/engine/edge-mode';
import type { ModelPreviewer } from '@/features/engine/model-preview';
import type { ViewExporter } from '@/features/engine/view-export';
import { moveFlexAnchor } from '@/features/flex/operations';
import ImportPartNotification from '@/features/formats/ImportPartNotification';
import { isImportedFromFile } from '@/features/formats/import-diagnostics';
import { useI18n } from '@/i18n/I18nProvider';

const BuilderCanvas = lazy(() => import('@/features/engine/BuilderCanvas'));
const THICK_EDGES_STORAGE_KEY = "brickbuilder-thick-edges";
const ROTATION_HANDLES_STORAGE_KEY = "brickbuilder-rotation-handles";

function readEdgesPreference(): EdgeMode {
  try { return readEdgeModePreference(window.localStorage.getItem(THICK_EDGES_STORAGE_KEY)); }
  catch { return "off"; }
}

function readRotationHandlesPreference(): boolean {
  try { return window.localStorage.getItem(ROTATION_HANDLES_STORAGE_KEY) === "on"; }
  catch { return false; }
}

interface CanvasStageProps {
  editor: Editor;
  appearance: ThemePreference;
  drawers: EditorDrawers;
  projects: ProjectActions;
  formats: ModelImport;
  tour: GettingStartedTourState;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
  selectedPart: SelectedPart;
  rotation: RotationControls;
  colors: ColorTool;
  panels: EditorPanels;
  instructionsOpen: boolean;
  overlayOpen: boolean;
  viewExporterRef: MutableRefObject<ViewExporter | null>;
  modelPreviewerRef: MutableRefObject<ModelPreviewer | null>;
  finePositionBasisRef: MutableRefObject<CameraGroundBasis>;
  onNudge: (delta: { x: number; y: number; z: number }, onGrid?: boolean) => void;
  onOpenProjectInfo: () => void;
}

/** The 3D view with its top line, notices and the selection actions on phones. */
export default function CanvasStage({
  editor, appearance, drawers, projects, formats, tour, premiumAccess, submodels, selection, selectedPart,
  rotation, colors, panels, instructionsOpen, overlayOpen, viewExporterRef, modelPreviewerRef, finePositionBasisRef, onNudge,
  onOpenProjectInfo,
}: CanvasStageProps) {
  const { theme } = appearance;
  const { partsOpen, setPartsTab, openPartsDrawer, openColorDrawer } = drawers;
  const { warningRefreshRevision } = projects;
  const { canvasSuspendedForImport, formatsOpen } = formats;
  const { tourStep, tourSelectionModeChosen, advanceTour, noteSelection } = tour;
  const { flexAccess } = premiumAccess;
  const { submodelsOpen, submodelsAvailable, hiddenPartIds } = submodels;
  const {
    groupSelectionOpen, setGroupSelectionOpen, setSelectionContextMenu, rotationTargetIds, applySelectionIds,
    toggleCanvasSelection, selectInView, inspectPart, inspectParts,
  } = selection;
  const {
    rotationPivot, rotationPreviewControllerRef, startCanvasRotation, changeCanvasRotation, endCanvasRotation,
    setCanvasRotation,
  } = rotation;
  const { colorToolMode, handleColorToolTap } = colors;
  const {
    jointOpen, joints, flexOpen, selectedFlexAnchorIndex, setSelectedFlexAnchorIndex, selectedFlexInstance,
    finePositionOpen, tiltControlsOpen, setTiltControlsOpen, openRotationForRef,
  } = panels;
  const { locale, t } = useI18n();
  const panelsClosed = !finePositionOpen && !groupSelectionOpen && !tiltControlsOpen && !submodelsOpen && !flexOpen && !jointOpen;
  const catalog = useCatalog();
  const [edgeMode, setEdgeMode] = useState(readEdgesPreference);
  const [showCollisionWarnings, setShowCollisionWarnings] = useState(false);
  const [showFloatingWarnings, setShowFloatingWarnings] = useState(false);
  const [showRotationHandles, setShowRotationHandles] = useState(readRotationHandlesPreference);
  const activeInventoryRow = editor.selectedInventory && editor.document.inventory?.id === editor.selectedInventory.listId
    ? editor.document.inventory.rows.find(row => row.id === editor.selectedInventory!.rowId) : undefined;
  const [viewNotices, setViewNotices] = useState<HTMLDivElement | null>(null);
  const showPartRef = useRef<((id: string) => void) | null>(null);
  const partCount = t(editor.brickCount === 1 ? "canvas.partCount.one" : "canvas.partCount", { count: editor.brickCount });
  return (
    <div className={`canvas-stage${editor.selectedId && editor.toolMode !== 'view' ? ' has-selection' : ''}`}
      aria-label={t("canvas.workspace")} data-tour-target={
        tourStep === 1 || tourStep === 2 || tourStep === 4 && tourSelectionModeChosen ||
          tourStep === 5 ? "true" : undefined
      }>
      <div className="canvas-topline">
        <div className="canvas-context">
          <span className="context-label">{editor.toolMode === 'view' ? t("canvas.view") : t("canvas.buildArea")}</span>
          <span className="context-divider" />
          {isImportedFromFile(editor.imported)
            ? <button type="button" className="brick-count" data-testid="button-project-info"
              title={t("projectInfo.open")} aria-label={`${partCount}, ${t("projectInfo.open")}`} onClick={onOpenProjectInfo}>
              {partCount} <CONTROL_SYMBOLS.projectInfo size={14} aria-hidden="true" />
            </button>
            : <span className="brick-count" data-testid="text-brick-count">{partCount}</span>}
        </div>
        <div className="canvas-topline-actions">
          <FlexToggle premiumAccess={premiumAccess} panels={panels} />
        </div>
        <div className="history-controls">
          <button type="button" className="icon-button compact" onClick={editor.undo} disabled={!editor.canUndo} aria-label={t("history.undo")} data-testid="button-undo">
            <CONTROL_SYMBOLS.undo size={17} />
          </button>
          <button type="button" className="icon-button compact" onClick={editor.redo} disabled={!editor.canRedo} aria-label={t("history.redo")} data-testid="button-redo">
            <CONTROL_SYMBOLS.redo size={17} />
          </button>
        </div>
      </div>
      <div className="canvas-host">
          <Suspense fallback={<div className="canvas-loading">{t("canvas.loading")}</div>}>
          {!instructionsOpen && !canvasSuspendedForImport && <BuilderCanvas
            viewExporterRef={viewExporterRef}
            modelPreviewerRef={modelPreviewerRef}
            panelOpen={!panelsClosed}
            showCollisionWarnings={showCollisionWarnings}
            onShowCollisionWarningsChange={setShowCollisionWarnings}
            showFloatingWarnings={showFloatingWarnings}
            onShowFloatingWarningsChange={setShowFloatingWarnings}
            showRotationHandles={showRotationHandles}
            onShowRotationHandlesChange={visible => {
              setShowRotationHandles(visible);
              try { window.localStorage.setItem(ROTATION_HANDLES_STORAGE_KEY, visible ? "on" : "off"); } catch { /* Keep the session preference if storage is unavailable. */ }
            }}
            warningRefreshRevision={warningRefreshRevision}
            submodelActions={submodelsAvailable && <SubmodelMenu
              editor={editor} premiumAccess={premiumAccess} submodels={submodels} selection={selection} />}
            rememberView
            noticeHost={viewNotices}
            showPartRef={showPartRef}
            emptyDoubleTapZoomEnabled={!overlayOpen && panelsClosed}
            projectId={editor.document.id}
            finePositionBasisRef={finePositionBasisRef}
            hiddenIds={hiddenPartIds}
            darkMode={theme === 'dark'}
            edgeMode={edgeMode}
            onEdgeModeChange={mode => {
              setEdgeMode(mode);
              try { window.localStorage.setItem(THICK_EDGES_STORAGE_KEY, mode); } catch { /* Keep the session preference if storage is unavailable. */ }
            }}
            bricks={editor.bricks}
            imported={editor.imported}
            selectedId={editor.selectedId}
            selectedIds={rotationTargetIds}
            groupSelectionOpen={groupSelectionOpen}
            onToggleGroupSelection={() => setGroupSelectionOpen(value => !value)}
            selectedRotationAnchor={rotationPivot}
            jointAxis={joints.marker}
            rotationPreviewControllerRef={rotationPreviewControllerRef}
            onStartSelectionRotation={startCanvasRotation}
            onChangeSelectionRotation={changeCanvasRotation}
            onEndSelectionRotation={endCanvasRotation}
            onSetSelectionRotation={setCanvasRotation}
            selectedType={editor.selectedType}
            selectedColor={editor.selectedColor}
             selectedColorCode={editor.selectedColorCode}
            colorToolMode={colorToolMode}
            colorToolControls={colorToolMode && <ColorToolStatus colors={colors} />}
            onColorToolTap={handleColorToolTap}
            placementPreview={editor.placementPreview}
            onTurnPlacement={editor.turnPlacement}
            toolMode={editor.toolMode}
            onPlace={editor.place}
            onSelect={id => {
              selectInView(id);
              if (id) noteSelection();
            }}
            onInspectPart={id => {
              inspectPart(id);
              noteSelection();
            }}
            onInspectParts={ids => { if (inspectParts(ids)) noteSelection(); }}
            onToggleSelection={toggleCanvasSelection}
            onSelectParts={applySelectionIds}
            onLongPressSelected={(ids, point) => setSelectionContextMenu({
              ids: [...ids], x: point.x, y: point.y,
            })}
            onViewPartTap={(id) => {
              editor.setToolMode('select');
              editor.select(id);
            }}
            onOpenRotationControls={(id) => {
              openRotationForRef.current = id;
              setGroupSelectionOpen(false);
              editor.setToolMode('select');
              editor.select(id);
              setTiltControlsOpen(true);
            }}
            onMove={(...args) => {
              editor.move(...args);
              if (tourStep === 5) advanceTour();
            }}
            onMoveGroup={editor.moveGroup}
            flexEditingActive={flexAccess && Boolean(selectedFlexInstance) && (
              flexOpen || editor.toolMode === 'select'
            )}
            selectedFlexAnchorIndex={selectedFlexAnchorIndex}
            onSelectFlexAnchor={setSelectedFlexAnchorIndex}
            onMoveFlexAnchor={(id, index, position, endpointTangent) => {
              editor.updateFlex(id, spec => moveFlexAnchor(spec, index, position, endpointTangent));
            }}
            onFlexEditStart={editor.beginFlexEdit}
            onFlexEditEnd={editor.endFlexEdit}
          />}
          {!instructionsOpen && canvasSuspendedForImport && <div
            className="canvas-loading"
            data-testid="canvas-suspended-for-import"
            aria-hidden="true"
          />}
        </Suspense>
        {/* One below the other, so that none covers another. */}
        <div className="canvas-notices" data-testid="canvas-notices">
        <CanvasNotice editor={editor} projects={projects} />
        <div className="canvas-notices-view" ref={setViewNotices} />
        {!formatsOpen && <ImportPartNotification key={editor.document.id} model={editor.imported} floating
          selectedId={editor.selectedId} onShowPart={id => showPartRef.current?.(id)} />}
        {!formatsOpen && <UnknownColorNotice key={`color-${editor.document.id}`} model={editor.imported}
          selectedId={editor.selectedId} onShowPart={id => showPartRef.current?.(id)}
          onReplace={(ids, opener) => { inspectParts(ids); openColorDrawer(opener); }} />}
        {catalog.status === "error" && <div role="alert" className="catalog-warning-banner" data-testid="catalog-warning-banner">
          <p>{t("catalog.error")}</p>
          <button type="button" className="catalog-retry-button" data-testid="button-retry-mapping-catalog"
            onClick={() => void ensureCatalog().catch(() => undefined)}>{t("catalog.retry")}</button>
        </div>}
        {joints.corrected && <p role="status" className="canvas-joint-notice" data-testid="status-joint-corrected">
          {t("joint.corrected", { from: Math.round(joints.corrected.from), to: Math.round(joints.corrected.to) })}</p>}
        {editor.partError && !partsOpen && <p role="alert" className="canvas-part-error" data-testid="status-part-error">{errorText(editor.partError, locale)}</p>}
        </div>
        {activeInventoryRow && (
          <div className="inventory-mode-banner" role="status" data-testid="status-inventory-mode">
            <span>{t("inventory.banner", { partId: activeInventoryRow.partId, colorId: activeInventoryRow.colorId, ldrawId: editor.selectedInventory!.ldrawId })}</span>
            <button type="button" onClick={(event) => { setPartsTab('inventory'); openPartsDrawer(event.currentTarget); }} data-testid="button-inventory-mode-open">{t("inventory.open")}</button>
          </div>
        )}
        {editor.brickCount === 0 && (
          <div className="canvas-hint" aria-hidden="true">
            <span className="hint-cross">+</span>
            <span>{editor.toolMode === 'view' ? t("editor.viewHint") : t("editor.tapGrid")}</span>
          </div>
        )}
      </div>
      {editor.selectedId && editor.toolMode !== 'view' && <MobileSelectionActions
        editor={editor} appearance={appearance} drawers={drawers} tour={tour} premiumAccess={premiumAccess}
        submodels={submodels} selection={selection} selectedPart={selectedPart} rotation={rotation}
        colors={colors} panels={panels} onNudge={onNudge} />}
      {!instructionsOpen && <SelectionListPanel
        key={`rotation-selection-${editor.toolMode}`} editor={editor}
        submodels={submodels} selection={selection} />}
    </div>
  );
}
