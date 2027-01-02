import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { SubmodelVisibility } from './use-submodel-visibility';
import { useJoints } from '@/features/editor/JointControls';
import { resolveFlexSpecForInstance } from '@/features/flex/detect';

interface UseEditorPanelsOptions {
  editor: Editor;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
  instructionsOpen: boolean;
}

/** The tool panels over the 3D view and the joint and flexible part being edited. */
export function useEditorPanels({ editor, premiumAccess, submodels, selection, instructionsOpen }: UseEditorPanelsOptions) {
  const { flexAccess, jointAccess } = premiumAccess;
  const { submodelsOpen, setSubmodelsOpen } = submodels;
  const { groupSelectionOpen, setGroupSelectionOpen } = selection;
  const [jointOpen, setJointOpen] = useState(false);
  const [flexOpen, setFlexOpen] = useState(false);
  const [selectedFlexAnchorIndex, setSelectedFlexAnchorIndex] = useState(0);
  const [finePositionOpen, setFinePositionOpen] = useState(false);
  const [tiltControlsOpen, setTiltControlsOpen] = useState(false);
  const openRotationForRef = useRef<string | null>(null);
  useEffect(() => { setFinePositionOpen(false); }, [editor.selectedId, editor.toolMode]);
  useEffect(() => {
    if (openRotationForRef.current === editor.selectedId) {
      openRotationForRef.current = null;
      return;
    }
    setTiltControlsOpen(false);
  }, [editor.selectedId, editor.toolMode]);
  // The joint panel stays open while the user picks another part in select mode.
  useEffect(() => { if (!editor.selectedId || editor.toolMode === "view") setJointOpen(false); },
    [editor.selectedId, editor.toolMode]);
  useEffect(() => { if (tiltControlsOpen || finePositionOpen || flexOpen || submodelsOpen) setJointOpen(false); },
    [tiltControlsOpen, finePositionOpen, flexOpen, submodelsOpen]);
  const joints = useJoints({
    document: editor.document,
    selectedId: editor.selectedId,
    enabled: editor.toolMode !== "view" && !instructionsOpen,
    open: jointOpen && jointAccess && editor.toolMode !== "view",
    onBegin: editor.beginSelectedRotationEdit,
    onApply: editor.applyJointEdit,
    onEnd: editor.endSelectedRotationEdit,
    onCorrect: editor.correctJointEdit,
  });
  useEffect(() => { if (!joints.view) setJointOpen(false); }, [joints.view]);
  useEffect(() => {
    if (!flexAccess) setFlexOpen(false);
  }, [flexAccess]);
  useEffect(() => {
    if (!finePositionOpen && !groupSelectionOpen && !tiltControlsOpen && !submodelsOpen) return;
    const closeMenusOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target;
      const inView = target.closest(".canvas-host") !== null;
      // These work beside an open panel. Display and the other lists open something of their own.
      const viewButton = target.closest(".canvas-control-toggle:not(.canvas-display-toggle)");
      let dismissedMenu = false;
      if (finePositionOpen && !target.closest(".fine-position-toggle, .fine-position-panel")) {
        setFinePositionOpen(false);
        dismissedMenu = true;
      }
      // The list follows what is selected in the 3D view, which closes it on a tap beside the model.
      const listStays = inView && !target.closest(".submodel-toggle, .canvas-display-menu");
      if (groupSelectionOpen && !listStays && !target.closest(".rotation-selection-panel")) {
        setGroupSelectionOpen(false);
        dismissedMenu = true;
      }
      const opensList = viewButton?.matches('[data-testid="button-group-selection"]');
      if (submodelsOpen && (!viewButton || opensList) && !target.closest(".submodel-toggle, .submodel-panel")) {
        setSubmodelsOpen(false);
        dismissedMenu = true;
      }
      if (tiltControlsOpen && !target.closest(".tilt-controls-toggle, .tilt-panel")) {
        setTiltControlsOpen(false);
        dismissedMenu = true;
      }
      // The first outside tap only dismisses the panel. Do not let the same
      // pointerdown reach the 3D canvas and change its selected part.
      if (dismissedMenu) event.stopPropagation();
    };
    document.addEventListener("pointerdown", closeMenusOutside, true);
    return () => document.removeEventListener("pointerdown", closeMenusOutside, true);
  }, [finePositionOpen, groupSelectionOpen, tiltControlsOpen, submodelsOpen]);
  const selectedFlexSpec = useMemo(
    () => resolveFlexSpecForInstance(editor.imported, editor.selectedInstance),
    [editor.imported, editor.selectedInstance],
  );
  const selectedFlexInstance = selectedFlexSpec ? editor.selectedInstance : null;
  return {
    jointOpen, setJointOpen, joints, flexOpen, setFlexOpen, selectedFlexAnchorIndex,
    setSelectedFlexAnchorIndex, selectedFlexSpec, selectedFlexInstance, finePositionOpen, setFinePositionOpen,
    tiltControlsOpen, setTiltControlsOpen, openRotationForRef,
  };
}

export type EditorPanels = ReturnType<typeof useEditorPanels>;
