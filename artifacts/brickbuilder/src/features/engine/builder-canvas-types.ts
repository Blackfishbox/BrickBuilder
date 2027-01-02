import type { MutableRefObject, ReactNode } from "react";
import type { PerspectiveCamera, Vector3 } from "three";
import type { ModelPreviewer } from "./model-preview";
import type { ViewExporter } from "./view-export";
import type { EdgeMode } from "./edge-mode";
import type { CameraGroundBasis } from "./camera-views";
import type { SelectionOperation } from "./selection-state";
import type { SelectionPoint } from "./selection-region";
import type { PointerPoint } from "./camera-gesture";
import type { RotationAxis } from "./selection-rotation-gizmo";
import type { RotationPreviewController } from "./selection-rotation-preview";
import type { ConnectionTransform } from "../connections/types";
import type { MagneticLatch } from "../connections/engine";
import type { FlexAnchor } from "../flex/types";
import type { InstructionCamera } from "../instructions/types";
import type { Affine, ImportedModel } from "../formats/types";
import type { Brick, BrickType, Position3, ToolMode } from "../editor/model";
import type { PreparedPart } from "../editor/ldraw-editing";
import type { compilePart } from "./ldraw-geometry";
import type { MessageId } from "@/i18n/messages";

export interface BuilderCanvasProps {
  viewExporterRef?: MutableRefObject<ViewExporter | null>;
  modelPreviewerRef?: MutableRefObject<ModelPreviewer | null>;
  showConstructionControls?: boolean;
  showCollisionWarnings?: boolean;
  onShowCollisionWarningsChange?: (visible: boolean) => void;
  showFloatingWarnings?: boolean;
  onShowFloatingWarningsChange?: (visible: boolean) => void;
  /** Arrows around the selected parts for turning them by dragging. */
  showRotationHandles?: boolean;
  onShowRotationHandlesChange?: (visible: boolean) => void;
  warningRefreshRevision?: number;
  /** App-owned submodel menu, placed alongside the construction warnings. */
  submodelActions?: ReactNode;
  /** Opens the project in the view it was left in on this device. */
  rememberView?: boolean;
  /** Place above the view that collects all notices; without it they are drawn in the view. */
  noticeHost?: HTMLElement | null;
  /** Selects a part and moves the view to it. */
  showPartRef?: MutableRefObject<((id: string) => void) | null>;
  /** A tool panel is open; on phones it lies over the lower part of the view. */
  panelOpen?: boolean;
  emptyDoubleTapZoomEnabled?: boolean;
  darkMode?: boolean;
  /** Cycled edge treatment in the interactive 3D viewport. */
  edgeMode?: EdgeMode;
  onEdgeModeChange?: (mode: EdgeMode) => void;
  /** Presentation only: never changes project part transforms. */
  viewRotation?: readonly [number, number, number];
  /** Mirrors native Studio instruction views to match their Studio PDF pages. */
  /** Suppresses model-load audio and autoplay prompts in presentation-only canvases. */
  muteModelLoadSound?: boolean;
  /** Keeps imported models stationary in presentation-only canvases. */
  suppressModelLoadAnimation?: boolean;
  viewCamera?: InstructionCamera;
  /** Studio orthographic half-height in LDU; applied after the model has been fitted. */
  viewStudioCameraScale?: number;
  /** Studio target point converted to renderer-space studs. */
  viewStudioCameraTarget?: readonly [number, number, number];
  /** Hide builder-only ground and grid in instruction previews. */
  hideConstructionGround?: boolean;
  /** Hide connector markers and previews in presentation-only views. */
  hideConnections?: boolean;
  /** Disable tap-to-select picking in view-only canvases. */
  viewPartSelectionEnabled?: boolean;
  /** Offers the switch for selecting on tap in the view; without it every tap selects. */
  showViewTapToggle?: boolean;
  viewStepId?: string;
  /** Automatic framing is independent of optional part highlighting. */
  automaticStepIds?: readonly string[];
  onViewCameraChange?: (camera: InstructionCamera, rotation?: [number, number, number]) => void;
  /** Occurrence IDs for the current instruction step; undefined disables step focus. */
  instructionFocusIds?: ReadonlySet<string>;
  /** Visual-only outlines for parts checked in the instruction list. */
  instructionSelectionIds?: ReadonlySet<string>;
  /** Independently controls active-step outlines and fading of previous parts. */
  instructionHighlightEnabled?: boolean;
  instructionFadePreviousParts?: boolean;
  /** Current screen-aligned floor directions, shared with the fine-adjustment controls. */
  finePositionBasisRef?: MutableRefObject<CameraGroundBasis>;
  projectId?: string;
  /** View-local visibility: hidden parts are not drawn or pickable. */
  hiddenIds?: ReadonlySet<string>;
  bricks: Brick[];
  imported?: ImportedModel;
  selectedId: string | null;
  selectedIds?: readonly string[];
  groupSelectionOpen?: boolean;
  onToggleGroupSelection?: () => void;
  /** Temporary display-only local LDU position for the selected imported part. */
  selectedRotationAnchor?: [number, number, number] | null;
  /** Axis of the joint being edited, in model studs; drawn on top of the parts. */
  jointAxis?: { point: [number, number, number]; axis: [number, number, number] } | null;
  selectedType: BrickType;
  selectedColor: string;
  selectedColorCode?: string;
  colorToolMode?: "sample" | "paint" | null;
  colorToolControls?: ReactNode;
  onColorToolTap?: (id: string) => void;
  placementPreview?: PreparedPart | null;
  /** Turns the part that is about to be placed by 90 degrees. */
  onTurnPlacement?: () => void;
  toolMode: ToolMode;
  onPlace: (position: Position3, transform?: Affine, options?: { stayInBuildMode?: boolean; floorSnap?: boolean }) => void;
  onSelect: (id: string | null) => void;
  onInspectPart?: (id: string) => void;
  onInspectParts?: (ids: readonly string[]) => void;
  /** When enabled, stationary select-mode taps toggle parts in a multi-selection. */
  onToggleSelection?: (id: string | null) => void;
  onSelectParts?: (ids: readonly string[], operation: SelectionOperation) => void;
  /** Opens the selected-parts action menu after a stationary long press. */
  onLongPressSelected?: (ids: readonly string[], point: PointerPoint) => void;
  onStartSelectionRotation?: () => void;
  onChangeSelectionRotation?: (axis: RotationAxis, deltaDegrees: number, pivot: [number, number, number], importedOffset: number) => void;
  onEndSelectionRotation?: () => void;
  onSetSelectionRotation?: (axis: RotationAxis, degrees: number, pivot: [number, number, number]) => void;
  rotationPreviewControllerRef?: MutableRefObject<RotationPreviewController | null>;
  onViewPartTap?: (id: string) => void;
  onOpenRotationControls?: (id: string) => void;
  onMove: (id: string, position: Position3, transform?: Affine) => void;
  onMoveGroup?: (ids: readonly string[], delta: Position3) => void;
  /** Interactive 3D anchor handles for bending the selected flexible part. */
  flexEditingActive?: boolean;
  selectedFlexAnchorIndex?: number;
  onSelectFlexAnchor?: (index: number) => void;
  onMoveFlexAnchor?: (id: string, index: number, position: FlexAnchor, endpointTangent?: FlexAnchor | null) => void;
  onFlexEditStart?: () => void;
  onFlexEditEnd?: () => void;
}

