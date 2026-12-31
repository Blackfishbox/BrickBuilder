import { useRef, useState } from "react";
import { Box3 } from "three";
import { activeConnections, hasUsableConnections } from "../connections/engine";
import type { ImportedModel } from "../formats/types";
import type { BuilderCanvasProps, LocalizedConnectionStatus } from "./builder-canvas-types";
import type { CanvasRefs } from "./canvas-refs";
import { floatingParts, legacyBrickBounds } from "./floating";
import { stackingBounds } from "./stacking";
import type { Brick } from "@/features/editor/model";

interface ConnectionStatusOptions extends Pick<BuilderCanvasProps,
  "showFloatingWarnings" | "onShowFloatingWarningsChange"> {
  refs: CanvasRefs;
}

/** Connection text of the selected part and the number of floating parts. */
export function useCanvasConnectionStatus({
  refs, showFloatingWarnings, onShowFloatingWarningsChange,
}: ConnectionStatusOptions) {
  const {
    sceneModelRef, sceneProjectRef, importedOffsetRef, overlayRef, showFloatingRef, invalidatorRef, propsRef,
  } = refs;
  const [connectionStatus, setConnectionStatus] = useState<LocalizedConnectionStatus | null>(null);
  const [floatingCount, setFloatingCount] = useState(0);
  const [localShowFloating, setLocalShowFloating] = useState(false);
  const showFloating = showFloatingWarnings ?? localShowFloating;
  const setShowFloating = (visible: boolean) => {
    if (showFloatingWarnings === undefined) setLocalShowFloating(visible);
    onShowFloatingWarningsChange?.(visible);
  };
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
  return {
    connectionStatus, setConnectionStatus, floatingCount, setFloatingCount, showFloating, setShowFloating,
    refreshFloating, refreshConnections,
  };
}
