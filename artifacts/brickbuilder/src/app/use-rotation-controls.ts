import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';
import type { SelectedPart } from './use-selected-part';
import { rotationAnchors } from '@/features/connections/rotation-anchors';
import {
  importedControlAngles, importedRotationOffset, importedTiltOffset,
} from '@/features/editor/imported-control-angles';
import { rotateSelection, setImportedControlAngle, setSelectionTilt } from '@/features/editor/ldraw-editing';
import type { BuilderDocument } from '@/features/editor/model';
import type { RotationPreviewController } from '@/features/engine/BuilderCanvas';
import type { RotationAxis } from '@/features/engine/selection-rotation-gizmo';

type SelectionRotationGesture = {
  axis: RotationAxis;
  deltaDegrees: number;
  pivot: [number, number, number];
  importedOffset: number;
  ids: string[];
};
type RotationMenuGesture = {
  axis: RotationAxis;
  ids: string[];
  primaryId: string;
  baseDocument: BuilderDocument;
  importedFloor: number;
  rotationPivot: [number, number, number] | null;
  baseRotationY: number | null;
  baseTiltX: number | null;
  baseTiltZ: number | null;
  initialAngle: number;
  lastAngle: number;
  previewedAngle: number | null;
};

interface UseRotationControlsOptions {
  editor: Editor;
  selection: PartSelection;
  selectedPart: SelectedPart;
}