export type SelectionGestureMode = "off" | "rectangle" | "lasso";

export interface ActiveSelectionGesture {
  pointerId: number;
  mode: Exclude<SelectionGestureMode, "off">;
  operation: SelectionOperation;
  start: SelectionPoint;
  points: SelectionPoint[];
  camera: PerspectiveCamera;
  viewportWidth: number;
  viewportHeight: number;
  viewportLeft: number;
  viewportTop: number;
}

export interface DragMember {
  id: string;
  brick?: Brick;
  matrix?: Affine;
}

export interface DragCandidate {
  id: string;
  pointerId: number;
  start: PointerPoint;
  origin: Position3;
  moved: boolean;
  destination: Position3 | null;
  needsSnap?: boolean;
  matrix?: Affine;
  importedAtStart?: ImportedModel;
  connection?: ConnectionTransform;
  magneticLatch?: MagneticLatch;
  planeStart: Position3 | null;
  pointer?: PointerPoint;
  grabOffset?: { x: number; z: number };
  supportId?: string;
  supportFace?: "top" | "bottom";
  members: DragMember[];
  startingSelection?: string[];
  selectionPreviewIds?: string[];
  selectionPreviewed?: boolean;
}

export interface BrickHit {
  id: string;
  point: Vector3;
}

export interface PlacementPreviewGeometry {
  surfaces: ReturnType<typeof compilePart>;
  matrix: Affine;
  colorCode: string;
}

export interface LocalizedConnectionStatus {
  id: MessageId;
  values?: Record<string, string | number>;
}
