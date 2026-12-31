import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ViewExporter } from '@/features/engine/view-export';
import { catalogPalette } from '@/features/formats/colors';
import { ensureCatalog, useCatalog } from '@/features/catalog/client';
import { useBuilder } from '@/features/editor/useBuilder';
import { matchesPartSearchText } from '@/features/parts/search-normalize';
import FinePositionControls from '@/features/editor/FinePositionControls';
import TiltControls from '@/features/editor/TiltControls';
import JointControls, { useJoints } from '@/features/editor/JointControls';
import DraggablePanel from '@/features/editor/DraggablePanel';
import SubmodelControls from '@/features/editor/SubmodelControls';
import FlexControls from '@/features/flex/FlexControls';
import { resolveFlexSpecForInstance } from '@/features/flex/detect';
import { moveFlexAnchor } from '@/features/flex/operations';
import SelectionContextMenu from '@/features/editor/SelectionContextMenu';
import { submodelHiddenPartIds } from '@/features/editor/submodels';
import { addPartsToGroup, createGroup, groupViews, moveGroupTo, removePartsFromGroup, renameGroup, setGroupLocked, ungroup } from '@/features/editor/groups';
import GroupSelectionItem, { type GroupSelectionTarget } from '@/features/editor/GroupSelectionItem';
import {
  BRICK_DEFINITIONS,
  type BuilderDocument,
  type BrickType,
  type ToolMode,
} from '@/features/editor/model';
import {
  Box,
  ChevronDown,
  Command,
  LoaderCircle,
  Monitor,
  Settings2,
  Star,
  Moon,
  Download,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DialogCloseButton } from '@/components/ui/dialog';
import '@/components/mobile/editor.css';
import PartsLibrary from '@/features/parts/PartsLibrary';
import PreparedPartThumbnail from '@/features/parts/PreparedPartThumbnail';
import FormatDialog from '@/features/formats/FormatDialog';
import ImportPartNotification from '@/features/formats/ImportPartNotification';
import StorageManager from '@/features/storage/StorageManager';
import InventoryPanel from '@/features/inventory/InventoryPanel';
import PrivacyDialog from '@/features/privacy/PrivacyDialog';
import GestureHelpDialog from '@/features/engine/GestureHelpDialog';
import GettingStartedTour from '@/features/engine/GettingStartedTour';
import {
  GETTING_STARTED_STEPS,
  hasConnectedTutorialBricks,
  readGettingStartedState,
  writeGettingStartedState,
} from '@/features/engine/getting-started';
import { areSoundEffectsEnabled, setSoundEffectsEnabled } from '@/platform/sound-effects';
import EvidencedColorPicker from '@/features/catalog/EvidencedColorPicker';
import { resolveColor } from '@/features/formats/colors';
import { appearanceCode } from '@/features/editor/ldraw-editing';
import {
  applyColorTheme,
  nextColorThemePreference,
  readColorTheme,
  readSystemColorTheme,
  watchSystemColorTheme,
  type ColorTheme,
  type ColorThemePreference,
} from '@/platform/color-theme';
import { useI18n } from '@/i18n/I18nProvider';
import { isAndroidBuild } from '@/features/privacy/geometry-consent';
import { isGeneratedProjectName } from '@/i18n/project-name';
import { rotationAnchors } from '@/features/connections/rotation-anchors';
import { connectedPartComponent } from '@/features/connections/connected-move';
import { importedControlAngles, importedRotationOffset, importedTiltOffset } from '@/features/editor/imported-control-angles';
import { rotateSelection, setImportedControlAngle, setSelectionTilt } from '@/features/editor/ldraw-editing';
import type { RotationPreviewController } from '@/features/engine/BuilderCanvas';
import { applySelectionOperation, invertedSelectionIds, matchingPartIds, type SelectionOperation } from '@/features/engine/selection-state';
import { displayColorName } from '@/features/catalog/color-evidence';
import type { InstructionPart } from '@/features/instructions/parts';
import type { PreparedExport } from '@/platform/export-file';
import { exportFile, sharePreparedExport } from '@/platform/export-file';
import { exportModel } from '@/features/formats/adapters';
import { watchForOpenedIOFiles } from '@/platform/io-file-open';
import { importFileAccept } from '@/platform/import-file';
import { useAndroidBackLayer } from '@/platform/android-back';
import { installAndroidExitSave } from '@/platform/android-exit-save';
import PremiumDialog from '@/features/premium/PremiumDialog';
import { usePremium } from '@/features/premium/usePremium';
import { nextEdgeMode, readEdgeModePreference, type EdgeMode } from '@/features/engine/edge-mode';
import { CONTROL_SYMBOLS } from '@/features/engine/control-symbols';
import { cameraAlignedNudge, cameraGroundBasis, EDITOR_DEFAULT_THETA, type CameraGroundBasis } from '@/features/engine/camera-views';
import { DEFAULT_INSTRUCTION_PHI } from '@/features/engine/instruction-camera';

const BRICKS = Object.entries(BRICK_DEFINITIONS).map(([type, definition]) => ({
  type: type as BrickType,
  label: definition.label,
  dimensions: `${definition.studsX} × ${definition.studsZ}`,
  studs: definition.studsX * definition.studsZ,
}));

const BuilderCanvas = lazy(() => import('@/features/engine/BuilderCanvas'));
const InstructionsPanel = lazy(() => import('@/features/instructions/InstructionsPanel'));
const THICK_EDGES_STORAGE_KEY = "brickbuilder-thick-edges";
type SelectionRotationGesture = {
  axis: "x" | "y" | "z";
  deltaDegrees: number;
  pivot: [number, number, number];
  importedOffset: number;
  ids: string[];
};
type RotationMenuGesture = {
  axis: "x" | "y" | "z";
  ids: string[];
  primaryId: string;
  baseDocument: BuilderDocument;
  importedFloor: number;
  rotationPivot: [number, number, number] | null;
  baseRotationY: number | null;
  baseTiltX: number | null;
  baseTiltZ: number | null;
  initialAngle: number;
  lastAngle: number;
  previewedAngle: number | null;
};

function isTutorialTwoByTwoPart(ldrawId: string): boolean {
  return ldrawId.replace(/\\/g, "/").split("/").pop()?.replace(/\.dat$/i, "").toLowerCase() === "3003";
}

function readEdgesPreference(): EdgeMode {
  try { return readEdgeModePreference(window.localStorage.getItem(THICK_EDGES_STORAGE_KEY)); }
  catch { return "off"; }
}

function readMobileTourLayout(): boolean {
  return window.innerWidth <= 760 ||
    (!isAndroidBuild() && window.innerWidth >= 761 && window.innerHeight > window.innerWidth);
}