/** Rotation and tilt of the selection, from the controls and from the handles in the 3D view. */
export function useRotationControls({ editor, selection, selectedPart }: UseRotationControlsOptions) {
  const { rotationTargetIds } = selection;
  const { selectedLegacy } = selectedPart;
  const [rotationPivot, setRotationPivot] = useState<[number, number, number] | null>(null);
  const selectionRotationGestureRef = useRef<SelectionRotationGesture | null>(null);
  const rotationPreviewControllerRef = useRef<RotationPreviewController | null>(null);
  const rotationMenuGestureRef = useRef<RotationMenuGesture | null>(null);
  const rotationMenuPreviewFrameRef = useRef<number | null>(null);
  const importedAngles = editor.selectedInstance ? importedControlAngles(editor.selectedInstance) : null;
  const rawRotationControlValue = importedAngles?.rotationY ?? selectedLegacy?.rotation ?? 0;
  const rotationControlValue = ((Math.round(rawRotationControlValue) % 360) + 360) % 360;
  const tiltXControlValue = importedAngles?.tiltX ?? selectedLegacy?.tiltX ?? 0;
  const tiltZControlValue = importedAngles?.tiltZ ?? selectedLegacy?.tiltZ ?? 0;
  const previewRotationMenuGesture = () => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture) return;
    const singleImported = gesture.ids.length === 1 &&
      gesture.baseDocument.imported?.instances.some(instance => instance.id === gesture.primaryId);
    const nextDocument = singleImported
      ? setImportedControlAngle(
        gesture.baseDocument,
        gesture.primaryId,
        gesture.axis,
        gesture.lastAngle,
        gesture.rotationPivot,
        gesture.importedFloor,
      )
      : gesture.axis === "y"
        ? rotateSelection(
        gesture.baseDocument,
        gesture.ids,
        gesture.primaryId,
        gesture.baseRotationY === null
          ? gesture.lastAngle
          : importedRotationOffset(gesture.lastAngle, gesture.baseRotationY),
        gesture.importedFloor,
        gesture.rotationPivot,
        )
        : setSelectionTilt(
          gesture.baseDocument,
          gesture.primaryId,
          gesture.axis,
          gesture.axis === "x" && gesture.baseTiltX !== null
            ? importedTiltOffset(gesture.lastAngle, gesture.baseTiltX)
            : gesture.axis === "z" && gesture.baseTiltZ !== null
              ? importedTiltOffset(gesture.lastAngle, gesture.baseTiltZ)
              : gesture.lastAngle,
          gesture.ids,
          gesture.importedFloor,
        );
    rotationPreviewControllerRef.current?.previewMembers(nextDocument.bricks, nextDocument.imported);
    gesture.previewedAngle = gesture.lastAngle;
  };
  const queueRotationMenuPreview = (axis: RotationAxis, angle: number) => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture || gesture.axis !== axis) return;
    gesture.lastAngle = Math.round(angle);
    if (rotationMenuPreviewFrameRef.current !== null) return;
    rotationMenuPreviewFrameRef.current = requestAnimationFrame(() => {
      rotationMenuPreviewFrameRef.current = null;
      previewRotationMenuGesture();
    });
  };
  const beginRotationMenuEdit = (axis: RotationAxis = "y") => {
    if (rotationMenuGestureRef.current || !editor.selectedId) return;
    const ids = [...new Set(rotationTargetIds)];
    const requested = new Set(ids);
    const baseDocument: BuilderDocument = {
      ...editor.document,
      bricks: editor.document.bricks.filter(brick => requested.has(brick.id)),
      imported: editor.document.imported
        ? { ...editor.document.imported,
          instances: editor.document.imported.instances.filter(instance => requested.has(instance.id)) }
        : undefined,
    };
    const initialAngle = axis === "y"
      ? rotationControlValue
      : axis === "x" ? tiltXControlValue : tiltZControlValue;
    rotationMenuGestureRef.current = {
      axis,
      ids,
      primaryId: editor.selectedId,
      baseDocument,
      importedFloor: editor.imported ? editor.getConstructionGround(editor.imported) : 0,
      rotationPivot: rotationPivot ? [...rotationPivot] : null,
      baseRotationY: importedAngles?.baseRotationY ?? null,
      baseTiltX: importedAngles?.baseTiltX ?? null,
      baseTiltZ: importedAngles?.baseTiltZ ?? null,
      initialAngle,
      lastAngle: initialAngle,
      previewedAngle: null,
    };
    editor.beginSelectedRotationEdit();
    rotationPreviewControllerRef.current?.begin(ids);
  };
  const finishRotationMenuEdit = (axis?: RotationAxis) => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture || (axis && axis !== gesture.axis)) return;
    if (rotationMenuPreviewFrameRef.current !== null) {
      cancelAnimationFrame(rotationMenuPreviewFrameRef.current);
      rotationMenuPreviewFrameRef.current = null;
      previewRotationMenuGesture();
    } else if (gesture.previewedAngle !== gesture.lastAngle) {
      previewRotationMenuGesture();
    }
    if (gesture.lastAngle !== gesture.initialAngle) {
      const singleImported = gesture.ids.length === 1 && !!editor.selectedInstance;
      if (singleImported) {
        editor.setSelectedImportedControlAngle(gesture.axis, gesture.lastAngle, gesture.ids, gesture.rotationPivot);
      } else if (gesture.axis === "y") {
        editor.setSelectedRotation(
          gesture.baseRotationY === null
            ? gesture.lastAngle
            : importedRotationOffset(gesture.lastAngle, gesture.baseRotationY),
          gesture.ids,
          gesture.rotationPivot,
        );
      } else {
        const baseline = gesture.axis === "x" ? gesture.baseTiltX : gesture.baseTiltZ;
        editor.setSelectedTilt(
          gesture.axis,
          baseline === null ? gesture.lastAngle : importedTiltOffset(gesture.lastAngle, baseline),
          gesture.ids,
        );
      }
    }
    editor.endSelectedRotationEdit();
    rotationPreviewControllerRef.current?.end();
    rotationMenuGestureRef.current = null;
  };
  const applyRotationControl = (angle: number) => {
    if (rotationMenuGestureRef.current?.axis === "y") {
      queueRotationMenuPreview("y", angle);
      return;
    }
    if (editor.selectedInstance && rotationTargetIds.length === 1) {
      editor.setSelectedImportedControlAngle("y", angle, rotationTargetIds, rotationPivot);
      return;
    }
    editor.setSelectedRotation(
      importedAngles ? importedRotationOffset(angle, importedAngles.baseRotationY) : angle,
      rotationTargetIds,
      rotationPivot,
    );
  };
  const applyTiltControl = (axis: "x" | "z", angle: number) => {
    if (rotationMenuGestureRef.current?.axis === axis) {
      queueRotationMenuPreview(axis, angle);
      return;
    }
    if (editor.selectedInstance && rotationTargetIds.length === 1) {
      editor.setSelectedImportedControlAngle(axis, angle, rotationTargetIds);
      return;
    }
    editor.setSelectedTilt(
      axis,
      importedAngles ? importedTiltOffset(angle, axis === "x" ? importedAngles.baseTiltX : importedAngles.baseTiltZ) : angle,
      rotationTargetIds,
    );
  };
  const availableRotationAnchors = useMemo(() => editor.selectedInstance && editor.imported
    ? rotationAnchors(editor.selectedInstance.reference, editor.imported) : [],
  [editor.selectedInstance?.reference, editor.imported]);
  useEffect(() => {
    const savedPivot = editor.selectedInstance?.rotationPivot;
    setRotationPivot(savedPivot && availableRotationAnchors.some(anchor =>
      anchor.id === savedPivot.map(value => Math.round(value * 1000) / 1000).join(","))
      ? savedPivot : null);
  }, [editor.selectedId, editor.document.id]);
  const startCanvasRotation = () => {
    selectionRotationGestureRef.current = null;
    editor.beginSelectedRotationEdit();
  };
  const changeCanvasRotation = (axis: RotationAxis, deltaDegrees: number, pivot: [number, number, number], importedOffset: number) => {
    selectionRotationGestureRef.current = {
      axis, deltaDegrees, pivot, importedOffset, ids: [...rotationTargetIds],
    };
  };
  const endCanvasRotation = () => {
    const gesture = selectionRotationGestureRef.current;
    selectionRotationGestureRef.current = null;
    if (gesture && Math.abs(gesture.deltaDegrees) >= 1e-6) {
      editor.rotateSelectedAroundAxis(
        gesture.axis, gesture.deltaDegrees, gesture.pivot, gesture.ids, gesture.importedOffset,
      );
    }
    editor.endSelectedRotationEdit();
  };
  const setCanvasRotation = (axis: RotationAxis, degrees: number) => {
    editor.beginSelectedRotationEdit();
    if (editor.selectedInstance && rotationTargetIds.length === 1) {
      editor.setSelectedImportedControlAngle(axis, degrees, rotationTargetIds, rotationPivot);
    } else if (axis === "y") {
      editor.setSelectedRotation(
        importedAngles ? importedRotationOffset(degrees, importedAngles.baseRotationY) : degrees,
        rotationTargetIds,
        rotationPivot,
      );
    } else {
      const baseline = axis === "x" ? importedAngles?.baseTiltX : importedAngles?.baseTiltZ;
      editor.setSelectedTilt(
        axis,
        baseline === undefined ? degrees : importedTiltOffset(degrees, baseline),
        rotationTargetIds,
      );
    }
    editor.endSelectedRotationEdit();
  };
  return {
    rotationPivot, setRotationPivot, availableRotationAnchors, rotationPreviewControllerRef,
    rotationControlValue, tiltXControlValue, tiltZControlValue, beginRotationMenuEdit, finishRotationMenuEdit,
    applyRotationControl, applyTiltControl, startCanvasRotation, changeCanvasRotation, endCanvasRotation,
    setCanvasRotation,
  };
}

export type RotationControls = ReturnType<typeof useRotationControls>;
