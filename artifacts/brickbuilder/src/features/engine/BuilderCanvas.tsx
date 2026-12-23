import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { renderView, ViewExportError, type ViewExporter } from "./view-export";
import { type CollisionPair, type CollisionProgress } from "./collision-warning";
import { createCollisionChecker } from "./collision-checker";
import DraggablePanel from "../editor/DraggablePanel";
import {
  BoxGeometry,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  LineBasicMaterial,
  LineSegments,
  Material,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  SRGBColorSpace,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { createLocalBrickGeometry, localBrickEdges, localBrickEdgeNormals, localBrickTriangles } from "./local-brick-geometry";
import {
  applyInstructionCameraRotation,
  DEFAULT_INSTRUCTION_PHI,
  DEFAULT_INSTRUCTION_THETA,
  instructionRotationFromCameraPose,
  setInstructionCameraMirrorX,
} from "./instruction-camera";
import { applyInstructionFocus, installInstructionFocus, instructionDisplayColor } from "./instruction-focus";
import { createImportedGroup, createImportedGroupAsync, disposeImportedScene, importedSceneDetail, SceneBudgetExceeded, type SceneViewport } from "./imported-scene";
import { prepareGeometry } from "./prepare-geometry";
import { compilePart, reuseGeometryCache, worldMatrix } from "./ldraw-geometry";
import { createLocalBrickEdgeBatches } from "./local-brick-edge-batches";
import { importedSelectionBounds, pickSoftwareInstance } from "./imported-selection";
import { createSoftwareScene, updateSoftwareScene, previewSoftware, previewSoftwareTranslation, restoreSoftware, applySoftwareInstructionFocus, INTERACTIVE_TRIANGLE_BUDGET, type SoftwareScene } from "./software-scene";
import { InstanceIndex, instanceIndex } from "./instance-index";
import {
  activeConnections, magneticConstructionTransform, hasUsableConnections, hasPreviousConnectionNear,
  rememberExistingConnection, restoreExistingConnection, settledDragPosition, snapFlexEndpoint,
} from "../connections/engine";
import { connectedPartComponentAtPosition } from "../connections/connected-move";
import type { MagneticLatch } from "../connections/engine";
import { placementSnapModel, PLACEMENT_SNAP_ID } from "./placement-snapping";
import { ConnectionOverlay } from "../connections/overlay";
import { partOutlineGeometry } from "./part-outline-geometry";
import { createSelectionRegionTester, remapSelectionPoint, type SelectionPoint } from "./selection-region";
import type { SelectionOperation } from "./selection-state";
import type { InstructionCamera } from "../instructions/types";
import { drawInstructionOutlines, groupInstructionHighlights, instructionHighlightOccurrences, instructionGroupBounds } from "../instructions/outlines";
import { floatingParts, legacyBrickBounds } from "./floating";
import { liftOverlaps, stackingBounds } from "./stacking";
import type { ConnectionTransform } from "../connections/types";
import { createBuilderLighting, SOFTWARE_LIGHTING, softwareLightIntensity } from "./lighting";
import type { Affine, ImportedModel } from "../formats/types";
import { cameraGesture, type GestureStart, type PointerPoint } from "./camera-gesture";
import { appearanceCode, rotateSelectionMembersAroundAxis, type PreparedPart } from "../editor/ldraw-editing";
import { resolveColor } from "../formats/colors";
import type { EdgeMode } from "./edge-mode";
import { SelectionRotationGizmo, type RotationAngles, type RotationAxis, type RotationHandleLabels } from "./selection-rotation-gizmo";
import { FlexAnchorGizmo } from "./flex-anchor-gizmo";
import { FlexDragPreview } from "./flex-drag-preview";
import { resolveFlexSpecForInstance } from "../flex/detect";
import { moveFlexAnchor } from "../flex/operations";
import type { FlexAnchor, FlexSpec } from "../flex/types";
import {
  setWideLineResolution, THICK_EDGE_WIDTH_PX, NORMAL_EDGE_CONTRAST, NORMAL_EDGE_WIDTH_PX,
  deriveLineNormals,
} from "./wide-lines";

import {
  BRICK_DEFINITIONS,
  BRICK_HEIGHT,
  type Brick,
  type BrickType,
  type Position3,
  type ToolMode,
} from "@/features/editor/model";
import { brickTransformMatrix } from "@/features/editor/brick-transform";
import { importedControlAngles } from "@/features/editor/imported-control-angles";
import { brickConstructionBounds, constructionArea, createStudGridGeometry, type ConstructionArea } from "./construction-floor";
import { snapFloorCoordinate } from "./floor-snapping";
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
import { CONTROL_SYMBOLS, SelectionOperationIcon, SelectionRegionIcon } from "./control-symbols";
import {
  standardCameraAngles,
  updateCameraAxisIndicator,
  cameraGroundBasis,
  type CameraGroundBasis,
  type StandardCameraView,
} from "./camera-views";
import { startAssemblyAnimation, type AssemblyAnimationPart } from "./assembly-animation";
import {
  MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT,
  MODEL_SOUND_AUTOPLAY_CLEARED_EVENT,
  cancelPendingModelSound,
  playSoundEffect,
} from "@/platform/sound-effects";

interface BuilderCanvasProps {
  viewExporterRef?: MutableRefObject<ViewExporter | null>;
  showConstructionControls?: boolean;
  showCollisionWarnings?: boolean;
  onShowCollisionWarningsChange?: (visible: boolean) => void;
  showFloatingWarnings?: boolean;
  onShowFloatingWarningsChange?: (visible: boolean) => void;
  warningRefreshRevision?: number;
  /** App-owned submodel menu, placed alongside the construction warnings. */
  submodelActions?: ReactNode;
  cameraControlsOffset?: number;
  emptyDoubleTapZoomEnabled?: boolean;
  darkMode?: boolean;
  /** Cycled edge treatment in the interactive 3D viewport. */
  edgeMode?: EdgeMode;
  /** Presentation only: never changes project part transforms. */
  viewRotation?: readonly [number, number, number];
  /** Mirrors native Studio instruction views to match their Studio PDF pages. */
  mirrorInstructionView?: boolean;
  /** Suppresses model-load audio and autoplay prompts in presentation-only canvases. */
  muteModelLoadSound?: boolean;
  /** Keeps imported models stationary in presentation-only canvases. */
  suppressModelLoadAnimation?: boolean;
  viewCamera?: InstructionCamera;
  /** Studio orthographic half-height in LDU; applied after the model has been fitted. */
  viewStudioCameraScale?: number;
  /** Studio target point converted to renderer-space studs. */
  viewStudioCameraTarget?: readonly [number, number, number];
  /** Hide builder-only ground and grid in native Studio instruction previews. */
  hideConstructionGround?: boolean;
  viewStepId?: string;
  onViewCameraChange?: (camera: InstructionCamera, rotation?: [number, number, number]) => void;
  /** Occurrence IDs for the current instruction step; undefined disables step focus. */
  instructionFocusIds?: ReadonlySet<string>;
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
  selectedType: BrickType;
  selectedColor: string;
  selectedColorCode?: string;
  placementPreview?: PreparedPart | null;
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

type SelectionGestureMode = "off" | "rectangle" | "lasso";

interface ActiveSelectionGesture {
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

export type RotationPreviewController = {
  begin(ids: readonly string[]): void;
  previewMembers(bricks: readonly Brick[], imported?: ImportedModel): void;
  end(): void;
};

type LocalPreviewSlot = { draw: InstancedMesh | Mesh; index: number };
type SelectionRotationPreview = {
  sourceBricks: readonly Brick[];
  sourceImported?: ImportedModel;
  selectedIds: string[];
  bricks: Brick[];
  imported?: ImportedModel;
  localSlots: Map<string, LocalPreviewSlot[]>;
  unculledDraws: Map<InstancedMesh | Mesh, boolean>;
  lastDeltaDegrees: number;
};

function indexLocalPreviewSlots(root: Group | null, selectedIds: ReadonlySet<string>): Map<string, LocalPreviewSlot[]> {
  const slots = new Map<string, LocalPreviewSlot[]>();
  if (!root) return slots;
  root.traverse(object => {
    if (!(object instanceof InstancedMesh || object instanceof Mesh)) return;
    const ids = object.userData.brickIds as string[] | undefined;
    if (!ids) return;
    ids.forEach((id, index) => {
      if (!selectedIds.has(id)) return;
      const matches = slots.get(id) ?? [];
      matches.push({ draw: object, index });
      slots.set(id, matches);
    });
  });
  return slots;
}

function writeLocalPreviewMatrix(slot: LocalPreviewSlot, matrix: Matrix4): void {
  const { draw, index } = slot;
  if (draw instanceof InstancedMesh) {
    draw.setMatrixAt(index, matrix);
    draw.instanceMatrix.addUpdateRange(index * 16, 16);
    draw.instanceMatrix.needsUpdate = true;
    return;
  }
  const elements = matrix.elements;
  for (let row = 0; row < 3; row++) {
    const attribute = draw.geometry.getAttribute(`instanceRow${row}`) as BufferAttribute | undefined;
    if (!attribute) continue;
    attribute.setXYZW(index, elements[row], elements[4 + row], elements[8 + row], elements[12 + row]);
    attribute.addUpdateRange(index * 4, 4);
    attribute.needsUpdate = true;
  }
}

interface DragMember {
  id: string;
  brick?: Brick;
  matrix?: Affine;
}

interface DragCandidate {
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

interface BrickHit {
  id: string;
  point: Vector3;
}

interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
}

interface PlacementPreviewGeometry {
  surfaces: ReturnType<typeof compilePart>;
  matrix: Affine;
  colorCode: string;
}

const PLACEMENT_PREVIEW_ID = "placement-preview";

type GraphicsProfile = SceneViewport | "software";

interface LocalizedConnectionStatus {
  id: MessageId;
  values?: Record<string, string | number>;
}

function nextGraphicsProfile(profile: GraphicsProfile): GraphicsProfile {
  if (profile === "standard") return "legacy";
  if (profile === "legacy") return "legacy-faces";
  return "software";
}

export class FallbackRenderer {
  readonly domElement = document.createElement("canvas");
  private readonly context = this.domElement.getContext("2d");
  private pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);
  private width = 1;
  private height = 1;

  constructor() {
    if (!this.context) throw new Error("2D canvas fallback is unavailable.");
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.domElement.width = Math.max(1, Math.round(width * this.pixelRatio));
    this.domElement.height = Math.max(1, Math.round(height * this.pixelRatio));
    this.domElement.style.width = `${width}px`;
    this.domElement.style.height = `${height}px`;
  }

  render(
    camera: PerspectiveCamera,
    target: Vector3,
    bricks: Brick[],
    selectedId: string | null,
    imported?: SoftwareScene,
    importOffset = 0,
    interactive = false,
    instructionFocusIds?: ReadonlySet<string>,
    floor: ConstructionArea = constructionArea(new Box3()),
    darkMode = false,
    placementGeometry?: PlacementPreviewGeometry | null,
    placementBrick?: Brick | null,
    edgeMode = "off",
    selectedIds?: readonly string[],
    instructionFadePreviousParts = true,
    hiddenIds?: ReadonlySet<string>,
  ): void {
    const context = this.context;
    if (!context) return;
    camera.updateMatrixWorld(true);
    const forward = target.clone().sub(camera.position).normalize();
    const right = new Vector3().crossVectors(forward, camera.up).normalize();
    const up = new Vector3().crossVectors(right, forward).normalize();
    const focalLength = (this.height / 2) / Math.tan((camera.fov * Math.PI) / 360);
    context.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.fillStyle = darkMode ? "#111a18" : "#eef1ec";
    context.fillRect(0, 0, this.width, this.height);

    const project = (x: number, y: number, z: number): ProjectedPoint => {
      const relative = new Vector3(x, y, z).sub(camera.position);
      const depth = relative.dot(forward);
      return {
        x: this.width / 2 + (relative.dot(right) * focalLength) / depth,
        y: this.height / 2 - (relative.dot(up) * focalLength) / depth,
        depth,
      };
    };

    const board = [
      project(floor.minX, -0.025, floor.minZ),
      project(floor.maxX, -0.025, floor.minZ),
      project(floor.maxX, -0.025, floor.maxZ),
      project(floor.minX, -0.025, floor.maxZ),
    ];
    fillPolygon(context, board, darkMode ? "#1d2b26" : "#e1e6df", darkMode ? "#31483f" : "#d2d9d1");
    context.save();
    polygonPath(context, board);
    context.clip();
    context.lineWidth = 0.7;
    context.strokeStyle = darkMode ? "rgba(144, 177, 157, 0.38)" : "rgba(118, 139, 126, 0.35)";
    const firstX = Math.ceil(floor.minX / floor.gridStride) * floor.gridStride;
    const lastX = Math.floor(floor.maxX / floor.gridStride) * floor.gridStride;
    const firstZ = Math.ceil(floor.minZ / floor.gridStride) * floor.gridStride;
    const lastZ = Math.floor(floor.maxZ / floor.gridStride) * floor.gridStride;
    const coordinates: { axis: "x" | "z"; value: number }[] = [];
    for (let coordinate = firstX; coordinate <= lastX; coordinate += floor.gridStride) coordinates.push({ axis: "x", value: coordinate });
    for (let coordinate = firstZ; coordinate <= lastZ; coordinate += floor.gridStride) coordinates.push({ axis: "z", value: coordinate });
    for (const { axis, value: coordinate } of coordinates) {
      const isMajorLine = Math.abs(coordinate % 5) < 0.001;
      context.lineWidth = isMajorLine ? 0.7 : 0.45;
      context.strokeStyle = darkMode
        ? isMajorLine ? "rgba(144, 177, 157, 0.42)" : "rgba(144, 177, 157, 0.22)"
        : isMajorLine ? "rgba(118, 139, 126, 0.35)" : "rgba(118, 139, 126, 0.17)";
      const line = axis === "x"
        ? [project(coordinate, -0.018, floor.minZ), project(coordinate, -0.018, floor.maxZ)]
        : [project(floor.minX, -0.018, coordinate), project(floor.maxX, -0.018, coordinate)];
      context.beginPath();
      context.moveTo(line[0].x, line[0].y);
      context.lineTo(line[1].x, line[1].y);
      context.stroke();
    }
    context.restore();

    // Bounded, pretransformed source triangles; never traverse the full model
    // or allocate millions of world-space vectors for a camera movement.
    const importedFaces: { points: ProjectedPoint[]; depth: number; color: string; alpha: number; opacity: number }[] = [];
    if (imported) {
      const stride = interactive ? Math.max(1, Math.ceil(imported.triangleCount / INTERACTIVE_TRIANGLE_BUDGET)) : 1;
      for (let triangle = 0; triangle < imported.triangleCount; triangle += stride) {
            if (imported.alpha[triangle] === 0) continue;
            if (hiddenIds?.size && hiddenIds.has(imported.triangleIds[triangle])) continue;
            const index = triangle * 9, vertices = imported.positions;
            const points = [0, 3, 6].map(offset => project(vertices[index + offset], vertices[index + offset + 1] + importOffset, vertices[index + offset + 2]));
            if (points.some(p => p.depth < 0.1)) continue;
            const area = (points[1].x - points[0].x) * (points[2].y - points[0].y) - (points[1].y - points[0].y) * (points[2].x - points[0].x);
            if (Math.abs(area) < 0.08) continue;
            const color = imported.instructionColors?.[triangle] ?? imported.colors[triangle];
            importedFaces.push({ points, depth: points.reduce((s, p) => s + p.depth, 0) / 3, color, alpha: imported.alpha[triangle], opacity: 1 });
      }
    }
    if (placementGeometry) {
      const transform = worldMatrix(placementGeometry.matrix);
      const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (const surface of placementGeometry.surfaces) {
        const mapping = resolveColor(surface.colorCode === "16" ? placementGeometry.colorCode : surface.colorCode);
        const base = new Color(mapping?.hex ?? "#ff00ff");
        const alpha = (mapping?.alpha ?? 255) / 255;
        for (let index = 0; index < surface.positions.length; index += 9) {
          a.fromArray(surface.positions, index).applyMatrix4(transform);
          b.fromArray(surface.positions, index + 3).applyMatrix4(transform);
          c.fromArray(surface.positions, index + 6).applyMatrix4(transform);
          const points = [project(a.x, a.y, a.z), project(b.x, b.y, b.z), project(c.x, c.y, c.z)];
          if (points.some(point => point.depth < 0.1)) continue;
          const area = (points[1].x - points[0].x) * (points[2].y - points[0].y) -
            (points[1].y - points[0].y) * (points[2].x - points[0].x);
          if (Math.abs(area) < 0.08) continue;
          normal.copy(b).sub(a).cross(c.clone().sub(a)).normalize();
          importedFaces.push({
            points, depth: points.reduce((sum, point) => sum + point.depth, 0) / 3,
            color: base.clone().multiplyScalar(softwareLightIntensity(normal.dot(light))).getStyle(),
            alpha, opacity: 1,
          });
        }
      }
    }
    if (importedFaces.length) {
      importedFaces.sort((a, b) => b.depth - a.depth);
      for (const face of importedFaces) {
        polygonPath(context, face.points);
        context.globalAlpha = face.alpha * face.opacity;
        context.fillStyle = face.color;
        context.fill();
      }
      context.globalAlpha = 1;
    }

    let remainingEdgeSegments = 12_000;
    const drawSegments = (
        positions: Float32Array,
        transform: import("three").Matrix4,
        yOffset: number,
        normals: Float32Array,
        colorForSegment: (segment: number) => string,
        light: Vector3,
        ambient: number,
        direct: number,
        focused?: boolean,
      ) => {
        const a = new Vector3(), b = new Vector3(), normal = new Vector3();
        const strokes = new Map<string, ProjectedPoint[][]>();
        for (let index = 0; index + 5 < positions.length && remainingEdgeSegments > 0; index += 6) {
          remainingEdgeSegments--;
          a.fromArray(positions, index).applyMatrix4(transform);
          b.fromArray(positions, index + 3).applyMatrix4(transform);
          const first = project(a.x, a.y + yOffset, a.z);
          const second = project(b.x, b.y + yOffset, b.z);
          if (first.depth < 0.1 || second.depth < 0.1) continue;
          normal.fromArray(normals, index).transformDirection(transform);
          const shade = (ambient + direct * Math.abs(normal.dot(light))) *
            (edgeMode === "thick" ? 1 : NORMAL_EDGE_CONTRAST);
          const base = new Color(colorForSegment(index / 6));
          if (focused !== undefined) instructionDisplayColor(base, focused);
          const color = base.multiplyScalar(shade).getStyle();
          const segments = strokes.get(color) ?? [];
          segments.push([first, second]);
          strokes.set(color, segments);
        }
        for (const [color, segments] of strokes) {
          context.beginPath();
          for (const [first, second] of segments) {
            context.moveTo(first.x, first.y); context.lineTo(second.x, second.y);
          }
          context.strokeStyle = color;
          context.stroke();
          if (edgeMode === "thick") {
            const previousWidth = context.lineWidth;
            context.lineWidth = NORMAL_EDGE_WIDTH_PX;
            context.strokeStyle = "#000000";
            context.stroke();
            context.lineWidth = previousWidth;
          }
        }
      };
    context.lineWidth = edgeMode === "thick" ? THICK_EDGE_WIDTH_PX : NORMAL_EDGE_WIDTH_PX;
    if (edgeMode !== "off" && imported) {
      const light = new Vector3(-0.4, 0.8, 0.5).normalize();
      for (const record of imported.edgeRecords) {
        if (remainingEdgeSegments <= 0) break;
        if (hiddenIds?.has(record.instance.id)) continue;
        if (record.localEdges.length) {
          drawSegments(
            record.localEdges, worldMatrix(record.currentMatrix), importOffset,
            record.localEdgeNormals,
            segment => resolveColor(record.localEdgeColorCodes[segment] === "16"
              ? record.instance.colorCode : record.localEdgeColorCodes[segment])?.hex ?? "#ff00ff",
            light, SOFTWARE_LIGHTING.ambient, SOFTWARE_LIGHTING.direct,
            instructionFocusIds === undefined ? undefined :
              instructionFadePreviousParts ? instructionFocusIds.has(record.instance.id) : true,
          );
        }
      }
    }
    if (edgeMode !== "off" && placementGeometry) {
      const transform = worldMatrix(placementGeometry.matrix);
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (const surface of placementGeometry.surfaces) {
        if (remainingEdgeSegments <= 0) break;
        const colorCode = surface.colorCode === "16" ? placementGeometry.colorCode : surface.colorCode;
        drawSegments(
          surface.edges, transform, 0,
          deriveLineNormals(surface.edges, surface.positions, surface.normals),
          () => resolveColor(colorCode)?.hex ?? "#ff00ff",
          light, SOFTWARE_LIGHTING.ambient, SOFTWARE_LIGHTING.direct,
        );
      }
    }

    const orderedBricks = [...bricks, ...(placementBrick ? [placementBrick] : [])].sort((first, second) =>
      camera.position.distanceTo(new Vector3(second.x, second.y, second.z)) -
      camera.position.distanceTo(new Vector3(first.x, first.y, first.z)));
    let visibleBricks = 0;
    for (const brick of orderedBricks) {
      if (hiddenIds?.has(brick.id)) continue;
      const center = project(brick.x, brick.y, brick.z);
      if (center.depth < 0.1 || center.x < -96 || center.x > this.width + 96 || center.y < -96 || center.y > this.height + 96) continue;
      if (visibleBricks++ >= (interactive ? 300 : 1200) && brick.id !== selectedId) continue;
      const transform = brickTransformMatrix(brick);
      const color = new Color(brick.color);
      if (instructionFocusIds !== undefined && instructionFadePreviousParts && !instructionFocusIds.has(brick.id)) {
        instructionDisplayColor(color, false);
      }
      // Project the same body and cylindrical studs as WebGL/PDF. Screen-space
      // ellipses cannot represent a stud correctly when its brick is tilted.
      const triangles = localBrickTriangles(brick.type);
      const faces: { points: ProjectedPoint[]; depth: number; shade: number; opacity: number }[] = [];
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (let index = 0; index < triangles.length; index += 9) {
        const world = [0, 3, 6].map(offset =>
          new Vector3().fromArray(triangles, index + offset).applyMatrix4(transform));
        const normal = world[1].clone().sub(world[0]).cross(world[2].clone().sub(world[0])).normalize();
        if (normal.dot(camera.position.clone().sub(world[0])) <= 0) continue;
        const points = world.map(point => project(point.x, point.y, point.z));
        if (points.some(point => point.depth < 0.1)) continue;
        faces.push({
          points,
          depth: points.reduce((sum, point) => sum + point.depth, 0) / 3,
          shade: softwareLightIntensity(normal.dot(light)),
          opacity: 1,
        });
      }
      faces.sort((first, second) => second.depth - first.depth);
      for (const face of faces) {
        polygonPath(context, face.points);
        context.fillStyle = color.clone().multiplyScalar(face.shade).getStyle();
        context.globalAlpha = face.opacity;
        context.fill();
      }
      context.globalAlpha = 1;

      if (edgeMode !== "off" && remainingEdgeSegments > 0) {
        const edges = localBrickEdges(brick.type);
        drawSegments(
          edges, transform, 0, localBrickEdgeNormals(brick.type),
          () => color.getStyle(), new Vector3(0.4, 0.8, 0.5).normalize(), SOFTWARE_LIGHTING.ambient, SOFTWARE_LIGHTING.direct,
        );
      }

    }
  }
}

const geometryCache = new Map<BrickType, BufferGeometry>();
const EMPTY_HIDDEN: ReadonlySet<string> = new Set();
const MAX_LASSO_POINTS = 256;
const VIEW_TAP_MAX_DURATION_MS = 400;
const PART_TAP_ACTION_DELAY_MS = 520;

function polygonPath(context: CanvasRenderingContext2D, points: ProjectedPoint[]): void {
  if (!points.length) return;
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
}

function fillPolygon(
  context: CanvasRenderingContext2D,
  points: ProjectedPoint[],
  fill: string,
  stroke: string,
): void {
  polygonPath(context, points);
  context.fillStyle = fill;
  context.fill();
  context.strokeStyle = stroke;
  context.lineWidth = 0.85;
  context.stroke();
}

function brickGeometry(type: BrickType) {
  const cached = geometryCache.get(type);
  if (cached) return cached;

  const merged = createLocalBrickGeometry(type);
  geometryCache.set(type, merged);
  return merged;
}

function makeCameraPosition(
  camera: PerspectiveCamera,
  target: Vector3,
  theta: number,
  phi: number,
  distance: number,
) {
  camera.position.set(
    target.x + distance * Math.sin(phi) * Math.sin(theta),
    target.y + distance * Math.cos(phi),
    target.z + distance * Math.sin(phi) * Math.cos(theta),
  );
  camera.lookAt(target);
}

export function fitBoundsToView(
  camera: PerspectiveCamera,
  bounds: Box3,
  state: { target: Vector3; distance: number; theta: number; phi: number },
): void {
  if (bounds.isEmpty()) return;
  bounds.getCenter(state.target);
  // Fit the bounding sphere against the narrower field of view, including portrait.
  const halfVertical = camera.fov * Math.PI / 360;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
  const radius = bounds.getSize(new Vector3()).length() / 2;
  state.distance = Math.max(8, radius / Math.sin(Math.min(halfVertical, halfHorizontal)) * 1.08);
  camera.far = Math.max(2000, (state.distance + radius) * 8);
  camera.updateProjectionMatrix();
  makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
}

function softwareWarning(scene: SoftwareScene, locale: "en" | "de", t: ReturnType<typeof useI18n>["t"]): string {
  const samples = scene.triangleCount - scene.free.length;
  return t("canvas.compatibility", {
    shown: samples.toLocaleString(locale),
    total: scene.sourceTriangles.toLocaleString(locale),
  });
}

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
  mirrorInstructionView = false,
  viewCamera,
  viewStudioCameraScale,
  viewStudioCameraTarget,
  hideConstructionGround = false,
  viewStepId,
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
  selectedType,
  selectedColor,
  selectedColorCode,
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
  }, [showCollisions, bricks, imported, projectId]);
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
    count: number; pairs: CollisionPair[]; uncertain: boolean; uncertainIds: string[]; pending: boolean; failed: boolean; progress: CollisionProgress | null;
  }>({ count: 0, pairs: [], uncertain: false, uncertainIds: [], pending: false, failed: false, progress: null });
  const [activeCollisionPairKey, setActiveCollisionPairKey] = useState<string | null>(null);
  const activeCollisionPair = useMemo<CollisionPair | null>(() => {
    if (!showCollisions || collisionState.pending || !activeCollisionPairKey) return null;
    return collisionState.pairs.find(([a, b]) => JSON.stringify([a, b]) === activeCollisionPairKey) ?? null;
  }, [showCollisions, collisionState.pending, collisionState.pairs, activeCollisionPairKey]);
  const activeCollisionPairRef = useRef<CollisionPair | null>(null);
  activeCollisionPairRef.current = activeCollisionPair;
  useEffect(() => {
    setActiveCollisionPairKey(null);
  }, [projectId]);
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
  const refreshConnections = () => {
    refreshFloating();
    const overlay = overlayRef.current, model = propsRef.current.imported, id = propsRef.current.selectedId;
    if (!overlay) return;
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
    applyInstructionFocus(importedRootRef.current, propsRef.current.instructionFocusIds,
      propsRef.current.instructionHighlightEnabled, propsRef.current.instructionFadePreviousParts);
    applyInstructionFocus(brickRootRef.current, propsRef.current.instructionFocusIds,
      propsRef.current.instructionHighlightEnabled, propsRef.current.instructionFadePreviousParts);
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
    mirrorInstructionView,
    viewCamera, viewStudioCameraScale, viewStudioCameraTarget, hideConstructionGround, onViewCameraChange,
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
    cameraState.theta = DEFAULT_INSTRUCTION_THETA;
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
  const cameraStateRef = useRef({
    theta: DEFAULT_INSTRUCTION_THETA,
    phi: DEFAULT_INSTRUCTION_PHI,
    distance: 17,
    target: new Vector3(0, 0, 0),
  });
  useEffect(() => {
    if (finePositionBasisRef) {
      finePositionBasisRef.current = cameraGroundBasis(
        cameraStateRef.current.theta,
        cameraStateRef.current.phi,
      );
    }
  }, [finePositionBasisRef]);
  const alignCameraToView = (view: StandardCameraView) => {
    const camera = cameraRef.current;
    if (!camera) return;
    const state = cameraStateRef.current;
    const angles = standardCameraAngles(view);
    state.theta = angles.theta;
    state.phi = angles.phi;
    const basisRef = propsRef.current.finePositionBasisRef;
    if (basisRef) basisRef.current = cameraGroundBasis(state.theta, state.phi);
    makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
    updateCameraAxisIndicator(cameraAxisIndicatorRef.current, state.theta, state.phi);
    invalidatorRef.current?.();
  };
  const cameraReferenceRef = useRef({
    distance: 17, target: new Vector3(), theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI,
  });
  const restoreStepCamera = () => {
    const stored = propsRef.current.viewCamera, state = cameraStateRef.current, reference = cameraReferenceRef.current;
    state.theta = stored?.theta ?? reference.theta;
    state.phi = stored?.phi ?? reference.phi;
    const scale = propsRef.current.viewStudioCameraScale;
    const fov = cameraRef.current?.fov ?? 42;
    const studioDistance = scale ? Math.max(0.1, (scale / 20) / Math.tan(fov * Math.PI / 360)) : undefined;
    state.distance = stored?.distance ?? studioDistance ?? reference.distance;
    state.target.copy(stored
      ? new Vector3(...stored.target)
      : propsRef.current.viewStudioCameraTarget
        ? new Vector3(...propsRef.current.viewStudioCameraTarget)
        : reference.target);
    const basisRef = propsRef.current.finePositionBasisRef;
    if (basisRef) basisRef.current = cameraGroundBasis(state.theta, state.phi);
    invalidatorRef.current?.();
  };

  propsRef.current = {
    darkMode,
    muteModelLoadSound,
    suppressModelLoadAnimation,
    emptyDoubleTapZoomEnabled,
    viewRotation,
    mirrorInstructionView,
    viewCamera, viewStudioCameraScale, viewStudioCameraTarget, hideConstructionGround, onViewCameraChange,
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
  const beginSelectionRotationPreview = (idsOverride?: readonly string[]) => {
    const current = propsRef.current;
    const selectedIds = [...new Set(current.selectedIds?.length
      ? idsOverride ?? current.selectedIds
      : current.selectedId ? [current.selectedId] : [])];
    const selected = new Set(selectedIds);
    const imported = current.imported
      ? { ...current.imported, instances: current.imported.instances.filter(instance => selected.has(instance.id)) }
      : undefined;
    rotationPreviewRef.current = {
      sourceBricks: current.bricks,
      sourceImported: current.imported,
      selectedIds,
      bricks: current.bricks.filter(brick => selected.has(brick.id)),
      imported,
      localSlots: indexLocalPreviewSlots(brickRootRef.current, selected),
      unculledDraws: new Map(),
      lastDeltaDegrees: 0,
    };
  };
  const applySelectionPreviewMembers = (bricks: readonly Brick[], imported?: ImportedModel) => {
    const preview = rotationPreviewRef.current;
    if (!preview) return;
    const unchangedBricks = bricks.length === preview.bricks.length &&
      bricks.every((brick, index) => brick === preview.bricks[index]);
    const previousInstances = preview.imported?.instances ?? [];
    const nextInstances = imported?.instances ?? [];
    const unchangedImported = nextInstances.length === previousInstances.length &&
      nextInstances.every((instance, index) => instance === previousInstances[index]);
    preview.lastDeltaDegrees = unchangedBricks && unchangedImported ? 0 : 1;
    for (const brick of bricks) {
      const slots = preview.localSlots.get(brick.id);
      if (!slots) continue;
      const matrix = brickTransformMatrix(brick);
      for (const slot of slots) {
        if (!preview.unculledDraws.has(slot.draw)) {
          preview.unculledDraws.set(slot.draw, slot.draw.frustumCulled);
          slot.draw.frustumCulled = false;
        }
        writeLocalPreviewMatrix(slot, matrix);
      }
    }
    const root = importedRootRef.current;
    const index = root ? instanceIndex(root) : undefined;
    const software = softwareSceneRef.current;
    for (const instance of imported?.instances ?? []) {
      if (index) index.preview(instance.id, instance.matrix);
      else if (software) previewSoftware(software, instance.id, instance.matrix);
    }
    invalidatorRef.current?.();
  };
  const previewSelectionRotation = (
    axis: RotationAxis,
    deltaDegrees: number,
    pivot: [number, number, number],
    importedOffset: number,
  ) => {
    const preview = rotationPreviewRef.current;
    if (!preview || Math.abs(deltaDegrees) < 1e-6) return;
    preview.lastDeltaDegrees = deltaDegrees;
    const rotated = rotateSelectionMembersAroundAxis(
      preview.bricks, preview.imported, preview.selectedIds, axis, deltaDegrees, pivot, importedOffset,
    );
    applySelectionPreviewMembers(rotated.bricks, rotated.imported);
  };
  const endSelectionRotationPreview = () => {
    const preview = rotationPreviewRef.current;
    if (!preview || Math.abs(preview.lastDeltaDegrees) >= 1e-6) return;
    for (const [draw, frustumCulled] of preview.unculledDraws) draw.frustumCulled = frustumCulled;
    rotationPreviewRef.current = null;
  };
  useEffect(() => {
    if (!rotationPreviewControllerRef) return;
    const controller: RotationPreviewController = {
      begin: ids => beginSelectionRotationPreview(ids),
      previewMembers: (bricks, imported) => applySelectionPreviewMembers(bricks, imported),
      end: endSelectionRotationPreview,
    };
    rotationPreviewControllerRef.current = controller;
    return () => {
      if (rotationPreviewControllerRef.current === controller) rotationPreviewControllerRef.current = null;
    };
  }, [rotationPreviewControllerRef]);
  const playModelLoadedSound = () => {
    if (!propsRef.current.muteModelLoadSound) playSoundEffect("modelLoaded");
  };

  const fitCurrentModel = () => {
    const camera = cameraRef.current;
    if (!camera) return;

    const current = propsRef.current;
    const bounds = new Box3();
    const selectedIds = new Set(current.selectedIds?.length
      ? current.selectedIds
      : current.selectedId ? [current.selectedId] : []);
    if (selectedIds.size) {
      for (const brick of current.bricks) {
        if (selectedIds.has(brick.id)) bounds.union(brickConstructionBounds(brick));
      }
      const selectedImported = current.imported &&
        sceneModelRef.current === current.imported &&
        sceneProjectRef.current === current.projectId;
      if (selectedImported && current.imported) {
        for (const id of selectedIds) {
          if (!current.imported.instances.some(instance => instance.id === id)) continue;
          const webglBounds = importedRootRef.current
            ? importedSelectionBounds(importedRootRef.current, id)
            : null;
          const softwareBounds = !webglBounds
            ? softwareSceneRef.current?.instanceBounds.get(id)?.clone()
            : null;
          if (webglBounds) bounds.union(webglBounds);
          else if (softwareBounds) bounds.union(softwareBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
          else {
            const sourceBounds = stackingBounds(current.imported).get(id)?.clone();
            if (sourceBounds) bounds.union(sourceBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
          }
        }
      }
    }
    if (bounds.isEmpty()) {
      for (const brick of current.bricks) bounds.union(brickConstructionBounds(brick));
    }
    const currentImported = current.imported;
    if (currentImported && sceneModelRef.current === currentImported &&
      sceneProjectRef.current === propsRef.current.projectId && importedBoundsRef.current) {
      if (!selectedIds.size || bounds.isEmpty()) bounds.union(importedBoundsRef.current);
    }
    if (bounds.isEmpty()) return;

    const rectangle = hostRef.current?.getBoundingClientRect();
    if (rectangle && rectangle.width > 0 && rectangle.height > 0) {
      camera.aspect = rectangle.width / rectangle.height;
      camera.updateProjectionMatrix();
    }
    fitBoundsToView(camera, bounds, cameraStateRef.current);
    const state = cameraStateRef.current;
    cameraReferenceRef.current = {
      distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi,
    };
    invalidatorRef.current?.();

    propsRef.current.onViewCameraChange?.({
      theta: state.theta,
      phi: state.phi,
      distance: state.distance,
      target: state.target.toArray(),
      referenceDistance: state.distance,
      referenceTarget: state.target.toArray(),
    });
  };

  const focusPartIds = (ids: readonly string[]) => {
    const camera = cameraRef.current;
    if (!camera || !ids.length) return;
    const current = propsRef.current;
    const idSet = new Set(ids);
    const bounds = new Box3();
    for (const brick of current.bricks) {
      if (idSet.has(brick.id)) bounds.union(brickConstructionBounds(brick));
    }
    const selectedImported = current.imported &&
      sceneModelRef.current === current.imported &&
      sceneProjectRef.current === current.projectId;
    if (selectedImported && current.imported) {
      for (const id of idSet) {
        if (!current.imported.instances.some(instance => instance.id === id)) continue;
        const webglBounds = importedRootRef.current
          ? importedSelectionBounds(importedRootRef.current, id)
          : null;
        const softwareBounds = !webglBounds
          ? softwareSceneRef.current?.instanceBounds.get(id)?.clone()
          : null;
        if (webglBounds) bounds.union(webglBounds);
        else if (softwareBounds) bounds.union(softwareBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
        else {
          const sourceBounds = stackingBounds(current.imported).get(id)?.clone();
          if (sourceBounds) bounds.union(sourceBounds.translate(new Vector3(0, importedOffsetRef.current, 0)));
        }
      }
    }
    if (bounds.isEmpty() && overlayRef.current) {
      for (const id of idSet) {
        const collisionBox = overlayRef.current.collisions.get(id);
        if (collisionBox) bounds.union(collisionBox.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
      }
    }
    if (bounds.isEmpty()) return;

    const rectangle = hostRef.current?.getBoundingClientRect();
    if (rectangle && rectangle.width > 0 && rectangle.height > 0) {
      camera.aspect = rectangle.width / rectangle.height;
      camera.updateProjectionMatrix();
    }
    fitBoundsToView(camera, bounds, cameraStateRef.current);
    const state = cameraStateRef.current;
    cameraReferenceRef.current = {
      distance: state.distance, target: state.target.clone(), theta: state.theta, phi: state.phi,
    };
    invalidatorRef.current?.();

    propsRef.current.onViewCameraChange?.({
      theta: state.theta,
      phi: state.phi,
      distance: state.distance,
      target: state.target.toArray(),
      referenceDistance: state.distance,
      referenceTarget: state.target.toArray(),
    });
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new Scene();
    scene.background = new Color(hideConstructionGround && darkMode ? "#4b5158" : darkMode ? "#111a18" : "#eef1ec");
    const camera = new PerspectiveCamera(42, 1, 0.1, 4000);
    const overlay = new ConnectionOverlay(host);
    overlayRef.current = overlay;
    const rotationGizmo = new SelectionRotationGizmo(host, {
      onStart: () => {
        beginSelectionRotationPreview();
        propsRef.current.onStartSelectionRotation?.();
      },
      onChange: (axis, deltaDegrees, pivot) => {
        previewSelectionRotation(axis, deltaDegrees, pivot, importedOffsetRef.current);
        propsRef.current.onChangeSelectionRotation?.(axis, deltaDegrees, pivot, importedOffsetRef.current);
      },
      onEnd: () => {
        propsRef.current.onEndSelectionRotation?.();
        endSelectionRotationPreview();
      },
      onSetAngle: (axis, degrees, pivot) => {
        propsRef.current.onSetSelectionRotation?.(axis, degrees, pivot);
      },
    });
    rotationGizmoRef.current = rotationGizmo;
    const flexDragPreview = new FlexDragPreview(scene);
    let activeFlexPreview: {
      id: string;
      matrix: Affine;
      colorHex: string;
      spec: FlexSpec;
      movedIndex: number;
      movedPosition: FlexAnchor;
      movedTangent?: FlexAnchor | null;
      dirty: boolean;
    } | null = null;
    const clearFlexDragPreview = () => {
      if (!activeFlexPreview) return;
      const prev = activeFlexPreview;
      activeFlexPreview = null;
      flexDragPreview.clear();
      if (importedRootRef.current && !propsRef.current.hiddenIds?.has(prev.id)) {
        instanceIndex(importedRootRef.current)?.show(prev.id);
      }
      invalidate();
    };
    const flexGizmo = new FlexAnchorGizmo(host, {
      onSelectAnchor: index => propsRef.current.onSelectFlexAnchor?.(index),
      onStart: () => {
        const current = propsRef.current;
        const id = current.selectedId;
        const instance = id ? current.imported?.instances.find(item => item.id === id) : undefined;
        const baseSpec = instance ? resolveFlexSpecForInstance(current.imported, instance) : null;
        if (id && instance && baseSpec && rendererRef.current instanceof WebGLRenderer) {
          const colorHex = instance.color?.hex ?? "#888888";
          activeFlexPreview = {
            id,
            matrix: instance.matrix,
            colorHex,
            spec: baseSpec,
            movedIndex: 0,
            movedPosition: baseSpec.anchors[0],
            dirty: false,
          };
          if (importedRootRef.current) instanceIndex(importedRootRef.current)?.hide(id);
          flexDragPreview.update(baseSpec, instance.matrix, colorHex, importedOffsetRef.current);
          invalidate();
          return;
        }
        current.onFlexEditStart?.();
      },
      onMoveAnchor: (index, position, endpointTangent) => {
        if (activeFlexPreview) {
          activeFlexPreview.spec = moveFlexAnchor(activeFlexPreview.spec, index, position, endpointTangent);
          activeFlexPreview.movedIndex = index;
          activeFlexPreview.movedPosition = position;
          activeFlexPreview.movedTangent = endpointTangent;
          activeFlexPreview.dirty = true;
          flexDragPreview.update(
            activeFlexPreview.spec,
            activeFlexPreview.matrix,
            activeFlexPreview.colorHex,
            importedOffsetRef.current,
          );
          invalidate();
          return;
        }
        const id = propsRef.current.selectedId;
        if (id) propsRef.current.onMoveFlexAnchor?.(id, index, position, endpointTangent);
      },
      onEnd: () => {
        if (activeFlexPreview) {
          const finished = activeFlexPreview;
          clearFlexDragPreview();
          if (finished.dirty) {
            propsRef.current.onFlexEditStart?.();
            propsRef.current.onMoveFlexAnchor?.(
              finished.id,
              finished.movedIndex,
              finished.movedPosition,
              finished.movedTangent,
            );
            propsRef.current.onFlexEditEnd?.();
          }
          return;
        }
        propsRef.current.onFlexEditEnd?.();
      },
      resolveSnap: (_index, worldPoint, pointer) => {
        const current = propsRef.current;
        const id = current.selectedId;
        if (!id) return null;
        const snap = snapFlexEndpoint(
          current.imported,
          current.bricks,
          id,
          worldPoint,
          importedOffsetRef.current,
          current.hiddenIds,
          1.25,
          pointer,
        );
        return snap
          ? {
            position: new Vector3(...snap.worldScene),
            axisWorldScene: snap.axisWorldScene ? new Vector3(...snap.axisWorldScene) : undefined,
          }
          : null;
      },
      onSnapCommit: () => {
        playSoundEffect("brickPlacement");
      },
    });
    flexGizmoRef.current = flexGizmo;
    let failedRenderer: WebGLRenderer | null = null;
    const recover = (renderer: WebGLRenderer) => {
      if (rendererRef.current !== renderer || failedRenderer === renderer) return;
      failedRenderer = renderer;
      buildControllerRef.current?.abort();
      setGraphicsProfile(nextGraphicsProfile(rendererProfileRef.current));
    };
    const contextLost = (event: Event) => {
      const renderer = rendererRef.current;
      if (!(renderer instanceof WebGLRenderer) || event.target !== renderer.domElement) return;
      event.preventDefault();
      recover(renderer);
    };
    const removeRenderer = () => {
      const renderer = rendererRef.current;
      rendererRef.current = null;
      if (!renderer) return;
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      if (renderer instanceof WebGLRenderer) {
        renderer.dispose();
        renderer.forceContextLoss();
      }
      renderer.domElement.remove();
    };
    const replaceRenderer = (profile: GraphicsProfile) => {
      removeRenderer();
      failedRenderer = null;
      let activeProfile = profile;
      let renderer: WebGLRenderer | FallbackRenderer | null = createViewportRenderer(profile);
      if (!renderer && profile === "standard") {
        activeProfile = "legacy";
        renderer = createViewportRenderer(activeProfile);
      }
      if (!renderer) {
        activeProfile = "software";
        renderer = new FallbackRenderer();
      }
      rendererProfileRef.current = activeProfile;
      const canvas = renderer.domElement;
      canvas.className = "builder-webgl-canvas";
      canvas.setAttribute("data-renderer", renderer instanceof WebGLRenderer ? "webgl" : "canvas-fallback");
      if (renderer instanceof WebGLRenderer) canvas.dataset.webglProfile = activeProfile;
      canvas.setAttribute("aria-label", renderer instanceof WebGLRenderer
        ? "Interactive 3D brick building area" : translateRef.current("canvas.fallbackAria"));
      canvas.setAttribute("role", "application");
      canvas.style.touchAction = "none";
      canvas.style.userSelect = "none";
      if (renderer instanceof WebGLRenderer) canvas.addEventListener("webglcontextlost", contextLost);
      const { width, height } = host.getBoundingClientRect();
      if (width > 0 && height > 0) setRendererSize(renderer, width, height);
      // Keep the connection overlay above either canvas after replacements.
      host.prepend(canvas);
      rendererRef.current = renderer;
      setRendererVersion(version => version + 1);
    };
    replaceRendererRef.current = replaceRenderer;
    replaceRenderer("standard");

    scene.add(createBuilderLighting());

    const boardMaterial = new MeshLambertMaterial({ color: darkMode ? "#1d2b26" : "#e1e6df" });
    const board = new Mesh(new BoxGeometry(34, 0.14, 34), boardMaterial);
    board.name = "construction-floor";
    board.position.y = -0.1;
    board.receiveShadow = true;
    scene.add(board);
    const gridMaterial = new LineBasicMaterial({
      color: darkMode ? "#91ad9b" : "#96a99d",
      transparent: true,
      opacity: darkMode ? 0.72 : 0.62,
    });
    const grid = new LineSegments(createStudGridGeometry(constructionArea(new Box3())), gridMaterial);
    grid.name = "construction-grid";
    grid.position.set(0, -0.025, 0);
    scene.add(grid);
    let floorSignature = "";
    const refreshConstructionArea = (candidate?: Box3) => {
      const bounds = candidate
        ? constructionBoundsRef.current.clone().union(candidate)
        : new Box3();
      if (!candidate) {
        for (const brick of propsRef.current.bricks) bounds.union(brickConstructionBounds(brick));
        const model = propsRef.current.imported;
        if (model && sceneProjectRef.current === propsRef.current.projectId && sceneModelRef.current === model) {
          const root = importedRootRef.current;
          if (root) {
            root.updateMatrixWorld(true);
            const index = instanceIndex(root);
            for (const entry of index?.records.values() ?? []) {
              if (!entry.bounds.isEmpty()) bounds.union(entry.bounds.clone().applyMatrix4(root.matrixWorld));
            }
          } else if (softwareSceneRef.current) {
            const offset = new Vector3(0, importedOffsetRef.current, 0);
            for (const instanceBounds of softwareSceneRef.current.instanceBounds.values()) {
              bounds.union(instanceBounds.clone().translate(offset));
            }
          }
        }
        constructionBoundsRef.current.copy(bounds);
      } else {
        constructionBoundsRef.current.union(candidate);
      }
      const area = constructionArea(bounds);
      const signature = [area.minX, area.maxX, area.minZ, area.maxZ, area.gridStride].join(":");
      if (signature === floorSignature) return;
      floorSignature = signature;
      constructionAreaRef.current = area;
      const previousBoardGeometry = board.geometry;
      board.geometry = new BoxGeometry(area.width, 0.14, area.depth);
      board.position.set(area.centerX, -0.1, area.centerZ);
      previousBoardGeometry.dispose();
      const previousGridGeometry = grid.geometry;
      grid.geometry = createStudGridGeometry(area);
      grid.position.set(area.centerX, -0.025, area.centerZ);
      previousGridGeometry.dispose();
      invalidatorRef.current?.();
    };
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
        setInstructionCameraMirrorX(camera, false);
        makeCameraPosition(camera, state.target, state.theta, state.phi, state.distance);
        updateCameraAxisIndicator(cameraAxisIndicatorRef.current, state.theta, state.phi);
        applyInstructionCameraRotation(camera, state.target, propsRef.current.viewRotation);
        setInstructionCameraMirrorX(camera, propsRef.current.mirrorInstructionView);
        const activeRenderer = rendererRef.current;
        if (!activeRenderer || activeRenderer === failedRenderer) return;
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
              return;
            }
            if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh ||
              !(object.material instanceof ShaderMaterial)) return;
            const mode = propsRef.current.edgeMode;
            const thick = mode === "thick";
            if (object.userData.legacyEdges && profile === "legacy") {
              object.material.uniforms.lineWidth.value = thick ? 18 : NORMAL_EDGE_WIDTH_PX;
              object.material.uniforms.edgeOpacity.value = 1;
              object.material.uniforms.edgeColor.value.set("#000000");
              object.visible = mode !== "off" && (!interactive || thick);
            } else if (!object.userData.legacyEdges && profile === "standard") {
              object.material.uniforms.lineWidth.value = thick ? THICK_EDGE_WIDTH_PX : NORMAL_EDGE_WIDTH_PX * ratio;
              object.material.uniforms.edgeContrast.value = thick ? 1 : NORMAL_EDGE_CONTRAST;
              object.material.uniforms.blackLineWidth.value = thick ? NORMAL_EDGE_WIDTH_PX * ratio : 0;
              object.visible = mode !== "off";
            } else {
              object.visible = false; // A renderer swap can precede rebuilding local draw batches.
            }
            setWideLineResolution(object.material, activeRenderer.domElement.width, activeRenderer.domElement.height);
          });
          syncHiddenImported();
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
          );
        }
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

    const resizeObserver = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      const selectionGesture = selectionGestureRef.current;
      if (selectionGesture &&
        (selectionGesture.viewportWidth !== width || selectionGesture.viewportHeight !== height)) {
        const previousWidth = selectionGesture.viewportWidth;
        const previousHeight = selectionGesture.viewportHeight;
        selectionGesture.start = remapSelectionPoint(
          selectionGesture.start, previousWidth, previousHeight, width, height,
        );
        selectionGesture.points = selectionGesture.points.map(point =>
          remapSelectionPoint(point, previousWidth, previousHeight, width, height),
        );
        selectionGesture.viewportWidth = width;
        selectionGesture.viewportHeight = height;
        const path = selectionMarqueePathRef.current;
        if (path) {
          selectionMarqueeSvgRef.current?.setAttribute("viewBox", `0 0 ${width} ${height}`);
          const end = selectionGesture.points.at(-1) ?? selectionGesture.start;
          const points = selectionGesture.mode === "rectangle"
            ? [
              selectionGesture.start,
              { x: end.x, y: selectionGesture.start.y },
              end,
              { x: selectionGesture.start.x, y: end.y },
            ]
            : selectionGesture.points;
          const [first, ...rest] = points;
          path.setAttribute("d", `M ${first.x} ${first.y} ${rest.map(point => `L ${point.x} ${point.y}`).join(" ")} Z`);
          path.style.display = "block";
        }
      }
      if (rendererRef.current) setRendererSize(rendererRef.current, width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      // The user may have deliberately zoomed the model. UI changes such as
      // selecting a part resize this canvas; keep the camera distance and
      // target instead of fitting the model again on every resize.
      invalidate();
    });
    resizeObserver.observe(host);
    invalidate();

    return () => {
      assemblyAnimationRef.current?.();
      assemblyAnimationRef.current = null;
      rotationGizmo.dispose(); if (rotationGizmoRef.current === rotationGizmo) rotationGizmoRef.current = null;
      clearFlexDragPreview();
      flexDragPreview.dispose();
      flexGizmo.dispose(); if (flexGizmoRef.current === flexGizmo) flexGizmoRef.current = null;
      overlay.dispose(); if (overlayRef.current === overlay) overlayRef.current = null;
      resizeObserver.disconnect();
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
      scene.traverse((object) => {
        if (object instanceof InstancedMesh) object.dispose();
        if (object instanceof Mesh) {
          disposeMaterial(object.material);
          if (!geometryCacheHas(object.geometry)) object.geometry.dispose();
        } else if (object instanceof LineSegments) {
          disposeMaterial(object.material);
          object.geometry.dispose();
        }
      });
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
  }, [viewRotation?.[0], viewRotation?.[1], viewRotation?.[2], mirrorInstructionView]);

  useEffect(() => {
    invalidatorRef.current?.();
  }, [selectedRotationAnchor?.[0], selectedRotationAnchor?.[1], selectedRotationAnchor?.[2], flexEditingActive, selectedFlexAnchorIndex]);

  useEffect(() => { refreshInstructionFocus(); }, [
    instructionFocusIds, instructionHighlightEnabled, instructionFadePreviousParts,
  ]);
  useEffect(() => { if (viewStepId) restoreStepCamera(); }, [
    viewStepId, viewCamera, viewStudioCameraScale,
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
    if (changedProject && !retry && graphicsProfile !== "standard") {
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
          camera.updateProjectionMatrix();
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

  useEffect(() => { rollbackRef.current?.(); }, [projectId, toolMode]);
  useEffect(() => {
    if (dragRef.current && (dragRef.current.id !== selectedId || sceneModelRef.current !== imported)) rollbackRef.current?.();
    if (!dragRef.current) refreshConnections();
    invalidatorRef.current?.();
  }, [imported, selectedId, projectId]);
  useEffect(() => {
    if (overlayRef.current) overlayRef.current.visible = showConnections;
    invalidatorRef.current?.();
  }, [showConnections]);
  useEffect(() => {
    const controller = new AbortController();
    if (overlayRef.current) {
      overlayRef.current.collisions = new Map();
      overlayRef.current.focusedCollisions = new Set();
    }
    setCollisionState({
      count: 0, pairs: [], uncertain: false, uncertainIds: [], pending: showCollisions, failed: false,
      progress: showCollisions ? { phase: "preparing", percent: 0 } : null,
    });
    invalidatorRef.current?.();
    if (showCollisions) {
      const offset = sceneModelRef.current && sceneProjectRef.current === projectId ? importedOffsetRef.current : undefined;
      void collisionChecker.check(bricks, imported, controller.signal, offset, progress => {
        if (controller.signal.aborted) return;
        setCollisionState(current => current.pending ? { ...current, progress } : current);
      }).then(result => {
        if (controller.signal.aborted) return;
        if (overlayRef.current) overlayRef.current.collisions = result.boxes;
        setActiveCollisionPairKey(currentKey =>
          currentKey && result.pairs.some(([a, b]) => JSON.stringify([a, b]) === currentKey) ? currentKey : null,
        );
        setCollisionState({
          count: result.boxes.size, pairs: result.pairs, uncertain: result.uncertain, uncertainIds: result.uncertainIds,
          pending: false, failed: false, progress: null,
        });
        invalidatorRef.current?.();
      }).catch(error => {
        if (!controller.signal.aborted) {
          setActiveCollisionPairKey(null);
          setCollisionState({ count: 0, pairs: [], uncertain: true, uncertainIds: [], pending: false, failed: true, progress: null });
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
    previousRoot.traverse((object) => {
      if (object instanceof InstancedMesh) object.dispose();
      if (object instanceof Mesh) {
        disposeMaterial(object.material);
        if (!geometryCacheHas(object.geometry)) object.geometry.dispose();
      } else if (object instanceof LineSegments) {
        disposeMaterial(object.material);
        object.geometry.dispose();
      }
    });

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

    const updateCamera = (
      theta: number,
      phi: number,
      distance: number,
      target = cameraStateRef.current.target,
    ) => {
      const cameraState = cameraStateRef.current;
      const camera = cameraRef.current;
      if (!camera) return;
      cameraState.theta = theta;
      // Zoom and two-finger pan pass the current angle through unchanged.
      // Preserve a deliberate near-top preset unless the user orbits vertically.
      if (Math.abs(phi - cameraState.phi) >= 1e-9) {
        const minPhi = cameraState.phi < 0.25 ? 0.08 : 0.25;
        cameraState.phi = Math.max(minPhi, Math.min(1.42, phi));
      }
      const maxDistance = Math.max(1500, camera.far / 2);
      cameraState.distance = Math.max(3, Math.min(maxDistance, distance));
      cameraState.target.copy(target);
      const basisRef = propsRef.current.finePositionBasisRef;
      if (basisRef) basisRef.current = cameraGroundBasis(cameraState.theta, cameraState.phi);
      interactionTimeRef.current = performance.now();
      makeCameraPosition(
        camera,
        cameraState.target,
        cameraState.theta,
        cameraState.phi,
        cameraState.distance,
      );
      updateCameraAxisIndicator(cameraAxisIndicatorRef.current, cameraState.theta, cameraState.phi);
      invalidatorRef.current?.();
    };

    const makeRay = (point: PointerPoint) => {
      const rect = host.getBoundingClientRect();
      const ndc = new Vector2(
        ((point.x - rect.left) / rect.width) * 2 - 1,
        -((point.y - rect.top) / rect.height) * 2 + 1,
      );
      const camera = cameraRef.current;
      if (!camera) return null;
      const raycaster = raycasterRef.current;
      raycaster.setFromCamera(ndc, camera);
      return raycaster;
    };

    const findBrick = (point: PointerPoint, requestedExcluded?: ReadonlySet<string>): BrickHit | null => {
      const hiddenParts = propsRef.current.hiddenIds;
      const excluded = hiddenParts?.size
        ? new Set([...(requestedExcluded ?? []), ...hiddenParts]) : requestedExcluded;
      const raycaster = makeRay(point);
      const root = brickRootRef.current;
      if (!raycaster || !root) return null;
      importedRootRef.current?.updateMatrixWorld(true);
      const brickMeshes = root.children.filter(
        (child): child is Mesh =>
          child instanceof Mesh &&
          (typeof child.userData.brickId === "string" ||
            Array.isArray(child.userData.brickIds)),
      );
      const intersections = raycaster.intersectObjects(brickMeshes, false).filter(hit => {
        const id = hit.object.userData.brickId ?? (hit.instanceId !== undefined
          ? hit.object.userData.brickIds?.[hit.instanceId] : undefined);
        return !excluded?.has(id);
      });
      const hit = intersections[0];
      const sceneMatches = sceneModelRef.current === propsRef.current.imported && sceneProjectRef.current === propsRef.current.projectId;
      const importedRoot = sceneMatches ? importedRootRef.current : null;
      const importedHit = importedRoot ? instanceIndex(importedRoot)?.pick(raycaster, excluded) : null;
      const software = sceneMatches ? softwareSceneRef.current : undefined;
      const softwareHit = software ? pickSoftwareInstance(raycaster.ray, software, importedOffsetRef.current, excluded) : null;
      const sourceHit = importedHit ?? softwareHit;
      if (sourceHit && (!hit || sourceHit.point.distanceTo(raycaster.ray.origin) < hit.distance)) return sourceHit;
      if (!hit) return null;
      let id = hit.object.userData.brickId as string | undefined;
      if (!id && hit.instanceId !== undefined) {
        const ids = hit.object.userData.brickIds as string[] | undefined;
        id = ids?.[hit.instanceId];
      }
      return id ? { id, point: hit.point.clone() } : null;
    };

    const boundsForSelectionId = (
      current: typeof propsRef.current,
      id: string,
      bricksById: ReadonlyMap<string, Brick>,
      importedById: ReadonlyMap<string, NonNullable<typeof current.imported>["instances"][number]>,
      modelBounds: ReadonlyMap<string, Box3> | undefined,
    ): Box3 | null => {
      if (current.hiddenIds?.has(id)) return null;
      const brick = bricksById.get(id);
      if (brick) return brickConstructionBounds(brick);
      const instance = importedById.get(id);
      if (!instance || !current.imported) return null;
      const sceneMatches = sceneModelRef.current === current.imported && sceneProjectRef.current === current.projectId;
      if (sceneMatches && importedRootRef.current) {
        const record = instanceIndex(importedRootRef.current)?.records.get(id);
        if (record && !record.bounds.isEmpty()) {
          return record.bounds.clone().applyMatrix4(importedRootRef.current.matrixWorld);
        }
      }
      if (sceneMatches) {
        const bounds = softwareSceneRef.current?.instanceBounds.get(id)?.clone();
        if (bounds) return bounds.translate(new Vector3(0, importedOffsetRef.current, 0));
      }
      const sourceBounds = modelBounds?.get(id)?.clone();
      return sourceBounds?.translate(new Vector3(0, importedOffsetRef.current, 0)) ?? null;
    };

    const rebaseSelectionGesture = (
      gesture: ActiveSelectionGesture,
      rectangle: DOMRect,
    ) => {
      const deltaX = gesture.viewportLeft - rectangle.left;
      const deltaY = gesture.viewportTop - rectangle.top;
      if (deltaX || deltaY) {
        gesture.start = { x: gesture.start.x + deltaX, y: gesture.start.y + deltaY };
        gesture.points = gesture.points.map(point => ({
          x: point.x + deltaX,
          y: point.y + deltaY,
        }));
        gesture.viewportLeft = rectangle.left;
        gesture.viewportTop = rectangle.top;
      }
    };

    const selectionIdsInRegion = (gesture: ActiveSelectionGesture): string[] => {
      const rectangle = host.getBoundingClientRect();
      rebaseSelectionGesture(gesture, rectangle);
      if (rectangle.width <= 0 || rectangle.height <= 0) return [];
      importedRootRef.current?.updateMatrixWorld(true);
      const current = propsRef.current;
      const bricksById = new Map(current.bricks.map(part => [part.id, part]));
      const importedById = new Map((current.imported?.instances ?? []).map(part => [part.id, part]));
      const modelBounds = current.imported ? stackingBounds(current.imported) : undefined;
      let polygon: SelectionPoint[];
      if (gesture.mode === "rectangle") {
        const end = gesture.points.at(-1) ?? gesture.start;
        polygon = [
          gesture.start,
          { x: end.x, y: gesture.start.y },
          end,
          { x: gesture.start.x, y: end.y },
        ];
      } else {
        polygon = gesture.points;
      }
      const intersectsRegion = createSelectionRegionTester(
        gesture.camera, rectangle.width, rectangle.height, polygon,
      );
      const ids = new Set<string>();
      for (const part of current.bricks) {
        const bounds = boundsForSelectionId(current, part.id, bricksById, importedById, modelBounds);
        if (bounds && intersectsRegion(bounds)) ids.add(part.id);
      }
      for (const instance of current.imported?.instances ?? []) {
        const bounds = boundsForSelectionId(current, instance.id, bricksById, importedById, modelBounds);
        if (bounds && intersectsRegion(bounds)) ids.add(instance.id);
      }
      return [...ids];
    };

    const hideSelectionMarquee = () => {
      if (selectionMarqueePathRef.current) selectionMarqueePathRef.current.style.display = "none";
    };

    const drawSelectionMarquee = (gesture: ActiveSelectionGesture, point: SelectionPoint) => {
      const path = selectionMarqueePathRef.current;
      if (!path) return;
      const rectangle = host.getBoundingClientRect();
      selectionMarqueeSvgRef.current?.setAttribute("viewBox", `0 0 ${rectangle.width} ${rectangle.height}`);
      let points: SelectionPoint[];
      if (gesture.mode === "rectangle") {
        points = [
          gesture.start,
          { x: point.x, y: gesture.start.y },
          point,
          { x: gesture.start.x, y: point.y },
        ];
      } else {
        points = gesture.points;
      }
      const [first, ...rest] = points;
      path.setAttribute("d", `M ${first.x} ${first.y} ${rest.map(item => `L ${item.x} ${item.y}`).join(" ")} Z`);
      path.style.display = "block";
    };

    const projectToPlane = (point: PointerPoint, y: number): Position3 | null => {
      const raycaster = makeRay(point);
      if (!raycaster) return null;
      const plane = new Plane(new Vector3(0, 1, 0), -y);
      const intersection = raycaster.ray.intersectPlane(plane, new Vector3());
      return intersection
        ? { x: intersection.x, y, z: intersection.z }
        : null;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Element &&
        event.target.closest("button, input, select, textarea, .canvas-collision-status, [data-canvas-overlay], [data-camera-axis-control]")) return;
      event.preventDefault();
      if (!event.deltaY) return;

      const rect = host.getBoundingClientRect();
      const delta = event.deltaY * (
        event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? Math.max(1, rect.height)
            : 1
      );
      const state = cameraStateRef.current;
      const camera = cameraRef.current;
      if (!camera) return;

      const raycaster = makeRay({ x: event.clientX, y: event.clientY });
      const cameraDirection = camera.getWorldDirection(new Vector3());
      const zoomPlane = new Plane().setFromNormalAndCoplanarPoint(cameraDirection, state.target);
      const anchor = raycaster?.ray.intersectPlane(zoomPlane, new Vector3());
      const requestedDistance = state.distance * Math.exp(Math.max(-1200, Math.min(1200, delta)) * 0.001);
      const maxDistance = Math.max(1500, camera.far / 2);
      const nextDistance = Math.max(3, Math.min(maxDistance, requestedDistance));
      if (nextDistance === state.distance) return;
      const nextTarget = anchor
        ? state.target.clone().addScaledVector(anchor.sub(state.target), 1 - nextDistance / state.distance)
        : state.target.clone();
      updateCamera(state.theta, state.phi, requestedDistance, nextTarget);

      const current = propsRef.current;
      const reference = cameraReferenceRef.current;
      current.onViewCameraChange?.({
        theta: state.theta,
        phi: state.phi,
        distance: state.distance,
        target: state.target.toArray(),
        referenceDistance: reference.distance,
        referenceTarget: reference.target.toArray(),
      });
    };
    const placementTarget = (point: PointerPoint): Position3 | null => {
      const hit = findBrick(point);
      if (!hit) return projectToPlane(point, 0);
      const brick = propsRef.current.bricks.find(item => item.id === hit.id);
      const y = brick ? brick.y + BRICK_HEIGHT : Math.max(0, hit.point.y);
      return projectToPlane(point, y);
    };
    let snapContext: { original?: ImportedModel; prepared: PreparedPart; model: ImportedModel } | undefined;
    let placementLatch: MagneticLatch | undefined;
    const updatePlacementPreview = (destination: Position3 | null): Affine | undefined => {
      if (!destination || propsRef.current.toolMode !== "build") return;
      const x = Math.round(destination.x * 2) / 2;
      const z = Math.round(destination.z * 2) / 2;
      placementTargetRef.current = { x, y: destination.y, z };
      const brick = placementPreviewBrickRef.current;
      if (brick) {
        const next = { ...brick, x, y: destination.y, z };
        placementPreviewBrickRef.current = next;
        const mesh = placementRootRef.current;
        if (mesh instanceof Mesh) {
          mesh.position.set(x, destination.y, z);
          mesh.rotation.set(0, 0, 0);
        }
      }
      const preview = placementPreviewGeometryRef.current;
      if (preview) {
        let matrix = [...(placementSourceMatrixRef.current ?? preview.matrix)] as Affine;
        matrix[3] = x * 20;
        matrix[7] = (placementBottomRef.current - destination.y) * 20;
        matrix[11] = z * 20;
        const { imported: original, placementPreview: prepared } = propsRef.current;
        if (prepared) {
          if (snapContext?.original !== original || snapContext?.prepared !== prepared) {
            snapContext = { original, prepared, model: placementSnapModel(original, prepared) };
            placementLatch = undefined;
          }
          const onFloor = Math.abs(destination.y) < 0.01;
          let snapped = magneticConstructionTransform(snapContext.model, PLACEMENT_SNAP_ID, {
            x: destination.x,
            y: destination.y - importedOffsetRef.current - prepared.bottom,
            z: destination.z,
          }, placementLatch, onFloor);
          if (!onFloor && !snapped.transform.contacts.length) {
            // Coaxial/side-mounted parts (e.g. wheels, gears, propellers on a
            // horizontal axle) mate near the 3D hit height rather than shifted
            // above it by their full bounding-box bottom.
            const directHit = magneticConstructionTransform(snapContext.model, PLACEMENT_SNAP_ID, {
              x: destination.x,
              y: destination.y - importedOffsetRef.current,
              z: destination.z,
            }, placementLatch, false, !!original);
            if (directHit.transform.contacts.length) snapped = directHit;
          }
          placementLatch = snapped.latch;
          matrix = [...snapped.transform.matrix] as Affine;
          if (overlayRef.current) overlayRef.current.contacts = snapped.transform.contacts;
          setConnectionStatus(snapped.transform.contacts.length
            ? { id: "canvas.magnetSnapped", values: { count: snapped.transform.contacts.length } }
            : null);
          // The preview root is in world coordinates; project transforms are not.
          const world = [...matrix] as Affine;
          world[7] -= importedOffsetRef.current * 20;
          preview.matrix = world;
          placementMatrixRef.current = [...world] as Affine;
          placementIndexRef.current?.preview(PLACEMENT_PREVIEW_ID, world);
          invalidatorRef.current?.();
          return matrix;
        }
        preview.matrix = matrix;
        placementMatrixRef.current = [...matrix] as Affine;
        placementIndexRef.current?.preview(PLACEMENT_PREVIEW_ID, matrix);
      }
      invalidatorRef.current?.();
      return undefined;
    };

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
    const resolveDrag = (drag: DragCandidate) => {
      if (!drag.destination || !drag.needsSnap) return;
      const pointerDestination = { ...drag.destination };
      let onConstructionFloor = false;
      if (drag.matrix && propsRef.current.imported) {
        const offset = importedOffsetRef.current;
        const instance = propsRef.current.imported.instances.find(item => item.id === drag.id);
        const bounds = stackingBounds(propsRef.current.imported).get(drag.id);
        const originY = instance ? -instance.matrix[7] / 20 + offset : drag.origin.y;
        let support: { id: string; point: Vector3 } | null = null;
        let supportTarget: { x: number; z: number } | undefined;
        // Settle toward the floor from the original height, including raised
        // supports with empty space underneath (for example a vehicle roof).
        if (instance && bounds && !instance.tiltX && !instance.tiltZ) {
          const modelOriginY = originY - offset;
          const floorPosition = modelOriginY - bounds.min.y;
          // The surface under the pointer chooses the storey. Original drag
          // height alone makes either the lowest opening or upper shelves
          // unreachable. Exclude the dragged preview from this hit test.
          support = drag.pointer ? findBrick(drag.pointer, new Set(drag.members.map(member => member.id))) : null;
          const supportBounds = support ? stackingBounds(propsRef.current.imported).get(support.id) : undefined;
          const undersideY = supportBounds ? supportBounds.min.y - (bounds.max.y - modelOriginY) : -Infinity;
          // A lower face (or the lower half of a side) targets the underside.
          // Do not offer an underside that would push the moving part through
          // the construction floor. Bounds provide only a hint; connectors and
          // the collision check still decide whether this attachment is valid.
          const face = supportBounds && support && undersideY >= floorPosition &&
            support.point.y - offset < (supportBounds.min.y + supportBounds.max.y) / 2 ? "bottom" : "top";
          if (drag.supportId !== support?.id || drag.supportFace !== face) drag.magneticLatch = undefined;
          drag.supportId = support?.id;
          drag.supportFace = face;
          const targetY = supportBounds
            ? face === "bottom" ? undersideY : supportBounds.max.y + floorPosition
            : undefined;
          const target = supportBounds && support && drag.grabOffset
            ? { x: support.point.x + drag.grabOffset.x, z: support.point.z + drag.grabOffset.z }
            : drag.destination;
          if (supportBounds && support) supportTarget = { x: target.x, z: target.z };
          drag.destination = settledDragPosition(propsRef.current.imported, drag.id, {
            ...target,
            y: floorPosition,
          }, modelOriginY, targetY);
          drag.destination.y += offset;
          onConstructionFloor = Math.abs(drag.destination.y - (floorPosition + offset)) < 0.05;
        } else {
          onConstructionFloor = !!bounds &&
            Math.abs(bounds.min.y + offset + drag.destination.y - originY) < 0.05;
        }
        const requested = { ...drag.destination, y: drag.destination.y - offset };
        let magnetic = onConstructionFloor
          ? magneticConstructionTransform(propsRef.current.imported, drag.id, requested, drag.magneticLatch, true, true)
          : magneticConstructionTransform(propsRef.current.imported, drag.id, requested, drag.magneticLatch, false, true);
        if (support && supportTarget &&
            !magnetic.transform.contacts.some(contact => contact.targetId === support!.id)) {
          // Coaxial and side-mounted connections (such as wheels, gears or
          // propellers on a horizontal axle/pin) mate near the 3D hit point on
          // the targeted part rather than above or below its bounding box.
          const supportHitY = support.point.y - offset;
          const candidates = [
            { x: supportTarget.x, y: supportHitY, z: supportTarget.z },
            ...(drag.grabOffset && (Math.abs(drag.grabOffset.x) > 1e-4 || Math.abs(drag.grabOffset.z) > 1e-4)
              ? [{ x: support.point.x, y: supportHitY, z: support.point.z }]
              : []),
          ];
          for (const candidate of candidates) {
            const attempt = magneticConstructionTransform(
              propsRef.current.imported, drag.id, candidate, drag.magneticLatch, false, true,
            );
            if (attempt.transform.contacts.some(contact => contact.targetId === support!.id)) {
              magnetic = attempt;
              break;
            }
          }
        }
        let result = magnetic.transform;
        const returnTarget = {
          x: pointerDestination.x,
          y: pointerDestination.y - offset,
          z: pointerDestination.z,
        };
        if (!result.contacts.length && drag.matrix && drag.importedAtStart &&
            propsRef.current.imported === drag.importedAtStart && drag.members.length === 1 &&
            hasPreviousConnectionNear(drag.importedAtStart, drag.id, returnTarget)) {
          const previous = restoreExistingConnection(drag.importedAtStart, drag.id, returnTarget);
          if (previous && !previous.contacts.some(contact =>
            drag.members.some(member => member.id === contact.targetId))) {
            result = previous;
          }
        }
        drag.magneticLatch = result === magnetic.transform ? magnetic.latch : undefined;
        drag.connection = result;
        if (overlayRef.current) {
          overlayRef.current.contacts = result.contacts;
        }
        setConnectionStatus(result.status === "candidate"
          ? { id: "canvas.magnetSnapped", values: { count: result.contacts.length } }
          : { id: result.status === "no-data" ? "canvas.connectionDataUnavailable" : "canvas.noMatchingConnection" });
        const position = { x: result.matrix[3] / 20, y: -result.matrix[7] / 20, z: result.matrix[11] / 20 };
        drag.destination = { ...position, y: position.y + offset };
      } else {
        const brick = drag.members.find(member => member.id === drag.id)?.brick;
        const originalBounds = brick ? brickConstructionBounds(brick) : null;
        if (brick && originalBounds && !brick.tiltX && !brick.tiltZ) {
          drag.destination.y = brick.y - originalBounds.min.y;
        }
        onConstructionFloor = !!originalBounds &&
          Math.abs(originalBounds.min.y + drag.destination.y - drag.origin.y) < 0.05;
        if (brick && onConstructionFloor) {
          drag.destination.x = snapFloorCoordinate(drag.destination.x, originalBounds!.min.x, brick.x);
          drag.destination.z = snapFloorCoordinate(drag.destination.z, originalBounds!.min.z, brick.z);
        } else {
          drag.destination.x = Math.round(drag.destination.x * 2) / 2;
          drag.destination.z = Math.round(drag.destination.z * 2) / 2;
        }
        if (brick && originalBounds && !brick.tiltX && !brick.tiltZ) {
          const moving = originalBounds.clone().translate(new Vector3(
            drag.destination.x - brick.x, drag.destination.y - brick.y, drag.destination.z - brick.z,
          ));
          drag.destination.y += liftOverlaps(moving,
            propsRef.current.bricks.filter(other => other.id !== brick.id).map(brickConstructionBounds));
        }
      }
      drag.needsSnap = false;
    };
    const updateNativeDragSelection = (drag: DragCandidate) => {
      if (drag.members.length !== 1 || drag.matrix || !drag.destination) return;
      const current = propsRef.current;
      if (!current.onSelectParts) return;
      const ids = [...connectedPartComponentAtPosition(
        current.imported,
        current.bricks,
        [drag.id],
        drag.id,
        drag.destination,
      )];
      const previousIds = drag.selectionPreviewIds ?? drag.startingSelection ?? [];
      const previous = new Set(previousIds);
      if (ids.length === previous.size && ids.every(id => previous.has(id))) return;
      drag.selectionPreviewIds = ids;
      drag.selectionPreviewed = true;
      current.onSelectParts(ids, "replace");
    };
    const queuePreview = (drag: DragCandidate) => {
      pendingPreviewRef.current = () => {
        if (dragRef.current !== drag || !drag.destination) return;
        const grouped = drag.members.length > 1;
        if (!grouped) resolveDrag(drag);
        const position = drag.destination;
        if (grouped) {
          const delta = {
            x: position.x - drag.origin.x,
            y: position.y - drag.origin.y,
            z: position.z - drag.origin.z,
          };
          for (const member of drag.members) {
            if (member.matrix) {
              const matrix = [...member.matrix] as Affine;
              matrix[3] += delta.x * 20;
              matrix[7] -= delta.y * 20;
              matrix[11] += delta.z * 20;
              if (importedRootRef.current) instanceIndex(importedRootRef.current)?.preview(member.id, matrix);
              if (softwareSceneRef.current) previewSoftware(softwareSceneRef.current, member.id, matrix);
            } else if (member.brick) {
              const preview = { ...member.brick,
                x: member.brick.x + delta.x, y: member.brick.y + delta.y, z: member.brick.z + delta.z };
              applyBrickPreview(preview);
              refreshConstructionAreaRef.current?.(brickConstructionBounds(preview));
            }
          }
          updateImportedSelection();
        } else if (drag.matrix) {
          const matrix = [...(drag.connection?.matrix ?? drag.matrix)] as Affine;
          // Connection matrices are already in original LDU coordinates.
          // A scene-unit/floor-offset round trip changes exact off-grid values
          // and must not make the visible preview differ from the transaction.
          if (!drag.connection) {
            matrix[3] = position.x * 20; matrix[7] = -(position.y - importedOffsetRef.current) * 20; matrix[11] = position.z * 20;
          }
          if (importedRootRef.current) instanceIndex(importedRootRef.current)?.preview(drag.id, matrix);
          if (softwareSceneRef.current) previewSoftware(softwareSceneRef.current, drag.id, matrix);
          updateImportedSelection();
        } else {
          const brick = propsRef.current.bricks.find(value => value.id === drag.id);
          if (brick) {
            previewBrickRef.current = { ...brick, ...position };
            applyBrickPreview(previewBrickRef.current);
            refreshConstructionAreaRef.current?.(brickConstructionBounds(previewBrickRef.current));
            updateNativeDragSelection(drag);
          }
        }
        if (grouped) {
          const root = importedRootRef.current;
          if (root) {
            root.updateMatrixWorld(true);
            const groupBounds = new Box3();
            for (const member of drag.members) {
              if (member.matrix) {
                const record = instanceIndex(root)?.records.get(member.id);
                if (record && !record.bounds.isEmpty()) groupBounds.union(record.bounds);
              }
            }
            if (!groupBounds.isEmpty()) refreshConstructionAreaRef.current?.(groupBounds);
          }
        } else if (drag.matrix) {
          const root = importedRootRef.current;
          const record = root && instanceIndex(root)?.records.get(drag.id);
          if (record && !record.bounds.isEmpty()) {
            root.updateMatrixWorld(true);
            refreshConstructionAreaRef.current?.(record.bounds.clone().applyMatrix4(root.matrixWorld));
          } else {
            const bounds = softwareSceneRef.current?.instanceBounds.get(drag.id);
            if (bounds) refreshConstructionAreaRef.current?.(bounds.clone().translate(new Vector3(0, importedOffsetRef.current, 0)));
          }
        }
      };
      interactionTimeRef.current = performance.now();
      invalidatorRef.current?.();
    };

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
      placementLatch = undefined;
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
      const hit = current.toolMode === "view" ? null : findBrick(point);
      if (current.toolMode === "build") {
        placementLatch = undefined;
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
        if (propsRef.current.toolMode === "build") {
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
          { width: rect.width, height: rect.height, fov: cameraRef.current!.fov });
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
      if (propsRef.current.toolMode === "build") {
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
          cameraState.theta - deltaX * 0.008,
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
        const moved = Math.hypot(end.x - activeSelectionGesture.start.x, end.y - activeSelectionGesture.start.y) > 5;
        if (moved) current.onSelectParts?.(selectionIdsInRegion(activeSelectionGesture), activeSelectionGesture.operation);
        else current.onSelect(null);
        selectionGestureRef.current = null;
        hideSelectionMarquee();
      }
      const stationaryTap = !isSelectionGesture && pointersRef.current.size === 1 && !cameraOnlyRef.current &&
        !longPressHandled && !!click && !click.moved &&
        performance.now() - click.startedAt < VIEW_TAP_MAX_DURATION_MS;
      const physicalTapHit = stationaryTap ? findBrick(point) : null;
      const tapHit = stationaryTap && (current.toolMode !== "view" || autoSelectOnTapRef.current)
        ? physicalTapHit : null;
      let suppressTapAction = longPressHandled || Boolean(isSelectionGesture);
      const emptyTapActionsEnabled = current.emptyDoubleTapZoomEnabled !== false;
      const emptyZoomMode = EMPTY_DOUBLE_TAP_ZOOM_MODES.has(current.toolMode);
      const buildEmptyTap = current.toolMode === "build" && emptyTapActionsEnabled;
      if (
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
            placementLatch = undefined;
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const gesture = selectionGestureRef.current;
      if (!gesture) return;
      event.preventDefault();
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      pointersRef.current.delete(gesture.pointerId);
      pointerLastRef.current.delete(gesture.pointerId);
      if (clickRef.current?.id === gesture.pointerId) clickRef.current = null;
      cameraInteractionStartRef.current = null;
      if (pointersRef.current.size === 0) cameraOnlyRef.current = false;
      if (host.hasPointerCapture(gesture.pointerId)) host.releasePointerCapture(gesture.pointerId);
    };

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
      selectionGestureRef.current = null;
      hideSelectionMarquee();
      rollback(); pointersRef.current.clear(); pointerLastRef.current.clear();
      gestureStartRef.current = null; gesturePairRef.current = null; cameraOnlyRef.current = false;
      cameraInteractionStartRef.current = null;
      previousPartTapRef.current = null;
      previousEmptyTapRef.current = null;
      if (pendingTapActionRef.current) window.clearTimeout(pendingTapActionRef.current.timer);
      pendingTapActionRef.current = null;
      clearLongPressTimer();
      longPressPointerRef.current = null;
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
  const edgeStyle = importedRootRef.current && importedSceneDetail(importedRootRef.current).edges;
  const edgeDetailHint = edgeMode === "thick" && (edgeStyle === "thin" || edgeStyle === "none")
    ? t("canvas.reducedEdges")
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
    {showConstructionControls && toolMode === "view" && <div className={`camera-view-controls${darkMode ? " is-dark" : ""}`}
      style={{ top: cameraControlsOffset ?? (sceneStatus || renderWarning || compatibilityHint || edgeDetailHint || showStartupSoundPrompt ? 72 : undefined) }}
      data-testid="camera-view-controls">
      <button type="button" className={`camera-view-toggle${cameraViewsOpen ? " is-open" : ""}`}
        aria-expanded={cameraViewsOpen} aria-controls={cameraViewsPanelId}
        aria-label={t("canvas.cameraViews")} title={t("canvas.cameraViews")}
        data-testid="button-camera-views-toggle"
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => setCameraViewsOpen(open => !open)}>
        <CONTROL_SYMBOLS.cameraViews size={19} aria-hidden="true" />
      </button>
      <DraggablePanel className={`camera-view-panel${darkMode ? " is-dark" : ""}`} panelId={cameraViewsPanelId}
        title={t("canvas.cameraViews")} headingClassName="camera-view-heading"
        handleTestId="button-move-camera-view-panel" portalOnMobile hidden={!cameraViewsOpen}>
        <div className="camera-view-content">
          <svg ref={cameraAxisIndicatorRef} className="camera-axis-indicator" viewBox="0 0 80 80"
            role="img" aria-label={t("canvas.cameraViews")} data-testid="camera-axis-indicator">
            <circle cx="40" cy="40" r="3" className="camera-axis-origin" />
            {(["x", "y", "z"] as const).map(axis => <g key={axis} className={`camera-axis-marker axis-${axis}`}
              role="button" tabIndex={0} data-camera-axis-control={axis}
              aria-label={t(axis === "x" ? "canvas.viewSide" : axis === "y" ? "canvas.viewTop" : "canvas.viewFront")}
              onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
              onClick={() => alignCameraToView(axis === "x" ? "side" : axis === "y" ? "top" : "front")}
              onKeyDown={event => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                alignCameraToView(axis === "x" ? "side" : axis === "y" ? "top" : "front");
              }}>
              <line data-axis-line={axis} x1="40" y1="40" x2="40" y2="40" className={`camera-axis-line axis-${axis}`} />
              <circle data-axis-marker={axis} cx="40" cy="40" r="5" />
              <text data-axis-label={axis} x="40" y="40" dy="0.35em">{axis.toUpperCase()}</text>
            </g>)}
          </svg>
          <div className="camera-view-buttons" role="group" aria-label={t("canvas.cameraViews")}>
            {([
              ["top", "canvas.viewTop", "canvas.viewTopShort"],
              ["front", "canvas.viewFront", "canvas.viewFrontShort"],
              ["side", "canvas.viewSide", "canvas.viewSideShort"],
              ["isometric", "canvas.viewIsometric", "canvas.viewIsometricShort"],
            ] as const).map(([view, label, shortLabel]) => <button key={view} type="button"
              className="camera-view-button" aria-label={t(label)} title={t(label)}
              data-testid={`button-camera-view-${view}`}
              onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
              onClick={() => alignCameraToView(view)}>
              {t(shortLabel)}
            </button>)}
          </div>
        </div>
      </DraggablePanel>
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
    {isAndroidBuild() && !muteModelLoadSound && showStartupSoundPrompt && <div className="model-sound-prompt" role="status" aria-live="polite" data-testid="model-sound-prompt">
      <span>{t("sound.startupBlocked")}</span>
      <button type="button" onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => setShowStartupSoundPrompt(false)} data-testid="button-enable-startup-sound">
        {t("sound.enable")}
      </button>
    </div>}
    {showCollisions && !collisionNoticeDismissed && showConstructionControls && toolMode !== "view" && <DraggablePanel
      className="canvas-collision-status" testId="collision-warning" title={t("canvas.collisionTitle")}
      headingClassName="canvas-collision-heading" handleTestId="button-move-collision-panel">
      <div role="status">{collisionState.pending ? <>
        {collisionState.progress?.phase === "snapshot" ? t("canvas.collisionPreparingModel")
          : collisionState.progress?.phase === "preparing" ? t("canvas.collisionPreparing") : t("canvas.collisionChecking")}
        {collisionState.progress && <> · {Math.floor(collisionState.progress.percent)} %</>}
        {collisionState.progress && <progress className="ml-2 h-2 w-20 align-middle" aria-label={t("canvas.collisionProgress")}
          max={100} value={collisionState.progress.percent} />}
        {!collisionState.progress && " …"}
      </> : collisionState.count
        ? <>{t("canvas.colliding", { count: collisionState.count })}
          {collisionState.uncertain && <> · {t("canvas.collisionPartial")}</>}</>
        : collisionState.failed ? t("canvas.collisionFailed")
        : collisionState.uncertain ? t("canvas.collisionUncertain")
        : t("canvas.noCollision")}</div>
      {!collisionState.pending && confirmedPairs.length > 0 && <div className="canvas-collision-pairs" data-testid="collision-pairs">
        <div className="canvas-collision-pairs-header">
          <span>{t(confirmedPairs.length === 1 ? "canvas.collisionPairOne" : "canvas.collisionPairMany", { count: confirmedPairs.length })}</span>
          {confirmedPairs.length > 1 && <div className="canvas-collision-pair-nav">
            {activePairIndex >= 0 && <span className="canvas-collision-pair-counter" data-testid="collision-pair-position">
              {activePairIndex + 1} / {confirmedPairs.length}
            </span>}
            <button type="button" data-testid="button-collision-pair-prev" aria-label={t("canvas.previousCollisionPair")}
              onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
              onClick={() => stepCollisionPair(-1)}>
              ‹
            </button>
            <button type="button" data-testid="button-collision-pair-next" aria-label={t("canvas.nextCollisionPair")}
              onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
              onClick={() => stepCollisionPair(1)}>
              ›
            </button>
          </div>}
        </div>
        <div className="canvas-collision-pairs-list" role="group" aria-label={t("canvas.collisionPairsList")}>
          {confirmedPairs.map(pair => {
            const isActive = pair.key === activeCollisionPairKey;
            return <button key={pair.key} type="button" data-testid="collision-pair"
              data-collision-pair-a={pair.a} data-collision-pair-b={pair.b}
              aria-pressed={isActive}
              aria-label={t("canvas.inspectCollisionPair", { first: pair.firstLabel, second: pair.secondLabel })}
              title={`${pair.firstLabel} ↔ ${pair.secondLabel}`}
              onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
              onClick={() => inspectCollisionPair(pair)}>
              {pair.firstLabel} ↔ {pair.secondLabel}
            </button>;
          })}
        </div>
      </div>}
      {!collisionState.pending && uncertainParts.length > 0 && <div className="canvas-collision-uncertain-parts" data-testid="collision-uncertain-parts">
        <span>{t("canvas.collisionUncertainParts", { count: uncertainParts.length })}</span>
        <div className="canvas-collision-uncertain-list">
          {uncertainParts.map(part => <button key={part.id} type="button" data-testid="uncertain-collision-part"
            data-uncertain-part-id={part.id} aria-label={t("canvas.selectUncertainPart", { part: `${part.label} · ${part.number}` })}
            aria-pressed={selectedId === part.id || Boolean(selectedIds?.includes(part.id))}
            title={`${part.label} · ${part.number}`}
            onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onClick={() => { setActiveCollisionPairKey(null); (onInspectPart ?? onSelect)(part.id); }}>
            {part.label}
          </button>)}
        </div>
      </div>}
    </DraggablePanel>}
    {showFloating && floatingCount > 0 && <div role="status" aria-live="polite" data-testid="floating-warning"
      className="absolute left-2 right-2 top-2 z-10 rounded-lg border border-red-300 bg-red-50/95 p-3 text-xs text-red-900 shadow"
      style={{ pointerEvents: "none", top: sceneStatus || renderWarning || compatibilityHint || edgeDetailHint ? 100 : 8 }}>
      <strong>{t(floatingCount === 1 ? "canvas.floatingOne" : "canvas.floatingMany", { count: floatingCount })}</strong>
      <p>{t("canvas.floatingInfo")}</p>
    </div>}
    {(showConstructionControls || submodelActions || toolMode === "select") && toolMode !== "view" && <div data-testid="construction-controls" className="absolute bottom-2 left-2 right-2 z-10 flex flex-wrap items-center gap-2 pointer-events-none">
      {showConstructionControls && <>
      {toolMode !== "delete" && <><button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
        aria-pressed={showConnections} aria-label={t("canvas.showConnections")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        title={t(showConnections ? "canvas.connectionsOn" : "canvas.connectionsOff")}
        onClick={() => { setShowConnections(!showConnections); setToggleToast(t(showConnections ? "canvas.connectionsOff" : "canvas.connectionsOn")); }}>
        <CONTROL_SYMBOLS.connections size={20} aria-hidden="true" />
      </button>
      <button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
        aria-pressed={showCollisions} aria-label={t("canvas.showCollisionWarning")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        title={t(showCollisions ? "canvas.collisionOn" : "canvas.collisionOff")}
        onClick={() => { setShowCollisions(!showCollisions); setToggleToast(t(showCollisions ? "canvas.collisionOff" : "canvas.collisionOn")); }}>
        <CONTROL_SYMBOLS.collisions size={20} aria-hidden="true" />
      </button>
      <button type="button" className="canvas-control-toggle pointer-events-auto rounded-xl border bg-white/95 px-3 py-3 text-xs font-semibold shadow-sm"
        aria-pressed={showFloating} aria-label={t("canvas.showFloatingWarning")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        title={t(showFloating ? "canvas.floatingOn" : "canvas.floatingOff")}
        onClick={() => { setShowFloating(!showFloating); setToggleToast(t(showFloating ? "canvas.floatingOff" : "canvas.floatingOn")); }}>
        <CONTROL_SYMBOLS.floatingParts size={20} aria-hidden="true" />
      </button></>}
      {toolMode === "build" && <button type="button" data-testid="button-auto-select-after-placement"
        className={`canvas-control-toggle view-tap-select-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${autoSelectAfterPlacement
          ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
          : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"}`}
        aria-label={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
        aria-pressed={autoSelectAfterPlacement}
        title={t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOn" : "canvas.autoSelectAfterPlacementOff")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setAutoSelectAfterPlacement(!autoSelectAfterPlacement);
          setToggleToast(t(autoSelectAfterPlacement ? "canvas.autoSelectAfterPlacementOff" : "canvas.autoSelectAfterPlacementOn"));
        }}>
        <CONTROL_SYMBOLS.buildSwitch size={20} aria-hidden="true" />
      </button>}
      {toolMode === "select" && <>
        <button type="button" data-testid="button-selection-region-mode"
          className={`canvas-control-toggle selection-region-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
            selectionGestureMode !== "off"
              ? darkMode ? "border-cyan-400 bg-stone-800 text-cyan-200" : "border-cyan-600 bg-white/95 text-cyan-800"
              : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
          }`}
          aria-label={t("selection.region.toggle", { mode: selectionRegionLabel })}
          aria-pressed={selectionGestureMode !== "off"}
          title={t("selection.region.toggle", { mode: selectionRegionLabel })}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={cycleSelectionGestureMode}>
          <SelectionRegionIcon mode={selectionGestureMode} />
        </button>
        {selectionGestureMode !== "off" && <button type="button" data-testid="button-selection-operation"
          className={`canvas-control-toggle selection-operation-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
            darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
          }`}
          aria-label={t("selection.operation.current", { mode: selectionOperationLabel })}
          title={t("selection.operation.current", { mode: selectionOperationLabel })}
          onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
          onClick={cycleSelectionOperation}>
          <SelectionOperationIcon operation={selectionOperation} />
        </button>}
      </>}
      </>}
      {toolMode === "select" && <button type="button" data-testid="button-group-selection"
        className={`canvas-control-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
          groupSelectionOpen
            ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
            : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
        }`}
        aria-label={t("group.open")} aria-expanded={groupSelectionOpen}
        aria-controls="rotation-selection-panel-mobile"
        title={t("group.title")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => onToggleGroupSelection?.()}>
        <CONTROL_SYMBOLS.group size={20} aria-hidden="true" />
      </button>}
      {showConstructionControls && toolMode === "select" && <button type="button" data-testid="button-multiselect-on-tap"
        className={`canvas-control-toggle multi-select-toggle pointer-events-auto min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${
          multiSelectOnTap
            ? darkMode ? "border-cyan-400 bg-stone-800 text-cyan-200" : "border-cyan-600 bg-white/95 text-cyan-800"
            : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"
        }`}
        aria-label={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        aria-pressed={multiSelectOnTap}
        title={t(multiSelectOnTap ? "canvas.multiSelectOnTapOn" : "canvas.multiSelectOnTapOff")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setMultiSelectOnTap(!multiSelectOnTap);
          setToggleToast(t(multiSelectOnTap ? "canvas.multiSelectOnTapOff" : "canvas.multiSelectOnTapOn"));
        }}>
        <CONTROL_SYMBOLS.directMultiSelect size={20} aria-hidden="true" />
      </button>}
      {showConstructionControls && showConnections && connectionStatus && <span role="status" data-testid="connection-status" className="rounded-lg bg-white/95 px-2 py-2 text-xs shadow-sm">{t(connectionStatus.id, connectionStatus.values)}</span>}
      {submodelActions && <div className="canvas-submodel-actions pointer-events-auto" data-canvas-overlay>{submodelActions}</div>}
    </div>}
    {toolMode === "view" && <div className="absolute bottom-2 left-2 z-10 flex items-center gap-2">
      <button type="button" data-testid="button-view-tap-select-toggle"
        className={`canvas-control-toggle view-tap-select-toggle min-h-[46px] min-w-[46px] rounded-xl border px-3 py-3 shadow-sm ${autoSelectOnTap
          ? darkMode ? "border-orange-400 bg-stone-800 text-orange-300" : "border-orange-600 bg-white/95 text-orange-700"
          : darkMode ? "border-stone-600 bg-stone-800 text-stone-100" : "border-stone-200 bg-white/95 text-stone-800"}`}
        aria-label={t(autoSelectOnTap ? "canvas.autoSelectOn" : "canvas.autoSelectOff")}
        aria-pressed={autoSelectOnTap}
        title={t(autoSelectOnTap ? "canvas.autoSelectOnTitle" : "canvas.autoSelectOffTitle")}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
        onClick={() => {
          setAutoSelectOnTap(!autoSelectOnTap);
          setToggleToast(t(autoSelectOnTap ? "canvas.tapToggleOff" : "canvas.tapToggleOn"));
        }}>
        <CONTROL_SYMBOLS.tapSelect size={20} aria-hidden="true" />
      </button>
      {submodelActions && <div className="canvas-submodel-actions" data-canvas-overlay>{submodelActions}</div>}
    </div>}
    {(sceneStatus || renderWarning || compatibilityHint || edgeDetailHint) && <div
      role="status"
      className="absolute left-2 right-2 top-2 z-10 rounded-lg bg-white/95 p-3 text-xs text-stone-700 shadow"
      style={{ pointerEvents: "none" }}
    >
      <p>{sceneStatus ?? renderWarning ?? compatibilityHint ?? edgeDetailHint}</p>
      {sceneStatus ? <button type="button" className="mt-2 underline"
        style={{ pointerEvents: "auto" }}
        onPointerDown={event => event.stopPropagation()}
        onClick={() => {
          buildControllerRef.current?.abort();
          setSceneStatus(null);
          setRenderWarning(t("canvas.cancelled"));
        }}>{t("canvas.cancelBuild")}</button> : (renderWarning || compatibilityHint) && <button type="button" className="mt-2 underline"
          style={{ pointerEvents: "auto" }}
          onPointerDown={event => event.stopPropagation()}
          onClick={() => {
            setGraphicsProfile("standard");
            setBuildAttempt(value => value + 1);
          }}>{t("canvas.retryRender")}</button>}
    </div>}
  </div>;
}

function geometryCacheHas(geometry: InstancedMesh["geometry"]): boolean {
  return [...geometryCache.values()].some((cached) => cached === geometry);
}

function disposePlacementRoot(root: Mesh | Group): void {
  if (root instanceof Group) {
    disposeImportedScene(root);
    return;
  }
  root.traverse(child => {
    if (!(child instanceof Mesh) || child === root) return;
    disposeMaterial(child.material);
    child.geometry.dispose();
  });
  root.geometry.dispose();
  disposeMaterial(root.material);
}

function disposeImported(root: Group): void {
  disposeImportedScene(root);
}

function createViewportRenderer(profile: GraphicsProfile): WebGLRenderer | null {
  if (profile === "software") return null;
  const canvas = document.createElement("canvas");
  const standard = profile === "standard";
  try {
    const context = canvas.getContext("webgl2", {
      antialias: standard, alpha: false, powerPreference: standard ? "high-performance" : "default",
    });
    if (context) {
      const renderer = new WebGLRenderer({ canvas, context });
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.shadowMap.enabled = standard;
      renderer.shadowMap.type = PCFShadowMap;
      return renderer;
    }
  } catch (error) {
    console.warn("Failed to initialize the builder WebGL renderer.", error);
  }
  return null;
}

function setRendererSize(
  renderer: WebGLRenderer | FallbackRenderer,
  width: number,
  height: number,
): void {
  if (renderer instanceof WebGLRenderer) {
    renderer.setSize(width, height, false);
  } else {
    renderer.setSize(width, height);
  }
}

function disposeMaterial(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const item of material) item.dispose();
  } else {
    material.dispose();
  }
}

export default BuilderCanvas;