function App() {
  const { locale, setLocale, t } = useI18n();
  const premium = usePremium();
  const submodelAccess = !isAndroidBuild() || premium.active;
  const flexAccess = !isAndroidBuild() || premium.active;
  const jointAccess = !isAndroidBuild() || premium.active;
  const [jointOpen, setJointOpen] = useState(false);
  const [premiumReturnToJoints, setPremiumReturnToJoints] = useState(false);
  const [mobileTourLayout, setMobileTourLayout] = useState(readMobileTourLayout);
  const [premiumOpen, setPremiumOpen] = useState(false);
  const [premiumPreviewMode, setPremiumPreviewMode] = useState(false);
  const [premiumReturnToExport, setPremiumReturnToExport] = useState(false);
  const [premiumReturnToSubmodels, setPremiumReturnToSubmodels] = useState(false);
  const [premiumReturnToFlex, setPremiumReturnToFlex] = useState(false);
  const [flexOpen, setFlexOpen] = useState(false);
  const [selectedFlexAnchorIndex, setSelectedFlexAnchorIndex] = useState(0);
  const catalog = useCatalog();
  const COLORS = catalogPalette().map(color => ({ name: color.name, value: color.hex, ldrawCode: color.ldrawCode }));
  const editor = useBuilder();
  const finePositionBasisRef = useRef<CameraGroundBasis>(
    cameraGroundBasis(EDITOR_DEFAULT_THETA, DEFAULT_INSTRUCTION_PHI),
  );
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const displayedProjectName = isGeneratedProjectName(editor.projectName) ? t("project.new") : editor.projectName;
  const [projectNameDraft, setProjectNameDraft] = useState(editor.projectName);
  const [projectNameEditing, setProjectNameEditing] = useState(false);
  const [themePreference, setThemePreference] = useState<ColorThemePreference>(readColorTheme);
  const [systemTheme, setSystemTheme] = useState<ColorTheme>(readSystemColorTheme);
  const theme = themePreference === "system" ? systemTheme : themePreference;
  const [soundEnabled, setSoundEnabled] = useState(areSoundEffectsEnabled);
  const [edgeMode, setEdgeMode] = useState(readEdgesPreference);
  const [showCollisionWarnings, setShowCollisionWarnings] = useState(false);
  const [showFloatingWarnings, setShowFloatingWarnings] = useState(false);
  const [warningRefreshRevision, setWarningRefreshRevision] = useState(0);
  const [partsOpen, setPartsOpen] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [colorToolMode, setColorToolMode] = useState<"sample" | "paint" | null>(null);
  const [sampledColor, setSampledColor] = useState<{ name: string; value: string; ldrawCode: string } | null>(null);
  const [projectMenu, setProjectMenu] = useState(false);
  const projectMenuOpenerRef = useRef<HTMLButtonElement | null>(null);
  const menuImportInputRef = useRef<HTMLInputElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const colorDrawerOpenerRef = useRef<HTMLElement | null>(null);
  const colorDrawerRef = useRef<HTMLElement | null>(null);
  const partsDrawerOpenerRef = useRef<HTMLElement | null>(null);
  const partsDrawerRef = useRef<HTMLElement | null>(null);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const languageMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const languageOptionEnRef = useRef<HTMLButtonElement | null>(null);
  const languageOptionDeRef = useRef<HTMLButtonElement | null>(null);
  const selectLanguage = (language: "en" | "de") => {
    setLocale(language);
    setLanguageMenuOpen(false);
    languageMenuTriggerRef.current?.focus();
  };
  const handleLanguageMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const options = [languageOptionEnRef.current, languageOptionDeRef.current];
    if (event.key === "Enter" || event.key === " ") {
      const activeOption = options.find(option => option === document.activeElement);
      if (!activeOption) return;
      event.preventDefault();
      activeOption.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const activeIndex = options.indexOf(document.activeElement as HTMLButtonElement | null);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? options.length - 1
        : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[nextIndex]?.focus();
  };
  const [confirmNew, setConfirmNew] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [externalImportFile, setExternalImportFile] = useState<File | null>(null);
  const [menuImportFile, setMenuImportFile] = useState<File | null>(null);
  const [canvasSuspendedForImport, setCanvasSuspendedForImport] = useState(false);
  const importPickerActiveRef = useRef(false);
  const importPickerRestorePendingRef = useRef(false);
  const importPickerRestoreGenerationRef = useRef(0);
  const scheduleImportCanvasRestore = () => {
    if (!importPickerRestorePendingRef.current || document.visibilityState !== "visible") return;
    const generation = ++importPickerRestoreGenerationRef.current;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (generation !== importPickerRestoreGenerationRef.current ||
          !importPickerRestorePendingRef.current || document.visibilityState !== "visible") return;
        importPickerRestorePendingRef.current = false;
        setCanvasSuspendedForImport(false);
      });
    });
  };
  const restoreImportCanvasAfterPicker = () => {
    importPickerActiveRef.current = false;
    importPickerRestorePendingRef.current = true;
    scheduleImportCanvasRestore();
  };
  const viewExporterRef = useRef<ViewExporter | null>(null);
  const instructionExportRef = useRef<PreparedExport | null>(null);
  const [formatsMode, setFormatsMode] = useState<'import' | 'export'>('import');
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [finePositionOpen, setFinePositionOpen] = useState(false);
  const [groupSelectionOpen, setGroupSelectionOpen] = useState(false);
  const [tiltControlsOpen, setTiltControlsOpen] = useState(false);
  const [submodelsOpen, setSubmodelsOpen] = useState(false);
  const [hiddenSubmodelIds, setHiddenSubmodelIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isolatedHiddenPartIds, setIsolatedHiddenPartIds] = useState<ReadonlySet<string>>(() => new Set());
  const openRotationForRef = useRef<string | null>(null);
  const [rotationPivot, setRotationPivot] = useState<[number, number, number] | null>(null);
  const selectionRotationGestureRef = useRef<SelectionRotationGesture | null>(null);
  const rotationPreviewControllerRef = useRef<RotationPreviewController | null>(null);
  const rotationMenuGestureRef = useRef<RotationMenuGesture | null>(null);
  const rotationMenuPreviewFrameRef = useRef<number | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [backupExporting, setBackupExporting] = useState(false);
  const [backupExportMessage, setBackupExportMessage] = useState<string | null>(null);
  const [backupExportFailed, setBackupExportFailed] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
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
  const [partsTab, setPartsTab] = useState<'ldraw' | 'inventory'>('ldraw');
  const [additionalSelectionIds, setAdditionalSelectionIds] = useState<string[]>([]);
  const [selectionContextMenu, setSelectionContextMenu] = useState<{
    x: number; y: number; ids: string[];
  } | null>(null);
  const [rotationTargetQuery, setRotationTargetQuery] = useState("");
  const selectionMenuAnchorUpdateRef = useRef(false);
  const exportStorageFailureBackup = async () => {
    if (backupExporting) return;
    setBackupExporting(true);
    setBackupExportMessage(null);
    setBackupExportFailed(false);
    try {
      const { bytes, filename, mime } = await exportModel(editor.document, "json");
      await exportFile(bytes, filename, mime);
      setBackupExportMessage(t("storage.backupReady", { file: filename }));
    } catch {
      setBackupExportFailed(true);
      setBackupExportMessage(t("storage.exportError"));
    } finally {
      setBackupExporting(false);
    }
  };
  useEffect(
    () => installAndroidExitSave(() => editor.save(), editor.isReady),
    [editor.isReady, editor.save],
  );
  useEffect(() => {
    const updateTourLayout = () => setMobileTourLayout(readMobileTourLayout());
    window.addEventListener("resize", updateTourLayout);
    return () => window.removeEventListener("resize", updateTourLayout);
  }, []);
  useAndroidBackLayer(projectNameEditing, () => { setProjectNameEditing(false); setProjectNameDraft(editor.projectName); });
  useAndroidBackLayer(projectMenu, () => { setProjectMenu(false); projectMenuOpenerRef.current?.focus(); });
  useAndroidBackLayer(languageMenuOpen, () => { setLanguageMenuOpen(false); languageMenuTriggerRef.current?.focus(); });
  useAndroidBackLayer(partsOpen, () => { setPartsOpen(false); partsDrawerOpenerRef.current?.focus(); });
  useAndroidBackLayer(colorsOpen, () => { setColorsOpen(false); colorDrawerOpenerRef.current?.focus(); });
  useAndroidBackLayer(finePositionOpen, () => setFinePositionOpen(false));
  useAndroidBackLayer(groupSelectionOpen, () => setGroupSelectionOpen(false));
  useAndroidBackLayer(tiltControlsOpen, () => setTiltControlsOpen(false));
  useAndroidBackLayer(submodelsOpen, () => setSubmodelsOpen(false));
  useAndroidBackLayer(jointOpen, () => setJointOpen(false));
  useAndroidBackLayer(!!selectionContextMenu, () => setSelectionContextMenu(null));
  useAndroidBackLayer(confirmNew, () => setConfirmNew(false), 10);
  // Also cover the lazy panel's loading state, before its own handler mounts.
  useAndroidBackLayer(instructionsOpen, () => setInstructionsOpen(false));
  useEffect(() => { setFinePositionOpen(false); }, [editor.selectedId, editor.toolMode]);
  useEffect(() => {
    setSelectionContextMenu(null);
    if (selectionMenuAnchorUpdateRef.current) {
      selectionMenuAnchorUpdateRef.current = false;
      return;
    }
    setGroupSelectionOpen(false);
    setAdditionalSelectionIds([]);
  }, [editor.selectedId, editor.toolMode]);
  useEffect(() => {
    if (openRotationForRef.current === editor.selectedId) {
      openRotationForRef.current = null;
      return;
    }
    setTiltControlsOpen(false);
  }, [editor.selectedId, editor.toolMode]);
  // The joint panel stays open while the user picks another part in select mode.
  useEffect(() => { if (!editor.selectedId || editor.toolMode === "view") setJointOpen(false); },
    [editor.selectedId, editor.toolMode]);
  useEffect(() => { if (tiltControlsOpen || finePositionOpen || flexOpen || submodelsOpen) setJointOpen(false); },
    [tiltControlsOpen, finePositionOpen, flexOpen, submodelsOpen]);
  const joints = useJoints({
    document: editor.document,
    selectedId: editor.selectedId,
    enabled: editor.toolMode !== "view" && !instructionsOpen,
    open: jointOpen && jointAccess && editor.toolMode !== "view",
    onBegin: editor.beginSelectedRotationEdit,
    onApply: editor.applyJointEdit,
    onEnd: editor.endSelectedRotationEdit,
  });
  useEffect(() => { if (!joints.view) setJointOpen(false); }, [joints.view]);
  const jointControls = (portalOnMobile: boolean) => <JointControls
    key={portalOnMobile ? "mobile-joints" : "desktop-joints"}
    joints={joints} open={jointOpen} darkMode={theme === 'dark'} portalOnMobile={portalOnMobile}
    onOpenChange={next => {
      if (next) { setTiltControlsOpen(false); setFinePositionOpen(false); setGroupSelectionOpen(false); setFlexOpen(false); setSubmodelsOpen(false); }
      setJointOpen(next);
    }}
    locked={!jointAccess}
    onLocked={() => { setPremiumReturnToJoints(true); setPremiumPreviewMode(false); setPremiumOpen(true); }} />;
  useEffect(() => { setAdditionalSelectionIds([]); setRotationTargetQuery(""); }, [editor.document.id]);
  // Submodel visibility is view-local: never persisted, reset when the project changes.
  useEffect(() => { setHiddenSubmodelIds(new Set()); setIsolatedHiddenPartIds(new Set()); setSubmodelsOpen(false); }, [editor.document.id]);
  const submodelGroups = useMemo(() => groupViews(editor.document),
    [editor.document.groups, editor.document.bricks, editor.imported]);
  useEffect(() => { editor.setLocksEnabled?.(submodelAccess); }, [submodelAccess, editor.setLocksEnabled]);
  useEffect(() => {
    const valid = new Set(submodelGroups.map(group => group.id));
    setHiddenSubmodelIds(current => {
      const next = new Set([...current].filter(id => valid.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [submodelGroups]);
  const hiddenPartIds = useMemo(() => submodelAccess ? new Set([
    ...submodelHiddenPartIds(submodelGroups, hiddenSubmodelIds), ...isolatedHiddenPartIds,
  ]) : new Set<string>(), [submodelAccess, submodelGroups, hiddenSubmodelIds, isolatedHiddenPartIds]);
  useEffect(() => {
    if (submodelAccess) return;
    setSubmodelsOpen(false);
    setHiddenSubmodelIds(new Set());
    setIsolatedHiddenPartIds(new Set());
  }, [submodelAccess]);
  useEffect(() => {
    if (!flexAccess) setFlexOpen(false);
  }, [flexAccess]);
  const submodelsAvailable = (submodelGroups.length > 0 ||
    editor.document.bricks.length + (editor.imported?.instances.length ?? 0) > 0) && !instructionsOpen && editor.toolMode !== 'delete';
  useEffect(() => { if (!submodelsAvailable) setSubmodelsOpen(false); }, [submodelsAvailable]);
  const setSubmodelsHidden = (ids: readonly string[], hidden: boolean) => {
    if (!submodelAccess) return;
    setHiddenSubmodelIds(current => {
      const next = new Set(current);
      ids.forEach(id => hidden ? next.add(id) : next.delete(id));
      return next;
    });
    if (!hidden) {
      const shown = new Set(submodelGroups.filter(group => ids.includes(group.id)).flatMap(group => group.partIds));
      setIsolatedHiddenPartIds(current => new Set([...current].filter(id => !shown.has(id))));
    }
  };
  const isolateSubmodel = (id: string) => {
    if (!submodelAccess) return;
    const group = submodelGroups.find(group => group.id === id);
    if (!group) return;
    const visible = new Set(group.partIds);
    setHiddenSubmodelIds(new Set());
    setIsolatedHiddenPartIds(new Set([
      ...(editor.imported?.instances.map(part => part.id) ?? []),
      ...editor.document.bricks.map(part => part.id),
    ].filter(partId => !visible.has(partId))));
  };
  useEffect(() => {
    if (!hiddenPartIds.size) return;
    setAdditionalSelectionIds(ids => ids.some(id => hiddenPartIds.has(id)) ? ids.filter(id => !hiddenPartIds.has(id)) : ids);
    if (editor.selectedId && hiddenPartIds.has(editor.selectedId)) editor.select(null);
  }, [hiddenPartIds, editor.selectedId]);
  useEffect(() => { setRotationTargetQuery(""); }, [editor.selectedId]);
  useEffect(() => watchSystemColorTheme(setSystemTheme), []);
  useEffect(() => { applyColorTheme(themePreference, document, undefined, systemTheme); }, [themePreference, systemTheme]);
  useEffect(() => {
    if (!languageMenuOpen) return;
    (locale === "en" ? languageOptionEnRef : languageOptionDeRef).current?.focus();
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest(".language-menu")) return;
      setLanguageMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLanguageMenuOpen(false);
        languageMenuTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [languageMenuOpen]);
  useEffect(() => {
    let active = true;
    let listener: { remove(): Promise<void> } | null = null;
    void watchForOpenedIOFiles(
      file => {
        if (!active) return;
        setMenuImportFile(null);
        setExternalImportFile(file);
        setFormatsMode('import');
        setFormatsOpen(true);
        setProjectMenu(false);
      },
      () => {
        if (!active) return;
        setRestoreMessage(t('format.readFailure'));
        window.setTimeout(() => setRestoreMessage(''), 3000);
      },
    ).then(handle => {
      if (!active) { void handle?.remove(); return; }
      listener = handle;
    }).catch(() => {
      if (active) {
        setRestoreMessage(t('format.readFailure'));
        window.setTimeout(() => setRestoreMessage(''), 3000);
      }
    });
    return () => {
      active = false;
      void listener?.remove();
    };
  }, [t]);
  useEffect(() => {
    const restoreAfterPickerDismissal = () => {
      if (!importPickerActiveRef.current) return;
      restoreImportCanvasAfterPicker();
    };
    const restoreWhenVisible = () => {
      if (document.visibilityState === "visible") scheduleImportCanvasRestore();
    };
    window.addEventListener('focus', restoreAfterPickerDismissal);
    document.addEventListener('visibilitychange', restoreWhenVisible);
    return () => {
      window.removeEventListener('focus', restoreAfterPickerDismissal);
      document.removeEventListener('visibilitychange', restoreWhenVisible);
      importPickerRestoreGenerationRef.current++;
      importPickerRestorePendingRef.current = false;
    };
  }, []);
  useEffect(() => {
    const picker = menuImportInputRef.current;
    if (!picker) return;
    const restoreAfterCancel = () => restoreImportCanvasAfterPicker();
    picker.addEventListener('cancel', restoreAfterCancel);
    return () => picker.removeEventListener('cancel', restoreAfterCancel);
  }, []);
  useEffect(() => {
    if (!finePositionOpen && !groupSelectionOpen && !tiltControlsOpen && !submodelsOpen) return;
    const closeMenusOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target;
      let dismissedMenu = false;
      if (finePositionOpen && !target.closest(".fine-position-toggle, .fine-position-panel")) {
        setFinePositionOpen(false);
        dismissedMenu = true;
      }
      if (groupSelectionOpen && !target.closest('[data-testid="button-group-selection"], .rotation-selection-panel')) {
        setGroupSelectionOpen(false);
        dismissedMenu = true;
      }
      if (submodelsOpen && !target.closest(".submodel-toggle, .submodel-panel")) {
        setSubmodelsOpen(false);
        dismissedMenu = true;
      }
      if (tiltControlsOpen && !target.closest(".tilt-controls-toggle, .tilt-panel")) {
        setTiltControlsOpen(false);
        dismissedMenu = true;
      }
      // The first outside tap only dismisses the panel. Do not let the same
      // pointerdown reach the 3D canvas and change its selected part.
      if (dismissedMenu) event.stopPropagation();
    };
    document.addEventListener("pointerdown", closeMenusOutside, true);
    return () => document.removeEventListener("pointerdown", closeMenusOutside, true);
  }, [finePositionOpen, groupSelectionOpen, tiltControlsOpen, submodelsOpen]);
  const availableRotationTargets = useMemo<GroupSelectionTarget[]>(() => {
    const palette = catalogPalette();
    const localTargets: GroupSelectionTarget[] = editor.document.bricks.map(brick => {
      const definition = BRICK_DEFINITIONS[brick.type];
      const name = t(brick.type === "brick-2x4" ? "brick.classic" :
        brick.type === "brick-2x2" ? "brick.square" : "brick.narrow");
      const color = palette.find(entry => entry.hex.toLowerCase() === brick.color.toLowerCase());
      const colorName = displayColorName(color?.name ?? t("color.custom"));
      const imageEntry: InstructionPart = {
        kind: "legacy", part: brick, count: 1, number: definition.ldrawId,
        colorName, colorHex: brick.color,
        key: JSON.stringify(["legacy", brick.type, brick.color.toLowerCase()]),
      };
      return {
        id: brick.id, number: definition.ldrawId, name, colorName, colorHex: brick.color,
        searchText: `${definition.ldrawId} ${name} ${colorName}`, imageEntry,
      };
    });
    const importedTargets: GroupSelectionTarget[] = (editor.document.imported?.instances ?? []).map(instance => {
      const resolvedColor = instance.color ?? resolveColor(instance.colorCode);
      const colorName = displayColorName(resolvedColor?.name ?? instance.colorCode);
      const colorHex = resolvedColor?.hex ?? "#ff00ff";
      const name = instance.part.name?.trim() || t("editor.part");
      const imageEntry: InstructionPart = {
        kind: "imported", part: instance, count: 1, number: instance.part.ldrawId,
        colorName, colorHex,
        key: JSON.stringify(["imported", instance.reference.replaceAll("\\", "/").toLowerCase(),
          instance.colorCode, resolvedColor?.hex, instance.part.brickLinkId, instance.part.status]),
      };
      return {
        id: instance.id, number: instance.part.ldrawId, name, colorName, colorHex,
        searchText: `${instance.part.ldrawId} ${instance.part.brickLinkId ?? ""} ${name} ${colorName}`,
        imageEntry,
      };
    });
    return [...localTargets, ...importedTargets];
  }, [catalog, editor.document, locale]);
  const rotationTargetIds = useMemo(() => editor.selectedId
    ? [editor.selectedId, ...additionalSelectionIds.filter(id =>
      id !== editor.selectedId && availableRotationTargets.some(target => target.id === id))]
    : [], [editor.selectedId, additionalSelectionIds, availableRotationTargets]);
  const selectionIdSet = useMemo(() => new Set(rotationTargetIds), [rotationTargetIds]);
  const applySelectionIds = (requestedIds: readonly string[], operation: SelectionOperation = "replace") => {
    const visibleIds = new Set(availableRotationTargets
      .filter(target => !hiddenPartIds.has(target.id))
      .map(target => target.id));
    const current = rotationTargetIds.filter(id => visibleIds.has(id));
    const requested = requestedIds.filter(id => visibleIds.has(id));
    const nextIds = applySelectionOperation(current, requested, operation);
    const anchor = nextIds[0] ?? null;
    setAdditionalSelectionIds(nextIds.slice(1));
    if (anchor !== editor.selectedId) {
      selectionMenuAnchorUpdateRef.current = Boolean(anchor);
      if (!anchor) setGroupSelectionOpen(false);
      editor.select(anchor, Boolean(anchor));
    } else if (!anchor && editor.selectedId) {
      editor.select(null);
    }
  };
  const invertSelection = () => {
    const unselected = invertedSelectionIds(availableRotationTargets
      .filter(target => !hiddenPartIds.has(target.id))
      .map(target => target.id), selectionIdSet);
    applySelectionIds(unselected);
  };
  const selectConnectedAssembly = () => {
    applySelectionIds([...connectedPartComponent(editor.imported, editor.document.bricks, rotationTargetIds)]);
  };
  const selectMatchingParts = (includeColor: boolean) => {
    const selected = availableRotationTargets.find(target => target.id === editor.selectedId);
    const matches = matchingPartIds(availableRotationTargets, selected, includeColor)
      .filter(id => !hiddenPartIds.has(id));
    applySelectionIds(matches);
  };
  const clearSelection = () => applySelectionIds([]);
  const selectSubmodelParts = (partIds: readonly string[], selected: boolean) => {
    if (!submodelAccess) return;
    const requested = new Set(partIds);
    const nextIds = selected
      ? [...new Set([...rotationTargetIds, ...partIds])]
      : rotationTargetIds.filter(id => !requested.has(id));
    // Reveal selected placements (including hidden ancestors) so selection stays visible.
    if (selected) setHiddenSubmodelIds(current => {
      const next = new Set(current);
      submodelGroups.forEach(group => {
        if (group.partIds.some(id => requested.has(id))) next.delete(group.id);
      });
      return next;
    });
    if (selected) setIsolatedHiddenPartIds(current => new Set([...current].filter(id => !requested.has(id))));
    const anchor = nextIds[0] ?? null;
    if (anchor !== editor.selectedId) {
      selectionMenuAnchorUpdateRef.current = Boolean(anchor);
      if (!anchor) setGroupSelectionOpen(false);
      if (anchor) editor.select(anchor);
      else editor.select(null, false);
    }
    setAdditionalSelectionIds(nextIds.slice(1));
  };
  const selectedFlexSpec = useMemo(
    () => resolveFlexSpecForInstance(editor.imported, editor.selectedInstance),
    [editor.imported, editor.selectedInstance],
  );
  const selectedFlexInstance = selectedFlexSpec ? editor.selectedInstance : null;
  const flexToplineButton = () => (
    !flexAccess ? (
      <button
        type="button"
        className="thick-edges-toggle flex-topline-toggle"
        data-testid="button-flex-tool"
        data-premium-locked="true"
        aria-label={t("flex.premiumRequired")}
        title={t("flex.premiumRequired")}
        onClick={() => { setPremiumReturnToFlex(true); setPremiumPreviewMode(false); setPremiumOpen(true); }}
      >
        <CONTROL_SYMBOLS.flexTool size={16} aria-hidden="true" />
        <span className="thick-edges-label">{t("flex.panelTitle")}</span>
        <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
      </button>
    ) : (
      <button
        type="button"
        className="thick-edges-toggle flex-topline-toggle"
        data-testid="button-flex-tool"
        aria-label={t("flex.panelTitle")}
        title={t("flex.panelTitle")}
        aria-pressed={flexOpen}
        aria-expanded={flexOpen}
        onClick={() => setFlexOpen(open => !open)}
      >
        <CONTROL_SYMBOLS.flexTool size={16} aria-hidden="true" />
        <span className="thick-edges-label">{t("flex.panelTitle")}</span>
      </button>
    )
  );
  const submodelControls = () => submodelsAvailable && (
    !submodelAccess ? <div className="fine-position submodel-controls">
      <button type="button" className="fine-position-toggle submodel-toggle"
        data-testid="button-submodels" data-premium-locked="true"
        aria-label={t("submodels.premiumRequired")} title={t("submodels.premiumRequired")}
        onClick={() => { setPremiumReturnToSubmodels(true); setPremiumPreviewMode(false); setPremiumOpen(true); }}>
        <CONTROL_SYMBOLS.submodels size={18} aria-hidden="true" />
        <Star className="submodel-toggle-badge" size={12} aria-hidden="true" />
      </button>
    </div> :
    <SubmodelControls groups={submodelGroups} document={editor.document}
      hiddenGroupIds={hiddenSubmodelIds} hiddenPartIds={hiddenPartIds}
      open={submodelsOpen} onOpenChange={setSubmodelsOpen}
      selectionEnabled={editor.toolMode === 'select'} selectedPartIds={selectionIdSet} onSelectParts={selectSubmodelParts}
      onSetHidden={setSubmodelsHidden} onIsolate={isolateSubmodel}
      onShowAll={() => { setHiddenSubmodelIds(new Set()); setIsolatedHiddenPartIds(new Set()); }}
      management={{
        create: (name, partIds) => editor.updateDocument(current => createGroup(current, name, partIds)),
        rename: (id, name) => editor.updateDocument(current => renameGroup(current, id, name)),
        move: (id, parentId) => editor.updateDocument(current => moveGroupTo(current, id, parentId)),
        addParts: (id, partIds) => editor.updateDocument(current => addPartsToGroup(current, id, partIds)),
        removeParts: (id, partIds) => editor.updateDocument(current => removePartsFromGroup(current, id, partIds)),
        ungroup: id => editor.updateDocument(current => ungroup(current, id)),
        setLocked: (id, locked) => editor.updateDocument(current => setGroupLocked(current, id, locked)),
      }}
      portalToBody />
  );
  const toggleSelectionTarget = (id: string, checked: boolean) => {
    const nextIds = checked
      ? [...new Set([...rotationTargetIds, id])]
      : rotationTargetIds.filter(selectedId => selectedId !== id);
    if (checked && !editor.selectedId) {
      applySelectionIds(nextIds);
      return;
    }
    if (id === editor.selectedId && !checked) {
      if (!nextIds.length) return;
      selectionMenuAnchorUpdateRef.current = true;
      setAdditionalSelectionIds(nextIds.slice(1));
      editor.select(nextIds[0]);
      return;
    }
    setAdditionalSelectionIds(nextIds.filter(selectedId => selectedId !== editor.selectedId));
  };
  const toggleCanvasSelection = (id: string | null) => {
    if (id === null) {
      setAdditionalSelectionIds([]);
      editor.select(null);
      return;
    }
    if (!selectionIdSet.has(id)) {
      if (!editor.selectedId) {
        editor.select(id);
        return;
      }
      setAdditionalSelectionIds([...rotationTargetIds, id].filter(selectedId => selectedId !== editor.selectedId));
      return;
    }
    const nextIds = rotationTargetIds.filter(selectedId => selectedId !== id);
    if (id === editor.selectedId) {
      if (!nextIds.length) {
        setAdditionalSelectionIds([]);
        editor.select(null);
        return;
      }
      selectionMenuAnchorUpdateRef.current = true;
      setAdditionalSelectionIds(nextIds.slice(1));
      editor.select(nextIds[0]);
      return;
    }
    setAdditionalSelectionIds(nextIds.filter(selectedId => selectedId !== editor.selectedId));
  };
  const rotationSelection = (mobile = false) => (
    <div key={`rotation-selection-${editor.selectedId ?? "none"}-${editor.toolMode}`}
      className={`rotation-selection selection-panel-host${mobile ? " rotation-selection-mobile" : ""}`}
      data-open={groupSelectionOpen} data-testid={mobile ? "group-selection-menu" : undefined}>
      <DraggablePanel className="rotation-selection-panel"
        panelId={`rotation-selection-panel-${mobile ? "mobile" : "desktop"}`}
        title={t("group.title")} headingClassName="rotation-selection-heading"
        handleTestId={`button-move-group-panel-${mobile ? "mobile" : "desktop"}`}
        portalOnMobile={mobile}
        hidden={!groupSelectionOpen}>
        <label className="rotation-selection-search">
          <span className="sr-only">{t("group.search")}</span>
          <input aria-label={t("group.search")} value={rotationTargetQuery}
            onChange={event => setRotationTargetQuery(event.target.value)} placeholder={t("editor.idOrName")} />
        </label>
        <p>{t("group.selectedSummary", { count: rotationTargetIds.length })}</p>
        <div className="rotation-selection-quick-actions" role="group" aria-label={t("selection.actions")}
          data-testid="selection-quick-actions">
          <button type="button" onClick={invertSelection} disabled={!availableRotationTargets.some(target => !hiddenPartIds.has(target.id))}
            data-testid="button-selection-invert">{t("selection.invert")}</button>
          <button type="button" onClick={selectConnectedAssembly} disabled={!rotationTargetIds.length}
            data-testid="button-selection-connected">{t("selection.connected")}</button>
          <button type="button" onClick={() => selectMatchingParts(false)} disabled={!editor.selectedId}
            data-testid="button-selection-same-part">{t("selection.samePart")}</button>
          <button type="button" onClick={() => selectMatchingParts(true)} disabled={!editor.selectedId}
            data-testid="button-selection-same-part-color">{t("selection.samePartColor")}</button>
          <button type="button" onClick={clearSelection} disabled={!rotationTargetIds.length}
            data-testid="button-selection-clear">{t("selection.clear")}</button>
        </div>
        <div className="rotation-selection-list">
          {availableRotationTargets.filter(target => !hiddenPartIds.has(target.id) &&
            matchesPartSearchText(rotationTargetQuery, target.searchText)).map(target => (
            <GroupSelectionItem key={target.id} target={target} document={editor.document}
              checked={selectionIdSet.has(target.id)}
              onChange={checked => toggleSelectionTarget(target.id, checked)} />
          ))}
        </div>
      </DraggablePanel>
    </div>
  );
  const colorInstances = editor.imported?.instances.filter(instance => selectionIdSet.has(instance.id)) ?? [];
  const colorBricks = editor.document.bricks.filter(brick => selectionIdSet.has(brick.id));
  const selectedLegacy = editor.document.bricks.find(brick => brick.id === editor.selectedId);
  const importedAngles = editor.selectedInstance ? importedControlAngles(editor.selectedInstance) : null;
  const rawRotationControlValue = importedAngles?.rotationY ?? selectedLegacy?.rotation ?? 0;
  const rotationControlValue = ((Math.round(rawRotationControlValue) % 360) + 360) % 360;
  const tiltXControlValue = importedAngles?.tiltX ?? selectedLegacy?.tiltX ?? 0;
  const tiltZControlValue = importedAngles?.tiltZ ?? selectedLegacy?.tiltZ ?? 0;
  const previewRotationMenuGesture = () => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture) return;
    const singleImported = gesture.ids.length === 1 &&
      gesture.baseDocument.imported?.instances.some(instance => instance.id === gesture.primaryId);
    const nextDocument = singleImported
      ? setImportedControlAngle(
        gesture.baseDocument,
        gesture.primaryId,
        gesture.axis,
        gesture.lastAngle,
        gesture.rotationPivot,
        gesture.importedFloor,
      )
      : gesture.axis === "y"
        ? rotateSelection(
        gesture.baseDocument,
        gesture.ids,
        gesture.primaryId,
        gesture.baseRotationY === null
          ? gesture.lastAngle
          : importedRotationOffset(gesture.lastAngle, gesture.baseRotationY),
        gesture.importedFloor,
        gesture.rotationPivot,
        )
        : setSelectionTilt(
          gesture.baseDocument,
          gesture.primaryId,
          gesture.axis,
          gesture.axis === "x" && gesture.baseTiltX !== null
            ? importedTiltOffset(gesture.lastAngle, gesture.baseTiltX)
            : gesture.axis === "z" && gesture.baseTiltZ !== null
              ? importedTiltOffset(gesture.lastAngle, gesture.baseTiltZ)
              : gesture.lastAngle,
          gesture.ids,
          gesture.importedFloor,
        );
    rotationPreviewControllerRef.current?.previewMembers(nextDocument.bricks, nextDocument.imported);
    gesture.previewedAngle = gesture.lastAngle;
  };
  const queueRotationMenuPreview = (axis: "x" | "y" | "z", angle: number) => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture || gesture.axis !== axis) return;
    gesture.lastAngle = Math.round(angle);
    if (rotationMenuPreviewFrameRef.current !== null) return;
    rotationMenuPreviewFrameRef.current = requestAnimationFrame(() => {
      rotationMenuPreviewFrameRef.current = null;
      previewRotationMenuGesture();
    });
  };
  const beginRotationMenuEdit = (axis: "x" | "y" | "z" = "y") => {
    if (rotationMenuGestureRef.current || !editor.selectedId) return;
    const ids = [...new Set(rotationTargetIds)];
    const requested = new Set(ids);
    const baseDocument: BuilderDocument = {
      ...editor.document,
      bricks: editor.document.bricks.filter(brick => requested.has(brick.id)),
      imported: editor.document.imported
        ? { ...editor.document.imported,
          instances: editor.document.imported.instances.filter(instance => requested.has(instance.id)) }
        : undefined,
    };
    const initialAngle = axis === "y"
      ? rotationControlValue
      : axis === "x" ? tiltXControlValue : tiltZControlValue;
    rotationMenuGestureRef.current = {
      axis,
      ids,
      primaryId: editor.selectedId,
      baseDocument,
      importedFloor: editor.imported ? editor.getConstructionGround(editor.imported) : 0,
      rotationPivot: rotationPivot ? [...rotationPivot] : null,
      baseRotationY: importedAngles?.baseRotationY ?? null,
      baseTiltX: importedAngles?.baseTiltX ?? null,
      baseTiltZ: importedAngles?.baseTiltZ ?? null,
      initialAngle,
      lastAngle: initialAngle,
      previewedAngle: null,
    };
    editor.beginSelectedRotationEdit();
    rotationPreviewControllerRef.current?.begin(ids);
  };
  const finishRotationMenuEdit = (axis?: "x" | "y" | "z") => {
    const gesture = rotationMenuGestureRef.current;
    if (!gesture || (axis && axis !== gesture.axis)) return;
    if (rotationMenuPreviewFrameRef.current !== null) {
      cancelAnimationFrame(rotationMenuPreviewFrameRef.current);
      rotationMenuPreviewFrameRef.current = null;
      previewRotationMenuGesture();
    } else if (gesture.previewedAngle !== gesture.lastAngle) {
      previewRotationMenuGesture();
    }
    if (gesture.lastAngle !== gesture.initialAngle) {
      const singleImported = gesture.ids.length === 1 && !!editor.selectedInstance;
      if (singleImported) {
        editor.setSelectedImportedControlAngle(gesture.axis, gesture.lastAngle, gesture.ids, gesture.rotationPivot);
      } else if (gesture.axis === "y") {
        editor.setSelectedRotation(
          gesture.baseRotationY === null
            ? gesture.lastAngle
            : importedRotationOffset(gesture.lastAngle, gesture.baseRotationY),
          gesture.ids,
          gesture.rotationPivot,
        );
      } else {
        const baseline = gesture.axis === "x" ? gesture.baseTiltX : gesture.baseTiltZ;
        editor.setSelectedTilt(
          gesture.axis,
          baseline === null ? gesture.lastAngle : importedTiltOffset(gesture.lastAngle, baseline),
          gesture.ids,
        );
      }
    }
    editor.endSelectedRotationEdit();
    rotationPreviewControllerRef.current?.end();
    rotationMenuGestureRef.current = null;
  };
  const applyRotationControl = (angle: number) => {
    if (rotationMenuGestureRef.current?.axis === "y") {
      queueRotationMenuPreview("y", angle);
      return;
    }
    if (editor.selectedInstance && rotationTargetIds.length === 1) {
      editor.setSelectedImportedControlAngle("y", angle, rotationTargetIds, rotationPivot);
      return;
    }
    editor.setSelectedRotation(
      importedAngles ? importedRotationOffset(angle, importedAngles.baseRotationY) : angle,
      rotationTargetIds,
      rotationPivot,
    );
  };
  const applyTiltControl = (axis: "x" | "z", angle: number) => {
    if (rotationMenuGestureRef.current?.axis === axis) {
      queueRotationMenuPreview(axis, angle);
      return;
    }
    if (editor.selectedInstance && rotationTargetIds.length === 1) {
      editor.setSelectedImportedControlAngle(axis, angle, rotationTargetIds);
      return;
    }
    editor.setSelectedTilt(
      axis,
      importedAngles ? importedTiltOffset(angle, axis === "x" ? importedAngles.baseTiltX : importedAngles.baseTiltZ) : angle,
      rotationTargetIds,
    );
  };
  const deleteSelection = () => editor.deleteSelected(rotationTargetIds);
  const changeSelectionHeight = (delta: number) => editor.changeHeight(delta, rotationTargetIds);
  const nudgeSelection = (delta: { x: number; y: number; z: number }) =>
    editor.nudgeSelected(cameraAlignedNudge(delta, finePositionBasisRef.current), rotationTargetIds);
  const duplicateLongPressedSelection = () => {
    if (!selectionContextMenu) return;
    const copiedIds = editor.duplicateSelected(selectionContextMenu.ids);
    setSelectionContextMenu(null);
    if (!copiedIds.length) return;
    selectionMenuAnchorUpdateRef.current = true;
    setAdditionalSelectionIds(copiedIds.slice(1));
    editor.select(copiedIds[0]);
  };
  const availableRotationAnchors = useMemo(() => editor.selectedInstance && editor.imported
    ? rotationAnchors(editor.selectedInstance.reference, editor.imported) : [],
  [editor.selectedInstance?.reference, editor.imported]);
  useEffect(() => {
    const savedPivot = editor.selectedInstance?.rotationPivot;
    setRotationPivot(savedPivot && availableRotationAnchors.some(anchor =>
      anchor.id === savedPivot.map(value => Math.round(value * 1000) / 1000).join(","))
      ? savedPivot : null);
  }, [editor.selectedId, editor.document.id]);
  const selectedPartNumber = editor.selectedInstance?.part.ldrawId
    ?? (selectedLegacy ? BRICK_DEFINITIONS[selectedLegacy.type].ldrawId : editor.selectedPart?.ldrawId);
  const selectedPartPreviewModel = useMemo(() => {
    if (!editor.selectedInstance || !editor.imported) return null;
    return { ...editor.imported, instances: [editor.selectedInstance] };
  }, [editor.imported, editor.selectedInstance]);
  useEffect(() => {
    setColorToolMode(null);
    setSampledColor(null);
  }, [editor.document.id]);
  const colorReferences = [
    ...colorInstances.map(instance => instance.part.ldrawId),
    ...colorBricks.map(brick => BRICK_DEFINITIONS[brick.type].ldrawId),
  ];
  if (!colorReferences.length && editor.selectedPart?.ldrawId) colorReferences.push(editor.selectedPart.ldrawId);
  const currentColors = colorInstances.length || colorBricks.length ? [
    ...colorInstances.map(instance => ({
    ldrawCode: instance.colorCode, name: instance.color?.name ?? resolveColor(instance.colorCode)?.name ?? `LDraw ${instance.colorCode}`,
    value: instance.color?.hex ?? resolveColor(instance.colorCode)?.hex ?? "#ff00ff",
    })),
    ...colorBricks.map(brick => ({
      ldrawCode: `0x2${brick.color.replace("#", "").toUpperCase()}`,
      name: displayColorName(COLORS.find(color => color.value.toLowerCase() === brick.color.toLowerCase())?.name ?? t("color.custom")),
      value: brick.color,
    })),
  ] : [{ name: resolveColor(editor.selectedColorCode ?? "")?.name ?? t("color.custom"),
    value: editor.selectedColor, ldrawCode: editor.selectedColorCode ?? "" }];
  const pickerCurrentColors = colorToolMode && sampledColor ? [sampledColor] : currentColors;
  const closeColorDrawer = () => {
    setColorsOpen(false);
    colorDrawerOpenerRef.current?.focus();
  };
  const openColorDrawer = (opener: HTMLElement) => {
    colorDrawerOpenerRef.current = opener;
    setColorsOpen(true);
  };
  const handleColorToolTap = (id: string) => {
    if (colorToolMode === "sample") {
      const instance = editor.document.imported?.instances.find(item => item.id === id);
      const brick = editor.document.bricks.find(item => item.id === id);
      const value = instance
        ? instance.color?.hex ?? resolveColor(instance.colorCode)?.hex
        : brick?.color;
      if (!value) return;
      const code = instance
        ? instance.colorCode
        : appearanceCode(value, COLORS.find(color => color.value.toLowerCase() === value.toLowerCase())?.ldrawCode);
      const name = instance
        ? instance.color?.name ?? resolveColor(code)?.name ?? `LDraw ${code}`
        : displayColorName(COLORS.find(color => color.value.toLowerCase() === value.toLowerCase())?.name ?? t("color.custom"));
      const nextColor = { name, value, ldrawCode: code };
      editor.setColorDraft(value, code);
      setSampledColor(nextColor);
      setColorToolMode("paint");
      return;
    }
    if (colorToolMode === "paint" && sampledColor) {
      editor.setSelectedColor(sampledColor.value, sampledColor.ldrawCode, [id], true);
    }
  };
  const colorToolControls = colorToolMode && <div
    className="canvas-color-tool-controls"
    data-canvas-overlay
    data-testid="color-tool-status"
  >
    {colorToolMode === "paint" && sampledColor &&
      <span className="canvas-color-tool-swatch" style={{ background: sampledColor.value }} aria-hidden="true" />}
    <span className="canvas-color-tool-copy" role="status" aria-live="polite">
      <strong>{t(colorToolMode === "sample" ? "color.toolPickPrompt" : "color.toolPaintPrompt")}</strong>
      <small>{t("color.toolEvidenceNote")}</small>
    </span>
    {colorToolMode === "paint" && <button type="button" onClick={() => {
      setSampledColor(null);
      setColorToolMode("sample");
    }}>
      {t("color.toolResample")}
    </button>}
    <button type="button" onClick={() => setColorToolMode(null)}>{t("color.toolStop")}</button>
  </div>;
  const colorPicker = (mobile = false) => <EvidencedColorPicker palette={COLORS} current={pickerCurrentColors}
    references={colorReferences} locked={false} mobile={mobile}
    colorToolMode={colorToolMode}
    onStartColorSampling={() => {
      setSampledColor(null);
      setColorToolMode("sample");
      if (mobile) closeColorDrawer();
    }}
    highlightFirstColor={tourStep === 6 && mobile === mobileTourLayout}
    onChange={(color, bypassEvidence) => {
      if (tourStep === 6 && currentColors.every(current => current.ldrawCode === color.ldrawCode)) return;
      setColorToolMode(null);
      setSampledColor(null);
      if (bypassEvidence) editor.setSelectedColor(color.value, color.ldrawCode, rotationTargetIds, true);
      else editor.setSelectedColor(color.value, color.ldrawCode, rotationTargetIds);
      if (tourStep === 6) advanceTour();
      if (mobile) closeColorDrawer();
    }} />;
  const activeInventoryRow = editor.selectedInventory && editor.document.inventory?.id === editor.selectedInventory.listId
    ? editor.document.inventory.rows.find(row => row.id === editor.selectedInventory!.rowId) : undefined;
  useEffect(() => {
    if (!partsOpen) editor.cancelPartPreparation();
  }, [partsOpen, editor.cancelPartPreparation]);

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

  useEffect(() => {
    const onlineHandler = () => setOnline(true);
    const offlineHandler = () => setOnline(false);
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);
    return () => {
      window.removeEventListener('online', onlineHandler);
      window.removeEventListener('offline', offlineHandler);
    };
  }, []);

  useEffect(() => {
    if (!partsOpen && !colorsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (partsOpen && event.key === 'Tab') {
        const drawer = partsDrawerRef.current;
        if (!drawer) return;
        const focusable = [...drawer.querySelectorAll<HTMLElement>(
          'a[href], area[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
        )].filter(element =>
          element.tabIndex >= 0
          && !element.matches(':disabled')
          && !element.closest('[hidden], [inert], [aria-hidden="true"]')
          && !(element instanceof HTMLInputElement && element.type === 'hidden'),
        );
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        const activeIndex = focusable.indexOf(active as HTMLElement);

        if (!first) {
          event.preventDefault();
          drawer.focus();
        } else if (!drawer.contains(active) || activeIndex === -1) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== 'Escape') return;
      if (partsOpen) {
        setPartsOpen(false);
        partsDrawerOpenerRef.current?.focus();
      }
      if (colorsOpen) closeColorDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [partsOpen, colorsOpen]);

  useLayoutEffect(() => {
    if (!colorsOpen) return;
    const drawer = colorDrawerRef.current;
    const closeButton = drawer?.querySelector<HTMLElement>('.drawer-heading .dialog-close-button');
    closeButton?.focus();
  }, [colorsOpen]);

  useLayoutEffect(() => {
    if (!partsOpen) return;
    const drawer = partsDrawerRef.current;
    if (!drawer) return;
    if (drawer.contains(document.activeElement)) return;
    const selectedTab = drawer.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const firstFocusable = [...drawer.querySelectorAll<HTMLElement>(
      'a[href], area[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
    )].find(element =>
      element.tabIndex >= 0
      && !element.matches(':disabled')
      && !element.closest('[hidden], [inert], [aria-hidden="true"]')
      && !(element instanceof HTMLInputElement && element.type === 'hidden'),
    );
    (selectedTab ?? firstFocusable)?.focus();
  });

  useEffect(() => {
    if (projectMenu) void editor.refreshProjects().catch(() => undefined);
  }, [editor.refreshProjects, projectMenu]);
  useEffect(() => {
    if (!projectMenu) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !projectMenuRef.current?.contains(event.target)) {
        setProjectMenu(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [projectMenu]);

  const closeProjectMenu = (restoreFocus = false) => {
    setProjectMenu(false);
    if (restoreFocus) projectMenuOpenerRef.current?.focus();
  };

  const openPartsDrawer = (opener: HTMLElement) => {
    partsDrawerOpenerRef.current = opener;
    setPartsOpen(true);
  };

  const startProject = async () => {
    try {
      await editor.startNewProject();
      setConfirmNew(false);
      setProjectMenu(false);
    } catch { /* The project hook reports the failure and keeps this dialog open for retry. */ }
  };

  const openProject = async (id: string) => {
    try {
      const opened = await editor.openProject(id);
      if (opened) setWarningRefreshRevision(revision => revision + 1);
      setProjectMenu(false);
      if (!opened) setRestoreMessage(t("project.notFound"));
    } catch {
      setRestoreMessage(t("project.openFailed"));
    }
    window.setTimeout(() => setRestoreMessage(''), 3000);
  };

  const setMode = (mode: ToolMode) => {
    editor.setToolMode(mode);
    if (tourStep === 3) {
      setTourSelectionModeChosen(mode === "select");
      if (mode === "select") advanceTour();
    }
  };
  const openMenuImportPicker = () => {
    const picker = menuImportInputRef.current;
    if (!picker) return;
    importPickerRestoreGenerationRef.current++;
    importPickerRestorePendingRef.current = false;
    importPickerActiveRef.current = true;
    // Free the 3D renderer before the native file picker backgrounds the preview.
    flushSync(() => {
      setFormatsMode('import');
      setMenuImportFile(null);
      setProjectMenu(false);
      setCanvasSuspendedForImport(true);
    });
    try {
      picker.click();
    } catch {
      restoreImportCanvasAfterPicker();
    }
  };
  const selectedBrick = BRICKS.find((brick) => brick.type === editor.selectedType) ?? BRICKS[0];
  const selectedColor = COLORS.find(color => color.ldrawCode === editor.selectedColorCode) ??
    COLORS.find((color) => color.value.toLowerCase() === editor.selectedColor.toLowerCase()) ?? { name: t("color.custom"), value: editor.selectedColor, ldrawCode: "" };
  const selectedDisplayColorName = displayColorName(editor.selectedInstance
    ? editor.selectedInstance.color?.name ?? resolveColor(editor.selectedInstance.colorCode)?.name ?? `LDraw ${editor.selectedInstance.colorCode}`
    : selectedLegacy
      ? COLORS.find(color => color.value.toLowerCase() === selectedLegacy.color.toLowerCase())?.name ?? selectedColor.name
      : selectedColor.name);

  if (!editor.isReady) {
    return (
        <main className="editor-shell boot-screen" data-testid="status-loading-project">
        <LoaderCircle className="spin" size={24} />
        <span>{t("editor.loading")}</span>
      </main>
    );
  }

  return (
    <main className={`editor-shell workbench-grain${isAndroidBuild() ? "" : " pwa-editor"}`}
      data-testid="editor-workspace">
      <input
        ref={menuImportInputRef}
        type="file"
        accept={importFileAccept('model')}
        hidden
        data-testid="input-import-file-menu"
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) {
            restoreImportCanvasAfterPicker();
            return;
          }
          importPickerActiveRef.current = false;
          importPickerRestorePendingRef.current = false;
          importPickerRestoreGenerationRef.current++;
          setExternalImportFile(null);
          setMenuImportFile(file);
          setFormatsMode('import');
          setFormatsOpen(true);
        }}
      />
      <header className="topbar">
        <div className="project-wrap" ref={projectMenuRef}>
          <button
            type="button"
            className="project-title-button"
            onClick={(event) => {
              if (projectMenu) {
                closeProjectMenu();
                return;
              }
              projectMenuOpenerRef.current = event.currentTarget;
              setProjectMenu(true);
            }}
            aria-expanded={projectMenu}
            aria-controls="project-menu"
            data-testid="button-project-menu"
            data-tour-target={tourStep === 7 || (tourStep === 8 || tourStep === 9) && !instructionsOpen ? "true" : undefined}
          >
            <CONTROL_SYMBOLS.appLogo size={18} />
            <span className="project-title" data-testid="text-project-name">{displayedProjectName}</span>
            <ChevronDown size={15} />
          </button>
          {projectMenu && (
          <div
            id="project-menu"
            className="project-popover rise-in"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              closeProjectMenu(true);
            }}
            onFocusCapture={(event) => {
              if (event.target instanceof HTMLElement) {
                event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
              }
            }}
          >
              <label className="rename-label" htmlFor="project-name">{t("project.name")}</label>
              <input
                id="project-name"
                className="project-name-input"
                value={projectNameEditing ? projectNameDraft : displayedProjectName}
                onFocus={() => {
                  setProjectNameDraft(editor.projectName);
                  setProjectNameEditing(true);
                }}
                onChange={(event) => setProjectNameDraft(event.target.value)}
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  setProjectNameEditing(false);
                  if (name) {
                    setProjectNameDraft(name);
                    editor.setProjectName(name);
                  } else {
                    setProjectNameDraft(editor.projectName);
                  }
                }}
                maxLength={48}
                data-testid="input-project-name"
              />
              <button type="button" className="popover-action" onClick={() => setConfirmNew(true)} data-testid="button-new-project">
                <CONTROL_SYMBOLS.newProject size={20} aria-hidden="true" /> {t("project.newAction")}
              </button>
              <button type="button" className="popover-action" onClick={openMenuImportPicker} data-testid="button-open-import">
                <CONTROL_SYMBOLS.importProject size={20} aria-hidden="true" /> {t("project.import")}
              </button>
              <button type="button" className="popover-action" onClick={() => { setFormatsMode('export'); setFormatsOpen(true); setProjectMenu(false); }} data-testid="button-open-export">
                <CONTROL_SYMBOLS.exportProject size={20} aria-hidden="true" /> {t("project.export")}
              </button>
              <button type="button" className="popover-action" onClick={() => {
                setInstructionsOpen(true);
                setProjectMenu(false);
                if (tourStep === 7) advanceTour();
              }} data-testid="button-open-instructions"
              data-tour-target={tourStep === 7 || (tourStep === 8 || tourStep === 9) && !instructionsOpen ? "true" : undefined}>
                <CONTROL_SYMBOLS.instructions size={20} aria-hidden="true" /> {t("project.instructions")}
              </button>
              <button type="button" className="popover-action" onClick={() => { setStorageOpen(true); setProjectMenu(false); }} data-testid="button-open-storage">
                <CONTROL_SYMBOLS.storage size={20} aria-hidden="true" /> {t("project.storage")}
              </button>
              <button type="button" className="popover-action" onClick={() => { setPrivacyOpen(true); setProjectMenu(false); }} data-testid="button-open-privacy">
                <CONTROL_SYMBOLS.privacy size={20} aria-hidden="true" /> {t(isAndroidBuild() ? "project.privacySettings" : "project.privacy")}
              </button>
              {!isAndroidBuild() && (
                <a
                  className="popover-action"
                  href="https://play.google.com/store/apps/details?id=brickbuilder.blackfishbox.de"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="link-android-app"
                >
                  <CONTROL_SYMBOLS.androidAppLink size={20} aria-hidden="true" /> {t("project.androidApp")}
                </a>
              )}
              {isAndroidBuild() && (premium.active || premium.status === "ready" || premium.status === "error") && (
                <button type="button" className="popover-action" onClick={() => { setPremiumOpen(true); setProjectMenu(false); }}
                  data-testid="button-open-premium">
                  <Star size={20} aria-hidden="true" /> {t(premium.active
                    ? "premium.menu"
                    : premium.status === "error" ? "premium.retry" : "premium.buy")}
                </button>
              )}
              {import.meta.env.DEV && !isAndroidBuild() && (
                <button type="button" className="popover-action" onClick={() => {
                  setPremiumReturnToSubmodels(false);
                  setPremiumReturnToFlex(false);
                  setPremiumReturnToJoints(false);
                  setPremiumReturnToExport(false);
                  setPremiumPreviewMode(true);
                  setPremiumOpen(true);
                  setProjectMenu(false);
                }} data-testid="button-preview-android-premium">
                  <Star size={20} aria-hidden="true" /> {t("premium.previewOpen")}
                </button>
              )}
            <div className="saved-projects" aria-label={t("editor.savedProjects")}>
                <p>{t("project.device")}</p>
                {editor.projects.length ? editor.projects.map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    className="saved-project"
                    onClick={() => void openProject(project.id)}
                    data-testid={`button-open-project-${project.id}`}
                  >
                    <span>{isGeneratedProjectName(project.name) ? t("project.new") : project.name}</span>
                    <small>{t(project.brickCount === 1 ? "project.savedCount.one" : "project.savedCount", { count: project.brickCount })}</small>
                  </button>
                )) : <span className="no-saved-projects">{t("project.empty")}</span>}
              </div>
            </div>
          )}
        </div>

        <div className="topbar-end">
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setThemePreference(value => nextColorThemePreference(value))}
            aria-label={themePreference === "system"
              ? t("theme.current.system", { appearance: t(theme === "dark" ? "theme.darkTitle" : "theme.lightTitle") })
              : t(themePreference === "dark" ? "theme.current.dark" : "theme.current.light")}
            title={t(themePreference === "system" ? "theme.next.light" :
              themePreference === "light" ? "theme.next.dark" : "theme.next.system")}
            data-testid="button-toggle-theme"
          >
            {themePreference === "system" ? <Monitor size={17} /> :
              themePreference === "dark" ? <Moon size={17} /> : <CONTROL_SYMBOLS.theme size={17} />}
          </button>
          <button
            type="button"
            className="theme-toggle sound-toggle"
            onClick={() => {
              const nextEnabled = !soundEnabled;
              setSoundEffectsEnabled(nextEnabled);
              setSoundEnabled(nextEnabled);
            }}
            aria-label={t(soundEnabled ? "sound.effects.turnOff" : "sound.effects.turnOn")}
            title={t(soundEnabled ? "sound.effects.turnOff" : "sound.effects.turnOn")}
            aria-pressed={soundEnabled}
            data-testid="button-toggle-sound"
          >
            {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <div className="language-menu">
            <button
              type="button"
              className="theme-toggle language-toggle"
              ref={languageMenuTriggerRef}
              onClick={() => {
                setProjectMenu(false);
                setLanguageMenuOpen(value => !value);
              }}
              aria-label={t("language")}
              title={t("language")}
              aria-expanded={languageMenuOpen}
              aria-controls="language-dropdown"
              aria-haspopup="menu"
              data-testid="button-language-menu"
          >
              <CONTROL_SYMBOLS.language size={18} />
            </button>
            {languageMenuOpen && (
              <div
                className="language-dropdown rise-in"
                id="language-dropdown"
                role="menu"
                aria-label={t("language")}
                onKeyDown={handleLanguageMenuKeyDown}
              >
                <button
                  type="button"
                  role="menuitemradio"
                  ref={languageOptionEnRef}
                  aria-checked={locale === "en"}
                  data-testid="language-option-en"
                  onClick={() => selectLanguage("en")}
                >
                  {t("english")}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  ref={languageOptionDeRef}
                  aria-checked={locale === "de"}
                  data-testid="language-option-de"
                  onClick={() => selectLanguage("de")}
                >
                  {t("german")}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="theme-toggle gesture-help-toggle"
            onClick={() => {
              if (tourStep !== null) pauseTour();
              setGestureHelpOpen(true);
              setProjectMenu(false);
            }}
            aria-label={t("gesture.help")}
            title={t("gesture.help")}
            aria-haspopup="dialog"
            data-testid="button-gesture-help"
          >
            <CONTROL_SYMBOLS.gestureHelp size={18} />
          </button>
        </div>
      </header>

      <section className="work-area">
        <div className={`canvas-stage${editor.selectedId && editor.toolMode !== 'view' ? ' has-selection' : ''}`}
          aria-label={t("canvas.workspace")} data-tour-target={
            tourStep === 1 || tourStep === 2 || tourStep === 4 && tourSelectionModeChosen ||
              tourStep === 5 ? "true" : undefined
          }>
          <div className="canvas-topline">
            <div className="canvas-context">
              <span className="context-label">{editor.toolMode === 'view' ? t("canvas.view") : t("canvas.buildArea")}</span>
              <span className="context-divider" />
              <span className="brick-count" data-testid="text-brick-count">{t(editor.brickCount === 1 ? "canvas.partCount.one" : "canvas.partCount", { count: editor.brickCount })}</span>
            </div>
            <div className="canvas-topline-actions">
              <button type="button" className="thick-edges-toggle"
                aria-pressed={edgeMode !== "off"}
                aria-label={t(`canvas.edges.${edgeMode}`)}
                title={t(`canvas.edges.${edgeMode}`)}
                data-edge-mode={edgeMode}
                data-testid="button-thick-edges"
                onClick={() => {
                  const next = nextEdgeMode(edgeMode);
                  setEdgeMode(next);
                  try { window.localStorage.setItem(THICK_EDGES_STORAGE_KEY, next); } catch { /* Keep the session preference if storage is unavailable. */ }
                }}>
                <CONTROL_SYMBOLS.edges />
                <span className="thick-edges-label">{t("canvas.thickEdges")}</span>
              </button>
              {flexToplineButton()}
            </div>
            <div className="history-controls">
              <button type="button" className="icon-button compact" onClick={editor.undo} disabled={!editor.canUndo || editor.toolMode === 'view'} aria-label={t("history.undo")} data-testid="button-undo">
                <CONTROL_SYMBOLS.undo size={17} />
              </button>
              <button type="button" className="icon-button compact" onClick={editor.redo} disabled={!editor.canRedo || editor.toolMode === 'view'} aria-label={t("history.redo")} data-testid="button-redo">
                <CONTROL_SYMBOLS.redo size={17} />
              </button>
            </div>
          </div>
          <div className="canvas-host">
              <Suspense fallback={<div className="canvas-loading">{t("canvas.loading")}</div>}>
              {!instructionsOpen && !canvasSuspendedForImport && <BuilderCanvas
                viewExporterRef={viewExporterRef}
                showConstructionControls={!finePositionOpen && !groupSelectionOpen && !tiltControlsOpen && !submodelsOpen && !flexOpen && !jointOpen}
                showCollisionWarnings={showCollisionWarnings}
                onShowCollisionWarningsChange={setShowCollisionWarnings}
                showFloatingWarnings={showFloatingWarnings}
                onShowFloatingWarningsChange={setShowFloatingWarnings}
                warningRefreshRevision={warningRefreshRevision}
                submodelActions={submodelControls()}
                cameraControlsOffset={catalog.status === "error" ? 64 : undefined}
                emptyDoubleTapZoomEnabled={!gestureHelpOpen && !projectMenu && !languageMenuOpen && !partsOpen && !colorsOpen &&
                  !formatsOpen && !instructionsOpen && !storageOpen && !privacyOpen && !premiumOpen && !confirmNew &&
                  !finePositionOpen && !groupSelectionOpen && !tiltControlsOpen && !submodelsOpen && !flexOpen && !jointOpen}
                projectId={editor.document.id}
                finePositionBasisRef={finePositionBasisRef}
                hiddenIds={hiddenPartIds}
                darkMode={theme === 'dark'}
                edgeMode={edgeMode}
                bricks={editor.bricks}
                imported={editor.imported}
                selectedId={editor.selectedId}
                selectedIds={rotationTargetIds}
                groupSelectionOpen={groupSelectionOpen}
                onToggleGroupSelection={() => setGroupSelectionOpen(value => !value)}
                selectedRotationAnchor={rotationPivot}
                jointAxis={joints.marker}
                rotationPreviewControllerRef={rotationPreviewControllerRef}
                onStartSelectionRotation={() => {
                  selectionRotationGestureRef.current = null;
                  editor.beginSelectedRotationEdit();
                }}
                onChangeSelectionRotation={(axis, deltaDegrees, pivot, importedOffset) => {
                  selectionRotationGestureRef.current = {
                    axis, deltaDegrees, pivot, importedOffset, ids: [...rotationTargetIds],
                  };
                }}
                onEndSelectionRotation={() => {
                  const gesture = selectionRotationGestureRef.current;
                  selectionRotationGestureRef.current = null;
                  if (gesture && Math.abs(gesture.deltaDegrees) >= 1e-6) {
                    editor.rotateSelectedAroundAxis(
                      gesture.axis, gesture.deltaDegrees, gesture.pivot, gesture.ids, gesture.importedOffset,
                    );
                  }
                  editor.endSelectedRotationEdit();
                }}
                onSetSelectionRotation={(axis, degrees) => {
                  editor.beginSelectedRotationEdit();
                  if (editor.selectedInstance && rotationTargetIds.length === 1) {
                    editor.setSelectedImportedControlAngle(axis, degrees, rotationTargetIds, rotationPivot);
                  } else if (axis === "y") {
                    editor.setSelectedRotation(
                      importedAngles ? importedRotationOffset(degrees, importedAngles.baseRotationY) : degrees,
                      rotationTargetIds,
                      rotationPivot,
                    );
                  } else {
                    const baseline = axis === "x" ? importedAngles?.baseTiltX : importedAngles?.baseTiltZ;
                    editor.setSelectedTilt(
                      axis,
                      baseline === undefined ? degrees : importedTiltOffset(degrees, baseline),
                      rotationTargetIds,
                    );
                  }
                  editor.endSelectedRotationEdit();
                }}
                selectedType={editor.selectedType}
                selectedColor={editor.selectedColor}
                 selectedColorCode={editor.selectedColorCode}
                colorToolMode={colorToolMode}
                colorToolControls={colorToolControls}
                onColorToolTap={handleColorToolTap}
                 placementPreview={editor.placementPreview}
                toolMode={editor.toolMode}
                onPlace={editor.place}
                onSelect={id => {
                  editor.select(id);
                  if (id && tourStep === 4 && tourSelectionModeChosen) {
                    advanceTour();
                  }
                }}
                onInspectPart={id => {
                  setAdditionalSelectionIds([]);
                  editor.select(id, true);
                  if (tourStep === 4 && tourSelectionModeChosen) {
                    advanceTour();
                  }
                }}
                onInspectParts={ids => {
                  const [first, ...rest] = ids;
                  if (!first) return;
                  if (first !== editor.selectedId || editor.toolMode !== "select") {
                    selectionMenuAnchorUpdateRef.current = true;
                  }
                  setGroupSelectionOpen(false);
                  setAdditionalSelectionIds(rest);
                  editor.select(first, true);
                  if (tourStep === 4 && tourSelectionModeChosen) {
                    advanceTour();
                  }
                }}
                onToggleSelection={toggleCanvasSelection}
                onSelectParts={applySelectionIds}
                onLongPressSelected={(ids, point) => setSelectionContextMenu({
                  ids: [...ids], x: point.x, y: point.y,
                })}
                onViewPartTap={(id) => {
                  editor.setToolMode('select');
                  editor.select(id);
                }}
                onOpenRotationControls={(id) => {
                  openRotationForRef.current = id;
                  editor.setToolMode('select');
                  editor.select(id);
                  setTiltControlsOpen(true);
                }}
                onMove={(...args) => {
                  editor.move(...args);
                  if (tourStep === 5) advanceTour();
                }}
                onMoveGroup={editor.moveGroup}
                flexEditingActive={flexAccess && Boolean(selectedFlexInstance) && (
                  flexOpen || editor.toolMode === 'select'
                )}
                selectedFlexAnchorIndex={selectedFlexAnchorIndex}
                onSelectFlexAnchor={setSelectedFlexAnchorIndex}
                onMoveFlexAnchor={(id, index, position, endpointTangent) => {
                  editor.updateFlex(id, spec => moveFlexAnchor(spec, index, position, endpointTangent));
                }}
                onFlexEditStart={editor.beginFlexEdit}
                onFlexEditEnd={editor.endFlexEdit}
              />}
              {!instructionsOpen && canvasSuspendedForImport && <div
                className="canvas-loading"
                data-testid="canvas-suspended-for-import"
                aria-hidden="true"
              />}
            </Suspense>
            {catalog.status === "error" && <div role="alert" className="catalog-warning-banner" data-testid="catalog-warning-banner">
              <p>{t("catalog.error")}</p>
              <button type="button" className="catalog-retry-button" data-testid="button-retry-mapping-catalog"
                onClick={() => void ensureCatalog().catch(() => undefined)}>{t("catalog.retry")}</button>
            </div>}
            {editor.partError && !partsOpen && <p role="alert" className="canvas-part-error" data-testid="status-part-error">{editor.partError}</p>}
            {activeInventoryRow && (
              <div className="inventory-mode-banner" role="status" data-testid="status-inventory-mode">
                <span>{t("inventory.banner", { partId: activeInventoryRow.partId, colorId: activeInventoryRow.colorId, ldrawId: editor.selectedInventory!.ldrawId })}</span>
                <button type="button" onClick={(event) => { setPartsTab('inventory'); openPartsDrawer(event.currentTarget); }} data-testid="button-inventory-mode-open">{t("inventory.open")}</button>
              </div>
            )}
            {editor.brickCount === 0 && (
              <div className="canvas-hint" aria-hidden="true">
                <span className="hint-cross">+</span>
                <span>{editor.toolMode === 'view' ? t("editor.viewHint") : t("editor.tapGrid")}</span>
              </div>
            )}
          </div>
          {editor.selectedId && editor.toolMode !== 'view' && (
            <div className="mobile-selection-actions" data-testid="mobile-selection-actions">
              <button type="button" className="mobile-selection-label" onClick={event => openColorDrawer(event.currentTarget)}
                aria-label={`${t("editor.partColor")}: ${selectedPartNumber ?? t("editor.stone")} · ${selectedDisplayColorName}`}
                data-testid="mobile-selected-part-color"
                data-tour-target={tourStep === 6 && mobileTourLayout ? "true" : undefined}>
                {selectedPartPreviewModel && editor.selectedInstance
                  ? <span className="mobile-selection-thumbnail" data-testid="mobile-selected-part-preview">
                      <PreparedPartThumbnail
                        model={selectedPartPreviewModel}
                        partId={editor.selectedInstance.part.ldrawId}
                        color={editor.selectedInstance.color?.hex ?? resolveColor(editor.selectedInstance.colorCode)?.hex ?? "#888888"}
                        colorCode={editor.selectedInstance.colorCode}
                        renderAlways
                      />
                    </span>
                  : selectedLegacy
                    ? <span className={`mobile-selected-brick-preview ${selectedLegacy.type}`}
                        style={{ "--brick-color": selectedLegacy.color } as CSSProperties} aria-hidden="true">
                        {Array.from({ length: BRICK_DEFINITIONS[selectedLegacy.type].studsX * BRICK_DEFINITIONS[selectedLegacy.type].studsZ },
                          (_, index) => <i key={index} />)}
                      </span>
                    : <Box size={14} aria-hidden="true" />}
                <span className="mobile-selection-number" data-testid="mobile-selection-number">
                  {selectedPartNumber ?? t("editor.stone")} · {selectedDisplayColorName}
                </span>
              </button>
              <button type="button" onClick={() => changeSelectionHeight(0.4)} aria-label={t("editor.higherOnePlate")} title={t("editor.placeHigher")}><CONTROL_SYMBOLS.heightUp /></button>
              <button type="button" onClick={() => changeSelectionHeight(-0.4)} aria-label={t("editor.lowerOnePlate")} title={t("editor.placeLower")}><CONTROL_SYMBOLS.heightDown /></button>
              <FinePositionControls key={`fine-${editor.selectedId}-${editor.toolMode}`} onNudge={nudgeSelection}
                onOpenChange={setFinePositionOpen} open={finePositionOpen} portalOnMobile />
              <TiltControls key={`tilt-${editor.selectedId}-${editor.toolMode}`} tiltX={tiltXControlValue}
                tiltZ={tiltZControlValue}
                rotationY={rotationControlValue}
                darkMode={theme === 'dark'}
                onRotate={applyRotationControl} onTilt={applyTiltControl}
                onRotateStart={beginRotationMenuEdit} onRotateEnd={finishRotationMenuEdit}
                open={tiltControlsOpen} onOpenChange={setTiltControlsOpen}
                 portalOnMobile
                anchors={availableRotationAnchors} rotationPivot={rotationPivot} onPivotChange={setRotationPivot} />
              {jointControls(true)}
              <button type="button" onClick={deleteSelection} aria-label={t("editor.deleteSelected")} data-testid="mobile-button-delete-selected"><CONTROL_SYMBOLS.removePart size={17} /></button>
            </div>
          )}
          {!instructionsOpen && rotationSelection(true)}
        </div>

        <aside className="tool-rail" aria-label={t("editor.workspace")}>
          <div className="rail-section">
            <div className="section-heading"><span>01</span><h2>
              <span className="section-heading-portrait">{t("editor.tool")}</span>
              <span className="section-heading-landscape">{t("editor.mode")}</span>
            </h2></div>
            <div className="tool-segment">
              {([
                { mode: 'view' as const, icon: CONTROL_SYMBOLS.viewMode, label: t("editor.viewMode") },
                { mode: 'build' as const, icon: CONTROL_SYMBOLS.buildMode, label: t("editor.buildMode") },
                { mode: 'select' as const, icon: CONTROL_SYMBOLS.selectMode, label: t("editor.selectMode") },
                { mode: 'delete' as const, icon: CONTROL_SYMBOLS.deleteMode, label: t("editor.deleteMode") },
              ]).map(({ mode, icon: Icon, label }) => (
                <button
                  key={mode}
                  type="button"
                  className={`tool-option ${editor.toolMode === mode ? 'active' : ''}`}
                  onClick={() => setMode(mode)}
                  aria-pressed={editor.toolMode === mode}
                  data-testid={`button-tool-${mode}`}
                  data-tour-target={
                    tourStep === 3 && mode === "select" && !tourSelectionModeChosen && !mobileTourLayout
                      ? "true" : undefined
                  }
                >
                  <Icon size={18} /><span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="rail-section parts-section">
            <div className="section-heading"><span>02</span><h2>{t("editor.part")}</h2></div>
            <button type="button" className="active-piece" onClick={(event) => openPartsDrawer(event.currentTarget)}
              data-testid="button-selected-piece"
              data-tour-target={tourStep === 0 && !partsOpen && !mobileTourLayout ? "true" : undefined}>
              {editor.selectedPart && editor.placementPreview?.model
                ? <PreparedPartThumbnail model={editor.placementPreview.model} partId={editor.selectedPart.ldrawId}
                    color={editor.selectedColor} colorCode={editor.selectedColorCode} />
                : !editor.selectedPart && <span className="active-piece-visual" aria-hidden="true"><Box size={28} /></span>}
              <span className="piece-copy">
                {editor.selectedPart ? <>
                  <strong className="piece-number">
                    <span className="piece-number-default">LDraw {editor.selectedPart.ldrawId}</span>
                    <span className="piece-number-landscape">{editor.selectedPart.ldrawId}</span>
                  </strong>
                  <small>{editor.selectedPart.name}</small>
                </> : <>
                  <strong className="piece-empty-default">{t("editor.choosePart")}</strong>
                  <strong className="piece-empty-landscape">{t("editor.chooseBrick")}</strong>
                  <small>{t("editor.openOfflineLibrary")}</small>
                </>}
              </span>
              <ChevronDown size={16} className="piece-chevron" />
            </button>
            <div className="color-heading"><span>{t("editor.color")}</span><span className="color-name">{displayColorName(selectedColor.name)}</span></div>
            {colorPicker()}
            {rotationTargetIds.length > 1 && editor.toolMode !== "view" && <button type="button" className="selection-action"
              onClick={event => openColorDrawer(event.currentTarget)}>{t("editor.moreColors")}</button>}
          </div>

          <div className="rail-section selection-section">
            <div className="section-heading"><span>03</span><h2>{t("editor.selected")}</h2></div>
            {editor.selectedId && editor.toolMode !== 'view' ? (
              <>
                <div className="selection-detail" role="status" data-testid="status-selected-brick">
                  {selectedPartPreviewModel && editor.selectedInstance
                    ? <span className="selection-thumbnail-landscape" data-testid="selected-part-preview">
                        <PreparedPartThumbnail
                          model={selectedPartPreviewModel}
                          partId={editor.selectedInstance.part.ldrawId}
                          color={editor.selectedInstance.color?.hex ?? resolveColor(editor.selectedInstance.colorCode)?.hex ?? "#888888"}
                          colorCode={editor.selectedInstance.colorCode}
                        />
                      </span>
                    : <span className="selection-mark selection-part-placeholder" aria-hidden="true">
                        <i /><i /><i /><i />
                      </span>}
                  <span><strong>{editor.selectedInstance ? editor.selectedInstance.part.ldrawId : `${selectedBrick.dimensions} ${t("editor.stone")}`}</strong>
                    <small>{selectedDisplayColorName}</small></span>
                </div>
                <div className="selection-control-row">
                  <div className="selection-actions">
                    <button type="button" className="selection-action" onClick={() => changeSelectionHeight(0.4)} aria-label={t("editor.higherOnePlate")}><CONTROL_SYMBOLS.heightUp /> {t("editor.higher")}</button>
                    <button type="button" className="selection-action" onClick={() => changeSelectionHeight(-0.4)} aria-label={t("editor.lowerOnePlate")}><CONTROL_SYMBOLS.heightDown /> {t("editor.lower")}</button>
                    <button type="button" className="selection-action danger-action" onClick={deleteSelection} data-testid="button-delete-selected">
                      <CONTROL_SYMBOLS.removePart size={16} /><span>{t("editor.remove")}</span>
                    </button>
                  </div>
                  <TiltControls key={`desktop-tilt-${editor.selectedId}-${editor.toolMode}`} tiltX={tiltXControlValue}
                    tiltZ={tiltZControlValue}
                    rotationY={rotationControlValue}
                    darkMode={theme === 'dark'}
                    onRotate={applyRotationControl} onTilt={applyTiltControl}
                    onRotateStart={beginRotationMenuEdit} onRotateEnd={finishRotationMenuEdit}
                    open={tiltControlsOpen} onOpenChange={setTiltControlsOpen}
                    anchors={availableRotationAnchors} rotationPivot={rotationPivot} onPivotChange={setRotationPivot} />
                  {jointControls(false)}
                  <FinePositionControls key={`desktop-fine-${editor.selectedId}-${editor.toolMode}`} onNudge={nudgeSelection}
                    onOpenChange={setFinePositionOpen} open={finePositionOpen} />
                </div>
              </>
            ) : (
              <div className="selection-empty" data-testid="status-no-selection">
                <span className="empty-symbol"><Command size={16} /></span>
                <span>{t("editor.emptySelection")}</span>
              </div>
            )}
          </div>

          <div className="rail-bottom">
            <div className="save-status" role="status" data-testid="status-save">
              <span className={`save-dot ${editor.isSaving ? 'busy' : ''}`} />
              <span>{editor.newProjectError || editor.saveError || (editor.isSaving ? t("save.inProgress") : editor.savedAt
                ? t("save.savedAt", { time: new Date(editor.savedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })
                : t("save.localNotice"))}</span>
              {editor.saveRetryAvailable && !editor.newProjectError && (
                <button type="button" className="save-retry-button" onClick={() => void editor.save().catch(() => undefined)}
                  disabled={editor.isSaving} data-testid="button-retry-save">
                  {t(editor.isSaving ? "save.retrying" : "save.retry")}
                </button>
              )}
              {(editor.saveRetryAvailable || editor.newProjectError) && (
                <button type="button" className="save-retry-button" onClick={() => void exportStorageFailureBackup()}
                  disabled={backupExporting} data-testid="button-export-storage-backup">
                  <Download size={13} aria-hidden="true" />
                  {t(backupExporting ? "storage.running" : "storage.backupJson")}
                </button>
              )}
            </div>
            {backupExportMessage && <p className="toast-note" role={backupExportFailed ? "alert" : "status"}
              data-testid="status-storage-backup">{backupExportMessage}</p>}
            {restoreMessage && <div className="toast-note" role="status" data-testid="status-restore">{restoreMessage}</div>}
            <button
              type="button"
              className="more-controls"
              onClick={(event) => {
                projectMenuOpenerRef.current = event.currentTarget;
                setProjectMenu(true);
              }}
              aria-expanded={projectMenu}
              aria-controls="project-menu"
              data-testid="button-workshop-menu"
            >
              <Settings2 size={16} /><span>{t("editor.workshop")}</span><CONTROL_SYMBOLS.projectMenu size={15} />
            </button>
          </div>
        </aside>
      </section>

      <nav className="mobile-dock" aria-label={t("editor.workspace")}>
        <button type="button" className="dock-history" onClick={editor.undo} disabled={!editor.canUndo || editor.toolMode === 'view'} aria-label={t("history.undo")} data-testid="mobile-button-undo"><CONTROL_SYMBOLS.undo size={19} /></button>
        <button type="button" className={`dock-tool ${editor.toolMode === 'view' ? 'active' : ''}`} onClick={() => setMode('view')} aria-pressed={editor.toolMode === 'view'} data-testid="mobile-button-view"><CONTROL_SYMBOLS.viewMode size={18} /><span>{t("editor.viewMode")}</span></button>
        <button type="button" className={`dock-tool ${editor.toolMode === 'build' ? 'active' : ''}`} onClick={() => setMode('build')} aria-pressed={editor.toolMode === 'build'} data-testid="mobile-button-build"><CONTROL_SYMBOLS.buildMode size={18} /><span>{t("editor.buildMode")}</span></button>
        <button type="button" className={`dock-tool ${editor.toolMode === 'select' ? 'active' : ''}`} onClick={() => setMode('select')} aria-pressed={editor.toolMode === 'select'} data-testid="mobile-button-select" data-tour-target={tourStep === 3 && !tourSelectionModeChosen && mobileTourLayout ? "true" : undefined}><CONTROL_SYMBOLS.selectMode size={18} /><span>{t("editor.selectMode")}</span></button>
        <button type="button" className={`dock-tool dock-delete ${editor.toolMode === 'delete' ? 'active' : ''}`} onClick={() => setMode('delete')} aria-pressed={editor.toolMode === 'delete'} data-testid="mobile-button-delete"><CONTROL_SYMBOLS.deleteMode size={17} /><span>{t("editor.deleteMode")}</span></button>
        <button
          type="button"
          className="dock-color"
          onClick={event => openColorDrawer(event.currentTarget)}
          aria-label={t("editor.partColor")}
          data-testid="mobile-button-colors" data-tour-target={tourStep === 6 && mobileTourLayout ? "true" : undefined}
        >
          <span className="dock-color-dot" style={{ '--swatch-color': selectedColor.value } as CSSProperties}><CONTROL_SYMBOLS.colorMode size={13} /></span>
          <span>{t("editor.colorMode")}</span>
        </button>
        <button type="button" className="dock-parts" onClick={(event) => openPartsDrawer(event.currentTarget)} data-testid="mobile-button-parts" data-tour-target={tourStep === 0 && !partsOpen && mobileTourLayout ? "true" : undefined}><CONTROL_SYMBOLS.partsTool size={19} /><span>{t("editor.partsTool")}</span></button>
        <button type="button" className="dock-history" onClick={editor.redo} disabled={!editor.canRedo || editor.toolMode === 'view'} aria-label={t("history.redo")} data-testid="mobile-button-redo"><CONTROL_SYMBOLS.redo size={19} /></button>
      </nav>

      {colorsOpen && (
        <div className="drawer-scrim color-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) closeColorDrawer(); }}>
          <section className="color-drawer app-dialog-surface rise-in" ref={colorDrawerRef} onFocusCapture={event => {
            if (event.target instanceof HTMLElement) {
              event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            }
          }} role="dialog" aria-modal="true" aria-labelledby="colors-title" data-testid="drawer-colors">
            <div className="drawer-handle" />
            <div className="drawer-heading">
              <div><p className="popover-eyebrow">{t("editor.sectionColor")}</p><h2 id="colors-title">{t("color.title")}</h2></div>
              <DialogCloseButton onClick={closeColorDrawer} label={t("color.close")} data-testid="button-close-colors" />
            </div>
            <div className="dialog-scroll-content" data-testid="color-scroll-content">
            {tourStep !== null && <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
            {rotationTargetIds.length > 1 && <p className="color-evidence-status" data-testid="text-color-selection-count">
              {t("color.multiSelectionHint", { count: rotationTargetIds.length })}
            </p>}
            {editor.selectedInstance && <p className="color-evidence-status">{t("color.additionalHelp")}</p>}
            {colorPicker(true)}
            </div>
          </section>
        </div>
      )}

      {partsOpen && (
        <div className="drawer-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) setPartsOpen(false); }}>
          <section className="parts-drawer app-dialog-surface rise-in" ref={partsDrawerRef} tabIndex={-1} onFocusCapture={event => {
            if (event.target instanceof HTMLElement) {
              event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            }
          }} role="dialog" aria-modal="true" aria-labelledby="parts-title" data-testid="drawer-parts">
            <div className="drawer-handle" />
            <div className="drawer-heading">
              <div><p className="popover-eyebrow">{t("editor.partsSection")}</p><h2 id="parts-title">{t("editor.partSelectionHeading")}</h2></div>
              <DialogCloseButton onClick={() => setPartsOpen(false)} label={t("editor.closeParts")} data-testid="button-close-parts" />
            </div>
            <div className="dialog-scroll-content" data-testid="parts-scroll-content">
            {tourStep !== null && <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
            <div className="inv-tabs" role="tablist" aria-label={t("editor.partsSource")} onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const target = event.key === 'Home' ? 'ldraw' : event.key === 'End' ? 'inventory' : partsTab === 'ldraw' ? 'inventory' : 'ldraw';
              setPartsTab(target);
              window.document.getElementById(`tab-${target}`)?.focus();
            }}>
              <button type="button" role="tab" id="tab-ldraw" tabIndex={partsTab === 'ldraw' ? 0 : -1} aria-controls="panel-ldraw" aria-selected={partsTab === 'ldraw'} onClick={() => setPartsTab('ldraw')} data-testid="tab-ldraw">{t("editor.offlineCatalogTab")}</button>
              <button type="button" role="tab" id="tab-inventory" tabIndex={partsTab === 'inventory' ? 0 : -1} aria-controls="panel-inventory" aria-selected={partsTab === 'inventory'} onClick={() => setPartsTab('inventory')} data-testid="tab-inventory">{t("editor.inventoryListTab")}</button>
            </div>
            {editor.partLoading && <p role="status">{t("editor.loadingGeometry")}</p>}
            {editor.partError && <p role="alert" className="plib-error">{editor.partError}</p>}
            {partsTab === 'inventory' ? (
              <div id="panel-inventory" role="tabpanel" aria-labelledby="tab-inventory">
                <InventoryPanel
                  document={editor.document}
                  selected={editor.selectedInventory}
                  onSelect={async choice => {
                    const success = await editor.selectInventoryPart(choice);
                    return success;
                  }}
                  onSpread={editor.spreadInventoryParts}
                  onReplace={editor.replacePartsInventory}
                  onSelected={() => { if (tourStep !== 0) setPartsOpen(false); }}
                />
              </div>
            ) : (
            <div id="panel-ldraw" role="tabpanel" aria-labelledby="tab-ldraw" aria-label={t("editor.ldrawLibrary")}>
                <PartsLibrary
                  online={online}
                  highlightSearch={tourStep === 0}
                  selectedPartId={editor.selectedPart?.ldrawId}
                  selectedColor={editor.selectedColor}
                  selectedColorCode={editor.selectedColorCode}
                  paletteRevision={catalog.status}
                  loading={editor.partLoading}
                  selectionError={editor.partError}
                  onSelect={async part => {
                    const success = await editor.selectLibraryPart(part);
                    if (success) {
                      const matchesTourPart = isTutorialTwoByTwoPart(part.ldrawId);
                      if (tourStep !== 0 || matchesTourPart) setPartsOpen(false);
                      if (tourStep === 0 && matchesTourPart) advanceTour();
                    }
                    return success;
                  }}
                  onPlaceQuantity={tourStep === 0 ? undefined : async (part, quantity) => {
                    const success = await editor.placeLibraryQuantity(part, quantity);
                    if (success) {
                      setPartsOpen(false);
                    }
                    return success ? true : undefined;
                  }}
                />
              </div>
            )}
            <p className="drawer-footnote"><span className="local-lock" /> {t("editor.morePartsOffline")}</p>
            </div>
          </section>
        </div>
      )}

      {confirmNew && (
        <div className="modal-scrim">
          <section className="confirm-card app-dialog-surface rise-in" role="dialog" aria-modal="true" aria-labelledby="new-project-title" data-testid="dialog-new-project">
            <div className="confirm-icon"><CONTROL_SYMBOLS.newProject size={21} /></div>
            <h2 id="new-project-title">{t("editor.chooseNew")}</h2>
            <p>{t("editor.keepEditing")}</p>
            {editor.newProjectError && <p role="alert" data-testid="status-new-project-error">{editor.newProjectError}</p>}
            <div className="confirm-actions">
              <button type="button" className="cancel-button" onClick={() => setConfirmNew(false)} data-testid="button-cancel-new">{t("editor.cancelNew")}</button>
              <button type="button" className="confirm-button" onClick={() => void startProject()} data-testid="button-confirm-new">
                {editor.newProjectError ? t("project.retryNew") : t("editor.confirmNew")}
              </button>
            </div>
            <DialogCloseButton className="confirm-dialog-close" onClick={() => setConfirmNew(false)} label={t("editor.closeNew")} data-testid="button-close-new" />
          </section>
        </div>
      )}
      {formatsOpen && <FormatDialog document={editor.document} viewExporterRef={viewExporterRef}
        initialMode={formatsMode} initialFile={externalImportFile ?? menuImportFile} autoImportInitialFile={!!externalImportFile}
        onUnlockPremium={() => {
          setPremiumReturnToExport(true); setPremiumPreviewMode(false); setFormatsOpen(false); setPremiumOpen(true);
        }}
        onClose={() => {
          setFormatsOpen(false);
          setExternalImportFile(null);
          setMenuImportFile(null);
          importPickerActiveRef.current = false;
          importPickerRestorePendingRef.current = false;
          importPickerRestoreGenerationRef.current++;
          setCanvasSuspendedForImport(false);
        }} onImport={editor.importProject} />}
      {(gestureHelpOpen || welcomeOpen && !editor.hasSavedProjectsAtStartup && editor.brickCount === 0) && <GestureHelpDialog
        onClose={() => setGestureHelpOpen(false)}
        welcome={welcomeOpen}
        onStartTour={startTour}
        onDismissWelcome={dismissWelcome}
        canResumeTour={pausedTourStep !== null}
      />}
      {tourStep !== null && !instructionsOpen && !partsOpen && !colorsOpen &&
        <GettingStartedTour step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />}
      {instructionsOpen && <Suspense fallback={<div role="status" className="canvas-loading">{t("editor.instructionsLoading")}</div>}>
        <InstructionsPanel key={editor.document.id} document={editor.document} darkMode={theme === 'dark'} onChange={editor.setInstructionPlan}
          tourNode={tourStep !== null
            ? <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />
            : undefined}
          tourHighlight={tourStep === 8 ? "autoGenerate" : tourStep === 9 ? "pdfExport" : undefined}
          onTourAutoGenerateComplete={() => { if (tourStep === 8) advanceTour(); }}
          onTourPdfExport={() => { if (tourStep === 9) skipTour(); }}
          onClose={() => {
            setInstructionsOpen(false);
            if (tourStep === 8 || tourStep === 9) {
              setTourStep(7);
              persistTour(7);
            }
          }}
          onExportPDF={async (plan, onProgress, signal, highlight, fadePreviousParts, omitBranding, restart, onResumeCacheWriteFailure) => {
            const { exportInstructionPdfFile } = await import('@/platform/instruction-pdf-export');
            instructionExportRef.current = null;
            await exportInstructionPdfFile({ document: editor.document, plan, onProgress, signal, highlight, fadePreviousParts, locale, omitBranding, restart,
              onResumeCacheWriteFailure, onPrepared: file => { instructionExportRef.current = file; } });
          }}
          onExportStudioPDF={async (plan, onProgress, signal, highlight, fadePreviousParts, omitBranding, restart, onResumeCacheWriteFailure) => {
            const { exportInstructionPdfFile } = await import('@/platform/instruction-pdf-export');
            instructionExportRef.current = null;
            await exportInstructionPdfFile({ document: editor.document, plan, onProgress, signal, highlight, fadePreviousParts, locale, studio: true, omitBranding, restart,
              onResumeCacheWriteFailure, onPrepared: file => { instructionExportRef.current = file; } });
          }}
          onRetryExport={async () => {
            const prepared = instructionExportRef.current;
            if (!prepared) return false;
            await sharePreparedExport(prepared);
            return true;
          }} />
      </Suspense>}
      {storageOpen && <StorageManager currentProjectId={editor.document.id} onClose={() => setStorageOpen(false)} onProjectsChanged={editor.refreshProjects} />}
      {privacyOpen && <PrivacyDialog onClose={() => setPrivacyOpen(false)} onOpenPremium={() => {
        setPremiumPreviewMode(false);
        setPremiumOpen(true);
      }} />}
      {flexAccess && <FlexControls
        open={flexOpen}
        darkMode={theme === 'dark'}
        onClose={() => setFlexOpen(false)}
        selectedFlexId={selectedFlexInstance?.id ?? null}
        selectedFlex={selectedFlexSpec}
        selectedAnchorIndex={selectedFlexAnchorIndex}
        onSelectAnchor={setSelectedFlexAnchorIndex}
        onCreateFlex={async profile => {
          setFlexOpen(false);
          const id = await editor.addFlexPart(profile);
          if (id) setSelectedFlexAnchorIndex(1);
        }}
        onUpdateFlex={editor.updateFlex}
        onBeginEdit={editor.beginFlexEdit}
        onEndEdit={editor.endFlexEdit}
      />}
      {premiumOpen && <PremiumDialog onClose={() => {
        setPremiumOpen(false);
        setPremiumPreviewMode(false);
        if (premiumReturnToSubmodels) {
          setPremiumReturnToSubmodels(false);
          if (submodelAccess && submodelsAvailable) setSubmodelsOpen(true);
        }
        if (premiumReturnToFlex) {
          setPremiumReturnToFlex(false);
          if (flexAccess) setFlexOpen(true);
        }
        if (premiumReturnToJoints) {
          setPremiumReturnToJoints(false);
          if (jointAccess && editor.selectedId) setJointOpen(true);
        }
        if (premiumReturnToExport) {
          setPremiumReturnToExport(false); setFormatsMode('export'); setFormatsOpen(true);
        }
      }} previewMode={premiumPreviewMode} />}
      {selectionContextMenu && <SelectionContextMenu
        point={selectionContextMenu} count={selectionContextMenu.ids.length}
        onClose={() => setSelectionContextMenu(null)}
        onDuplicate={duplicateLongPressedSelection} />}
      {!formatsOpen && (
        <ImportPartNotification key={editor.document.id} model={editor.imported} floating />
      )}
    </main>
  );
}

export default App;
