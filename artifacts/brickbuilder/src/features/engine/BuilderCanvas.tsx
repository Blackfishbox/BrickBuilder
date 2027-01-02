import { useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { Color, Group, LineBasicMaterial, LineSegments, Mesh, MeshLambertMaterial, WebGLRenderer } from "three";
import type { BuilderCanvasProps, SelectionGestureMode } from "./builder-canvas-types";
import { type GraphicsProfile, fitBoundsToView } from "./builder-canvas-utils";
import { rebuildBrickRoot } from "./canvas-brick-root";
import { CanvasCameraControls } from "./canvas-camera-controls";
import { CanvasCollisionPanel } from "./canvas-collision-panel";
import { CanvasInteractionControls } from "./canvas-interaction-controls";
import { showJointMarker } from "./canvas-joint-marker";
import { buildCanvasModel } from "./canvas-model-build";
import { createPortal } from "react-dom";
import { steppedIndex } from "./part-stepper";
import { useSavedView } from "./use-saved-view";
import { CollidingNotice, FloatingNotice, ModelSoundPrompt, WebglRestartNotice } from "./canvas-notices";
import { rebuildPlacementRoot } from "./canvas-placement-root";
import { attachCanvasPointerController } from "./canvas-pointer-controller";
import { resetCanvasForProject } from "./canvas-project-reset";
import { useCanvasRefs } from "./canvas-refs";
import { mountCanvasScene } from "./canvas-scene";
import { CanvasStatus } from "./canvas-status";
import { CONTROL_SYMBOLS } from "./control-symbols";
import { FallbackRenderer } from "./fallback-renderer";
import { applyInstructionFocus } from "./instruction-focus";
import type { RotationHandleLabels } from "./selection-rotation-gizmo";
import { useSelectionRotationPreview } from "./selection-rotation-preview";
import type { SelectionOperation } from "./selection-state";
import { type ModelPreviewer, renderModelPreview } from "./model-preview";
import { applySoftwareInstructionFocus } from "./software-scene";
import { useUncoveredSelection } from "./use-uncovered-selection";
import { useCanvasCameraController } from "./use-canvas-camera-controller";
import { useCanvasCollisions, useCollisionCheck } from "./use-canvas-collisions";
import { useCanvasConnectionStatus } from "./use-canvas-connection-status";
import { useCollisionParts } from "./use-collision-parts";
import { ViewExportError, type ViewExporter, renderView } from "./view-export";
import { isAndroidBuild } from "@/features/privacy/geometry-consent";
import { useI18n } from "@/i18n/I18nProvider";
import {
  MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, cancelPendingModelSound,
} from "@/platform/sound-effects";

export type { RotationPreviewController } from "./selection-rotation-preview";
export { FallbackRenderer } from "./fallback-renderer";
export { fitBoundsToView };

export function BuilderCanvas({
  onTurnPlacement,
  viewExporterRef,
  modelPreviewerRef,
  showConstructionControls = true,
  showCollisionWarnings,
  onShowCollisionWarningsChange,
  showFloatingWarnings,
  onShowFloatingWarningsChange,
  showRotationHandles = false,
  onShowRotationHandlesChange,
  warningRefreshRevision = 0,
  submodelActions,
  noticeHost,
  showPartRef,
  rememberView = false,
  panelOpen = false,
  emptyDoubleTapZoomEnabled = true,
  darkMode = false,
  muteModelLoadSound = false,
  suppressModelLoadAnimation = false,
  viewRotation,
  viewCamera,
  viewStudioCameraScale,
  viewStudioCameraTarget,
  hideConstructionGround = false,
  hideConnections = false,
  viewPartSelectionEnabled = true,
  showViewTapToggle = true,
  viewStepId, automaticStepIds,
  onViewCameraChange,
  finePositionBasisRef,
  instructionFocusIds,
  instructionSelectionIds,
  instructionHighlightEnabled = true,
  instructionFadePreviousParts = true,
  projectId,
  hiddenIds,
  bricks,
  imported,
  selectedId,
  selectedIds,
  groupSelectionOpen = false,
  onToggleGroupSelection,
  selectedRotationAnchor = null,
  jointAxis = null,
  selectedType,
  selectedColor,
  selectedColorCode,
  colorToolMode = null,
  colorToolControls,
  onColorToolTap,
  placementPreview,
  edgeMode = "off",
  onEdgeModeChange,
  toolMode,
  onPlace,
  onSelect,
  onInspectPart,
  onInspectParts,
  onToggleSelection,
  onSelectParts,
  onLongPressSelected,
  onStartSelectionRotation,
  onChangeSelectionRotation,
  onEndSelectionRotation,
  onSetSelectionRotation,
  rotationPreviewControllerRef,
  onViewPartTap,
  onOpenRotationControls,
  onMove,
  onMoveGroup,
  flexEditingActive = false,
  selectedFlexAnchorIndex = 0,
  onSelectFlexAnchor,
  onMoveFlexAnchor,
  onFlexEditStart,
  onFlexEditEnd,
}: BuilderCanvasProps) {
  const { locale, t } = useI18n();
  const rotationHandleLabels = useMemo<RotationHandleLabels>(() => ({
    group: t("canvas.rotationHandles"),
    handles: {
      "x:1": t("canvas.rotateAxis", { axis: "X" }),
      "x:-1": t("canvas.rotateAxis", { axis: "X" }),
      "y:1": t("canvas.rotateAxis", { axis: "Y" }),
      "y:-1": t("canvas.rotateAxis", { axis: "Y" }),
      "z:1": t("canvas.rotateAxis", { axis: "Z" }),
      "z:-1": t("canvas.rotateAxis", { axis: "Z" }),
    },
    angleInput: t("canvas.rotationAngleInput"),
    formatDegrees: degrees => Math.round(degrees).toLocaleString(locale),
    angleLabel: (axis, degrees) => t("canvas.rotationAngle", {
      axis: axis.toUpperCase(),
      direction: degrees < 0 ? "−" : "+",
      angle: Math.round(Math.abs(degrees)).toLocaleString(locale),
    }),
  }), [locale, t]);
  const [multiSelectOnTap, setMultiSelectOnTap] = useState(false);
  const refs = useCanvasRefs({
    darkMode,
    muteModelLoadSound,
    suppressModelLoadAnimation,
    emptyDoubleTapZoomEnabled,
    viewRotation,
    viewCamera, viewStepId, automaticStepIds, viewStudioCameraScale, viewStudioCameraTarget,
    hideConstructionGround, hideConnections, viewPartSelectionEnabled, onViewCameraChange,
    finePositionBasisRef,
    instructionFocusIds,
    instructionSelectionIds,
    instructionHighlightEnabled,
    instructionFadePreviousParts,
    hiddenIds,
    projectId,
    warningRefreshRevision,
    bricks,
    imported,
    selectedId,
    selectedIds,
    selectedRotationAnchor,
    selectedType,
    selectedColor,
    selectedColorCode,
    colorToolMode,
    onColorToolTap,
    placementPreview,
    edgeMode,
    toolMode,
    onPlace,
    onSelect,
    onLongPressSelected,
    onSelectParts,
    onViewPartTap,
    onOpenRotationControls,
    onMove,
    onMoveGroup,
    multiSelectOnTap,
    onToggleSelection,
    onStartSelectionRotation,
    onChangeSelectionRotation,
    onEndSelectionRotation,
    onSetSelectionRotation,
    flexEditingActive, showRotationHandles,
    selectedFlexAnchorIndex,
    onSelectFlexAnchor,
    onMoveFlexAnchor,
    onFlexEditStart,
    onFlexEditEnd,
  }, { locale, t, rotationHandleLabels });
  const {
    hostRef, cameraAxisIndicatorRef, rotationAnchorMarkerRef, selectionMarqueeSvgRef, selectionMarqueePathRef,
    selectionGestureRef, rotationPreviewRef, sceneRef, cameraRef, rendererRef, brickRootRef, importedRootRef,
    placementContextRef, placementTargetRef, placementMatrixRef, stalePlacementPreviewRef, sceneModelRef,
    sceneProjectRef, connectionSelectionRef, importedBoundsRef, constructionAreaRef, softwareSceneRef,
    importedOffsetRef, interactionTimeRef, buildControllerRef, assemblyAnimationRef, rendererProfileRef,
    rollbackRef, overlayRef, autoSelectOnTapRef, autoSelectAfterPlacementRef, selectionGestureModeRef,
    selectionOperationRef, invalidatorRef, propsRef, displayedProjectRef, dragRef, previousPartTapRef,
    previousEmptyTapRef, pendingTapActionRef, longPressTimerRef, longPressPointerRef,
  } = refs;
  const cameraViewsPanelId = `camera-views-panel-${useId().replace(/:/g, "")}`;
  const [cameraViewsOpen, setCameraViewsOpen] = useState(false);
  useEffect(() => {
    if (!cameraViewsOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const controls = hostRef.current?.querySelector("[data-testid='camera-view-controls']");
      const panel = document.getElementById(cameraViewsPanelId);
      if (controls?.contains(event.target) || panel?.contains(event.target)) return;
      setCameraViewsOpen(false);
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer, true);
    return () => window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
  }, [cameraViewsOpen, cameraViewsPanelId]);
  useEffect(() => { invalidatorRef.current?.(); }, [hiddenIds]);
  const [sceneStatus, setSceneStatus] = useState<string | null>(null);
  const [showStartupSoundPrompt, setShowStartupSoundPrompt] = useState(false);
  useEffect(() => {
    if (muteModelLoadSound) {
      cancelPendingModelSound();
      setShowStartupSoundPrompt(false);
      return;
    }
    const showPrompt = () => setShowStartupSoundPrompt(true);
    const clearPrompt = () => setShowStartupSoundPrompt(false);
    window.addEventListener(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, showPrompt);
    window.addEventListener(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, clearPrompt);
    return () => {
      window.removeEventListener(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, showPrompt);
      window.removeEventListener(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, clearPrompt);
    };
  }, [muteModelLoadSound]);
  useEffect(() => {
    if (!suppressModelLoadAnimation) return;
    assemblyAnimationRef.current?.();
    assemblyAnimationRef.current = null;
  }, [suppressModelLoadAnimation]);
  useEffect(() => {
    previousPartTapRef.current = null;
    clearLongPressTimer();
    longPressPointerRef.current = null;
    const pending = pendingTapActionRef.current;
    if (pending) window.clearTimeout(pending.timer);
    pendingTapActionRef.current = null;
  }, [projectId]);
  useEffect(() => {
    clearLongPressTimer();
    longPressPointerRef.current = null;
    previousEmptyTapRef.current = null;
    if (pendingTapActionRef.current) {
      window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
      previousPartTapRef.current = null;
    }
  }, [toolMode]);
  useEffect(() => {
    if (toolMode !== "view" || !showConstructionControls || panelOpen) setCameraViewsOpen(false);
  }, [toolMode, showConstructionControls, panelOpen]);
  useEffect(() => {
    if (!viewExporterRef) return;
    const exporter: ViewExporter = async (format, options) => {
      const camera = cameraRef.current;
      if (!camera || softwareSceneRef.current ||
        (propsRef.current.imported && sceneModelRef.current !== propsRef.current.imported)) {
        throw new ViewExportError("unavailable");
      }
      const roots = [brickRootRef.current, importedRootRef.current].filter((root): root is Group => root !== null);
      const area = constructionAreaRef.current;
      return renderView(roots, camera, format, {
        ...options,
        photoFloor: { width: area.width, depth: area.depth, centerX: area.centerX, centerZ: area.centerZ, top: -0.03 },
      });
    };
    viewExporterRef.current = exporter;
    return () => { if (viewExporterRef.current === exporter) viewExporterRef.current = null; };
  }, [viewExporterRef]);
  useEffect(() => {
    if (!modelPreviewerRef) return;
    const usableRenderer = () => {
      const renderer = rendererRef.current;
      const { imported, projectId: shownProject } = propsRef.current;
      return renderer instanceof WebGLRenderer && !renderer.getContext().isContextLost() &&
        // Not while parts are still being loaded or flying into place.
        !assemblyAnimationRef.current &&
        (!imported || (sceneModelRef.current === imported && sceneProjectRef.current === shownProject)) ? renderer : undefined;
    };
    const previewer: ModelPreviewer = {
      available: () => usableRenderer() !== undefined,
      drawOpen: onlyWhole => {
        const { imported, bricks: shownBricks, hiddenIds: hidden } = propsRef.current;
        if (!shownBricks.length && !imported?.instances.length) return null;
        if (onlyWhole && hidden?.size) return undefined;
        const renderer = usableRenderer(), scene = sceneRef.current;
        if (!renderer || !scene) return undefined;
        const roots = [brickRootRef.current, importedRootRef.current].filter((root): root is Group => root !== null);
        try { return renderModelPreview(renderer, scene, roots); } catch { return undefined; }
      },
      draw: root => {
        const renderer = usableRenderer(), scene = sceneRef.current;
        if (!renderer || !scene) throw new Error("No 3D view available.");
        // For one drawing it takes the place of the open model, in the same light.
        scene.add(root);
        try { return renderModelPreview(renderer, scene, [root]); } finally { scene.remove(root); }
      },
    };
    modelPreviewerRef.current = previewer;
    return () => { if (modelPreviewerRef.current === previewer) modelPreviewerRef.current = null; };
  }, [modelPreviewerRef]);
  const [renderWarning, setRenderWarning] = useState<string | null>(null);
  const [buildAttempt, setBuildAttempt] = useState(0);
  const [graphicsProfile, setGraphicsProfile] = useState<GraphicsProfile>("standard");
  const [rendererVersion, setRendererVersion] = useState(0);
  const collisions = useCanvasCollisions({
    refs, bricks, imported, projectId, toolMode, warningRefreshRevision, buildAttempt,
    showCollisionWarnings, onShowCollisionWarningsChange,
  });
  const {
    showCollisions, setShowCollisions, collisionNoticeDismissed, closeCollisionPanel, openCollisionPanel, collisionState,
    activeCollisionPairKey, setActiveCollisionPairKey, activeCollisionPair,
  } = collisions;
  const [showConnections, setShowConnections] = useState(true);
  const [toggleToast, setToggleToast] = useState("");
  const [autoSelectOnTap, setAutoSelectOnTap] = useState(true);
  autoSelectOnTapRef.current = autoSelectOnTap;
  const [autoSelectAfterPlacement, setAutoSelectAfterPlacement] = useState(false);
  autoSelectAfterPlacementRef.current = autoSelectAfterPlacement;
  const [selectionGestureMode, setSelectionGestureMode] = useState<SelectionGestureMode>("off");
  const [selectionOperation, setSelectionOperation] = useState<SelectionOperation>("replace");
  const discardSelectionGesture = () => {
    selectionGestureRef.current = null;
    if (selectionMarqueePathRef.current) selectionMarqueePathRef.current.style.display = "none";
  };
  useLayoutEffect(() => {
    if (toolMode !== "select") discardSelectionGesture();
  }, [toolMode]);
  useEffect(() => {
    if (!toggleToast) return;
    const timer = setTimeout(() => setToggleToast(""), 2200);
    return () => clearTimeout(timer);
  }, [toggleToast]);
  const {
    connectionStatus, setConnectionStatus, floatingCount, setFloatingCount, showFloating, setShowFloating,
    refreshFloating, refreshConnections,
  } = useCanvasConnectionStatus({ refs, showFloatingWarnings, onShowFloatingWarningsChange });
  const updateImportedSelection = () => {
    invalidatorRef.current?.();
  };
  const refreshInstructionFocus = () => {
    const reveal = propsRef.current.automaticStepIds && new Set(propsRef.current.automaticStepIds);
    applyInstructionFocus(importedRootRef.current, propsRef.current.instructionFocusIds,
      propsRef.current.instructionHighlightEnabled, propsRef.current.instructionFadePreviousParts, reveal);
    applyInstructionFocus(brickRootRef.current, propsRef.current.instructionFocusIds,
      propsRef.current.instructionHighlightEnabled, propsRef.current.instructionFadePreviousParts, reveal);
    if (softwareSceneRef.current) {
      applySoftwareInstructionFocus(softwareSceneRef.current, propsRef.current.instructionFocusIds,
        propsRef.current.instructionFadePreviousParts);
    }
    invalidatorRef.current?.();
  };
  useLayoutEffect(() => {
    if (displayedProjectRef.current === projectId) return;
    displayedProjectRef.current = projectId;
    resetCanvasForProject({
      refs, camera: { cameraStateRef, cameraReferenceRef }, setConnectionStatus, setFloatingCount,
    });
  }, [projectId]);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  };
  useEffect(() => {
    if (emptyDoubleTapZoomEnabled) return;
    const pending = pendingTapActionRef.current;
    if (pending) window.clearTimeout(pending.timer);
    pendingTapActionRef.current = null;
    previousEmptyTapRef.current = null;
    previousPartTapRef.current = null;
  }, [emptyDoubleTapZoomEnabled]);
  const camera = useCanvasCameraController({
    propsRef,
    cameraRef,
    hostRef,
    axisIndicatorRef: cameraAxisIndicatorRef,
    importedRootRef,
    softwareSceneRef,
    importedOffsetRef,
    importedBoundsRef,
    sceneModelRef,
    sceneProjectRef,
    overlayRef,
    finePositionBasisRef,
    interactionTimeRef,
    invalidate: () => invalidatorRef.current?.(),
  });
  const {
    cameraStateRef, cameraReferenceRef, alignCameraToView, restoreStepCamera, fitCurrentModel, focusPartIds,
    keepSelectionAbove,
  } = camera;
  const showWithSavedView = useSavedView({ enabled: rememberView, projectId, cameraRef, camera });
  useUncoveredSelection(panelOpen, selectedId, keepSelectionAbove);
  const selectionRotationPreview = useSelectionRotationPreview({
    getSelection: () => propsRef.current,
    brickRootRef,
    importedRootRef,
    softwareSceneRef,
    previewRef: rotationPreviewRef,
    controllerRef: rotationPreviewControllerRef,
    invalidate: () => invalidatorRef.current?.(),
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return mountCanvasScene({
      refs, host, cameraStateRef, selectionRotationPreview, darkMode, hideConstructionGround,
      connectionsVisible: showConnections && !hideConnections, setGraphicsProfile, setRendererVersion,
    });
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    const board = scene?.getObjectByName("construction-floor");
    const grid = scene?.getObjectByName("construction-grid");
    if (!scene || !(board instanceof Mesh) || !(board.material instanceof MeshLambertMaterial) ||
      !(grid instanceof LineSegments) || !(grid.material instanceof LineBasicMaterial)) return;
    scene.background = new Color(hideConstructionGround && darkMode ? "#4b5158" : darkMode ? "#111a18" : "#eef1ec");
    board.visible = !hideConstructionGround;
    grid.visible = !hideConstructionGround;
    board.material.color.set(darkMode ? "#1d2b26" : "#e1e6df");
    grid.material.color.set(darkMode ? "#91ad9b" : "#96a99d");
    grid.material.opacity = darkMode ? 0.72 : 0.62;
    invalidatorRef.current?.();
  }, [darkMode, hideConstructionGround]);

  useEffect(() => {
    const previous = placementContextRef.current;
    if (previous.projectId !== projectId) {
      stalePlacementPreviewRef.current = !!placementPreview && placementPreview === previous.preview;
      placementTargetRef.current = null;
      placementMatrixRef.current = null;
    } else if (previous.preview !== placementPreview) {
      stalePlacementPreviewRef.current = false;
      // Turning the part keeps it where it is.
      if (!placementPreview || previous.preview?.part !== placementPreview.part ||
        previous.preview.model.resources !== placementPreview.model.resources) placementTargetRef.current = null;
      placementMatrixRef.current = null;
    }
    placementContextRef.current = { projectId, preview: placementPreview };
  }, [projectId, placementPreview]);

  useEffect(() => { invalidatorRef.current?.(); }, [edgeMode]);

  useEffect(() => {
    rebuildPlacementRoot({
      refs, cameraStateRef, placementPreview, selectedType, selectedColor, selectedColorCode, toolMode, setToggleToast,
    });
  }, [placementPreview, projectId, selectedColor, selectedColorCode, selectedType, toolMode, rendererVersion]);

  useEffect(() => {
    invalidatorRef.current?.();
  }, [viewRotation?.[0], viewRotation?.[1], viewRotation?.[2]]);

  useEffect(() => showJointMarker(refs, jointAxis), [jointAxis, rendererVersion]);

  useEffect(() => {
    invalidatorRef.current?.();
  }, [selectedRotationAnchor?.[0], selectedRotationAnchor?.[1], selectedRotationAnchor?.[2], flexEditingActive, selectedFlexAnchorIndex]);

  useEffect(() => { refreshInstructionFocus(); }, [
    automaticStepIds, instructionFocusIds, instructionHighlightEnabled, instructionFadePreviousParts,
  ]);
  useEffect(() => { invalidatorRef.current?.(); }, [instructionSelectionIds]);
  useEffect(() => { if (viewStepId) restoreStepCamera(); }, [
    viewStepId, viewCamera, automaticStepIds, viewStudioCameraScale,
    viewStudioCameraTarget?.[0], viewStudioCameraTarget?.[1], viewStudioCameraTarget?.[2],
  ]);

  useEffect(() => buildCanvasModel({
    refs, camera, showWithSavedView, imported, projectId, buildAttempt, graphicsProfile, setGraphicsProfile, setRenderWarning, setSceneStatus,
    refreshInstructionFocus, refreshConnections, updateImportedSelection,
  }), [imported, buildAttempt, graphicsProfile, projectId]);

  useEffect(() => {
    rollbackRef.current?.();
    refreshConnections();
  }, [projectId, toolMode]);
  useLayoutEffect(() => {
    const selectionChanged = connectionSelectionRef.current !== selectedId;
    connectionSelectionRef.current = selectedId;
    if (dragRef.current && (dragRef.current.id !== selectedId || sceneModelRef.current !== imported)) rollbackRef.current?.();
    // Pointer selection starts a drag candidate before React commits the new selection.
    if (!dragRef.current || selectionChanged) refreshConnections();
    invalidatorRef.current?.();
  }, [imported, selectedId, projectId]);
  useEffect(() => {
    if (overlayRef.current) {
      overlayRef.current.visible = showConnections && !hideConnections;
      if (hideConnections) {
        overlayRef.current.contacts = [];
        overlayRef.current.previews = [];
        setConnectionStatus(null);
      }
    }
    invalidatorRef.current?.();
  }, [showConnections, hideConnections]);
  useEffect(() => { invalidatorRef.current?.(); }, [showRotationHandles]);
  useCollisionCheck({
    refs, bricks, imported, projectId, warningRefreshRevision, buildAttempt, collisions, setToggleToast,
  });

  useEffect(() => { updateImportedSelection(); }, [selectedId, selectedIds, showCollisions, activeCollisionPair]);
  useEffect(() => { refreshFloating(); }, [bricks, imported, projectId, showFloating, warningRefreshRevision]);

  useEffect(() => {
    rebuildBrickRoot({ refs, bricks, hiddenIds, projectId, refreshInstructionFocus });
  }, [bricks, selectedId, selectedIds, rendererVersion, hiddenIds]);

  useEffect(() => {
    const preview = rotationPreviewRef.current;
    if (preview && (preview.sourceBricks !== bricks || preview.sourceImported !== imported)) {
      rotationPreviewRef.current = null;
    }
  }, [bricks, imported]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return attachCanvasPointerController(host, {
      refs, camera, setConnectionStatus, refreshConnections, updateImportedSelection,
      clearLongPressTimer, discardSelectionGesture,
    });
  }, []);

  const cycleSelectionGestureMode = () => {
    const next: SelectionGestureMode = selectionGestureMode === "off"
      ? "rectangle" : selectionGestureMode === "rectangle" ? "lasso" : "off";
    discardSelectionGesture();
    selectionGestureModeRef.current = next;
    setSelectionGestureMode(next);
    setToggleToast(t(next === "off" ? "selection.region.off"
      : next === "rectangle" ? "selection.region.rectangle" : "selection.region.lasso"));
  };
  const cycleSelectionOperation = () => {
    const next: SelectionOperation = selectionOperation === "replace"
      ? "add" : selectionOperation === "add" ? "subtract" : "replace";
    selectionOperationRef.current = next;
    setSelectionOperation(next);
    setToggleToast(t(next === "replace" ? "selection.operation.replace"
      : next === "add" ? "selection.operation.add" : "selection.operation.subtract"));
  };
  const selectionRegionLabel = t(selectionGestureMode === "off" ? "selection.region.modeOff"
    : selectionGestureMode === "rectangle" ? "selection.region.modeRectangle" : "selection.region.modeLasso");
  const selectionOperationLabel = t(selectionOperation === "replace" ? "selection.operation.replace"
    : selectionOperation === "add" ? "selection.operation.add" : "selection.operation.subtract");
  const compatibilityHint = rendererRef.current instanceof FallbackRenderer && bricks.length > 1200
    ? t("canvas.compatibilityLarge")
    : null;
  const { confirmedPairs, uncertainParts } = useCollisionParts({ bricks, imported, collisionState, t });
  const activePairIndex = activeCollisionPairKey
    ? confirmedPairs.findIndex(pair => pair.key === activeCollisionPairKey)
    : -1;
  const inspectCollisionPair = (pair: typeof confirmedPairs[number]) => {
    setActiveCollisionPairKey(pair.key);
    if (onInspectParts) onInspectParts([pair.a, pair.b]);
    else (onInspectPart ?? onSelect)(pair.a);
    focusPartIds([pair.a, pair.b]);
  };
  const stepCollisionPair = (delta: -1 | 1) => {
    if (!confirmedPairs.length) return;
    const nextIndex = activePairIndex < 0
      ? (delta > 0 ? 0 : confirmedPairs.length - 1)
      : (activePairIndex + delta + confirmedPairs.length) % confirmedPairs.length;
    inspectCollisionPair(confirmedPairs[nextIndex]);
  };
  const floatingIds = [...overlayRef.current?.floating.keys() ?? []];
  const activeFloating = selectedId ? floatingIds.indexOf(selectedId) : -1;
  const showPart = (id: string) => {
    closeCollisionPanel();
    (onInspectPart ?? onSelect)(id);
    focusPartIds([id], noticeHost?.parentElement?.clientHeight);
  };
  if (showPartRef) showPartRef.current = showPart;
  const notices = <>
    {rendererProfileRef.current !== "software" && <CanvasStatus
      sceneStatus={sceneStatus}
      renderWarning={renderWarning}
      compatibilityHint={compatibilityHint}
      t={t}
      onCancelBuild={() => {
        buildControllerRef.current?.abort();
        setSceneStatus(null);
        setRenderWarning(t("canvas.cancelled"));
      }}
      onRetryRender={() => {
        setGraphicsProfile("standard");
        setBuildAttempt(value => value + 1);
      }}
    />}
    {isAndroidBuild() && !muteModelLoadSound && showStartupSoundPrompt &&
      <ModelSoundPrompt onDismiss={() => setShowStartupSoundPrompt(false)} t={t} />}
    {showCollisions && showConstructionControls && (toolMode !== "select" || collisionNoticeDismissed) &&
      !collisionState.pending && confirmedPairs.length > 0 && <CollidingNotice count={collisionState.count}
        onShow={() => {
          openCollisionPanel();
          inspectCollisionPair(confirmedPairs[Math.max(0, activePairIndex)]);
        }} t={t} />}
    {showFloating && floatingCount > 0 && <FloatingNotice count={floatingCount} active={activeFloating}
      onStep={delta => showPart(floatingIds[steppedIndex(floatingIds.length, activeFloating, delta)])} t={t} />}
    {toggleToast && <div role="status" className="canvas-toggle-toast" data-testid="construction-toggle-toast">{toggleToast}</div>}
  </>;
  return <div ref={hostRef} className="builder-canvas" data-testid="canvas-3d" style={{ position: "relative" }}>
    <svg ref={selectionMarqueeSvgRef} className={`selection-marquee${darkMode ? " is-dark" : ""}`}
      aria-hidden="true" data-testid="selection-marquee">
      <path ref={selectionMarqueePathRef} style={{ display: "none" }} />
    </svg>
    {showConstructionControls && toolMode === "view" && <CanvasCameraControls
      darkMode={darkMode}
      toolMode={toolMode}
      statusVisible={noticeHost === undefined && Boolean(sceneStatus || renderWarning || compatibilityHint || showStartupSoundPrompt)}
      panelId={cameraViewsPanelId}
      open={cameraViewsOpen}
      setOpen={setCameraViewsOpen}
      axisIndicatorRef={cameraAxisIndicatorRef}
      alignCamera={alignCameraToView}
      t={t}
    />}
    {rendererProfileRef.current === "software" && <WebglRestartNotice darkMode={darkMode} t={t} />}
    <div className="absolute bottom-2 right-2 z-10">
      <button type="button" data-testid="button-fit-model"
        className="canvas-control-toggle rounded-xl border border-border bg-card/95 text-foreground shadow-sm"
        aria-label={t("canvas.fitModel")}
        title={t("canvas.fitModel")}
        disabled={!bricks.length && !imported?.instances.length}
        onPointerDown={event => event.stopPropagation()}
        onPointerUp={event => event.stopPropagation()}
        onClick={fitCurrentModel}>
        <CONTROL_SYMBOLS.fitModel size={18} aria-hidden="true" />
        <span>{t("canvas.short.fit")}</span>
      </button>
    </div>
    <div ref={rotationAnchorMarkerRef} data-testid="rotation-anchor-marker" aria-hidden="true"
      style={{
        position: "absolute", left: 0, top: 0, zIndex: 5, display: "none",
        width: 20, height: 20, boxSizing: "border-box", borderRadius: "50%",
        border: "2px solid white", background: "rgba(228, 94, 50, 0.88)",
        boxShadow: "0 0 0 2px #9f3823", transform: "translate(-50%, -50%)",
        placeItems: "center", pointerEvents: "none",
      }}>
      <span style={{ width: 4, height: 4, borderRadius: "50%", background: "white" }} />
    </div>
    {colorToolControls}
    {noticeHost ? createPortal(notices, noticeHost) : noticeHost === undefined && notices}
    {showCollisions && !collisionNoticeDismissed && showConstructionControls && !panelOpen && toolMode === "select" &&
      <CanvasCollisionPanel
        state={collisionState}
        confirmedPairs={confirmedPairs}
        activePairIndex={activePairIndex}
        activePairKey={activeCollisionPairKey}
        selectedId={selectedId}
        selectedIds={selectedIds}
        uncertainParts={uncertainParts}
        t={t}
        onStepPair={stepCollisionPair}
        onInspectPair={inspectCollisionPair}
        onSelectUncertain={id => {
          setActiveCollisionPairKey(null);
          (onInspectPart ?? onSelect)(id);
        }}
      />}
    <CanvasInteractionControls
      showConstructionControls={showConstructionControls}
      submodelActions={submodelActions}
      toolMode={toolMode}
      darkMode={darkMode}
      edgeMode={edgeMode}
      onEdgeModeChange={onEdgeModeChange}
      showConnections={showConnections}
      setShowConnections={setShowConnections}
      showCollisions={showCollisions}
      setShowCollisions={setShowCollisions}
      showFloating={showFloating}
      setShowFloating={setShowFloating}
      showRotationHandles={showRotationHandles}
      setShowRotationHandles={onShowRotationHandlesChange}
      autoSelectAfterPlacement={autoSelectAfterPlacement}
      setAutoSelectAfterPlacement={setAutoSelectAfterPlacement}
      selectionGestureMode={selectionGestureMode}
      selectionRegionLabel={selectionRegionLabel}
      cycleSelectionGestureMode={cycleSelectionGestureMode}
      selectionOperation={selectionOperation}
      selectionOperationLabel={selectionOperationLabel}
      cycleSelectionOperation={cycleSelectionOperation}
      groupSelectionOpen={groupSelectionOpen}
      onToggleGroupSelection={onToggleGroupSelection}
      multiSelectOnTap={multiSelectOnTap}
      viewPartSelectionEnabled={viewPartSelectionEnabled && showViewTapToggle}
      setMultiSelectOnTap={setMultiSelectOnTap}
      connectionStatus={connectionStatus}
      autoSelectOnTap={autoSelectOnTap}
      setAutoSelectOnTap={setAutoSelectOnTap}
      setToggleToast={setToggleToast}
      onTurnPlacement={placementPreview ? onTurnPlacement : undefined}
      t={t}
    />
  </div>;
}

export default BuilderCanvas;
