import { useRef } from "react";
import { Box3, Group, Mesh, PerspectiveCamera, Raycaster, Scene, WebGLRenderer } from "three";
import { ConnectionOverlay } from "../connections/overlay";
import type { Affine, ImportedModel } from "../formats/types";
import type {
  ActiveSelectionGesture, BuilderCanvasProps, DragCandidate, PlacementPreviewGeometry, SelectionGestureMode,
} from "./builder-canvas-types";
import type { GraphicsProfile } from "./builder-canvas-utils";
import type { GestureStart, PointerPoint } from "./camera-gesture";
import type { CollisionPair } from "./collision-warning";
import { type ConstructionArea, constructionArea } from "./construction-floor";
import { FallbackRenderer } from "./fallback-renderer";
import { FlexAnchorGizmo } from "./flex-anchor-gizmo";
import { InstanceIndex } from "./instance-index";
import { type RotationHandleLabels, SelectionRotationGizmo } from "./selection-rotation-gizmo";
import type { SelectionRotationPreview } from "./selection-rotation-preview";
import type { SelectionOperation } from "./selection-state";
import type { SoftwareScene } from "./software-scene";
import type { Brick, Position3, ToolMode } from "@/features/editor/model";
import type { Translate } from "@/i18n/I18nProvider";
import type { Locale } from "@/i18n/messages";

/** Props as the canvas handlers see them: defaults applied. */
export type CanvasLiveProps = Omit<BuilderCanvasProps, "instructionHighlightEnabled" | "instructionFadePreviousParts"> & {
  instructionHighlightEnabled: boolean;
  instructionFadePreviousParts: boolean;
  multiSelectOnTap: boolean;
};

/** Current values of UI state that event handlers and the render loop read outside React. */
interface CanvasLiveState {
  locale: Locale;
  t: Translate;
  rotationHandleLabels: RotationHandleLabels;
}

export function useCanvasRefs(props: CanvasLiveProps, live: CanvasLiveState) {
  // Props and texts: refreshed on every render, read by long-lived handlers.
  const propsRef = useRef(props);
  propsRef.current = props;
  const localeRef = useRef(live.locale);
  localeRef.current = live.locale;
  const translateRef = useRef(live.t);
  translateRef.current = live.t;
  const rotationHandleLabelsRef = useRef(live.rotationHandleLabels);
  rotationHandleLabelsRef.current = live.rotationHandleLabels;
  // UI switches, written by the component next to their state.
  const showCollisionsRef = useRef(false);
  const activeCollisionPairRef = useRef<CollisionPair | null>(null);
  const collisionRunRef = useRef(0);
  const showFloatingRef = useRef(false);
  const autoSelectOnTapRef = useRef(true);
  const autoSelectAfterPlacementRef = useRef(false);
  const selectionGestureModeRef = useRef<SelectionGestureMode>("off");
  const selectionOperationRef = useRef<SelectionOperation>("replace");
  // DOM, scene, renderer and model state.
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
  const placementContextRef = useRef({ projectId: props.projectId, preview: props.placementPreview });
  const placementTargetRef = useRef<Position3 | null>(null);
  const placementMatrixRef = useRef<Affine | null>(null);
  const stalePlacementPreviewRef = useRef(false);
  const placementBottomRef = useRef(0);
  const placementSourceMatrixRef = useRef<Affine | null>(null);
  const sceneModelRef = useRef<ImportedModel | undefined>(undefined);
  const sceneProjectRef = useRef<string | undefined>(undefined);
  const connectionSelectionRef = useRef(props.selectedId);
  const importedBoundsRef = useRef<Box3 | null>(null);
  const constructionAreaRef = useRef<ConstructionArea>(constructionArea(new Box3()));
  const constructionBoundsRef = useRef(new Box3());
  const refreshConstructionAreaRef = useRef<((candidate?: Box3) => void) | null>(null);
  const softwareSceneRef = useRef<SoftwareScene | undefined>(undefined);
  const importedOffsetRef = useRef(0);
  const interactionTimeRef = useRef(-Infinity);
  const hiddenAppliedRef = useRef<{ root: Group; model: ImportedModel; ids: ReadonlySet<string> } | null>(null);
  const buildControllerRef = useRef<AbortController | null>(null);
  const assemblyAnimationRef = useRef<(() => void) | null>(null);
  const rendererProfileRef = useRef<GraphicsProfile>("standard");
  const requestedProfileRef = useRef<GraphicsProfile>("standard");
  const renderingProjectRef = useRef(props.projectId);
  const replaceRendererRef = useRef<((profile: GraphicsProfile) => void) | null>(null);
  const pendingPreviewRef = useRef<(() => void) | null>(null);
  const rollbackRef = useRef<(() => void) | null>(null);
  const cancelActiveGestureRef = useRef<(() => void) | null>(null);
  const previewBrickRef = useRef<Brick | null>(null);
  const attemptRef = useRef(-1);
  const overlayRef = useRef<ConnectionOverlay | null>(null);
  const invalidatorRef = useRef<(() => void) | null>(null);
  const raycasterRef = useRef(new Raycaster());
  const displayedProjectRef = useRef(props.projectId);
  // Pointers and taps.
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
  return {
    propsRef, localeRef, translateRef, rotationHandleLabelsRef, showCollisionsRef, activeCollisionPairRef,
    collisionRunRef, showFloatingRef, autoSelectOnTapRef, autoSelectAfterPlacementRef, selectionGestureModeRef,
    selectionOperationRef, hostRef, cameraAxisIndicatorRef, rotationAnchorMarkerRef, selectionMarqueeSvgRef,
    selectionMarqueePathRef, selectionGestureRef, rotationGizmoRef, flexGizmoRef, rotationPreviewRef, sceneRef,
    jointMarkerRef, cameraRef, rendererRef, brickRootRef, importedRootRef, placementRootRef, placementIndexRef,
    placementPreviewGeometryRef, placementPreviewBrickRef, placementContextRef, placementTargetRef,
    placementMatrixRef, stalePlacementPreviewRef, placementBottomRef, placementSourceMatrixRef, sceneModelRef,
    sceneProjectRef, connectionSelectionRef, importedBoundsRef, constructionAreaRef, constructionBoundsRef,
    refreshConstructionAreaRef, softwareSceneRef, importedOffsetRef, interactionTimeRef, hiddenAppliedRef,
    buildControllerRef, assemblyAnimationRef, rendererProfileRef, requestedProfileRef, renderingProjectRef,
    replaceRendererRef, pendingPreviewRef, rollbackRef, cancelActiveGestureRef, previewBrickRef, attemptRef,
    overlayRef, invalidatorRef, raycasterRef, displayedProjectRef, pointersRef, pointerLastRef,
    gestureStartRef, gesturePairRef, cameraOnlyRef, cameraInteractionStartRef, dragRef, clickRef,
    previousPartTapRef, previousEmptyTapRef, lastRotationOpenRef, pendingTapActionRef, longPressTimerRef,
    longPressPointerRef,
  };
}

export type CanvasRefs = ReturnType<typeof useCanvasRefs>;
