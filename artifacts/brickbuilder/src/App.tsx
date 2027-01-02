import '@/app/editor-styles';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import CanvasStage from '@/app/CanvasStage';
import ColorDrawer from '@/app/ColorDrawer';
import DeleteProjectDialog from '@/app/DeleteProjectDialog';
import InstructionsView from '@/app/InstructionsView';
import MobileDock from '@/app/MobileDock';
import NewProjectDialog from '@/app/NewProjectDialog';
import PartsDrawer from '@/app/PartsDrawer';
import ProjectMenu from '@/app/ProjectMenu';
import ToolRail from '@/app/ToolRail';
import TopbarActions from '@/app/TopbarActions';
import { useColorTool } from '@/app/use-color-tool';
import { useConnectionWarmUp } from '@/app/use-connection-warm-up';
import { useEditorDrawers } from '@/app/use-editor-drawers';
import { useEditorPanels } from '@/app/use-editor-panels';
import { useGettingStartedTour } from '@/app/use-getting-started-tour';
import { useKeyboardShortcuts } from '@/app/use-keyboard-shortcuts';
import { useLanguageMenu } from '@/app/use-language-menu';
import { useModelImport } from '@/app/use-model-import';
import { usePartSelection } from '@/app/use-part-selection';
import { usePremiumAccess } from '@/app/use-premium-access';
import { useProjectActions } from '@/app/use-project-actions';
import { useProjectPreviews } from '@/app/use-project-previews';
import { useRotationControls } from '@/app/use-rotation-controls';
import { useSelectedPart } from '@/app/use-selected-part';
import { useSubmodelVisibility } from '@/app/use-submodel-visibility';
import { useThemePreference } from '@/app/use-theme-preference';
import SelectionContextMenu from '@/features/editor/SelectionContextMenu';
import type { ToolMode } from '@/features/editor/model';
import { useBuilder } from '@/features/editor/useBuilder';
import GestureHelpDialog from '@/features/engine/GestureHelpDialog';
import GettingStartedTour from '@/features/engine/GettingStartedTour';
import {
  type CameraGroundBasis, EDITOR_DEFAULT_THETA, cameraAlignedNudge, cameraGroundBasis,
  gridAlignedNudge,
} from '@/features/engine/camera-views';
import { DEFAULT_INSTRUCTION_PHI } from '@/features/engine/instruction-camera';
import type { ModelPreviewer } from '@/features/engine/model-preview';
import type { ViewExporter } from '@/features/engine/view-export';
import FlexControls from '@/features/flex/FlexControls';
import FormatDialog from '@/features/formats/FormatDialog';
import ImportPartNotification from '@/features/formats/ImportPartNotification';
import ProjectInfoDialog from '@/features/formats/ProjectInfoDialog';
import { isImportedFromFile } from '@/features/formats/import-diagnostics';
import PremiumDialog from '@/features/premium/PremiumDialog';
import PrivacyDialog from '@/features/privacy/PrivacyDialog';
import { isAndroidBuild } from '@/features/privacy/geometry-consent';
import StorageManager from '@/features/storage/StorageManager';
import { useI18n } from '@/i18n/I18nProvider';
import { useAndroidBackLayer } from '@/platform/android-back';
import { installAndroidExitSave } from '@/platform/android-exit-save';
import { importFileAccept } from '@/platform/import-file';

const ChangelogDialog = lazy(() => import('@/features/changelog/ChangelogDialog'));

