import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { automaticStepCamera } from "./automatic-step-camera";
import { renderView, ViewExportError, type ViewExporter } from "./view-export";
import { type CollisionPair, type CollisionProgress } from "./collision-warning";
import { createCollisionChecker } from "./collision-checker";
import {
  Box3,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three";
import {
  applyInstructionCameraRotation,
  DEFAULT_INSTRUCTION_PHI,
  instructionRotationFromCameraPose,
  refreshProjection, setInstructionCameraMirrorX,
} from "./instruction-camera";
import { applyInstructionFocus, installInstructionFocus } from "./instruction-focus";
import { createImportedGroup, createImportedGroupAsync, SceneBudgetExceeded } from "./imported-scene";
import { prepareGeometry } from "./prepare-geometry";
import { compilePart, reuseGeometryCache, worldMatrix } from "./ldraw-geometry";
import { createLocalBrickEdgeBatches } from "./local-brick-edge-batches";
import { importedSelectionBounds } from "./imported-selection";
import { createSoftwareScene, updateSoftwareScene, previewSoftware, previewSoftwareTranslation, restoreSoftware, applySoftwareInstructionFocus, type SoftwareScene } from "./software-scene";
import { InstanceIndex, instanceIndex } from "./instance-index";
import {
  activeConnections, hasUsableConnections, rememberExistingConnection, snapFlexEndpoint,
} from "../connections/engine";
import { ConnectionOverlay } from "../connections/overlay";
import { partOutlineGeometry } from "./part-outline-geometry";
import type { SelectionOperation } from "./selection-state";
import { drawInstructionOutlines, groupInstructionHighlights, instructionHighlightOccurrences, instructionGroupBounds } from "../instructions/outlines";
import { floatingParts, legacyBrickBounds } from "./floating";
import { stackingBounds } from "./stacking";
import { createBuilderLighting } from "./lighting";
import type { Affine, ImportedModel } from "../formats/types";
import { cameraGesture, type GestureStart, type PointerPoint } from "./camera-gesture";
import { appearanceCode, type PreparedPart } from "../editor/ldraw-editing";
import { resolveColor } from "../formats/colors";
import { SelectionRotationGizmo, type RotationAngles, type RotationHandleLabels } from "./selection-rotation-gizmo";
import { FlexAnchorGizmo } from "./flex-anchor-gizmo";
import { resolveFlexSpecForInstance } from "../flex/detect";
import {
  setWideLineResolution, NORMAL_EDGE_CONTRAST, NORMAL_EDGE_WIDTH_PX,
} from "./wide-lines";
import {
  fitBoundsToView, makeCameraPosition, nextGraphicsProfile,
  softwareWarning, type GraphicsProfile, type ProjectedPoint,
} from "./builder-canvas-utils";
import {
  brickGeometry, disposeImported, disposeMaterial, disposePlacementRoot,
  disposeSceneObjects, setRendererSize,
} from "./builder-canvas-renderer";
import {
  useSelectionRotationPreview, type SelectionRotationPreview,
} from "./selection-rotation-preview";
import { createCanvasPickingController } from "./canvas-picking";
import { createCanvasWheelHandler } from "./canvas-wheel-controller";
import { createCanvasPlacementPreview, PLACEMENT_PREVIEW_ID } from "./canvas-placement-preview";
import { createCanvasEscapeHandler } from "./canvas-keyboard-controller";
import { createCanvasDragPreviewController } from "./canvas-drag-preview";
import { createCanvasRendererController } from "./canvas-renderer-controller";
import { createCanvasConstructionFloor } from "./canvas-construction-floor";
import { createCanvasFlexController } from "./canvas-flex-controller";
import { FallbackRenderer } from "./fallback-renderer";
import { observeCanvasResize } from "./canvas-resize-controller";

import {
  BRICK_DEFINITIONS,
  BRICK_HEIGHT,
  type Brick,
  type Position3,
  type ToolMode,
} from "@/features/editor/model";
import { brickTransformMatrix } from "@/features/editor/brick-transform";
import { importedControlAngles } from "@/features/editor/imported-control-angles";
import { brickConstructionBounds, constructionArea, type ConstructionArea } from "./construction-floor";
import { useI18n } from "@/i18n/I18nProvider";
import { isAndroidBuild } from "@/features/privacy/geometry-consent";
import type { MessageId } from "@/i18n/messages";
import {
  BUILD_SINGLE_TAP_DELAY_MS,
  DOUBLE_TAP_INTERVAL_MS,
  EMPTY_DOUBLE_TAP_ZOOM_FACTOR,
  EMPTY_DOUBLE_TAP_ZOOM_MODES,
  SELECT_LONG_PRESS_DELAY_MS,
} from "./gesture-guide";
import { CONTROL_SYMBOLS } from "./control-symbols";
import {
  initialViewTheta, updateCameraAxisIndicator,
  cameraGroundBasis,
} from "./camera-views";
import { CanvasCameraControls } from "./canvas-camera-controls";
import { CanvasCollisionPanel } from "./canvas-collision-panel";
import { CanvasStatus } from "./canvas-status";
import { CanvasInteractionControls } from "./canvas-interaction-controls";
import { useCanvasCameraController } from "./use-canvas-camera-controller";
import { startAssemblyAnimation, type AssemblyAnimationPart } from "./assembly-animation";
import {
  MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT,
  MODEL_SOUND_AUTOPLAY_CLEARED_EVENT,
  cancelPendingModelSound,
  playSoundEffect,
} from "@/platform/sound-effects";
import type {
  ActiveSelectionGesture, BrickHit, BuilderCanvasProps, DragCandidate, DragMember, LocalizedConnectionStatus,
  PlacementPreviewGeometry, SelectionGestureMode,
} from "./builder-canvas-types";


const EMPTY_HIDDEN: ReadonlySet<string> = new Set();
const MAX_LASSO_POINTS = 256;
const VIEW_TAP_MAX_DURATION_MS = 400;
const PART_TAP_ACTION_DELAY_MS = 520;

export type { RotationPreviewController } from "./selection-rotation-preview";
export { FallbackRenderer } from "./fallback-renderer";
export { fitBoundsToView };

export function BuilderCanvas({
  viewExporterRef,
  showConstructionControls = true,
  showCollisionWarnings,
  onShowCollisionWarningsChange,
  showFloatingWarnings,
  onShowFloatingWarningsChange,
  warningRefreshRevision = 0,
  submodelActions,
  cameraControlsOffset,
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
  viewStepId, automaticStepIds,
  onViewCameraChange,
  finePositionBasisRef,
  instructionFocusIds,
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
  const rotationHandleLabelsRef = useRef(rotationHandleLabels);
  rotationHandleLabelsRef.current = rotationHandleLabels;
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
  const localeRef = useRef(locale);
  const translateRef = useRef(t);
  localeRef.current = locale;
  translateRef.current = t;
  const hostRef = useRef<HTMLDivElement>(null);
  const cameraAxisIndicatorRef = useRef<SVGSVGElement>(null);
  const rotationAnchorMarkerRef = useRef<HTMLDivElement>(null);
  const selectionMarqueeSvgRef = useRef<SVGSVGElement>(null);
  const selectionMarqueePathRef = useRef<SVGPathElement>(null);
  const selectionGestureRef = useRef<ActiveSelectionGesture | null>(null);
  const rotationGizmoRef = useRef<SelectionRotationGizmo | null>(null);
  const flexGizmoRef = useRef<FlexAnchorGizmo | null>(null);
  const rotationPreviewRef = useRef<SelectionRotationPreview | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  const jointMarkerRef = useRef<Group | null>(null);
  const cameraRef = useRef<PerspectiveCamera | null>(null);
  const rendererRef = useRef<WebGLRenderer | FallbackRenderer | null>(null);
  const brickRootRef = useRef<Group | null>(null);
  const importedRootRef = useRef<Group | null>(null);
  const placementRootRef = useRef<Group | Mesh | null>(null);
  const placementIndexRef = useRef<InstanceIndex | null>(null);
  const placementPreviewGeometryRef = useRef<PlacementPreviewGeometry | null>(null);
  const placementPreviewBrickRef = useRef<Brick | null>(null);
  const placementContextRef = useRef({ projectId, preview: placementPreview });
  const placementTargetRef = useRef<Position3 | null>(null);
  const placementMatrixRef = useRef<Affine | null>(null);
  const stalePlacementPreviewRef = useRef(false);
  const placementBottomRef = useRef(0);
  const placementSourceMatrixRef = useRef<Affine | null>(null);
  const sceneModelRef = useRef<ImportedModel | undefined>(undefined);
  const sceneProjectRef = useRef<string | undefined>(undefined);
  const connectionSelectionRef = useRef(selectedId);
  const importedBoundsRef = useRef<Box3 | null>(null);
  const constructionAreaRef = useRef<ConstructionArea>(constructionArea(new Box3()));
  const constructionBoundsRef = useRef(new Box3());
  const refreshConstructionAreaRef = useRef<((candidate?: Box3) => void) | null>(null);
  const softwareSceneRef = useRef<SoftwareScene | undefined>(undefined);
  const importedOffsetRef = useRef(0);
  const instructionOutlineCacheRef = useRef<{
    bricks: Brick[]; imported?: ImportedModel; focus: ReadonlySet<string>; offset: number; boxes: Box3[];
  } | null>(null);
  const interactionTimeRef = useRef(-Infinity);
  const hiddenAppliedRef = useRef<{ root: Group; model: ImportedModel; ids: ReadonlySet<string> } | null>(null);
  useEffect(() => { invalidatorRef.current?.(); }, [hiddenIds]);
  const buildControllerRef = useRef<AbortController | null>(null);
  const assemblyAnimationRef = useRef<(() => void) | null>(null);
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
    if (toolMode !== "view" || !showConstructionControls) setCameraViewsOpen(false);
  }, [toolMode, showConstructionControls]);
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
  const [renderWarning, setRenderWarning] = useState<string | null>(null);
  const [buildAttempt, setBuildAttempt] = useState(0);
  const [graphicsProfile, setGraphicsProfile] = useState<GraphicsProfile>("standard");
  const [rendererVersion, setRendererVersion] = useState(0);
  const rendererProfileRef = useRef<GraphicsProfile>("standard");
  const requestedProfileRef = useRef<GraphicsProfile>("standard");
  const renderingProjectRef = useRef(projectId);
  const replaceRendererRef = useRef<((profile: GraphicsProfile) => void) | null>(null);
  const pendingPreviewRef = useRef<(() => void) | null>(null);
  const rollbackRef = useRef<(() => void) | null>(null);
  const cancelActiveGestureRef = useRef<(() => void) | null>(null);
  const previewBrickRef = useRef<Brick | null>(null);
  const attemptRef = useRef(-1);
  const overlayRef = useRef<ConnectionOverlay | null>(null);
  const [showConnections, setShowConnections] = useState(true);
  const [localShowCollisions, setLocalShowCollisions] = useState(false);
  const showCollisions = showCollisionWarnings ?? localShowCollisions;
  const setShowCollisions = (visible: boolean) => {
    if (showCollisionWarnings === undefined) setLocalShowCollisions(visible);
    onShowCollisionWarningsChange?.(visible);
  };
  const showCollisionsRef = useRef(showCollisions);
  showCollisionsRef.current = showCollisions;
  const [collisionNoticeDismissed, setCollisionNoticeDismissed] = useState(false);
  useEffect(() => {
    setCollisionNoticeDismissed(false);
  }, [showCollisions, bricks, imported, projectId, toolMode]);
  useEffect(() => {
    if (!showCollisions) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-testid='collision-warning']")) return;
      setCollisionNoticeDismissed(true);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [showCollisions]);
  const collisionChecker = useMemo(
    () => createCollisionChecker(),
    [projectId, warningRefreshRevision],
  );
  useEffect(() => () => collisionChecker.dispose(), [collisionChecker]);
  const [collisionState, setCollisionState] = useState<{
    run: number; count: number; pairs: CollisionPair[]; uncertain: boolean; uncertainIds: string[];
    pending: boolean; failed: boolean; progress: CollisionProgress | null;
  }>({ run: 0, count: 0, pairs: [], uncertain: false, uncertainIds: [], pending: false, failed: false, progress: null });
  const collisionRunRef = useRef(0);
  const [activeCollisionPairKey, setActiveCollisionPairKey] = useState<string | null>(null);
  const activeCollisionPair = useMemo<CollisionPair | null>(() => {
    if (!showCollisions || collisionState.pending || !activeCollisionPairKey) return null;
    return collisionState.pairs.find(([a, b]) => JSON.stringify([a, b]) === activeCollisionPairKey) ?? null;
  }, [showCollisions, collisionState.pending, collisionState.pairs, activeCollisionPairKey]);
  const activeCollisionPairRef = useRef<CollisionPair | null>(null);
  activeCollisionPairRef.current = activeCollisionPair;
  useLayoutEffect(() => {
    const run = ++collisionRunRef.current;
    if (overlayRef.current) {
      overlayRef.current.collisions = new Map();
      overlayRef.current.focusedCollisions = new Set();
    }
    setCollisionState({
      run, count: 0, pairs: [], uncertain: false, uncertainIds: [], pending: showCollisions, failed: false,
      progress: showCollisions ? { phase: "preparing", percent: 0 } : null,
    });
    setActiveCollisionPairKey(null);
    invalidatorRef.current?.();
  }, [showCollisions, bricks, imported, projectId, warningRefreshRevision, buildAttempt, collisionChecker]);
  useEffect(() => {
    if (!showCollisions) setActiveCollisionPairKey(null);
  }, [showCollisions]);
  const [toggleToast, setToggleToast] = useState("");
  const [autoSelectOnTap, setAutoSelectOnTap] = useState(true);
  const autoSelectOnTapRef = useRef(true);
  autoSelectOnTapRef.current = autoSelectOnTap;
  const [autoSelectAfterPlacement, setAutoSelectAfterPlacement] = useState(false);
  const autoSelectAfterPlacementRef = useRef(false);
  autoSelectAfterPlacementRef.current = autoSelectAfterPlacement;
  const [multiSelectOnTap, setMultiSelectOnTap] = useState(false);
  const [selectionGestureMode, setSelectionGestureMode] = useState<SelectionGestureMode>("off");
  const selectionGestureModeRef = useRef<SelectionGestureMode>("off");
  const [selectionOperation, setSelectionOperation] = useState<SelectionOperation>("replace");
  const selectionOperationRef = useRef<SelectionOperation>("replace");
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
  const [connectionStatus, setConnectionStatus] = useState<LocalizedConnectionStatus | null>(null);
  const [floatingCount, setFloatingCount] = useState(0);
  const [localShowFloating, setLocalShowFloating] = useState(false);
  const showFloating = showFloatingWarnings ?? localShowFloating;
  const setShowFloating = (visible: boolean) => {
    if (showFloatingWarnings === undefined) setLocalShowFloating(visible);
    onShowFloatingWarningsChange?.(visible);
  };
  const showFloatingRef = useRef(false);
  showFloatingRef.current = showFloating;
  const floatingCacheRef = useRef<{
    projectId: string; revision: number; source: ImportedModel | Brick[]; floor: number; boxes: Map<string, Box3>;
  } | null>(null);
  const refreshFloating = () => {
    const overlay = overlayRef.current, model = propsRef.current.imported;
    if (!overlay) return;
    if (!showFloatingRef.current) {
      overlay.floating = new Map(); setFloatingCount(0);
      invalidatorRef.current?.();
      return;
    }
    if (model && model !== sceneModelRef.current) {
      overlay.floating = new Map(); setFloatingCount(0); return;
    }
    const projectId = propsRef.current.projectId ?? "";
    const revision = propsRef.current.warningRefreshRevision ?? 0;
    const source = model ?? propsRef.current.bricks, floor = model ? -importedOffsetRef.current : 0;
    const cached = floatingCacheRef.current;
    const next = !cached || cached.projectId !== projectId || cached.revision !== revision ||
      cached.source !== source || cached.floor !== floor
      ? {
        projectId, revision, source, floor,
        boxes: floatingParts(model ? stackingBounds(model) : legacyBrickBounds(propsRef.current.bricks), floor),
      }
      : cached;
    floatingCacheRef.current = next;
    overlay.floating = next.boxes;
    setFloatingCount(next.boxes.size);
    invalidatorRef.current?.();
  };
  const refreshConnections = (selectionId?: string | null) => {
    refreshFloating();
    const overlay = overlayRef.current, model = propsRef.current.imported;
    const id = selectionId === undefined ? propsRef.current.selectedId : selectionId;
    if (!overlay) return;
    if (propsRef.current.hideConnections) {
      overlay.contacts = [];
      overlay.previews = [];
      setConnectionStatus(null);
      return;
    }
    if (model !== sceneModelRef.current || sceneProjectRef.current !== propsRef.current.projectId) {
      overlay.contacts = []; overlay.previews = []; setConnectionStatus(null); return;
    }
    overlay.contacts = model && id ? activeConnections(model, id) : [];
    overlay.previews = [];
    const instance = model?.instances.find(value => value.id === id);
    setConnectionStatus(overlay.contacts.length
      ? { id: "canvas.connectionCount", values: { count: overlay.contacts.length } }
      : instance && model
        ? { id: hasUsableConnections(model, instance.id) ? "canvas.noConnection" : "canvas.connectionDataUnavailable" }
        : null);
  };
  const updateImportedSelection = () => {
    invalidatorRef.current?.();
  };
  const invalidatorRef = useRef<(() => void) | null>(null);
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
  const raycasterRef = useRef(new Raycaster());
  const propsRef = useRef({
    darkMode,
    muteModelLoadSound,
    suppressModelLoadAnimation,
    emptyDoubleTapZoomEnabled,
    viewRotation,
    viewCamera, viewStepId, automaticStepIds, viewStudioCameraScale, viewStudioCameraTarget,
    hideConstructionGround, hideConnections, viewPartSelectionEnabled, onViewCameraChange,
    finePositionBasisRef,
    instructionFocusIds,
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
    flexEditingActive,
    selectedFlexAnchorIndex,
    onSelectFlexAnchor,
    onMoveFlexAnchor,
    onFlexEditStart,
    onFlexEditEnd,
  });
  const displayedProjectRef = useRef(projectId);
  useLayoutEffect(() => {
    if (displayedProjectRef.current === projectId) return;
    displayedProjectRef.current = projectId;
    buildControllerRef.current?.abort();
    rollbackRef.current?.();

    if (importedRootRef.current) importedRootRef.current.visible = false;
    if (brickRootRef.current) brickRootRef.current.visible = false;
    softwareSceneRef.current = undefined;
    importedBoundsRef.current = null;
    importedOffsetRef.current = 0;
    constructionBoundsRef.current.makeEmpty();
    instructionOutlineCacheRef.current = null;

    if (placementRootRef.current) {
      sceneRef.current?.remove(placementRootRef.current);
      disposePlacementRoot(placementRootRef.current);
      placementRootRef.current = null;
    }
    placementIndexRef.current = null;
    placementPreviewGeometryRef.current = null;
    placementPreviewBrickRef.current = null;
    placementSourceMatrixRef.current = null;
    placementTargetRef.current = null;
    placementMatrixRef.current = null;

    if (overlayRef.current) {
      overlayRef.current.contacts = [];
      overlayRef.current.previews = [];
      overlayRef.current.floating = new Map();
    }
    setConnectionStatus(null);
    setFloatingCount(0);
    rotationAnchorMarkerRef.current?.style.setProperty("display", "none");

    const cameraState = cameraStateRef.current;
    cameraState.theta = initialViewTheta(propsRef.current.viewStepId);
    cameraState.phi = DEFAULT_INSTRUCTION_PHI;
    const basisRef = propsRef.current.finePositionBasisRef;
    if (basisRef) basisRef.current = cameraGroundBasis(cameraState.theta, cameraState.phi);
    cameraState.distance = 17;
    cameraState.target.set(0, 0, 0);
    cameraReferenceRef.current = {
      theta: cameraState.theta, phi: cameraState.phi, distance: cameraState.distance,
      target: cameraState.target.clone(),
    };
    const camera = cameraRef.current;
    if (camera) makeCameraPosition(camera, cameraState.target, cameraState.theta, cameraState.phi, cameraState.distance);
    refreshConstructionAreaRef.current?.();
    updateImportedSelection();
    invalidatorRef.current?.();
  }, [projectId]);

  const pointersRef = useRef(new Map<number, PointerPoint>());
  const pointerLastRef = useRef(new Map<number, PointerPoint>());
  const gestureStartRef = useRef<GestureStart | null>(null);
  const gesturePairRef = useRef<readonly [number, number] | null>(null);
  const cameraOnlyRef = useRef(false);
  const cameraInteractionStartRef = useRef<{ theta: number; phi: number } | null>(null);
  const dragRef = useRef<DragCandidate | null>(null);
  const clickRef = useRef<{ id: number; start: PointerPoint; moved: boolean; startedAt: number } | null>(
    null,
  );
  const previousPartTapRef = useRef<{ id: string; x: number; y: number; at: number; toolMode: ToolMode } | null>(null);
  const previousEmptyTapRef = useRef<{ x: number; y: number; at: number; projectId?: string } | null>(null);
  const lastRotationOpenRef = useRef<{ id: string; at: number } | null>(null);
  const pendingTapActionRef = useRef<{ timer: number; projectId?: string; action: () => void } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressPointerRef = useRef<number | null>(null);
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
  propsRef.current = {
    darkMode,
    muteModelLoadSound,
    suppressModelLoadAnimation,
    emptyDoubleTapZoomEnabled,
    viewRotation,
    viewCamera, viewStepId, automaticStepIds, viewStudioCameraScale, viewStudioCameraTarget,
    hideConstructionGround, hideConnections, viewPartSelectionEnabled, onViewCameraChange,
    finePositionBasisRef,
    instructionFocusIds,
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
    flexEditingActive,
    selectedFlexAnchorIndex,
    onSelectFlexAnchor,
    onMoveFlexAnchor,
    onFlexEditStart,
    onFlexEditEnd,
  };
  const {
    cameraStateRef,
    cameraReferenceRef,
    alignCameraToView,
    restoreStepCamera,
    fitCurrentModel,
    focusPartIds,
    updateCamera,
  } = useCanvasCameraController({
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
  const selectionRotationPreview = useSelectionRotationPreview({
    getSelection: () => propsRef.current,
    brickRootRef,
    importedRootRef,
    softwareSceneRef,
    previewRef: rotationPreviewRef,
    controllerRef: rotationPreviewControllerRef,
    invalidate: () => invalidatorRef.current?.(),
  });
  const playModelLoadedSound = () => {
    if (!propsRef.current.muteModelLoadSound) playSoundEffect("modelLoaded");
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new Scene();
    scene.background = new Color(hideConstructionGround && darkMode ? "#4b5158" : darkMode ? "#111a18" : "#eef1ec");
    const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
    const overlay = new ConnectionOverlay(host);
    overlay.visible = showConnections && !hideConnections;
    overlayRef.current = overlay;
    const rotationGizmo = new SelectionRotationGizmo(host, {
      onStart: () => {
        selectionRotationPreview.begin();
        propsRef.current.onStartSelectionRotation?.();
      },
      onChange: (axis, deltaDegrees, pivot) => {
        selectionRotationPreview.rotate(axis, deltaDegrees, pivot, importedOffsetRef.current);
        propsRef.current.onChangeSelectionRotation?.(axis, deltaDegrees, pivot, importedOffsetRef.current);
      },
      onEnd: () => {
        propsRef.current.onEndSelectionRotation?.();
        selectionRotationPreview.end();
      },
      onSetAngle: (axis, degrees, pivot) => {
        propsRef.current.onSetSelectionRotation?.(axis, degrees, pivot);
      },
    });
    rotationGizmoRef.current = rotationGizmo;
    const flexController = createCanvasFlexController({
      host,
      scene,
      propsRef,
      importedRootRef,
      importedOffsetRef,
      isWebGLRenderer: () => rendererRef.current instanceof WebGLRenderer,
      invalidate: () => invalidatorRef.current?.(),
      playPlacementSound: () => playSoundEffect("brickPlacement"),
    });
    const { flexGizmo, flexDragPreview, clearFlexDragPreview } = flexController;
    flexGizmoRef.current = flexGizmo;
    const rendererController = createCanvasRendererController({
      host,
      rendererRef,
      rendererProfileRef,
      replaceRendererRef,
      buildControllerRef,
      cancelActiveGesture: () => cancelActiveGestureRef.current?.(),
      createSoftwareRenderer: () => new FallbackRenderer(),
      fallbackAriaLabel: () => translateRef.current("canvas.fallbackAria"),
      setGraphicsProfile,
      setRendererVersion,
    });
    const { recover, removeRenderer, replaceRenderer, isFailedRenderer } = rendererController;
    replaceRenderer("standard");

    scene.add(createBuilderLighting());

    const { refreshConstructionArea } = createCanvasConstructionFloor({
      scene,
      darkMode,
      propsRef,
      constructionBoundsRef,
      constructionAreaRef,
      importedRootRef,
      softwareSceneRef,
      importedOffsetRef,
      sceneModelRef,
      sceneProjectRef,
      invalidate: () => invalidatorRef.current?.(),
    });
    refreshConstructionAreaRef.current = refreshConstructionArea;
    refreshConstructionArea();

    const brickRoot = new Group();
    scene.add(brickRoot);
    sceneRef.current = scene;
    cameraRef.current = camera;
    brickRootRef.current = brickRoot;

    const cameraState = cameraStateRef.current;
    makeCameraPosition(
      camera,
      cameraState.target,
      cameraState.theta,
      cameraState.phi,
      cameraState.distance,
    );
    updateCameraAxisIndicator(cameraAxisIndicatorRef.current, cameraState.theta, cameraState.phi);

    let animationFrame: number | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPixelRatio = -1;
    let lastWebGLRenderer: WebGLRenderer | null = null;
    const syncHiddenImported = () => {
      const root = importedRootRef.current;
      const index = root ? instanceIndex(root) : undefined;
      const hidden = propsRef.current.hiddenIds ?? EMPTY_HIDDEN;
      const applied = hiddenAppliedRef.current;
      if (!index || !root) { hiddenAppliedRef.current = null; return; }
      if (applied && applied.root === root && applied.model === index.model && applied.ids === hidden) return;
      if (applied && applied.root === root) {
        for (const id of applied.ids) if (!hidden.has(id)) index.show(id);
      }
      for (const id of hidden) index.hide(id);
      hiddenAppliedRef.current = { root, model: index.model, ids: hidden };
    };
    let framed: { ids: readonly string[]; aspect: number; bricks: Brick[]; model?: ImportedModel; offset: number } | undefined;
    const invalidate = () => {
      if (animationFrame !== null) return;
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = null;
        const preview = pendingPreviewRef.current;
        pendingPreviewRef.current = null;
        preview?.();
        const interactive = performance.now() - interactionTimeRef.current < 180;
        // Rebuild from the untouched touch-camera state each time: step changes
        // must not accumulate rotations or rebuild thousands of model meshes.
        const state = cameraStateRef.current;
        const { automaticStepIds: ids, bricks, imported } = propsRef.current;
        const offset = importedOffsetRef.current;
        if (!ids) framed = undefined;
        else if (sceneModelRef.current === imported && (framed?.ids !== ids || framed.aspect !== camera.aspect ||
          framed.bricks !== bricks || framed.model !== imported || framed.offset !== offset)) {
          const boxes = new Map<string, Box3>();
          for (const brick of bricks) {
            const box = brickConstructionBounds(brick);
            box.max.y += 0.24;
            boxes.set(brick.id, box);
          }
          const index = importedRootRef.current && instanceIndex(importedRootRef.current);
          const lift = new Vector3(0, offset, 0);
          for (const part of imported?.instances ?? []) {
            const box = index?.bounds(part.id) ?? softwareSceneRef.current?.instanceBounds.get(part.id)?.clone().translate(lift);
            if (box) boxes.set(part.id, box);
          }
          const pose = automaticStepCamera(boxes, ids, camera.aspect, camera.fov);
          if (pose) {
            state.target.copy(pose.target);
            state.theta = pose.theta; state.phi = pose.phi; state.distance = pose.distance;
            if (camera.far < pose.distance * 3) { camera.far = pose.distance * 4; refreshProjection(camera); }
          }
          framed = { ids, aspect: camera.aspect, bricks, model: imported, offset };
        }
        setInstructionCameraMirrorX(camera, false);
        makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
        updateCameraAxisIndicator(cameraAxisIndicatorRef.current, state.theta, state.phi);
        applyInstructionCameraRotation(camera, state.target, propsRef.current.viewRotation);
        const activeRenderer = rendererRef.current;
        if (!activeRenderer || (activeRenderer instanceof WebGLRenderer && isFailedRenderer(activeRenderer))) return;
        if (activeRenderer instanceof WebGLRenderer) {
          const profile = rendererProfileRef.current;
          const ratio = interactive || profile !== "standard" ? 0.85 : Math.min(window.devicePixelRatio || 1, 1.25);
          if (ratio !== lastPixelRatio || lastWebGLRenderer !== activeRenderer) {
            activeRenderer.setPixelRatio(ratio); lastPixelRatio = ratio; lastWebGLRenderer = activeRenderer;
          }
          scene.traverse(object => {
            // Large imports use compact LineSegments rather than wide-edge
            // meshes. Keep these optional edges under the same mode control.
            if (object instanceof LineSegments && object.name === "ldraw:instanced-edges") {
              object.visible = propsRef.current.edgeMode !== "off";
              if (object.material instanceof ShaderMaterial && object.material.uniforms.whiteEdges) {
                object.material.uniforms.whiteEdges.value = propsRef.current.edgeMode === "thin-white";
              }
              return;
            }
            if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh ||
              !(object.material instanceof ShaderMaterial)) return;
            const mode = propsRef.current.edgeMode;
            if (object.userData.legacyEdges && profile === "legacy") {
              object.material.uniforms.lineWidth.value = NORMAL_EDGE_WIDTH_PX;
              object.material.uniforms.edgeOpacity.value = 1;
              object.material.uniforms.edgeColor.value.set(mode === "thin-white" ? "#ffffff" : "#000000");
              object.visible = mode !== "off" && !interactive;
            } else if (!object.userData.legacyEdges && profile === "standard") {
              object.material.uniforms.lineWidth.value = NORMAL_EDGE_WIDTH_PX * ratio;
              object.material.uniforms.edgeContrast.value = NORMAL_EDGE_CONTRAST;
              object.material.uniforms.whiteEdges.value = mode === "thin-white";
              object.visible = mode !== "off";
            } else {
              object.visible = false; // A renderer swap can precede rebuilding local draw batches.
            }
            setWideLineResolution(object.material, activeRenderer.domElement.width, activeRenderer.domElement.height);
          });
          syncHiddenImported();
          // The model may be lifted above the floor for display.
          if (jointMarkerRef.current) jointMarkerRef.current.position.y = importedOffsetRef.current;
          try { activeRenderer.render(scene, camera); }
          catch { recover(activeRenderer); }
        } else {
          activeRenderer.render(
            camera,
            cameraStateRef.current.target,
            previewBrickRef.current ? propsRef.current.bricks.map(brick => brick.id === previewBrickRef.current!.id ? previewBrickRef.current! : brick) : propsRef.current.bricks,
            propsRef.current.selectedId,
            softwareSceneRef.current,
            importedOffsetRef.current,
            interactive,
            propsRef.current.instructionFocusIds,
            constructionAreaRef.current,
            propsRef.current.darkMode,
            placementPreviewGeometryRef.current,
            placementPreviewBrickRef.current,
            propsRef.current.edgeMode,
            propsRef.current.selectedIds,
            propsRef.current.instructionFadePreviousParts,
            propsRef.current.hiddenIds,
            propsRef.current.hideConstructionGround,
            ids,
          );
        }
        // Everything below (and pointer picking) works in screen coordinates.
        setInstructionCameraMirrorX(camera, true);
        let rotationGizmoPivot: Vector3 | null = null;
        const marker = rotationAnchorMarkerRef.current;
        const selectedAnchor = propsRef.current.selectedRotationAnchor;
        const selectedInstance = selectedAnchor && propsRef.current.selectedId
          ? propsRef.current.imported?.instances.find(instance => instance.id === propsRef.current.selectedId)
          : undefined;
        if (marker && selectedAnchor && selectedInstance && sceneModelRef.current === propsRef.current.imported) {
          camera.updateMatrixWorld(true);
          let displayMatrix = selectedInstance.matrix;
          const drag = dragRef.current;
          const draggedMember = drag?.members.find(member => member.id === selectedInstance.id);
          if (drag && draggedMember?.matrix && drag.destination) {
            if (drag.members.length > 1) {
              displayMatrix = [...draggedMember.matrix] as Affine;
              displayMatrix[3] += (drag.destination.x - drag.origin.x) * 20;
              displayMatrix[7] -= (drag.destination.y - drag.origin.y) * 20;
              displayMatrix[11] += (drag.destination.z - drag.origin.z) * 20;
            } else if (drag.connection) {
              displayMatrix = drag.connection.matrix;
            } else if (drag.id === selectedInstance.id) {
              displayMatrix = [...draggedMember.matrix] as Affine;
              displayMatrix[3] = drag.destination.x * 20;
              displayMatrix[7] = -(drag.destination.y - importedOffsetRef.current) * 20;
              displayMatrix[11] = drag.destination.z * 20;
            }
          }
          rotationGizmoPivot = new Vector3(...selectedAnchor)
            .applyMatrix4(worldMatrix(displayMatrix));
          rotationGizmoPivot.y += importedOffsetRef.current;
          const screenPoint = rotationGizmoPivot.clone();
          screenPoint.project(camera);
          if (screenPoint.x >= -1 && screenPoint.x <= 1 &&
            screenPoint.y >= -1 && screenPoint.y <= 1 &&
            screenPoint.z >= -1 && screenPoint.z <= 1) {
            const rectangle = host.getBoundingClientRect();
            marker.style.display = "grid";
            marker.style.left = `${(screenPoint.x + 1) * rectangle.width / 2}px`;
            marker.style.top = `${(1 - screenPoint.y) * rectangle.height / 2}px`;
          } else {
            marker.style.display = "none";
          }
        } else if (marker) {
          marker.style.display = "none";
        }
        const current = propsRef.current;
        const outlineSceneMatches = sceneProjectRef.current === current.projectId && sceneModelRef.current === current.imported;
        overlay.selection = new Set(current.selectedIds?.length ? current.selectedIds : current.selectedId ? [current.selectedId] : []);
        overlay.focusedCollisions = showCollisionsRef.current && activeCollisionPairRef.current
          ? new Set(activeCollisionPairRef.current)
          : new Set();
        overlay.selectionColor = showCollisionsRef.current ? "#00b8d9" : "#e45e32";
        const overlayHidden = current.hiddenIds;
        const outlineBounds = (id: string) => {
          if (overlayHidden?.has(id)) return null;
          const box = !outlineSceneMatches ? null : importedRootRef.current
            ? instanceIndex(importedRootRef.current)?.records.get(id)?.bounds : softwareSceneRef.current?.instanceBounds.get(id);
          if (box) return box;
          const local = brickRootRef.current ? importedSelectionBounds(brickRootRef.current, id) : null;
          return local?.translate(new Vector3(0, -importedOffsetRef.current, 0)) ?? null;
        };
        overlay.draw(camera, importedOffsetRef.current, id => {
          return outlineBounds(id);
        }, (id, boundsOnly) => overlayHidden?.has(id) ? null : partOutlineGeometry(id, outlineSceneMatches ? importedRootRef.current : null, brickRootRef.current,
          outlineSceneMatches ? softwareSceneRef.current : undefined, importedOffsetRef.current, boundsOnly));
        const selectedBounds = new Box3();
        const selectionIds = current.selectedIds?.length
          ? current.selectedIds
          : current.selectedId ? [current.selectedId] : [];
        for (const id of selectionIds) {
          const bounds = outlineBounds(id);
          if (bounds) selectedBounds.union(bounds.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
        }
        const primarySelectionId = current.selectedId && selectionIds.includes(current.selectedId)
          ? current.selectedId : selectionIds[0];
        const primaryBrick = current.bricks.find(brick => brick.id === primarySelectionId);
        const primaryImported = current.imported?.instances.find(instance => instance.id === primarySelectionId);
        const initialRotationAngles: Partial<RotationAngles> | undefined = primaryBrick
          ? { x: primaryBrick.tiltX ?? 0, y: primaryBrick.rotation, z: primaryBrick.tiltZ ?? 0 }
          : primaryImported ? (() => {
            const angles = importedControlAngles(primaryImported);
            return { x: angles.tiltX, y: angles.rotationY, z: angles.tiltZ };
          })() : undefined;
        rotationGizmo.update(
          camera,
          selectedBounds,
          current.toolMode === "select" && selectionIds.length > 0 && !dragRef.current &&
            !!current.onChangeSelectionRotation && !current.flexEditingActive,
          rotationHandleLabelsRef.current,
          rotationGizmoPivot,
          `${current.projectId}\u001e${[...selectionIds].sort().join("\u001f")}`,
          initialRotationAngles,
        );
        const flexTarget = current.flexEditingActive && !dragRef.current && primaryImported
          ? primaryImported
          : null;
        const activeFlexPreview = flexController.getActiveFlexPreview();
        const flexTargetSpec = activeFlexPreview && flexTarget && activeFlexPreview.id === flexTarget.id
          ? activeFlexPreview.spec
          : (flexTarget ? resolveFlexSpecForInstance(current.imported, flexTarget) : null);
        const hostRect = flexTargetSpec ? host.getBoundingClientRect() : null;
        flexGizmo.update(
          camera,
          hostRect?.width ?? host.clientWidth,
          hostRect?.height ?? host.clientHeight,
          flexTargetSpec ? flexTarget!.matrix : null,
          flexTargetSpec?.anchors ?? null,
          current.selectedFlexAnchorIndex ?? 0,
          importedOffsetRef.current,
          translateRef.current("flex.anchorsLabel"),
          translateRef.current("flex.anchorPoint"),
        );
        const focus = propsRef.current.instructionFocusIds;
        if (focus?.size && propsRef.current.instructionHighlightEnabled) {
          const { bricks, imported } = propsRef.current;
          const offset = importedOffsetRef.current;
          let cached = instructionOutlineCacheRef.current;
          if (!cached || cached.bricks !== bricks || cached.imported !== imported || cached.focus !== focus || cached.offset !== offset) {
            const occurrences = instructionHighlightOccurrences(bricks, imported);
            const groups = groupInstructionHighlights(occurrences, focus);
            const importedIds = new Set(imported?.instances.map(part => part.id));
            const boxes = new Map(occurrences.map(part => {
              const box = part.bounds.clone();
              if (importedIds.has(part.id)) box.translate(new Vector3(0, offset, 0));
              else box.max.y += 0.24; // Preserve the preview's existing stud clearance.
              return [part.id, box];
            }));
            cached = { bricks, imported, focus, offset, boxes: instructionGroupBounds(groups, boxes) };
            instructionOutlineCacheRef.current = cached;
          }
          const context = overlay.canvas.getContext("2d");
          if (context) drawInstructionOutlines(context, camera, cached.boxes, overlay.canvas.width, overlay.canvas.height);
        }
        if (interactive) {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(invalidate, 190);
        }
      });
    };
    invalidatorRef.current = invalidate;

    const stopObservingResize = observeCanvasResize({
      host,
      camera,
      selectionGestureRef,
      selectionMarqueeSvgRef,
      selectionMarqueePathRef,
      resizeRenderer: (width, height) => {
        if (rendererRef.current) setRendererSize(rendererRef.current, width, height);
      },
      invalidate,
    });
    invalidate();

    return () => {
      assemblyAnimationRef.current?.();
      assemblyAnimationRef.current = null;
      rotationGizmo.dispose(); if (rotationGizmoRef.current === rotationGizmo) rotationGizmoRef.current = null;
      clearFlexDragPreview();
      flexDragPreview.dispose();
      flexGizmo.dispose(); if (flexGizmoRef.current === flexGizmo) flexGizmoRef.current = null;
      overlay.dispose(); if (overlayRef.current === overlay) overlayRef.current = null;
      stopObservingResize();
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      clearTimeout(settleTimer);
      invalidatorRef.current = null;
      if (importedRootRef.current) {
        scene.remove(importedRootRef.current);
        disposeImported(importedRootRef.current);
        importedRootRef.current = null;
      }
      if (placementRootRef.current) {
        scene.remove(placementRootRef.current);
        disposePlacementRoot(placementRootRef.current);
        placementRootRef.current = null;
      }
      placementIndexRef.current = null;
      placementPreviewGeometryRef.current = null;
      placementPreviewBrickRef.current = null;
      placementSourceMatrixRef.current = null;
      disposeSceneObjects(scene);
      removeRenderer();
      replaceRendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      brickRootRef.current = null;
      refreshConstructionAreaRef.current = null;
    };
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
      placementTargetRef.current = null;
      placementMatrixRef.current = null;
    }
    placementContextRef.current = { projectId, preview: placementPreview };
  }, [projectId, placementPreview]);

  useEffect(() => { invalidatorRef.current?.(); }, [edgeMode]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (placementRootRef.current) {
      scene.remove(placementRootRef.current);
      disposePlacementRoot(placementRootRef.current);
    }
    placementRootRef.current = null;
    placementIndexRef.current = null;
    placementPreviewGeometryRef.current = null;
    placementPreviewBrickRef.current = null;
    placementSourceMatrixRef.current = null;
    placementBottomRef.current = 0;
    if (toolMode !== "build" || stalePlacementPreviewRef.current) {
      invalidatorRef.current?.();
      return;
    }
    const target = placementTargetRef.current ?? cameraStateRef.current.target;
    placementTargetRef.current = { ...target };
    if (placementPreview) {
      try {
        const source = placementPreview.model.instances[0];
        if (!source || source.part.status !== "resolved") throw new Error("Part geometry is unavailable.");
        const colorCode = appearanceCode(selectedColor, selectedColorCode);
        const instance = { ...source, id: PLACEMENT_PREVIEW_ID, colorCode, color: resolveColor(colorCode) };
        const model: ImportedModel = { ...placementPreview.model, instances: [instance] };
        const matrix = placementMatrixRef.current
          ? [...placementMatrixRef.current] as Affine
          : [...source.matrix] as Affine;
        if (!placementMatrixRef.current) {
          matrix[3] = target.x * 20;
          matrix[7] = (placementPreview.bottom - target.y) * 20;
          matrix[11] = target.z * 20;
        }
        placementSourceMatrixRef.current = [...source.matrix] as Affine;
        placementBottomRef.current = placementPreview.bottom;
        placementPreviewGeometryRef.current = {
          surfaces: compilePart(model, source.reference, "16"), matrix, colorCode,
        };
        if (rendererRef.current instanceof WebGLRenderer) {
          const profile = rendererProfileRef.current;
          const root = createImportedGroup(model, profile === "standard" ? undefined : {
            compactFaces: true, edges: profile === "legacy" ? "legacy" : "none",
          });
          const index = new InstanceIndex(root, model);
          index.preview(PLACEMENT_PREVIEW_ID, matrix);
          root.name = "placement-preview";
          root.traverse(object => {
            if (object instanceof Mesh) object.renderOrder = 5;
          });
          scene.add(root);
          placementRootRef.current = root;
          placementIndexRef.current = index;
        }
      } catch (error) {
        setToggleToast(`${placementPreview.part.ldrawId}: ${error instanceof Error ? error.message : String(error)}`);
        placementPreviewGeometryRef.current = null;
      }
    } else {
      const brick: Brick = {
        id: "placement-preview-brick", type: selectedType, color: selectedColor,
        x: target.x, y: target.y, z: target.z, rotation: 0,
      };
      placementPreviewBrickRef.current = brick;
      if (rendererRef.current instanceof WebGLRenderer) {
        const material = new MeshLambertMaterial({
          color: selectedColor,
        });
        const mesh = new Mesh(brickGeometry(selectedType).clone(), material);
        mesh.name = "placement-preview";
        mesh.position.set(target.x, target.y, target.z);
        mesh.renderOrder = 5;
        const profile = rendererProfileRef.current;
        if (profile === "standard" || profile === "legacy") {
          mesh.add(...createLocalBrickEdgeBatches([{ ...brick, x: 0, y: 0, z: 0 }], profile === "legacy"));
        }
        scene.add(mesh);
        placementRootRef.current = mesh;
      }
    }
    invalidatorRef.current?.();
  }, [placementPreview, projectId, selectedColor, selectedColorCode, selectedType, toolMode, rendererVersion]);

  useEffect(() => {
    invalidatorRef.current?.();
  }, [viewRotation?.[0], viewRotation?.[1], viewRotation?.[2]]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !jointAxis) return;
    const point = new Vector3(...jointAxis.point), half = new Vector3(...jointAxis.axis).setLength(3);
    const material = new LineBasicMaterial({ color: "#e0446b", depthTest: false, transparent: true });
    const geometry = new BufferGeometry().setFromPoints([point.clone().sub(half), point.clone().add(half)]);
    const dot = new SphereGeometry(0.18, 12, 8);
    const dotMaterial = new MeshBasicMaterial({ color: "#e0446b", depthTest: false, transparent: true });
    const line = new LineSegments(geometry, material), pivot = new Mesh(dot, dotMaterial);
    pivot.position.copy(point);
    line.renderOrder = pivot.renderOrder = 20;
    const marker = new Group();
    marker.name = "joint-axis";
    marker.add(line, pivot);
    scene.add(marker);
    jointMarkerRef.current = marker;
    invalidatorRef.current?.();
    return () => {
      scene.remove(marker);
      jointMarkerRef.current = null;
      geometry.dispose(); material.dispose(); dot.dispose(); dotMaterial.dispose();
      invalidatorRef.current?.();
    };
  }, [jointAxis, rendererVersion]);

  useEffect(() => {
    invalidatorRef.current?.();
  }, [selectedRotationAnchor?.[0], selectedRotationAnchor?.[1], selectedRotationAnchor?.[2], flexEditingActive, selectedFlexAnchorIndex]);

  useEffect(() => { refreshInstructionFocus(); }, [
    automaticStepIds, instructionFocusIds, instructionHighlightEnabled, instructionFadePreviousParts,
  ]);
  useEffect(() => { if (viewStepId) restoreStepCamera(); }, [
    viewStepId, viewCamera, automaticStepIds, viewStudioCameraScale,
    viewStudioCameraTarget?.[0], viewStudioCameraTarget?.[1], viewStudioCameraTarget?.[2],
  ]);

  useEffect(() => {
    assemblyAnimationRef.current?.();
    assemblyAnimationRef.current = null;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!scene || !camera) return;
    const previousModel = sceneModelRef.current;
    const sameModel = sceneProjectRef.current === projectId && !!imported && previousModel?.originalBytes === imported.originalBytes;
    const previousOffset = importedOffsetRef.current;
    rollbackRef.current?.();
    const retry = attemptRef.current >= 0 && attemptRef.current !== buildAttempt;
    attemptRef.current = buildAttempt;
    const changedProject = renderingProjectRef.current !== projectId;
    renderingProjectRef.current = projectId;
    if (changedProject && !retry &&
      (graphicsProfile !== "standard" || rendererProfileRef.current === "software")) {
      if (rendererProfileRef.current === "software") return;
      setGraphicsProfile("standard");
      return;
    }
    const replace = retry || requestedProfileRef.current !== graphicsProfile ||
      (changedProject && rendererProfileRef.current !== graphicsProfile);
    requestedProfileRef.current = graphicsProfile;
    if (replace) {
      if (importedRootRef.current) {
        scene.remove(importedRootRef.current);
        disposeImported(importedRootRef.current);
        importedRootRef.current = null;
      }
      replaceRendererRef.current?.(graphicsProfile);
    }
    const previous = importedRootRef.current;
    if (imported) reuseGeometryCache(previousModel, imported);
    if (imported && sameModel && !replace) {
      try {
        const index = previous && instanceIndex(previous);
        const software = softwareSceneRef.current;
        if ((index && index.update(imported)) ||
          (rendererRef.current instanceof FallbackRenderer && software && updateSoftwareScene(software, imported))) {
          refreshInstructionFocus();
          sceneModelRef.current = imported;
          const updatedBounds = new Box3();
          if (index) {
            for (const instance of imported.instances) {
              const partBounds = index.bounds(instance.id);
              if (partBounds) updatedBounds.union(partBounds);
            }
          } else if (software) {
            const offset = new Vector3(0, importedOffsetRef.current, 0);
            for (const instance of imported.instances) {
              const partBounds = software.instanceBounds.get(instance.id);
              if (partBounds) updatedBounds.union(partBounds.clone().translate(offset));
            }
          }
          importedBoundsRef.current = updatedBounds.isEmpty() ? null : updatedBounds;
          setSceneStatus(null);
          refreshConstructionAreaRef.current?.();
          if (software) setRenderWarning(softwareWarning(software, localeRef.current, translateRef.current));
          updateImportedSelection();
          refreshConnections();
          return;
        }
      } catch (error) {
        // Replan the scene if an edit makes the previously chosen GPU detail
        // exceed its budget. The index has not mutated its live draws yet.
        if (!(error instanceof SceneBudgetExceeded)) {
          setRenderWarning(translateRef.current("canvas.renderUpdateError", { reason: error instanceof Error ? error.message : String(error) }));
          return;
        }
      }
    }
    const controller = new AbortController();
    buildControllerRef.current = controller;
    setRenderWarning(null);
    setSceneStatus(imported ? translateRef.current("canvas.prepareModel") : null);
    const reduceMotion = typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const build = async () => {
      if (!imported) {
        if (previous) { scene.remove(previous); disposeImported(previous); }
        importedRootRef.current = null; softwareSceneRef.current = undefined;
        importedBoundsRef.current = null; importedOffsetRef.current = 0; sceneModelRef.current = undefined;
        sceneProjectRef.current = projectId;
        if (brickRootRef.current) brickRootRef.current.visible = true;
        updateImportedSelection();
        refreshConnections();
        refreshConstructionAreaRef.current?.();
        return;
      }
      let lastProgress = 0;
      const progress = (stage: MessageId) => (completed: number, total: number) => {
        if (controller.signal.aborted || performance.now() - lastProgress < 80) return;
        lastProgress = performance.now();
        setSceneStatus(translateRef.current("canvas.progress", { stage: translateRef.current(stage), done: completed, total }));
      };
      await prepareGeometry(imported, { signal: controller.signal, onProgress: progress("canvas.geometryStage") });
      let root: Group | null = null, bounds: Box3;
      let software: SoftwareScene | undefined;
      const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
      const maxGeometryBytes = (memory <= 1 ? 32 : memory <= 2 ? 64 : 96) * 1024 * 1024;
      const profile = rendererProfileRef.current;
      if (rendererRef.current instanceof WebGLRenderer && profile !== "software") {
        try {
          root = await createImportedGroupAsync(imported, {
            signal: controller.signal, onProgress: progress("canvas.sceneStage"), maxGeometryBytes,
            viewport: profile,
          });
        } catch (error) {
          if (!(error instanceof SceneBudgetExceeded)) throw error;
          if (controller.signal.aborted) return;
          if (profile !== "legacy-faces") {
            setGraphicsProfile(nextGraphicsProfile(profile));
            return;
          }
        }
      }
      if (root) {
        try {
          new InstanceIndex(root, imported, maxGeometryBytes);
          bounds = new Box3().setFromObject(root);
        } catch (error) { disposeImported(root); throw error; }
      }
      else {
        software = await createSoftwareScene(imported, { signal: controller.signal, onProgress: progress("canvas.compatibilityStage") });
        controller.signal.throwIfAborted();
        if (rendererRef.current instanceof WebGLRenderer) replaceRendererRef.current?.("software");
        bounds = software.bounds.clone();
        setRenderWarning(softwareWarning(software, localeRef.current, translateRef.current));
      }
      if (controller.signal.aborted) { if (root) disposeImported(root); return; }
      if (previous) { scene.remove(previous); disposeImported(previous); }
      importedRootRef.current = null;
      softwareSceneRef.current = software;
      sceneModelRef.current = imported;
      sceneProjectRef.current = projectId;
      if (brickRootRef.current) brickRootRef.current.visible = true;
      if (!bounds.isEmpty()) {
        const offset = sameModel ? previousOffset : Math.max(0, -bounds.min.y);
        if (root) root.position.y = offset;
        importedOffsetRef.current = offset;
        bounds.translate(new Vector3(0, offset, 0));
        importedBoundsRef.current = bounds;
        const rectangle = hostRef.current?.getBoundingClientRect();
        if (rectangle && rectangle.height > 0) {
          camera.aspect = rectangle.width / rectangle.height;
          refreshProjection(camera);
        }
        if (!sameModel) {
          fitBoundsToView(camera, bounds, cameraStateRef.current);
          const state = cameraStateRef.current;
          cameraReferenceRef.current = { distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi };
          if (propsRef.current.viewCamera) restoreStepCamera();
        }
      }
      if (root) { scene.add(root); importedRootRef.current = root; }
      refreshConstructionAreaRef.current?.();
      refreshInstructionFocus();
      updateImportedSelection();
      refreshConnections();
      setSceneStatus(null);
      invalidatorRef.current?.();
      const canAnimateModel = !sameModel && !reduceMotion &&
        !propsRef.current.suppressModelLoadAnimation && imported.instances.length > 20;
      let animationConfigured = false;
      if (canAnimateModel) {
        const index = root ? instanceIndex(root) : undefined;
        const animationParts: AssemblyAnimationPart[] = [];
        for (const instance of imported.instances) {
          const partBounds = index?.records.get(instance.id)?.bounds ?? software?.instanceBounds.get(instance.id);
          if (partBounds && !partBounds.isEmpty()) {
            animationParts.push({ id: instance.id, bottom: partBounds.min.y, matrix: instance.matrix });
          }
        }
        const modelHeight = bounds.isEmpty() ? 0 : bounds.max.y - bounds.min.y;
        let cancelAnimation = () => {};
        cancelAnimation = startAssemblyAnimation(animationParts, {
          onTransform: (id, matrix) => {
            if (index) index.preview(id, matrix, false);
            else if (software) previewSoftwareTranslation(software, id, matrix);
            invalidatorRef.current?.();
          },
          requestFrame: callback => window.requestAnimationFrame(callback),
          cancelFrame: frame => window.cancelAnimationFrame(frame),
          dropDistance: Math.max(2, Math.min(8, modelHeight * 0.12)),
          onStart: () => {
            playModelLoadedSound();
          },
          onComplete: () => {
            if (assemblyAnimationRef.current === cancelAnimation) assemblyAnimationRef.current = null;
          },
        });
        if (animationParts.length) {
          animationConfigured = true;
          assemblyAnimationRef.current = cancelAnimation;
        }
      }
      if (!sameModel && !animationConfigured) {
        if (imported.instances.length <= 20) {
          if (!propsRef.current.muteModelLoadSound) playSoundEffect("brickPlacement");
        } else {
          playModelLoadedSound();
        }
      }
    };
    void build().catch(error => {
      if (controller.signal.aborted) return;
      setSceneStatus(null);
      setRenderWarning(translateRef.current("canvas.buildFailed", { reason: error instanceof Error ? error.message : String(error) }));
    });
    invalidatorRef.current?.();
    return () => {
      controller.abort();
    };
  }, [imported, buildAttempt, graphicsProfile, projectId]);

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
  useEffect(() => {
    const controller = new AbortController();
    const run = collisionRunRef.current;
    if (showCollisions) {
      const offset = sceneModelRef.current && sceneProjectRef.current === projectId ? importedOffsetRef.current : undefined;
      void collisionChecker.check(bricks, imported, controller.signal, offset, progress => {
        if (controller.signal.aborted || collisionRunRef.current !== run) return;
        setCollisionState(current => current.run === run && current.pending ? { ...current, progress } : current);
      }).then(result => {
        if (controller.signal.aborted || collisionRunRef.current !== run) return;
        if (overlayRef.current) overlayRef.current.collisions = result.boxes;
        setActiveCollisionPairKey(currentKey =>
          currentKey && result.pairs.some(([a, b]) => JSON.stringify([a, b]) === currentKey) ? currentKey : null,
        );
        setCollisionState({
          run, count: result.boxes.size, pairs: result.pairs, uncertain: result.uncertain, uncertainIds: result.uncertainIds,
          pending: false, failed: false, progress: null,
        });
        invalidatorRef.current?.();
      }).catch(error => {
        if (!controller.signal.aborted && collisionRunRef.current === run) {
          setActiveCollisionPairKey(null);
          setCollisionState({ run, count: 0, pairs: [], uncertain: true, uncertainIds: [], pending: false, failed: true, progress: null });
          setToggleToast(translateRef.current("canvas.collisionFailedToast"));
          console.error(error);
        }
      });
    }
    return () => controller.abort();
  }, [showCollisions, bricks, imported, projectId, warningRefreshRevision, buildAttempt, collisionChecker]);

  useEffect(() => { updateImportedSelection(); }, [selectedId, selectedIds, showCollisions, activeCollisionPair]);
  useEffect(() => { refreshFloating(); }, [bricks, imported, projectId, showFloating, warningRefreshRevision]);

  useEffect(() => {
    const scene = sceneRef.current;
    const previousRoot = brickRootRef.current;
    if (!scene || !previousRoot) return;
    scene.remove(previousRoot);
    disposeSceneObjects(previousRoot);

    const nextRoot = new Group();
    nextRoot.visible = sceneProjectRef.current === projectId;
    const groups = new Map<string, Brick[]>();
    for (const brick of bricks) {
      if (hiddenIds?.has(brick.id)) continue;
      const key = `${brick.type}|${brick.color.toLowerCase()}`;
      const group = groups.get(key) ?? [];
      group.push(brick);
      groups.set(key, group);
    }

    for (const groupBricks of groups.values()) {
      const first = groupBricks[0];
      const material = new MeshLambertMaterial({ color: first.color });
      const instances = new InstancedMesh(
        // Focus is occurrence-specific; never attach its buffer to the shared cache.
        brickGeometry(first.type)!.clone(),
        material,
        groupBricks.length,
      );
      instances.castShadow = true;
      instances.receiveShadow = true;
      instances.userData.brickIds = groupBricks.map((brick) => brick.id);
      installInstructionFocus(instances);
      instances.name = `brick-group-${first.type}`;
      groupBricks.forEach((brick, index) => {
        instances.setMatrixAt(index, brickTransformMatrix(brick));
      });
      instances.instanceMatrix.needsUpdate = true;
      nextRoot.add(instances);
    }

    const profile = rendererProfileRef.current;
    if (profile === "standard" || profile === "legacy") {
      for (const edgeBatch of createLocalBrickEdgeBatches(bricks.filter(brick => !hiddenIds?.has(brick.id)), profile === "legacy")) nextRoot.add(edgeBatch);
    }


    scene.add(nextRoot);
    brickRootRef.current = nextRoot;
    refreshConstructionAreaRef.current?.();
    refreshInstructionFocus();
    invalidatorRef.current?.();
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
    const {
      makeRay, findBrick, selectionIdsInRegion, rebaseSelectionGesture,
      hideSelectionMarquee, drawSelectionMarquee, projectToPlane,
    } = createCanvasPickingController({
      host,
      propsRef,
      cameraRef,
      raycasterRef,
      brickRootRef,
      importedRootRef,
      softwareSceneRef,
      importedOffsetRef,
      sceneModelRef,
      sceneProjectRef,
      selectionMarqueeSvgRef,
      selectionMarqueePathRef,
    });
    const {
      placementTarget,
      updatePlacementPreview,
      resetPlacementLatch,
    } = createCanvasPlacementPreview({
      propsRef,
      importedOffsetRef,
      placementTargetRef,
      placementPreviewBrickRef,
      placementRootRef,
      placementPreviewGeometryRef,
      placementSourceMatrixRef,
      placementBottomRef,
      placementMatrixRef,
      placementIndexRef,
      overlayRef,
      findBrick,
      projectToPlane,
      setConnectionStatus,
      invalidate: () => invalidatorRef.current?.(),
    });

    const onWheel = createCanvasWheelHandler({
      host,
      cameraRef,
      propsRef,
      getCameraState: () => cameraStateRef.current,
      getCameraReference: () => cameraReferenceRef.current,
      makeRay,
      updateCamera,
    });
    const rollback = (committed = false) => {
      pendingPreviewRef.current = null;
      const drag = dragRef.current;
      if (drag) {
        if (!committed && drag.selectionPreviewed) {
          propsRef.current.onSelectParts?.(drag.startingSelection ?? [], "replace");
        }
        for (const member of drag.members) {
          if (member.matrix) {
            if (importedRootRef.current) instanceIndex(importedRootRef.current)?.restore(member.id);
            if (softwareSceneRef.current) restoreSoftware(softwareSceneRef.current, member.id);
          }
          if (member.brick) applyBrickPreview(member.brick);
        }
      }
      previewBrickRef.current = null;
      dragRef.current = null; clickRef.current = null;
      refreshConstructionAreaRef.current?.();
      if (overlayRef.current) {
        overlayRef.current.contacts = [];
        overlayRef.current.previews = [];
      }
      setConnectionStatus(null);
      updateImportedSelection();
    };
    rollbackRef.current = rollback;
    const applyBrickPreview = (brick: Brick) => {
      const dummy = new Object3D();
      dummy.position.set(brick.x, brick.y, brick.z);
      dummy.rotation.set((brick.tiltX ?? 0) * Math.PI / 180, brick.rotation * Math.PI / 180, (brick.tiltZ ?? 0) * Math.PI / 180, "XYZ");
      dummy.updateMatrix();
      for (const child of brickRootRef.current?.children ?? []) {
        if (child instanceof InstancedMesh) {
          const index = (child.userData.brickIds as string[]).indexOf(brick.id);
          if (index >= 0) { child.setMatrixAt(index, dummy.matrix); child.instanceMatrix.needsUpdate = true; child.boundingSphere = null; }
        }
      }
    };
    const {
      resolveDrag,
      updateNativeDragSelection,
      queuePreview,
    } = createCanvasDragPreviewController({
      propsRef,
      importedOffsetRef,
      importedRootRef,
      softwareSceneRef,
      dragRef,
      pendingPreviewRef,
      previewBrickRef,
      interactionTimeRef,
      overlayRef,
      findBrick,
      applyBrickPreview,
      refreshConstructionArea: candidate => refreshConstructionAreaRef.current?.(candidate),
      updateImportedSelection,
      setConnectionStatus,
      invalidate: () => invalidatorRef.current?.(),
    });
    const flushPendingTap = () => {
      const pending = pendingTapActionRef.current;
      if (!pending) return;
      window.clearTimeout(pending.timer);
      pendingTapActionRef.current = null;
      if (propsRef.current.projectId === pending.projectId) pending.action();
    };
    const placementOptions = (destination: Position3 | null) => {
      const options = {
        ...(!autoSelectAfterPlacementRef.current ? { stayInBuildMode: true } : {}),
        ...(destination && Math.abs(destination.y) < 0.01 ? { floorSnap: true } : {}),
      };
      return Object.keys(options).length ? options : undefined;
    };
    const placeAtCanvasPoint = (point: PointerPoint) => {
      if (propsRef.current.toolMode !== "build" || propsRef.current.emptyDoubleTapZoomEnabled === false) return false;
      const destination = projectToPlane(point, 0);
      if (!destination) return false;
      const transform = updatePlacementPreview(destination);
      propsRef.current.onPlace(
        { ...destination, y: destination.y - importedOffsetRef.current },
        transform,
        placementOptions(destination),
      );
      resetPlacementLatch();
      return true;
    };
    const openRotationControls = (id: string) => {
      const now = performance.now();
      const previous = lastRotationOpenRef.current;
      if (previous?.id === id && now - previous.at < 800) return;
      lastRotationOpenRef.current = { id, at: now };
      if (propsRef.current.onOpenRotationControls) propsRef.current.onOpenRotationControls(id);
      else propsRef.current.onSelect(id);
    };
    const startGesture = () => {
      clearLongPressTimer();
      longPressPointerRef.current = null;
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      const ids = [...pointersRef.current.keys()];
      if (ids.length < 2) {
        gestureStartRef.current = null;
        gesturePairRef.current = null;
        return;
      }
      gesturePairRef.current = [ids[0], ids[1]];
      cameraOnlyRef.current = true;
      const cameraState = cameraStateRef.current;
      cameraInteractionStartRef.current = { theta: cameraState.theta, phi: cameraState.phi };
      gestureStartRef.current = {
        points: [pointersRef.current.get(ids[0])!, pointersRef.current.get(ids[1])!],
        camera: { ...cameraState, target: cameraState.target.clone() },
      };
      rollback();
      clickRef.current = null;
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      flushPendingTap();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (rotationGizmoRef.current?.isDragging || flexGizmoRef.current?.dragging) return;
      // Overlay form controls (especially the range slider) must keep their
      // pointer gestures instead of starting a camera drag on the canvas host.
      if (event.target instanceof Element && event.target.closest("button, input, select, textarea, .canvas-collision-status, [data-canvas-overlay]")) return;
      assemblyAnimationRef.current?.();
      assemblyAnimationRef.current = null;
      event.preventDefault();
      host.setPointerCapture(event.pointerId);
      const point = { x: event.clientX, y: event.clientY };
      pointersRef.current.set(event.pointerId, point);
      pointerLastRef.current.set(event.pointerId, point);
      if (pointersRef.current.size > 1) {
        if (!gesturePairRef.current) startGesture();
        return;
      }

      const cameraState = cameraStateRef.current;
      cameraInteractionStartRef.current = { theta: cameraState.theta, phi: cameraState.phi };
      clickRef.current = { id: event.pointerId, start: point, moved: false, startedAt: performance.now() };
      const current = propsRef.current;
      if (current.colorToolMode) {
        dragRef.current = null;
        selectionGestureRef.current = null;
        hideSelectionMarquee();
        clearLongPressTimer();
        previousPartTapRef.current = null;
        previousEmptyTapRef.current = null;
        if (pendingTapActionRef.current) {
          window.clearTimeout(pendingTapActionRef.current.timer);
          pendingTapActionRef.current = null;
        }
        return;
      }
      const hit = current.toolMode === "view" ? null : findBrick(point);
      if (current.toolMode === "build") {
        resetPlacementLatch();
        updatePlacementPreview(placementTarget(point));
      }
      if (current.toolMode === "select" && selectionGestureModeRef.current !== "off" && !hit) {
        const rectangle = host.getBoundingClientRect();
        const camera = cameraRef.current;
        if (!camera) return;
        camera.updateWorldMatrix(true, false);
        const start = { x: point.x - rectangle.left, y: point.y - rectangle.top };
        const operation = event.altKey ? "subtract"
          : event.shiftKey || event.ctrlKey || event.metaKey ? "add"
            : selectionOperationRef.current;
        const gesture: ActiveSelectionGesture = {
          pointerId: event.pointerId,
          mode: selectionGestureModeRef.current,
          operation,
          start,
          points: [start],
          camera: camera.clone(),
          viewportWidth: rectangle.width,
          viewportHeight: rectangle.height,
          viewportLeft: rectangle.left,
          viewportTop: rectangle.top,
        };
        selectionGestureRef.current = gesture;
        clickRef.current.moved = true;
        cameraInteractionStartRef.current = null;
        clearLongPressTimer();
        previousPartTapRef.current = null;
        previousEmptyTapRef.current = null;
        if (pendingTapActionRef.current) {
          window.clearTimeout(pendingTapActionRef.current.timer);
          pendingTapActionRef.current = null;
        }
        drawSelectionMarquee(gesture, start);
        return;
      }
      if (current.toolMode === "select") {
        if (hit) {
          const alreadySelected = current.selectedIds?.includes(hit.id) ?? false;
          const selectionMember = alreadySelected || current.selectedId === hit.id;
          if (!alreadySelected && !current.multiSelectOnTap) current.onSelect(hit.id);
          const brick = current.bricks.find((item) => item.id === hit.id);
          const instance = current.imported?.instances.find(item => item.id === hit.id);
          const origin = brick ? { x: brick.x, y: brick.y, z: brick.z } :
            instance ? { x: instance.matrix[3] / 20, y: -instance.matrix[7] / 20 + importedOffsetRef.current, z: instance.matrix[11] / 20 } : null;
          if (origin) {
            const requestedIds = current.selectedIds?.includes(hit.id) ? current.selectedIds : [hit.id];
            const moveIds = new Set(requestedIds);
            const members: DragMember[] = [
              ...current.bricks.filter(item => moveIds.has(item.id)).map(item => ({ id: item.id, brick: item })),
              ...(current.imported?.instances ?? []).filter(item => moveIds.has(item.id))
                .map(item => ({ id: item.id, matrix: [...item.matrix] as Affine })),
            ];
            if (!members.some(member => member.id === hit.id)) {
              members.push(brick
                ? { id: brick.id, brick }
                : { id: instance!.id, matrix: [...instance!.matrix] as Affine });
            }
            if (instance && current.imported) rememberExistingConnection(current.imported, instance.id);
            dragRef.current = {
              id: hit.id,
              pointerId: event.pointerId,
              start: point,
              origin,
              moved: false,
              destination: null,
              matrix: instance?.matrix,
              importedAtStart: instance ? current.imported : undefined,
              planeStart: projectToPlane(point, origin.y),
              grabOffset: { x: origin.x - hit.point.x, z: origin.z - hit.point.z },
              members,
              startingSelection: [...requestedIds],
            };
            if (!current.multiSelectOnTap) refreshConnections(hit.id);
          }
          if (selectionMember || !current.multiSelectOnTap) {
            const pointerId = event.pointerId;
            const partId = hit.id;
            const projectAtPress = current.projectId;
            clearLongPressTimer();
            longPressTimerRef.current = window.setTimeout(() => {
              longPressTimerRef.current = null;
              const latest = propsRef.current;
              const click = clickRef.current;
              if (!pointersRef.current.has(pointerId) || latest.projectId !== projectAtPress ||
                  latest.toolMode !== "select" || click?.id !== pointerId || click.moved) return;
              const ids = latest.selectedIds?.length
                ? latest.selectedIds
                : latest.selectedId ? [latest.selectedId] : [];
              if (!ids.includes(partId)) return;
              longPressPointerRef.current = pointerId;
              click.moved = true;
              rollback();
              dragRef.current = null;
              previousPartTapRef.current = null;
              previousEmptyTapRef.current = null;
              if (pendingTapActionRef.current) {
                window.clearTimeout(pendingTapActionRef.current.timer);
                pendingTapActionRef.current = null;
              }
              latest.onLongPressSelected?.(ids, point);
            }, SELECT_LONG_PRESS_DELAY_MS);
          }
        } else {
          dragRef.current = null;
        }
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!pointersRef.current.has(event.pointerId)) {
        if (propsRef.current.toolMode === "build" && !propsRef.current.colorToolMode) {
          updatePlacementPreview(placementTarget({ x: event.clientX, y: event.clientY }));
        }
        return;
      }
      event.preventDefault();
      const previous = pointerLastRef.current.get(event.pointerId);
      const currentPoint = { x: event.clientX, y: event.clientY };
      pointerLastRef.current.set(event.pointerId, currentPoint);
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointersRef.current.size >= 2) {
        const start = gestureStartRef.current;
        const pair = gesturePairRef.current;
        if (!start || !pair) {
          startGesture();
          return;
        }
        if (!pair.includes(event.pointerId)) return;
        const rect = host.getBoundingClientRect();
        const next = cameraGesture(start, [pointersRef.current.get(pair[0])!, pointersRef.current.get(pair[1])!],
          { width: rect.width, height: rect.height, fov: cameraRef.current!.fov,
            rotation: propsRef.current.viewRotation });
        updateCamera(next.theta, next.phi, next.distance, next.target);
        return;
      }
      const selectionGesture = selectionGestureRef.current;
      if (selectionGesture?.pointerId === event.pointerId) {
        const rectangle = host.getBoundingClientRect();
        rebaseSelectionGesture(selectionGesture, rectangle);
        const point = { x: currentPoint.x - rectangle.left, y: currentPoint.y - rectangle.top };
        const click = clickRef.current;
        if (click && Math.hypot(event.clientX - click.start.x, event.clientY - click.start.y) > 5) click.moved = true;
        if (selectionGesture.mode === "rectangle") {
          selectionGesture.points = [selectionGesture.start, point];
        } else {
          const previous = selectionGesture.points.at(-1) ?? selectionGesture.start;
          if (Math.hypot(point.x - previous.x, point.y - previous.y) >= 3) {
            if (selectionGesture.points.length >= MAX_LASSO_POINTS) {
              const points = selectionGesture.points;
              selectionGesture.points = points.filter((_, index) =>
                index === 0 || index % 2 === 0 || index === points.length - 1);
            }
            selectionGesture.points.push(point);
          }
        }
        drawSelectionMarquee(selectionGesture, point);
        return;
      }
      if (longPressPointerRef.current === event.pointerId) return;
      // A remaining finger must not resume the part action or orbit after takeover.
      if (cameraOnlyRef.current) return;
      const click = clickRef.current;
      if (
        click?.id === event.pointerId &&
        Math.hypot(event.clientX - click.start.x, event.clientY - click.start.y) > 5
      ) {
        click.moved = true;
        clearLongPressTimer();
      }
      // A single finger belongs exclusively to the part in build mode.
      // Camera navigation remains available through two-finger gestures.
      if (propsRef.current.toolMode === "build" && !propsRef.current.colorToolMode) {
        updatePlacementPreview(placementTarget(currentPoint));
        return;
      }

      const start = dragRef.current;
      if (
        start &&
        start.pointerId === event.pointerId &&
        propsRef.current.toolMode === "select"
      ) {
        const dx = event.clientX - start.start.x;
        const dy = event.clientY - start.start.y;
        if (Math.hypot(dx, dy) > 5) start.moved = true;
        if (start.moved) {
          const destination = projectToPlane(
            { x: event.clientX, y: event.clientY },
            start.origin.y,
          );
          if (destination) {
            start.pointer = currentPoint;
            start.destination = {
              x: start.origin.x + destination.x - (start.planeStart?.x ?? start.origin.x),
              y: start.origin.y,
              z: start.origin.z + destination.z - (start.planeStart?.z ?? start.origin.z),
            };
            if (start.members.length > 1) {
              const current = propsRef.current;
              const importedBounds = current.imported ? stackingBounds(current.imported) : undefined;
              const touchesFloor = start.members.some(member => {
                if (member.brick) return Math.abs(brickConstructionBounds(member.brick).min.y) < 0.05;
                const bounds = importedBounds?.get(member.id);
                return !!bounds && Math.abs(bounds.min.y + importedOffsetRef.current) < 0.05;
              });
              const step = touchesFloor ? 1 : 0.5;
              start.destination.x = start.origin.x + Math.round((start.destination.x - start.origin.x) / step) * step;
              start.destination.z = start.origin.z + Math.round((start.destination.z - start.origin.z) / step) * step;
              start.needsSnap = false;
            } else {
              start.needsSnap = true;
            }
            queuePreview(start);
          }
          return;
        }
      }

      if (!start) {
        const deltaX = previous ? currentPoint.x - previous.x : 0;
        const deltaY = previous ? currentPoint.y - previous.y : 0;
        const cameraState = cameraStateRef.current;
        updateCamera(
          cameraState.theta + deltaX * 0.008,
          cameraState.phi - deltaY * 0.006,
          cameraState.distance,
        );
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!pointersRef.current.has(event.pointerId)) return;
      const point = { x: event.clientX, y: event.clientY };
      const current = propsRef.current;
      const click = clickRef.current;
      const longPressHandled = longPressPointerRef.current === event.pointerId;
      const activeSelectionGesture = selectionGestureRef.current;
      const selectionModeChanged = activeSelectionGesture &&
        (current.toolMode !== "select" || selectionGestureModeRef.current !== activeSelectionGesture.mode);
      if (selectionModeChanged) discardSelectionGesture();
      const isSelectionGesture = !cameraOnlyRef.current &&
        !selectionModeChanged && activeSelectionGesture?.pointerId === event.pointerId;
      clearLongPressTimer();
      if (isSelectionGesture && activeSelectionGesture) {
        const rectangle = host.getBoundingClientRect();
        rebaseSelectionGesture(activeSelectionGesture, rectangle);
        const end = { x: point.x - rectangle.left, y: point.y - rectangle.top };
        if (activeSelectionGesture.mode === "lasso") {
          const previous = activeSelectionGesture.points.at(-1) ?? activeSelectionGesture.start;
          if (Math.hypot(end.x - previous.x, end.y - previous.y) > 1) {
            if (activeSelectionGesture.points.length >= MAX_LASSO_POINTS) {
              const points = activeSelectionGesture.points;
              activeSelectionGesture.points = points.filter((_, index) =>
                index === 0 || index % 2 === 0 || index === points.length - 1);
            }
            activeSelectionGesture.points.push(end);
          }
        } else {
          activeSelectionGesture.points = [activeSelectionGesture.start, end];
        }
        const moved = activeSelectionGesture.mode === "lasso"
          ? activeSelectionGesture.points.some(point =>
            Math.hypot(point.x - activeSelectionGesture.start.x, point.y - activeSelectionGesture.start.y) > 5)
          : Math.hypot(end.x - activeSelectionGesture.start.x, end.y - activeSelectionGesture.start.y) > 5;
        if (moved) current.onSelectParts?.(selectionIdsInRegion(activeSelectionGesture), activeSelectionGesture.operation);
        else current.onSelect(null);
        selectionGestureRef.current = null;
        hideSelectionMarquee();
      }
      const stationaryTap = !isSelectionGesture && pointersRef.current.size === 1 && !cameraOnlyRef.current &&
        !longPressHandled && !!click && !click.moved &&
        performance.now() - click.startedAt < VIEW_TAP_MAX_DURATION_MS;
      const physicalTapHit = stationaryTap ? findBrick(point) : null;
      const tapHit = !current.colorToolMode && stationaryTap &&
        (current.toolMode !== "view" || autoSelectOnTapRef.current)
        ? physicalTapHit : null;
      let suppressTapAction = longPressHandled || Boolean(isSelectionGesture);
      const emptyTapActionsEnabled = current.emptyDoubleTapZoomEnabled !== false;
      const emptyZoomMode = EMPTY_DOUBLE_TAP_ZOOM_MODES.has(current.toolMode);
      const buildEmptyTap = current.toolMode === "build" && emptyTapActionsEnabled;
      if (current.colorToolMode) {
        if (stationaryTap && physicalTapHit) current.onColorToolTap?.(physicalTapHit.id);
        previousPartTapRef.current = null;
        previousEmptyTapRef.current = null;
        suppressTapAction = true;
      } else if (
        stationaryTap &&
        !physicalTapHit &&
        emptyTapActionsEnabled &&
        (emptyZoomMode || buildEmptyTap)
      ) {
        const now = performance.now();
        const previousTap = previousEmptyTapRef.current;
        const sameProject = !!previousTap && previousTap.projectId === current.projectId;
        const isDoubleTap = sameProject && now - previousTap.at <= DOUBLE_TAP_INTERVAL_MS &&
          Math.hypot(point.x - previousTap.x, point.y - previousTap.y) <= 48;
        previousPartTapRef.current = null;
        if (isDoubleTap) {
          previousEmptyTapRef.current = null;
          if (pendingTapActionRef.current) {
            window.clearTimeout(pendingTapActionRef.current.timer);
            pendingTapActionRef.current = null;
          }
          if (current.toolMode === "build") {
            placeAtCanvasPoint(point);
          } else {
            const state = cameraStateRef.current;
            updateCamera(state.theta, state.phi, state.distance / EMPTY_DOUBLE_TAP_ZOOM_FACTOR);
            current.onViewCameraChange?.({
              theta: state.theta, phi: state.phi, distance: state.distance, target: state.target.toArray(),
              referenceDistance: cameraReferenceRef.current.distance,
              referenceTarget: cameraReferenceRef.current.target.toArray(),
            });
          }
          suppressTapAction = true;
        } else {
          previousEmptyTapRef.current = { x: point.x, y: point.y, at: now, projectId: current.projectId };
          if (current.toolMode === "build") {
            const projectAtTap = current.projectId;
            const timer = window.setTimeout(() => {
              if (pendingTapActionRef.current?.timer !== timer) return;
              pendingTapActionRef.current = null;
              previousEmptyTapRef.current = null;
              if (propsRef.current.projectId !== projectAtTap) return;
              placeAtCanvasPoint(point);
            }, BUILD_SINGLE_TAP_DELAY_MS);
            pendingTapActionRef.current = {
              timer,
              projectId: projectAtTap,
              action: () => { placeAtCanvasPoint(point); },
            };
            suppressTapAction = true;
          }
        }
      } else if (tapHit && stationaryTap) {
        previousEmptyTapRef.current = null;
        const previousTap = previousPartTapRef.current;
        const now = performance.now();
        const isDoubleTap = previousTap?.id === tapHit.id &&
          now - previousTap.at <= DOUBLE_TAP_INTERVAL_MS &&
          Math.hypot(point.x - previousTap.x, point.y - previousTap.y) <= 48;
        if (isDoubleTap && current.toolMode === "select" && !current.multiSelectOnTap && previousTap?.toolMode === "select") {
          if (pendingTapActionRef.current) {
            window.clearTimeout(pendingTapActionRef.current.timer);
            pendingTapActionRef.current = null;
          }
          previousPartTapRef.current = null;
          rollback();
          dragRef.current = null;
          openRotationControls(tapHit.id);
          suppressTapAction = true;
        } else if (isDoubleTap) {
          // In View/Build/Delete, a double tap has no second action. A pending
          // Build tap is completed once, then the second tap is discarded.
          if (current.toolMode === "build") flushPendingTap();
          previousPartTapRef.current = null;
          suppressTapAction = true;
        } else {
          flushPendingTap();
          previousPartTapRef.current = { id: tapHit.id, x: point.x, y: point.y, at: now, toolMode: current.toolMode };
          if (current.toolMode === "build") {
            const brick = current.bricks.find(item => item.id === tapHit.id);
            const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, tapHit.point.y);
            const destination = projectToPlane(point, y);
            if (destination) {
              const adjusted = { ...destination, y: destination.y - importedOffsetRef.current };
              const projectAtTap = current.projectId;
              const timer = window.setTimeout(() => {
                if (pendingTapActionRef.current?.timer !== timer) return;
                pendingTapActionRef.current = null;
                previousPartTapRef.current = null;
                if (propsRef.current.projectId !== projectAtTap) return;
                updatePlacementPreview(destination);
                propsRef.current.onPlace(adjusted, undefined, placementOptions(destination));
              }, PART_TAP_ACTION_DELAY_MS);
              pendingTapActionRef.current = {
                timer, projectId: projectAtTap,
                action: () => {
                  updatePlacementPreview(destination);
                  propsRef.current.onPlace(adjusted, undefined, placementOptions(destination));
                },
              };
              suppressTapAction = true;
            }
          }
        }
      } else {
        previousEmptyTapRef.current = null;
        if (previousPartTapRef.current) {
          previousPartTapRef.current = null;
          flushPendingTap();
        }
      }
      if (current.onViewCameraChange && cameraInteractionStartRef.current && (click?.moved || cameraOnlyRef.current)) {
        const state = cameraStateRef.current, reference = cameraReferenceRef.current;
        const start = cameraInteractionStartRef.current;
        const rotated = !!start && (Math.abs(state.theta - start.theta) > 0.000001 || Math.abs(state.phi - start.phi) > 0.000001);
        const rotation = rotated
          ? instructionRotationFromCameraPose(state.theta, state.phi, current.viewRotation, reference.theta, reference.phi)
          : undefined;
        current.onViewCameraChange({
          theta: rotated ? reference.theta : state.theta,
          phi: rotated ? reference.phi : state.phi,
          distance: state.distance, target: state.target.toArray(),
          referenceDistance: reference.distance, referenceTarget: reference.target.toArray(),
        }, rotation);
        cameraInteractionStartRef.current = null;
      }
      if (!suppressTapAction && pointersRef.current.size === 1 && !cameraOnlyRef.current) {
        const drag = dragRef.current;
        if (drag?.pointerId === event.pointerId && drag.moved) {
          resolveDrag(drag);
          if (drag.destination) {
            updateNativeDragSelection(drag);
            const delta = {
              x: drag.destination.x - drag.origin.x,
              y: drag.destination.y - drag.origin.y,
              z: drag.destination.z - drag.origin.z,
            };
            const destination = { ...drag.destination, y: drag.destination.y - (drag.matrix ? importedOffsetRef.current : 0) };
            const changed = drag.members.length > 1
              ? Math.abs(delta.x) > 1e-10 || Math.abs(delta.y) > 1e-10 || Math.abs(delta.z) > 1e-10
              : drag.destination.x !== drag.origin.x || drag.destination.y !== drag.origin.y || drag.destination.z !== drag.origin.z ||
                !!drag.connection?.matrix.some((value, i) => value !== drag.matrix?.[i]);
            const transform = drag.connection?.matrix;
            const groupIds = drag.members.map(member => member.id);
            rollback(true);
            if (changed) {
              if (groupIds.length > 1 && current.onMoveGroup) current.onMoveGroup(groupIds, delta);
              else current.onMove(drag.id, destination, transform);
            }
          }
        } else if (current.toolMode === "build" && click) {
          const hit = findBrick(point);
          let destination: Position3 | null = null;
          if (hit) {
            const brick = current.bricks.find((item) => item.id === hit.id);
            const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, hit.point.y);
            destination = projectToPlane(point, y);
          } else {
            destination = projectToPlane(point, 0);
          }
          if (destination) {
            const transform = updatePlacementPreview(destination);
            current.onPlace({ ...destination, y: destination.y - importedOffsetRef.current }, transform, placementOptions(destination));
            resetPlacementLatch();
          }
        } else if (current.toolMode === "delete" && click && !click.moved) {
          const hit = findBrick(point);
          if (hit) current.onSelect(hit.id);
        } else if (current.toolMode === "select" && click && !click.moved &&
          (!drag || (current.multiSelectOnTap && !drag.moved))) {
          const hit = findBrick(point);
          if (current.multiSelectOnTap) current.onToggleSelection?.(hit?.id ?? null);
          else current.onSelect(hit?.id ?? null);
        } else if (
          current.toolMode === "view" &&
          current.viewPartSelectionEnabled &&
          autoSelectOnTapRef.current &&
          click &&
          !click.moved &&
          performance.now() - click.startedAt < VIEW_TAP_MAX_DURATION_MS
        ) {
          const hit = findBrick(point);
          if (hit) current.onViewPartTap?.(hit.id);
        }
      }

      pointersRef.current.delete(event.pointerId);
      pointerLastRef.current.delete(event.pointerId);
      clickRef.current = null;
      if (longPressHandled) longPressPointerRef.current = null;
      cameraInteractionStartRef.current = null;
      if (gesturePairRef.current?.includes(event.pointerId)) startGesture();
      if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
      if (pointersRef.current.size === 0) dragRef.current = null;
      if (host.hasPointerCapture(event.pointerId)) {
        host.releasePointerCapture(event.pointerId);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      // Releasing capture after a completed pointerup emits this too. That is
      // not a cancellation and must not clear newly verified committed ports.
      if (!pointersRef.current.has(event.pointerId) && dragRef.current?.pointerId !== event.pointerId) return;
      if (selectionGestureRef.current?.pointerId === event.pointerId) {
        selectionGestureRef.current = null;
        hideSelectionMarquee();
      }
      clearLongPressTimer();
      if (longPressPointerRef.current === event.pointerId) longPressPointerRef.current = null;
      pointersRef.current.delete(event.pointerId);
      pointerLastRef.current.delete(event.pointerId);
      cameraInteractionStartRef.current = null;
      rollback();
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      if (pendingTapActionRef.current) {
        window.clearTimeout(pendingTapActionRef.current.timer);
        pendingTapActionRef.current = null;
      }
      if (gesturePairRef.current?.includes(event.pointerId)) startGesture();
      if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
      clickRef.current = null;
    };
    const cancelActiveGesture = () => {
      const pointerIds = [...pointersRef.current.keys()];
      clearLongPressTimer();
      longPressPointerRef.current = null;
      if (pendingTapActionRef.current) {
        window.clearTimeout(pendingTapActionRef.current.timer);
        pendingTapActionRef.current = null;
      }
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      rollback();
      pointersRef.current.clear();
      pointerLastRef.current.clear();
      gestureStartRef.current = null;
      gesturePairRef.current = null;
      cameraOnlyRef.current = false;
      cameraInteractionStartRef.current = null;
      clickRef.current = null;
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      for (const pointerId of pointerIds) {
        if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
      }
    };
    cancelActiveGestureRef.current = cancelActiveGesture;
    const onKeyDown = createCanvasEscapeHandler({
      host,
      selectionGestureRef,
      pointersRef,
      pointerLastRef,
      clickRef,
      cameraInteractionStartRef,
      cameraOnlyRef,
      hideSelectionMarquee,
    });

    host.addEventListener("pointerdown", onPointerDown, { passive: false });
    host.addEventListener("pointermove", onPointerMove, { passive: false });
    host.addEventListener("pointerup", onPointerUp, { passive: false });
    host.addEventListener("pointercancel", onPointerCancel, { passive: false });
    host.addEventListener("lostpointercapture", onPointerCancel);
    host.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    const onBlur = () => {
      assemblyAnimationRef.current?.();
      assemblyAnimationRef.current = null;
      cancelActiveGesture();
    };
    window.addEventListener("blur", onBlur);
    return () => {
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointercancel", onPointerCancel);
      host.removeEventListener("lostpointercapture", onPointerCancel);
      host.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      if (cancelActiveGestureRef.current === cancelActiveGesture) cancelActiveGestureRef.current = null;
      if (pendingTapActionRef.current) window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
      clearLongPressTimer();
      longPressPointerRef.current = null;
      previousPartTapRef.current = null;
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      rollback(); rollbackRef.current = null;
    };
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
  const bricksById = useMemo(() => new Map(bricks.map(part => [part.id, part])), [bricks]);
  const instancesById = useMemo(
    () => new Map((imported?.instances ?? []).map(part => [part.id, part])),
    [imported],
  );
  const confirmedPairs = useMemo(() => {
    const basePartId = (id: string) => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const raw = brick ? BRICK_DEFINITIONS[brick.type].ldrawId : instance?.part.ldrawId ?? instance?.reference ?? id;
      return raw.replace(/^(?:parts[\\/])?/i, "").replace(/\.dat$/i, "");
    };
    const basePartLabel = (id: string) => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const partId = basePartId(id);
      const name = brick
        ? t(brick.type === "brick-2x4" ? "brick.classic" : brick.type === "brick-2x2" ? "brick.square" : "brick.narrow")
        : instance?.part.name?.trim();
      return name
        ? t("canvas.collisionPartNamedLabel", { name, id: partId })
        : t("canvas.collisionPartLabel", { id: partId });
    };
    const collidingPartIds = new Set<string>();
    for (const [a, b] of collisionState.pairs) { collidingPartIds.add(a); collidingPartIds.add(b); }
    const orderedCollidingIds: string[] = [];
    for (const brick of bricks) if (collidingPartIds.has(brick.id)) orderedCollidingIds.push(brick.id);
    for (const instance of imported?.instances ?? []) if (collidingPartIds.has(instance.id)) orderedCollidingIds.push(instance.id);
    const seenCollidingIds = new Set(orderedCollidingIds);
    for (const id of [...collidingPartIds].sort()) if (!seenCollidingIds.has(id)) orderedCollidingIds.push(id);
    const collidingLabelTotals = new Map<string, number>();
    for (const id of orderedCollidingIds) {
      const partId = basePartId(id);
      collidingLabelTotals.set(partId, (collidingLabelTotals.get(partId) ?? 0) + 1);
    }
    const collidingLabelIndex = new Map<string, number>();
    const collidingPartLabels = new Map<string, string>();
    for (const id of orderedCollidingIds) {
      const partId = basePartId(id);
      const label = basePartLabel(id);
      const number = (collidingLabelIndex.get(partId) ?? 0) + 1;
      collidingLabelIndex.set(partId, number);
      collidingPartLabels.set(id, (collidingLabelTotals.get(partId) ?? 0) > 1
        ? t("canvas.collisionPartOccurrence", { label, number })
        : label);
    }
    return collisionState.pairs.map(([a, b]) => ({
      key: JSON.stringify([a, b]),
      a,
      b,
      firstLabel: collidingPartLabels.get(a) ?? basePartLabel(a),
      secondLabel: collidingPartLabels.get(b) ?? basePartLabel(b),
    }));
  }, [bricks, imported, bricksById, instancesById, collisionState.pairs, t]);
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
  const uncertainParts = useMemo(() => {
    const uncertainPartNumbers = new Map<string, number>();
    return collisionState.uncertainIds.map(id => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const ldrawId = brick ? BRICK_DEFINITIONS[brick.type].ldrawId : instance?.part.ldrawId ?? instance?.reference ?? id;
      const number = (uncertainPartNumbers.get(ldrawId) ?? 0) + 1;
      uncertainPartNumbers.set(ldrawId, number);
      return { id, number, label: ldrawId.replace(/^(?:parts[\\/])?/i, "").replace(/\.dat$/i, "") };
    });
  }, [bricksById, instancesById, collisionState.uncertainIds]);
  return <div ref={hostRef} className="builder-canvas" data-testid="canvas-3d" style={{ position: "relative" }}>
    <svg ref={selectionMarqueeSvgRef} className={`selection-marquee${darkMode ? " is-dark" : ""}`}
      aria-hidden="true" data-testid="selection-marquee">
      <path ref={selectionMarqueePathRef} style={{ display: "none" }} />
    </svg>
    {showConstructionControls && toolMode === "view" && <CanvasCameraControls
      darkMode={darkMode}
      toolMode={toolMode}
      cameraControlsOffset={cameraControlsOffset}
      statusVisible={Boolean(sceneStatus || renderWarning || compatibilityHint || showStartupSoundPrompt)}
      panelId={cameraViewsPanelId}
      open={cameraViewsOpen}
      setOpen={setCameraViewsOpen}
      axisIndicatorRef={cameraAxisIndicatorRef}
      alignCamera={alignCameraToView}
      t={t}
    />}
    {rendererProfileRef.current === "software" && <div
      className={`webgl-restart-notice${darkMode ? " is-dark" : ""}`}
      role="alert"
      aria-live="assertive"
      data-testid="webgl-restart-notice"
      data-canvas-overlay
      onPointerDown={event => event.stopPropagation()}
      onPointerMove={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onPointerCancel={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      onContextMenu={event => event.stopPropagation()}
    >
      <div className="webgl-restart-notice-card">
        <strong>{t("canvas.webglUnavailableTitle")}</strong>
        <p>{t("canvas.webglUnavailableRestart")}</p>
      </div>
    </div>}
    <div className="absolute bottom-2 right-2 z-10">
      <button type="button" data-testid="button-fit-model"
        className={`canvas-control-toggle min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
          darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
        }`}
        aria-label={t("canvas.fitModel")}
        title={t("canvas.fitModel")}
        disabled={!bricks.length && !imported?.instances.length}
        onPointerDown={event => event.stopPropagation()}
        onPointerUp={event => event.stopPropagation()}
        onClick={fitCurrentModel}>
        <CONTROL_SYMBOLS.fitModel size={20} aria-hidden="true" />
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
    {toggleToast && <div role="status" className="canvas-toggle-toast" data-testid="construction-toggle-toast">{toggleToast}</div>}
    {colorToolControls}
    {isAndroidBuild() && !muteModelLoadSound && showStartupSoundPrompt && <div className="model-sound-prompt" role="status" aria-live="polite" data-testid="model-sound-prompt">
      <span>{t("sound.startupBlocked")}</span>
      <button type="button" onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => setShowStartupSoundPrompt(false)} data-testid="button-enable-startup-sound">
        {t("sound.enable")}
      </button>
    </div>}
    {showCollisions && !collisionNoticeDismissed && showConstructionControls && toolMode === "select" &&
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
    {showFloating && floatingCount > 0 && <div role="status" aria-live="polite" data-testid="floating-warning"
      className="absolute left-2 right-2 top-2 z-10 rounded-lg border border-red-300 bg-red-50/95 p-3 text-xs text-red-900 shadow"
      style={{ pointerEvents: "none", top: sceneStatus || renderWarning || compatibilityHint ? 100 : 8 }}>
      <strong>{t(floatingCount === 1 ? "canvas.floatingOne" : "canvas.floatingMany", { count: floatingCount })}</strong>
      <p>{t("canvas.floatingInfo")}</p>
    </div>}
    <CanvasInteractionControls
      showConstructionControls={showConstructionControls}
      submodelActions={submodelActions}
      toolMode={toolMode}
      darkMode={darkMode}
      showConnections={showConnections}
      setShowConnections={setShowConnections}
      showCollisions={showCollisions}
      setShowCollisions={setShowCollisions}
      showFloating={showFloating}
      setShowFloating={setShowFloating}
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
      viewPartSelectionEnabled={viewPartSelectionEnabled}
      setMultiSelectOnTap={setMultiSelectOnTap}
      connectionStatus={connectionStatus}
      autoSelectOnTap={autoSelectOnTap}
      setAutoSelectOnTap={setAutoSelectOnTap}
      setToggleToast={setToggleToast}
      t={t}
    />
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
  </div>;
}

export default BuilderCanvas;
