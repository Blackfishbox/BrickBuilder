import { useEffect, useRef, useState } from 'react';
import type { Editor } from './editor-types';
import type { ToolMode } from '@/features/editor/model';
import {
  GETTING_STARTED_STEPS, hasConnectedTutorialBricks, readGettingStartedState, writeGettingStartedState,
} from '@/features/engine/getting-started';
import { isAndroidBuild } from '@/features/privacy/geometry-consent';
import { isCompactLandscape } from '@/features/editor/use-compact-landscape';

/** Whether the bar at the bottom is shown instead of the tool rail. */
function readMobileTourLayout(): boolean {
  if (isCompactLandscape()) return false;
  return window.innerWidth <= 760 ||
    (!isAndroidBuild() && window.innerWidth >= 761 && window.innerHeight > window.innerWidth);
}

interface UseGettingStartedTourOptions {
  editor: Editor;
}

/** Progress of the introduction tour and the welcome dialog. */
export function useGettingStartedTour({ editor }: UseGettingStartedTourOptions) {
  const [mobileTourLayout, setMobileTourLayout] = useState(readMobileTourLayout);
  const [gestureHelpOpen, setGestureHelpOpen] = useState(false);
  const [gettingStartedInitialState] = useState(readGettingStartedState);
  const [welcomeOpen, setWelcomeOpen] = useState(
    !gettingStartedInitialState.seen && gettingStartedInitialState.step === null,
  );
  const [tourStep, setTourStep] = useState<number | null>(gettingStartedInitialState.step);
  const [pausedTourStep, setPausedTourStep] = useState<number | null>(null);
  const [tourSelectionModeChosen, setTourSelectionModeChosen] = useState(false);
  const tourBrickCountRef = useRef(editor.brickCount);
  const tourBrickCountInitializedRef = useRef(false);
  useEffect(() => {
    const updateTourLayout = () => setMobileTourLayout(readMobileTourLayout());
    window.addEventListener("resize", updateTourLayout);
    return () => window.removeEventListener("resize", updateTourLayout);
  }, []);
  const persistTour = (step: number | null) => writeGettingStartedState({ seen: true, step });
  const advanceTour = () => {
    if (tourStep === null) return;
    const nextStep = tourStep + 1;
    if (nextStep >= GETTING_STARTED_STEPS) {
      setTourStep(null);
      setPausedTourStep(null);
      persistTour(null);
      return;
    }
    if (nextStep === 1) {
      tourBrickCountRef.current = editor.brickCount;
      tourBrickCountInitializedRef.current = true;
    }
    setTourStep(nextStep);
    setPausedTourStep(null);
    persistTour(nextStep);
  };
  const startTour = () => {
    const step = pausedTourStep ?? 0;
    setTourStep(step);
    setPausedTourStep(null);
    setWelcomeOpen(false);
    setGestureHelpOpen(false);
    if (step === 1) {
      tourBrickCountRef.current = editor.brickCount;
      tourBrickCountInitializedRef.current = true;
    }
    if (step === 3 || step === 4) setTourSelectionModeChosen(editor.toolMode === "select");
    persistTour(step);
  };
  const dismissWelcome = () => {
    setWelcomeOpen(false);
    persistTour(null);
  };
  const pauseTour = () => {
    if (tourStep === null) return;
    setPausedTourStep(tourStep);
    setTourStep(null);
    persistTour(tourStep);
  };
  const skipTour = () => {
    setTourStep(null);
    setPausedTourStep(null);
    setWelcomeOpen(false);
    persistTour(null);
  };

  useEffect(() => {
    if (editor.isReady && tourStep === 1 && !tourBrickCountInitializedRef.current) {
      tourBrickCountRef.current = editor.brickCount;
      tourBrickCountInitializedRef.current = true;
    }
  }, [editor.isReady, editor.brickCount, tourStep]);
  useEffect(() => {
    if (editor.isReady && tourStep === 1 && tourBrickCountInitializedRef.current &&
      editor.brickCount > tourBrickCountRef.current) advanceTour();
  }, [editor.isReady, editor.brickCount, tourStep]);
  useEffect(() => {
    if (editor.isReady && tourStep === 2 && hasConnectedTutorialBricks(editor.imported)) advanceTour();
  }, [editor.isReady, editor.imported, tourStep]);
  useEffect(() => {
    if (editor.isReady && welcomeOpen &&
      (editor.hasSavedProjectsAtStartup || editor.brickCount > 0)) dismissWelcome();
  }, [editor.isReady, editor.hasSavedProjectsAtStartup, editor.brickCount, welcomeOpen]);
  /** The step that asks for selection mode ends as soon as it is chosen. */
  const noteToolMode = (mode: ToolMode) => {
    if (tourStep === 3) {
      setTourSelectionModeChosen(mode === "select");
      if (mode === "select") advanceTour();
    }
  };
  const noteSelection = () => {
    if (tourStep === 4 && tourSelectionModeChosen) advanceTour();
  };
  return {
    mobileTourLayout, tourStep, setTourStep, tourSelectionModeChosen, pausedTourStep, welcomeOpen,
    gestureHelpOpen, setGestureHelpOpen, persistTour, advanceTour, startTour, dismissWelcome, pauseTour,
    skipTour, noteToolMode, noteSelection,
  };
}

export type GettingStartedTourState = ReturnType<typeof useGettingStartedTour>;