function App() {
  const editor = useBuilder();
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [projectInfoOpen, setProjectInfoOpen] = useState(false);
  const viewExporterRef = useRef<ViewExporter | null>(null);
  const modelPreviewerRef = useRef<ModelPreviewer | null>(null);
  const finePositionBasisRef = useRef<CameraGroundBasis>(
    cameraGroundBasis(EDITOR_DEFAULT_THETA, DEFAULT_INSTRUCTION_PHI),
  );
  const appearance = useThemePreference();
  const language = useLanguageMenu();
  const drawers = useEditorDrawers({ editor });
  const projects = useProjectActions({ editor });
  const formats = useModelImport({ projects, editorReady: editor.isReady });
  const tour = useGettingStartedTour({ editor });
  const premiumAccess = usePremiumAccess();
  const submodels = useSubmodelVisibility({ editor, premiumAccess, instructionsOpen });
  const selection = usePartSelection({ editor, premiumAccess, submodels });
  const selectedPart = useSelectedPart({ editor });
  const rotation = useRotationControls({ editor, selection, selectedPart });
  const colors = useColorTool({ editor, selection, selectedPart });
  const panels = useEditorPanels({ editor, premiumAccess, submodels, selection, instructionsOpen });
  useConnectionWarmUp(editor.imported, editor.isReady && editor.toolMode !== 'view' && !instructionsOpen);
  const { theme } = appearance;
  const { languageMenuOpen, setLanguageMenuOpen, languageMenuTriggerRef } = language;
  const {
    partsOpen, setPartsOpen, partsDrawerOpenerRef, colorsOpen, setColorsOpen, colorDrawerOpenerRef,
  } = drawers;
  const {
    setProjectNameDraft, projectNameEditing, setProjectNameEditing, projectMenu, setProjectMenu,
    projectMenuOpenerRef, confirmNew, setConfirmNew, deletingProject, setDeletingProject,
  } = projects;
  const {
    menuImportInputRef, formatsOpen, setFormatsOpen, formatsMode, setFormatsMode, menuImportFile,
    externalImportFile, handleMenuImportChange, closeFormats,
  } = formats;
  const {
    tourStep, pausedTourStep, welcomeOpen, gestureHelpOpen, setGestureHelpOpen, startTour, dismissWelcome,
    pauseTour, skipTour, noteToolMode,
  } = tour;
  const {
    submodelAccess, flexAccess, jointAccess, premiumOpen, setPremiumOpen, premiumPreviewMode,
    setPremiumPreviewMode, requestPremium, closePremium,
  } = premiumAccess;
  const { submodelsOpen, setSubmodelsOpen, submodelsAvailable } = submodels;
  const {
    groupSelectionOpen, setGroupSelectionOpen, selectionContextMenu, setSelectionContextMenu,
    rotationTargetIds, duplicateLongPressedSelection, selectionChanges, changingParts, changeLongPressedSelection,
  } = selection;
  const {
    jointOpen, setJointOpen, flexOpen, setFlexOpen, selectedFlexAnchorIndex, setSelectedFlexAnchorIndex,
    selectedFlexSpec, selectedFlexInstance, finePositionOpen, setFinePositionOpen, tiltControlsOpen,
    setTiltControlsOpen,
  } = panels;
  const { t } = useI18n();
  const darkMode = theme === 'dark';

  useEffect(
    () => installAndroidExitSave(() => editor.save(), editor.isReady),
    [editor.isReady, editor.save],
  );
  useAndroidBackLayer(projectNameEditing, () => { setProjectNameEditing(false); setProjectNameDraft(editor.projectName); });
  useAndroidBackLayer(projectMenu, () => { setProjectMenu(false); projectMenuOpenerRef.current?.focus(); });
  useAndroidBackLayer(languageMenuOpen, () => { setLanguageMenuOpen(false); languageMenuTriggerRef.current?.focus(); });
  useAndroidBackLayer(partsOpen, () => { setPartsOpen(false); partsDrawerOpenerRef.current?.focus(); });
  useAndroidBackLayer(colorsOpen, () => { setColorsOpen(false); colorDrawerOpenerRef.current?.focus(); });
  useAndroidBackLayer(finePositionOpen, () => setFinePositionOpen(false));
  useAndroidBackLayer(groupSelectionOpen, () => setGroupSelectionOpen(false));
  useAndroidBackLayer(tiltControlsOpen, () => setTiltControlsOpen(false));
  useAndroidBackLayer(submodelsOpen, () => setSubmodelsOpen(false));
  useAndroidBackLayer(jointOpen, () => setJointOpen(false));
  useAndroidBackLayer(!!selectionContextMenu, () => setSelectionContextMenu(null));
  useAndroidBackLayer(confirmNew, () => setConfirmNew(false), 10);
  // Also cover the lazy panel's loading state, before its own handler mounts.
  useAndroidBackLayer(instructionsOpen, () => setInstructionsOpen(false));

  const nudgeSelection = (delta: { x: number; y: number; z: number }) =>
    editor.nudgeSelected(cameraAlignedNudge(delta, finePositionBasisRef.current), rotationTargetIds);
  const setMode = (mode: ToolMode) => {
    editor.setToolMode(mode);
    noteToolMode(mode);
  };
  const overlayOpen = gestureHelpOpen || projectMenu || languageMenuOpen || partsOpen || colorsOpen ||
    formatsOpen || instructionsOpen || storageOpen || privacyOpen || changelogOpen || projectInfoOpen || premiumOpen || confirmNew || !!deletingProject;
  const projectPreviews = useProjectPreviews({
    editor, modelPreviewerRef, projectMenu, partsOpen, paused: overlayOpen && !projectMenu && !partsOpen,
  });
  useKeyboardShortcuts({ editor, selection, disabled: overlayOpen || !!selectionContextMenu, 
    onNudge: delta => editor.nudgeSelected(gridAlignedNudge(delta, finePositionBasisRef.current), rotationTargetIds) });
  const handlePremiumClose = () => {
    for (const tool of closePremium()) {
      if (tool === "submodels" && submodelAccess && submodelsAvailable) setSubmodelsOpen(true);
      if (tool === "flex" && flexAccess) setFlexOpen(true);
      if (tool === "joints" && jointAccess && editor.selectedId) setJointOpen(true);
      if (tool === "export") { setFormatsMode('export'); setFormatsOpen(true); }
    }
  };

  if (!editor.isReady) {
    return (
        <main className="editor-shell boot-screen" data-testid="status-loading-project">
        <LoaderCircle className="spin" size={24} />
        <span>{t("editor.loading")}</span>
      </main>
    );
  }

  return (
    <main className={`editor-shell workbench-grain${isAndroidBuild() ? "" : " pwa-editor"}`}
      data-testid="editor-workspace">
      <input
        ref={menuImportInputRef}
        type="file"
        accept={importFileAccept('model')}
        hidden
        data-testid="input-import-file-menu"
        onChange={handleMenuImportChange}
      />
      <header className="topbar">
        <ProjectMenu
          editor={editor} projects={projects} projectPreviews={projectPreviews} formats={formats} tour={tour} premiumAccess={premiumAccess}
          instructionsOpen={instructionsOpen} onOpenInstructions={() => setInstructionsOpen(true)}
          onOpenStorage={() => setStorageOpen(true)} onOpenPrivacy={() => setPrivacyOpen(true)}
          onOpenChangelog={() => setChangelogOpen(true)} />
        <TopbarActions appearance={appearance} language={language} projects={projects} tour={tour} />
      </header>

      <section className="work-area">
        <CanvasStage
          editor={editor} appearance={appearance} drawers={drawers} projects={projects} formats={formats}
          tour={tour} premiumAccess={premiumAccess} submodels={submodels} selection={selection}
          selectedPart={selectedPart} rotation={rotation} colors={colors} panels={panels}
          instructionsOpen={instructionsOpen} overlayOpen={overlayOpen} viewExporterRef={viewExporterRef}
          modelPreviewerRef={modelPreviewerRef} finePositionBasisRef={finePositionBasisRef} onNudge={nudgeSelection}
          onOpenProjectInfo={() => setProjectInfoOpen(true)} />
        <ToolRail
          editor={editor} appearance={appearance} drawers={drawers} projects={projects} tour={tour}
          premiumAccess={premiumAccess} submodels={submodels} selection={selection}
          selectedPart={selectedPart} rotation={rotation} colors={colors} panels={panels}
          onNudge={nudgeSelection} onSetMode={setMode} />
      </section>

      <MobileDock editor={editor} drawers={drawers} tour={tour} colors={colors} onSetMode={setMode} />

      {colorsOpen && <ColorDrawer
        editor={editor} drawers={drawers} tour={tour} selection={selection} colors={colors} />}
      {partsOpen && <PartsDrawer editor={editor} drawers={drawers} tour={tour} />}
      {confirmNew && <NewProjectDialog editor={editor} projects={projects} />}
      {deletingProject && <DeleteProjectDialog project={deletingProject} currentProjectId={editor.document.id}
        onClose={() => setDeletingProject(null)} onDeleted={editor.refreshProjects} />}
      {formatsOpen && <FormatDialog document={editor.document} viewExporterRef={viewExporterRef}
        initialMode={formatsMode} initialFile={externalImportFile ?? menuImportFile} autoImportInitialFile={!!externalImportFile}
        onUnlockPremium={() => { requestPremium("export"); setFormatsOpen(false); }}
        onClose={closeFormats} onImport={editor.importProject} />}
      {(gestureHelpOpen || welcomeOpen && !editor.hasSavedProjectsAtStartup && editor.brickCount === 0) && <GestureHelpDialog
        toolMode={editor.toolMode}
        onClose={() => setGestureHelpOpen(false)}
        welcome={welcomeOpen}
        onStartTour={startTour}
        onDismissWelcome={dismissWelcome}
        canResumeTour={pausedTourStep !== null}
      />}
      {tourStep !== null && !instructionsOpen && !partsOpen && !colorsOpen &&
        <GettingStartedTour step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
      {instructionsOpen && <InstructionsView
        editor={editor} appearance={appearance} tour={tour} onClose={() => setInstructionsOpen(false)} />}
      {storageOpen && <StorageManager currentProjectId={editor.document.id} onClose={() => setStorageOpen(false)} onProjectsChanged={editor.refreshProjects} />}
      {privacyOpen && <PrivacyDialog onClose={() => setPrivacyOpen(false)} onOpenPremium={() => {
        setPremiumPreviewMode(false);
        setPremiumOpen(true);
      }} />}
      {changelogOpen && <Suspense fallback={null}><ChangelogDialog onClose={() => setChangelogOpen(false)} /></Suspense>}
      {projectInfoOpen && isImportedFromFile(editor.document.imported) && <ProjectInfoDialog
        document={editor.document} model={editor.document.imported} onClose={() => setProjectInfoOpen(false)} />}
      {flexAccess && <FlexControls
        open={flexOpen}
        darkMode={darkMode}
        onClose={() => setFlexOpen(false)}
        selectedFlexId={selectedFlexInstance?.id ?? null}
        selectedFlex={selectedFlexSpec}
        selectedAnchorIndex={selectedFlexAnchorIndex}
        onSelectAnchor={setSelectedFlexAnchorIndex}
        onCreateFlex={async profile => {
          setFlexOpen(false);
          const id = await editor.addFlexPart(profile);
          if (id) setSelectedFlexAnchorIndex(1);
        }}
        onUpdateFlex={editor.updateFlex}
        onBeginEdit={editor.beginFlexEdit}
        onEndEdit={editor.endFlexEdit}
      />}
      {premiumOpen && <PremiumDialog onClose={handlePremiumClose} previewMode={premiumPreviewMode} />}
      {selectionContextMenu && <SelectionContextMenu
        point={selectionContextMenu} count={selectionContextMenu.ids.length}
        onClose={() => setSelectionContextMenu(null)}
        changes={selectionChanges} busy={changingParts}
        onChange={change => { void changeLongPressedSelection(change); }}
        onDuplicate={duplicateLongPressedSelection} />}
      {!formatsOpen && (
        <ImportPartNotification key={editor.document.id} model={editor.imported} floating />
      )}
    </main>
  );
}

export default App;
