import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BuilderCanvasProps } from "./builder-canvas-types";
import type { CanvasRefs } from "./canvas-refs";
import { createCollisionChecker } from "./collision-checker";
import type { CollisionPair, CollisionProgress } from "./collision-warning";

export interface CollisionState {
  run: number; count: number; pairs: CollisionPair[]; uncertain: boolean; uncertainIds: string[];
  pending: boolean; failed: boolean; progress: CollisionProgress | null;
}

interface CollisionInputs extends Pick<BuilderCanvasProps,
  "bricks" | "imported" | "projectId" | "warningRefreshRevision"> {
  refs: CanvasRefs;
  buildAttempt: number;
}

interface CollisionOptions extends CollisionInputs, Pick<BuilderCanvasProps,
  "toolMode" | "showCollisionWarnings" | "onShowCollisionWarningsChange"> {}

/** State of the collision warnings. `useCollisionCheck` runs the check once the scene is up to date. */
export function useCanvasCollisions({
  refs, bricks, imported, projectId, toolMode, warningRefreshRevision, buildAttempt,
  showCollisionWarnings, onShowCollisionWarningsChange,
}: CollisionOptions) {
  const { overlayRef, showCollisionsRef, collisionRunRef, activeCollisionPairRef, invalidatorRef } = refs;
  const [localShowCollisions, setLocalShowCollisions] = useState(false);
  const showCollisions = showCollisionWarnings ?? localShowCollisions;
  const setShowCollisions = (visible: boolean) => {
    if (showCollisionWarnings === undefined) setLocalShowCollisions(visible);
    onShowCollisionWarningsChange?.(visible);
  };
  showCollisionsRef.current = showCollisions;
  const [collisionNoticeDismissed, setCollisionNoticeDismissed] = useState(false);
  const keepClosedRef = useRef(false);
  /** The panel stays out of the way while another notice leads to its parts in select mode. */
  const closeCollisionPanel = () => {
    keepClosedRef.current = toolMode !== "select";
    setCollisionNoticeDismissed(true);
  };
  useEffect(() => {
    setCollisionNoticeDismissed(keepClosedRef.current);
    keepClosedRef.current = false;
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
    () => createCollisionChecker(projectId),
    [projectId, warningRefreshRevision],
  );
  useEffect(() => () => collisionChecker.dispose(), [collisionChecker]);
  const [collisionState, setCollisionState] = useState<CollisionState>({ run: 0, count: 0, pairs: [], uncertain: false, uncertainIds: [], pending: false, failed: false, progress: null });
  const [activeCollisionPairKey, setActiveCollisionPairKey] = useState<string | null>(null);
  const activeCollisionPair = useMemo<CollisionPair | null>(() => {
    if (!showCollisions || collisionState.pending || !activeCollisionPairKey) return null;
    return collisionState.pairs.find(([a, b]) => JSON.stringify([a, b]) === activeCollisionPairKey) ?? null;
  }, [showCollisions, collisionState.pending, collisionState.pairs, activeCollisionPairKey]);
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
  return {
    showCollisions, setShowCollisions, collisionNoticeDismissed, closeCollisionPanel,
    openCollisionPanel: () => setCollisionNoticeDismissed(false), collisionChecker, collisionState, setCollisionState,
    activeCollisionPairKey, setActiveCollisionPairKey, activeCollisionPair,
  };
}

interface CollisionCheckOptions extends CollisionInputs {
  collisions: ReturnType<typeof useCanvasCollisions>;
  setToggleToast(message: string): void;
}

export function useCollisionCheck({
  refs, bricks, imported, projectId, warningRefreshRevision, buildAttempt, collisions, setToggleToast,
}: CollisionCheckOptions) {
  const { showCollisions, collisionChecker, setCollisionState, setActiveCollisionPairKey } = collisions;
  const {
    translateRef, sceneModelRef, sceneProjectRef, importedOffsetRef, overlayRef, collisionRunRef,
    invalidatorRef,
  } = refs;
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
}
