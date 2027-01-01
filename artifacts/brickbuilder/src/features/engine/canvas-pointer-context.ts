import type { Dispatch, SetStateAction } from "react";
import type { LocalizedConnectionStatus } from "./builder-canvas-types";
import type { PointerPoint } from "./camera-gesture";
import { createCanvasDragPreviewController } from "./canvas-drag-preview";
import { createCanvasPickingController } from "./canvas-picking";
import { createCanvasPlacementPreview } from "./canvas-placement-preview";
import type { CanvasRefs } from "./canvas-refs";
import type { CameraController } from "./use-canvas-camera-controller";
import type { Position3 } from "@/features/editor/model";

/** Longest stored lasso; older points are thinned out beyond it. */
export const MAX_LASSO_POINTS = 256;

/** What the component provides to the pointer handlers. */
export interface PointerEnvironment {
  refs: CanvasRefs;
  camera: Pick<CameraController, "cameraStateRef" | "cameraReferenceRef" | "updateCamera">;
  setConnectionStatus: Dispatch<SetStateAction<LocalizedConnectionStatus | null>>;
  refreshConnections(selectionId?: string | null): void;
  updateImportedSelection(): void;
  clearLongPressTimer(): void;
  discardSelectionGesture(): void;
}

/** Shared helpers of the pointer handlers, created once per mounted canvas. */
export interface PointerContext extends PointerEnvironment {
  host: HTMLDivElement;
  picking: ReturnType<typeof createCanvasPickingController>;
  placement: ReturnType<typeof createCanvasPlacementPreview>;
  drag: ReturnType<typeof createCanvasDragPreviewController>;
  /** Restores the state before the current drag, or only clears it after a commit. */
  rollback(committed?: boolean): void;
  startGesture(): void;
  flushPendingTap(): void;
  placementOptions(destination: Position3 | null): { stayInBuildMode?: boolean; floorSnap?: boolean } | undefined;
  placeAtCanvasPoint(point: PointerPoint): boolean;
  openRotationControls(id: string): void;
  /** Ends the current press and opens the actions of the selection, if the part belongs to it. */
  openSelectionMenu(partId: string, point: PointerPoint): boolean;
}
