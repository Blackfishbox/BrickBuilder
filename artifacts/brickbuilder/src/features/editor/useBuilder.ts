import { useMemo } from "react";
import { useBuilderCore } from "./useBuilderCore";
import { turnedPart } from "./ldraw-editing";
import { documentPartCount } from "./model";
import { sameModel } from "./history";
import { useBuilderAnalysis } from "./useBuilderAnalysis";
import { useBuilderProjects } from "./useBuilderProjects";
import { useBuilderParts } from "./useBuilderParts";
import { useBuilderPlacement } from "./useBuilderPlacement";
import { useBuilderRotation } from "./useBuilderRotation";
import { useBuilderFlex } from "./useBuilderFlex";
import {
  deleteSelectionDocument,
  recolorSelectionDocument,
  type ModelAnalysis,
} from "./builder-document";

export {
  deleteSelectionDocument,
  recolorSelectionDocument,
  type ModelAnalysis,
};

export function useBuilder() {
  const core = useBuilderCore();
  const projects = useBuilderProjects(core);
  const modelAnalysis = useBuilderAnalysis(core);
  const parts = useBuilderParts(core);
  const placement = useBuilderPlacement(core);
  const rotation = useBuilderRotation(core);
  const flex = useBuilderFlex(core);
  const { history, selectedId, selectedType, selectedColor, selectedColorCode, preparedPart } = core;
  const document = history.document;
  const placementPreview = useMemo(() => preparedPart && turnedPart(preparedPart, core.placementTurns),
    [preparedPart, core.placementTurns]);

  return {
    document,
    setInstructionPlan: core.setInstructionPlan,
    updateDocument: core.updateDocument,
    setLocksEnabled: core.setLocksEnabled,
    imported: document.imported,
    importProject: projects.importProject,
    bricks: document.bricks,
    selectedId,
    selectedType,
    selectedColor,
    selectedColorCode,
    setColorDraft: core.setColorDraft,
    getConstructionGround: core.constructionGround,
    selectedPart: preparedPart?.part ?? null,
    placementPreview,
    turnPlacement: core.turnPlacement,
    selectedInstance: document.imported?.instances.find(instance => instance.id === selectedId) ?? null,
    selectLibraryPart: parts.selectLibraryPart,
    placeLibraryQuantity: parts.placeLibraryQuantity,
    selectInventoryPart: parts.selectInventoryPart,
    changeSelectedParts: parts.changeSelectedParts,
    replacePartsInventory: parts.replacePartsInventory,
    selectedInventory: core.selectedInventory,
    cancelPartPreparation: parts.cancelPartPreparation,
    partLoading: core.partLoading,
    partError: core.partError,
    spreadInventoryParts: parts.spreadInventoryParts,
    toolMode: core.toolMode,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    // While the instructions are open, the model itself must not change out of sight.
    canUndoInstructions: sameModel(history.past.at(-1), document),
    canRedoInstructions: sameModel(history.future[0], document),
    savedAt: projects.savedAt,
    isSaving: projects.isSaving,
    saveError: projects.saveError,
    saveRetryAvailable: projects.saveRetryAvailable,
    newProjectError: projects.newProjectError,
    isReady: core.isReady,
    modelAnalysis,
    hasSavedProjectsAtStartup: projects.hasSavedProjectsAtStartup,
    setSelectedType: core.setSelectedType,
    setSelectedColor: core.setSelectedColor,
    setToolMode: core.setToolMode,
    select: placement.select,
    place: placement.place,
    move: placement.move,
    moveGroup: placement.moveGroup,
    changeHeight: placement.changeHeight,
    nudgeSelected: placement.nudgeSelected,
    rotateSelected: rotation.rotateSelected,
    applyJointEdit: rotation.applyJointEdit,
    correctJointEdit: rotation.correctJointEdit,
    setSelectedRotation: rotation.setSelectedRotation,
    setSelectedImportedControlAngle: rotation.setSelectedImportedControlAngle,
    rotateSelectedAroundAxis: rotation.rotateSelectedAroundAxis,
    beginSelectedRotationEdit: rotation.beginSelectedRotationEdit,
    endSelectedRotationEdit: rotation.endSelectedRotationEdit,
    setSelectedTilt: rotation.setSelectedTilt,
    deleteSelected: placement.deleteSelected,
    duplicateSelected: placement.duplicateSelected,
    addFlexPart: flex.addFlexPart,
    updateFlex: flex.updateFlex,
    beginFlexEdit: flex.beginFlexEdit,
    endFlexEdit: flex.endFlexEdit,
    undo: core.undoChange,
    redo: core.redoChange,
    save: projects.persist,
    projects: projects.projects,
    refreshProjects: projects.refreshProjects,
    openProject: projects.openProject,
    projectName: document.name,
    setProjectName: core.updateProjectName,
    brickCount: documentPartCount(document),
    startNewProject: projects.startNewProject,
    restoreLastProject: projects.restoreLastProject,
  };
}
