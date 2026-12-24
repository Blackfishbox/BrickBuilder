import type { MutableRefObject } from "react";
import { Group, Scene, Vector3 } from "three";
import type { BuilderCanvasProps } from "./builder-canvas-types";
import type { Affine } from "../formats/types";
import type { FlexAnchor, FlexSpec } from "../flex/types";
import { FlexAnchorGizmo as FlexGizmo } from "./flex-anchor-gizmo";
import { FlexDragPreview as DragPreview } from "./flex-drag-preview";
import { resolveFlexSpecForInstance } from "../flex/detect";
import { moveFlexAnchor } from "../flex/operations";
import { snapFlexEndpoint } from "../connections/engine";
import { instanceIndex } from "./instance-index";

export interface ActiveFlexPreview {
  id: string;
  matrix: Affine;
  colorHex: string;
  spec: FlexSpec;
  movedIndex: number;
  movedPosition: FlexAnchor;
  movedTangent?: FlexAnchor | null;
  dirty: boolean;
}

interface FlexControllerOptions {
  host: HTMLElement;
  scene: Scene;
  propsRef: MutableRefObject<BuilderCanvasProps>;
  importedRootRef: MutableRefObject<Group | null>;
  importedOffsetRef: MutableRefObject<number>;
  isWebGLRenderer(): boolean;
  invalidate(): void;
  playPlacementSound(): void;
}

export function createCanvasFlexController({
  host,
  scene,
  propsRef,
  importedRootRef,
  importedOffsetRef,
  isWebGLRenderer,
  invalidate,
  playPlacementSound,
}: FlexControllerOptions) {
  const flexDragPreview = new DragPreview(scene);
  let activeFlexPreview: ActiveFlexPreview | null = null;
  const clearFlexDragPreview = () => {
    if (!activeFlexPreview) return;
    const previous = activeFlexPreview;
    activeFlexPreview = null;
    flexDragPreview.clear();
    if (importedRootRef.current && !propsRef.current.hiddenIds?.has(previous.id)) {
      instanceIndex(importedRootRef.current)?.show(previous.id);
    }
    invalidate();
  };
  const flexGizmo = new FlexGizmo(host, {
    onSelectAnchor: index => propsRef.current.onSelectFlexAnchor?.(index),
    onStart: () => {
      const current = propsRef.current;
      const id = current.selectedId;
      const instance = id ? current.imported?.instances.find(item => item.id === id) : undefined;
      const baseSpec = instance ? resolveFlexSpecForInstance(current.imported, instance) : null;
      if (id && instance && baseSpec && isWebGLRenderer()) {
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
    onSnapCommit: playPlacementSound,
  });

  return {
    flexGizmo,
    flexDragPreview,
    clearFlexDragPreview,
    getActiveFlexPreview: () => activeFlexPreview,
  };
}
