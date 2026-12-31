import { errorText } from "@/i18n/error-text";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAndroidBackLayer } from "@/platform/android-back";
import { Capacitor } from "@capacitor/core";
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CircleHelp, EyeDashed, FileDown, ListOrdered, LoaderCircle, Pencil, Plus, ScanSquare, Trash2, X } from "lucide-react";
import { DialogCloseButton } from "@/components/ui/dialog";
import { BRICK_DEFINITIONS, type BuilderDocument } from "@/features/editor/model";
import BuilderCanvas from "@/features/engine/BuilderCanvas";
import { AppLogo } from "@/features/engine/control-symbols";
import InstructionsHelpDialog from "./InstructionsHelpDialog";
import { effectiveInstructions, instructionView } from "./model";
import { applyInstructionJointPoses } from "./joint-poses";
import type { InstructionPlan, InstructionStep } from "./types";
import { summarizeLabels } from "./label-summary";
import {
  DEFAULT_INSTRUCTION_PHI,
  DEFAULT_INSTRUCTION_THETA,
  instructionRotationFromCameraPose,
} from "../engine/instruction-camera";
import { instructionHighlightIds } from "./callouts";
import { hasStudioPdfLayout } from "./studio-pdf";
import { attachInsertionWarnings, type AutoInstructionProgress } from "./auto-generate";
import { generateSteps as generateInstructionSteps } from "./step-generation";
import "./instructions.css";
import { withStepGeneration, yieldInstructionExecution } from "../../platform/pdf-background";
import { useI18n } from "@/i18n/I18nProvider";
import { openBatteryOptimizationSettings } from "@/platform/pdf-background";
import { usePremium } from "../premium/usePremium";
import { hasPdfResumeCache, supportsPdfResume } from "@/platform/pdf-resume-cache";
import { useStepSwipe } from "./use-step-swipe";
import { matchesPartSearchText } from "@/features/parts/search-normalize";

interface ExportOptions { highlight: boolean; fadePreviousParts: boolean; showBranding: boolean }
const exportOptionsKey = (projectId: string) => `brickbuilder:instruction-options:${projectId}`;

function readExportOptions(projectId: string): ExportOptions {
  let stored: Partial<ExportOptions> | null = null;
  try { stored = JSON.parse(localStorage.getItem(exportOptionsKey(projectId)) ?? "null"); }
  catch { /* Unavailable or damaged storage falls back to the defaults. */ }
  return {
    highlight: stored?.highlight === true,
    fadePreviousParts: stored?.fadePreviousParts === true,
    showBranding: stored?.showBranding !== false,
  };
}

interface Props {
  document: BuilderDocument;
  darkMode?: boolean;
  onChange: (plan: InstructionPlan) => void;
  onClose: () => void;
  onExportPDF: (plan: InstructionPlan, onProgress: (done: number, total: number) => void, signal: AbortSignal, highlight: boolean, fadePreviousParts: boolean, omitBranding?: boolean, restart?: boolean, onResumeCacheWriteFailure?: () => void) => Promise<void>;
  onExportStudioPDF?: (plan: InstructionPlan, onProgress: (done: number, total: number) => void, signal: AbortSignal, highlight: boolean, fadePreviousParts: boolean, omitBranding?: boolean, restart?: boolean, onResumeCacheWriteFailure?: () => void) => Promise<void>;
  onRetryExport?: () => Promise<boolean>;
  tourHighlight?: "autoGenerate" | "pdfExport";
  onTourAutoGenerateComplete?: () => void;
  onTourPdfExport?: () => void;
  tourNode?: ReactNode;
}

interface PartInfo { id: string; label: string; color: string; searchText?: string }

const PAGE = 60;
const noop = () => undefined;
/** The tools can be a few lines high; a question must not open out of sight. */
const scrollToQuestion = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: "nearest" });
const EMPTY_SELECTION = new Set<string>();

export default function InstructionsPanel({
  document, darkMode = false, onChange, onClose, onExportPDF, onExportStudioPDF, onRetryExport,
  tourHighlight, onTourAutoGenerateComplete, onTourPdfExport, tourNode,
}: Props) {
  const { t, locale } = useI18n();
  const premium = usePremium();
  const canCustomizeBranding = import.meta.env.VITE_NATIVE_ANDROID !== "true" || premium.active;
  // Highlight and fade change the rendered pixels. They must survive a restart,
  // otherwise the saved PDF render progress no longer matches and is discarded.
  const [exportOptions, setExportOptions] = useState(() => readExportOptions(document.id));
  const { highlight, fadePreviousParts, showBranding } = exportOptions;
  const toggleExportOption = (name: keyof ExportOptions) => {
    const next = { ...exportOptions, [name]: !exportOptions[name] };
    setExportOptions(next);
    try { localStorage.setItem(exportOptionsKey(document.id), JSON.stringify(next)); }
    catch { /* The switches still work for this session. */ }
  };
  const [showHelp, setShowHelp] = useState(false);
  // Upright screens show either a large model or the tools below it.
  const [editing, setEditing] = useState(() => effectiveInstructions(document).steps.length <= 1);
  // The tour asks for a button among the tools. They stay open when it is paused.
  useEffect(() => { if (tourHighlight === "autoGenerate") setEditing(true); }, [tourHighlight]);
  const plan = useMemo(() => {
    const source = effectiveInstructions(document);
    return {
      ...source,
      steps: source.steps.map((step, index) => {
        const number = index + 1;
        const defaultTitle = step.title === "" ||
          step.title === `Schritt ${number}` || step.title === `Step ${number}`;
        return defaultTitle ? { ...step, title: t("instruction.stepNumber", { number }) } : step;
      }),
    };
  }, [document, t]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const currentDocumentIdRef = useRef(document.id);
  currentDocumentIdRef.current = document.id;
  const [index, setIndex] = useState(0);
  const current = Math.min(index, plan.steps.length - 1);
  const step = plan.steps[current];
  const focusIds = useMemo(
    () => (highlight || fadePreviousParts) && current > 0 ? instructionHighlightIds(document, step) : undefined,
    [highlight, fadePreviousParts, current, document, step],
  );
  const [scope, setScope] = useState<"step" | "all">("step");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [selection, setSelection] = useState(() => ({ documentId: document.id, ids: new Set<string>() }));
  const selected = selection.documentId === document.id ? selection.ids : EMPTY_SELECTION;
  useEffect(() => {
    setIndex(0);
    setScope("step");
    setQuery("");
    setLimit(PAGE);
    setSelection({ documentId: document.id, ids: new Set() });
  }, [document.id]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
  const [successToast, setSuccessToast] = useState<"export" | "autoGenerate" | null>(null);
  const [autoProgress, setAutoProgress] = useState<AutoInstructionProgress | null>(null);
  const autoProgressMessage = autoProgress?.phase === "analysis"
    ? "instruction.autoGeneratingAnalysis"
    : autoProgress?.phase === "connections"
      ? "instruction.autoGeneratingConnections"
      : autoProgress?.phase === "access" ? "instruction.autoGeneratingAccess" : "instruction.autoGeneratingSteps";
  const [showAutoConfirm, setShowAutoConfirm] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [resumeWarning, setResumeWarning] = useState<string | null>(null);
  const [retryStudioExport, setRetryStudioExport] = useState(false);
  const [retryingShare, setRetryingShare] = useState(false);
  const [resumeStatus, setResumeStatus] = useState<{ id: string; available: boolean; unreadable?: boolean } | null>(null);
  const resumeCache = resumeStatus?.id === document.id && resumeStatus.available;
  const [restartExport, setRestartExport] = useState(false);
  const successToastTimer = useRef<number | null>(null);
  useEffect(() => { setRestartExport(false); }, [document.id]);
  useEffect(() => {
    let disposed = false;
    setResumeStatus(null);
    if (supportsPdfResume()) {
      void hasPdfResumeCache(document.id).then(value => {
        if (!disposed) setResumeStatus({ id: document.id, available: value });
      }).catch(() => {
        if (!disposed) setResumeStatus({ id: document.id, available: false, unreadable: true });
      });
    }
    return () => { disposed = true; };
  }, [document.id]);
  const abortRef = useRef<AbortController | null>(null);
  const autoAbortRef = useRef<{ controller: AbortController; documentId: string } | null>(null);
  useAndroidBackLayer(true, () => {
    if (showHelp) setShowHelp(false);
    else if (confirmDelete) setConfirmDelete(false);
    else if (confirmDeleteAll) setConfirmDeleteAll(false);
    else if (showAutoConfirm) setShowAutoConfirm(false);
    else if (exporting) abortRef.current?.abort();
    else if (autoProgress) autoAbortRef.current?.controller.abort();
    else onClose();
  }, 20);
  useEffect(() => () => {
    abortRef.current?.abort();
    autoAbortRef.current?.controller.abort();
    if (successToastTimer.current !== null) window.clearTimeout(successToastTimer.current);
  }, []);
  useEffect(() => {
    const generation = autoAbortRef.current;
    if (generation && generation.documentId !== document.id) {
      generation.controller.abort();
      setAutoProgress(null);
    }
  }, [document.id]);

  // Lookup tables are built once per document, not per render of each row.
  const parts = useMemo(() => {
    const map = new Map<string, PartInfo>();
    for (const b of document.bricks) {
      const builtin = b.type === "brick-2x4" ? "brick.classic" : b.type === "brick-2x2" ? "brick.square" : b.type === "brick-1x2" ? "brick.narrow" : undefined;
      map.set(b.id, { id: b.id, label: builtin ? t(builtin) : BRICK_DEFINITIONS[b.type]?.label ?? b.type, color: b.color });
    }
    for (const p of document.imported?.instances ?? []) {
      const confirmedBrickLinkNames = p.part.mapping?.status === "confirmed"
        ? p.part.mapping.candidates.map(candidate => candidate.name).join(" ")
        : "";
      map.set(p.id, {
        id: p.id, label: p.part.name ?? p.reference, color: p.color?.hex ?? "#c8c3b4",
        searchText: `${p.part.ldrawId} ${p.part.brickLinkId ?? ""} ${p.reference} ${confirmedBrickLinkNames}`,
      });
    }
    return map;
  }, [document, t]);
  const stepOf = useMemo(() => {
    const map = new Map<string, number>();
    plan.steps.forEach((s, i) => s.partIds.forEach(id => map.set(id, i)));
    return map;
  }, [plan]);
  const view = useMemo(() => {
    const visible = instructionView(document, plan, current);
    if (!selected.size) return visible;
    const posed = applyInstructionJointPoses(document, plan.steps[current]?.jointPoses);
    const visibleBrickIds = new Set(visible.bricks.map(part => part.id));
    const bricks = [
      ...visible.bricks,
      ...posed.bricks.filter(part => selected.has(part.id) && !visibleBrickIds.has(part.id)),
    ];
    let imported = visible.imported;
    if (visible.imported && posed.imported) {
      const visibleImportedIds = new Set(visible.imported.instances.map(part => part.id));
      const extraInstances = posed.imported.instances.filter(part =>
        selected.has(part.id) && !visibleImportedIds.has(part.id));
      if (extraInstances.length) {
        imported = { ...visible.imported, instances: [...visible.imported.instances, ...extraInstances] };
      }
    }
    return { ...visible, bricks, imported };
  }, [document, plan, current, selected]);
  const hasStudioSteps = useMemo(
    () => hasStudioPdfLayout(document, plan),
    [document.imported?.format, plan.studioLayout, plan.steps],
  );
  const studioPdfAvailable = useMemo(
    () => Boolean(onExportStudioPDF && hasStudioSteps),
    [hasStudioSteps, onExportStudioPDF],
  );

  const listed = useMemo(() => {
    const source = scope === "step" ? step.partIds : [...parts.keys()];
    return query.trim()
      ? source.filter(id => {
        const part = parts.get(id);
        return matchesPartSearchText(query, `${part?.label ?? ""} ${id} ${part?.searchText ?? ""}`);
      })
      : source;
  }, [scope, step, parts, query]);

  const commit = (steps: InstructionStep[]) => onChange({ ...plan, edited: true, steps });
  const patchStep = (patch: Partial<InstructionStep>) => commit(plan.steps.map((s, i) => (i === current ? { ...s, ...patch } : s)));
  const clearSuccessToast = () => {
    if (successToastTimer.current !== null) window.clearTimeout(successToastTimer.current);
    successToastTimer.current = null;
    setSuccessToast(null);
  };
  const showSuccessToast = (kind: "export" | "autoGenerate") => {
    if (successToastTimer.current !== null) window.clearTimeout(successToastTimer.current);
    setSuccessToast(kind);
    successToastTimer.current = window.setTimeout(() => {
      successToastTimer.current = null;
      setSuccessToast(null);
    }, 4000);
  };
  const showExportSuccess = () => showSuccessToast("export");

  const go = (i: number) => {
    setIndex(Math.max(0, Math.min(plan.steps.length - 1, i)));
    setConfirmDelete(false);
    setLimit(PAGE);
  };

  const swipe = useStepSwipe(direction => go(current + direction));

  const addStep = () => {
    const steps = [...plan.steps];
    steps.splice(current + 1, 0, { id: crypto.randomUUID(), title: t("instruction.stepNumber", { number: current + 2 }), notes: "", partIds: [] });
    commit(steps);
    setIndex(current + 1);
    setConfirmDelete(false);
    setLimit(PAGE);
  };
  const deleteStep = () => {
    if (plan.steps.length < 2) return;
    const target = current > 0 ? current - 1 : 1;
    const steps = plan.steps.map((s, i) => (i === target ? { ...s, partIds: target < current ? [...s.partIds, ...step.partIds] : [...step.partIds, ...s.partIds] } : s));
    steps.splice(current, 1);
    commit(steps); setConfirmDelete(false); setIndex(Math.max(0, current - 1));
  };
  const deleteAllSteps = () => {
    const layoutWarning = t("instruction.deleteAllStepsLayoutRemoved");
    onChange({
      ...plan,
      source: "manual",
      edited: true,
      steps: [{
        id: crypto.randomUUID(),
        title: t("instruction.stepNumber", { number: 1 }),
        notes: "",
        partIds: [],
      }],
      warnings: plan.studioLayout && !plan.warnings.includes(layoutWarning)
        ? [...plan.warnings, layoutWarning].slice(-100)
        : plan.warnings,
      studioLayout: undefined,
    });
    setIndex(0);
    setSelection({ documentId: document.id, ids: new Set() });
    setScope("all");
    setLimit(PAGE);
    setConfirmDelete(false);
    setConfirmDeleteAll(false);
    setShowAutoConfirm(false);
  };
  const moveStep = (dir: -1 | 1) => {
    const to = current + dir;
    if (to < 0 || to >= plan.steps.length) return;
    const steps = [...plan.steps];
    [steps[current], steps[to]] = [steps[to], steps[current]];
    commit(steps); setIndex(to);
  };
  const assign = (ids: string[], target: number) => {
    const moving = new Set(ids);
    commit(plan.steps.map((s, i) => {
      const kept = s.partIds.filter(id => !moving.has(id));
      return i === target ? { ...s, partIds: [...kept, ...ids] } : { ...s, partIds: kept };
    }));
    setSelection({ documentId: document.id, ids: new Set() });
  };
  const generateSteps = async () => {
    setShowAutoConfirm(false);
    setAutoError(null);
    clearSuccessToast();
    const controller = new AbortController();
    const generation = { controller, documentId: document.id };
    autoAbortRef.current = generation;
    const isCurrentGeneration = () =>
      currentDocumentIdRef.current === generation.documentId && autoAbortRef.current === generation;
    setAutoProgress({ phase: "analysis", completed: 0, total: parts.size });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!isCurrentGeneration()) return;
      let lastPaint = -Infinity;
      let phase: AutoInstructionProgress["phase"] | undefined;
      const result = await withStepGeneration(locale, controller.signal, (signal, notify) =>
        generateInstructionSteps(document, signal, progress => {
          if (!isCurrentGeneration()) return;
          const now = performance.now();
          if (phase === progress.phase && now - lastPaint < 80 && progress.completed < progress.total) return;
          phase = progress.phase;
          lastPaint = now;
          setAutoProgress(progress);
          const key = phase === "analysis" ? "instruction.autoGeneratingAnalysis" :
            phase === "connections" ? "instruction.autoGeneratingConnections" :
            phase === "access" ? "instruction.autoGeneratingAccess" : "instruction.autoGeneratingSteps";
          notify(progress.completed, progress.total, t(key, { done: progress.completed, total: progress.total }));
        }, yieldInstructionExecution));
      controller.signal.throwIfAborted();
      if (!isCurrentGeneration()) return;
      const labelsFor = (ids: string[]) => ids.map(id => parts.get(id)?.label ?? id).join("; ");
      const listFor = (ids: string[]) => summarizeLabels(
        ids.map(id => parts.get(id)?.label ?? id), count => t("instruction.autoMoreParts", { count }));
      const warnings = [
        t("instruction.autoSequenceHeuristic"),
        ...(result.constrainedSteps?.length ? [t("instruction.autoConstrainedSteps", {
          steps: result.constrainedSteps.slice(0, 100).join(", ") + (result.constrainedSteps.length > 100 ? " …" : ""),
        })] : []),
        ...(result.unconnectedPartIds.length && parts.size > 1
          ? [t("instruction.autoUnconnected", {
            count: result.unconnectedPartIds.length,
            parts: listFor(result.unconnectedPartIds),
          })] : []),
        ...(result.missingGeometryPartIds.length
          ? [t("instruction.autoMissingGeometry", {
            count: result.missingGeometryPartIds.length,
            parts: listFor(result.missingGeometryPartIds),
          })] : []),
        ...(result.fallbackPartIds.length
          ? [t("instruction.autoFallback", { count: result.fallbackPartIds.length })] : []),
        ...(plan.studioLayout
          ? [t("instruction.autoStudioLayoutReplaced")] : []),
      ];
      // Tell the reader about everything that is not simply "add these parts".
      const noteFor = (generated: InstructionStep, index: number) => {
        const kind = result.stepKinds?.[index];
        return [
          ...(generated.assemblyPartIds ? [t("instruction.autoNotePreassembly")] : []),
          ...(kind === "thread" ? [t("instruction.autoNoteThread", { part: labelsFor(generated.partIds.slice(-1)) })] : []),
          ...(kind === "join" ? [t("instruction.autoNoteJoin")] : []),
          ...(kind === "mount" ? [t("instruction.autoNoteMount")] : []),
        ].join(" ").slice(0, 2000);
      };
      onChange({
        ...plan,
        source: "manual",
        edited: true,
        steps: attachInsertionWarnings(result.steps, result.insertionWarningPartIds ?? []).map((generated, index) => ({
          ...generated,
          title: t("instruction.stepNumber", { number: index + 1 }),
          notes: noteFor(generated, index),
        })),
        warnings,
        studioLayout: undefined,
      });
      setIndex(0);
      setSelection({ documentId: document.id, ids: new Set() });
      setScope("step");
      setLimit(PAGE);
      setEditing(false);
      onTourAutoGenerateComplete?.();
      showSuccessToast("autoGenerate");
    } catch (error) {
      if (isCurrentGeneration() && !controller.signal.aborted) {
        setAutoError(errorText(error, locale, t("instruction.autoGenerateFailed")));
      }
    } finally {
      if (autoAbortRef.current === generation) {
        autoAbortRef.current = null;
        setAutoProgress(null);
      }
    }
  };
  const toggle = (id: string) => setSelection(prev => {
    const n = new Set(prev.documentId === document.id ? prev.ids : []);
    if (n.has(id)) n.delete(id); else n.add(id);
    return { documentId: document.id, ids: n };
  });

  const rotation = useMemo(() => instructionRotationFromCameraPose(
    step.camera?.theta ?? DEFAULT_INSTRUCTION_THETA,
    step.camera?.phi ?? DEFAULT_INSTRUCTION_PHI,
    step.studioViewRotation ?? step.rotation,
  ), [step.camera?.theta, step.camera?.phi, step.rotation, step.studioViewRotation]);
  const resetRotation = () => {
    patchStep({
      rotation: undefined,
      studioViewRotation: undefined,
      camera: step.camera ? { ...step.camera, theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI } : undefined,
    });
  };
  const exportPdf = async (studioLayout = false) => {
    setRetryStudioExport(studioLayout);
    const exportPlan = planRef.current;

    const controller = new AbortController();
    abortRef.current = controller;
    setExportError(null);
    clearSuccessToast();
    setResumeWarning(null);
    setExporting({ done: 0, total: exportPlan.steps.length });
    try {
      // Release the interactive preview before allocating the PDF renderer.
      await new Promise(resolve => setTimeout(resolve, 0));
      controller.signal.throwIfAborted();
      const exportHandler = studioLayout ? onExportStudioPDF : onExportPDF;
      if (!exportHandler) throw new Error(t("instruction.studioPdfUnavailable"));
      await exportHandler(exportPlan, (done, total) => setExporting({ done, total }), controller.signal,
        highlight, fadePreviousParts, !showBranding && canCustomizeBranding, resumeCache && restartExport,
        () => setResumeWarning(t("instruction.resume.writeFailed")));
      showExportSuccess();
    } catch (error) {
      if (!controller.signal.aborted) setExportError(errorText(error, locale, t("format.exportError")));
    } finally {
      abortRef.current = null;
      setExporting(null);
      setRestartExport(false);
    }
  };
  const retryShare = async () => {
    if (!onRetryExport || exporting || retryingShare) return;
    setExportError(null);
    clearSuccessToast();
    setRetryingShare(true);
    try {
      const sharedExistingFile = await onRetryExport();
      if (!sharedExistingFile) {
        setRetryingShare(false);
        await exportPdf(retryStudioExport);
      } else showExportSuccess();
    } catch (error) {
      setExportError(errorText(error, locale, t("format.exportError")));
    } finally {
      setRetryingShare(false);
    }
  };

  const total = parts.size;
  return (
    <div className="ins-shell" role="dialog" aria-modal="true" aria-label={t("instruction.dialog")} data-testid="panel-instructions">
      <header className={`ins-head${studioPdfAvailable ? " has-studio-pdf" : ""}`} data-testid="header-instructions">
        <div className="ins-head-title">
          <small>{t("instruction.title")}</small>
          <strong data-testid="text-instructions-summary">{t("instruction.summary", {
            steps: plan.steps.length,
            stepUnit: t(plan.steps.length === 1 ? "instruction.stepUnit" : "instruction.stepsUnit"),
            parts: total,
            partUnit: t(total === 1 ? "instruction.partUnit" : "instruction.partsUnit"),
          })}</strong>
        </div>
        <div className="ins-head-controls">
          <div className="ins-head-actions">
            <div className="ins-head-pdf-actions">
              <button className="ins-primary" onClick={() => {
                if (tourHighlight === "pdfExport") onTourPdfExport?.();
                void exportPdf();
              }} disabled={!!exporting || total === 0}
                aria-label={t("instruction.exportPdf")} data-testid="button-instructions-export-pdf"
                data-tour-target={tourHighlight === "pdfExport" ? "true" : undefined}>
                <FileDown size={16} /> PDF
              </button>
              {studioPdfAvailable && (
                <button className="ins-primary ins-studio-pdf" onClick={() => void exportPdf(true)} disabled={!!exporting || total === 0}
                  aria-label={t("instruction.exportStudioPdf")} data-testid="button-instructions-export-studio-pdf">
                  <FileDown size={16} /> {t("instruction.studioPdfShort")}
                </button>
              )}
            </div>
            <div className="ins-head-right-actions">
              <button className="ins-icon" onClick={() => setShowHelp(value => !value)}
                aria-label={t("instruction.help")} aria-haspopup="dialog" aria-expanded={showHelp} aria-controls="instructions-help"
                data-testid="button-instructions-help"><CircleHelp size={18} /></button>
              <DialogCloseButton onClick={onClose} label={t("instruction.close")} data-testid="button-instructions-close" />
            </div>
          </div>
          {resumeCache && (
            <div className="ins-resume-cache" data-testid="instructions-resume-cache">
              <p role="status">{t("instruction.resume.available")}</p>
              <label>
                <input type="checkbox" checked={restartExport} onChange={event => setRestartExport(event.target.checked)}
                  disabled={!!exporting || retryingShare} data-testid="checkbox-instructions-restart-export" />
                {t("instruction.resume.restart")}
              </label>
            </div>
          )}
          {resumeStatus?.id === document.id && resumeStatus.unreadable && (
            <div className="ins-resume-cache" role="status" data-testid="status-instructions-resume-unavailable">
              {t(exporting ? "instruction.resume.unreadableExport" : "instruction.resume.unavailable")}
            </div>
          )}
        </div>
      </header>
      {tourNode && <div className="ins-tour-slot" data-testid="instructions-tour-slot">{tourNode}</div>}
      {showHelp && <InstructionsHelpDialog onClose={() => setShowHelp(false)} />}

      {import.meta.env.VITE_NATIVE_ANDROID === "true" && !premium.active &&
        <p className="ins-hint ins-pdf-limit" data-testid="text-instructions-pdf-limit">{t("premium.pdfLimit")}</p>}

      {(exporting || retryingShare) && (
        <div className="ins-banner" role="status" data-testid="status-instructions-export">
          <LoaderCircle size={15} className="spin" />
          <span>{retryingShare ? t("instruction.retryingShare") : t("instruction.exporting", { done: exporting!.done, total: exporting!.total })}</span>
          {!retryingShare && <div className="ins-bar"><i style={{ transform: `scaleX(${exporting!.total ? exporting!.done / exporting!.total : 0})` }} /></div>}
          {!retryingShare && Capacitor.getPlatform() === "android" && (
            <button className="ins-ghost" onClick={() => void openBatteryOptimizationSettings()}
              data-testid="button-instructions-battery-settings">{t("instruction.background.batterySettings")}</button>
          )}
          {!retryingShare && <button className="ins-ghost" onClick={() => abortRef.current?.abort()} data-testid="button-instructions-export-cancel">{t("inventory.cancel")}</button>}
        </div>
      )}
      {resumeWarning && (
        <div className="ins-banner" role="status" data-testid="status-instructions-resume-warning">
          <span>{resumeWarning}</span>
          <button className="ins-ghost" onClick={() => setResumeWarning(null)} aria-label={t("common.close")}
            data-testid="button-instructions-resume-warning-dismiss"><X size={14} /></button>
        </div>
      )}
      {exportError && (
        <div className="ins-banner is-error" role="alert" data-testid="status-instructions-export-error">
          <span>{exportError}</span>
          <button className="ins-ghost" onClick={() => void (onRetryExport ? retryShare() : exportPdf(retryStudioExport))} disabled={!!exporting || retryingShare}
            data-testid="button-instructions-export-retry">{t("inventory.retry")}</button>
          <button className="ins-ghost" onClick={() => setExportError(null)} aria-label={t("common.close")} data-testid="button-instructions-export-dismiss"><X size={14} /></button>
        </div>
      )}
      {successToast && (
        <div className="ins-export-toast" role="status" aria-live="polite"
          data-testid={successToast === "export" ? "toast-instructions-export-success" : "toast-instructions-auto-generate-success"}>
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{t(successToast === "export" ? "instruction.exportSuccess" : "instruction.autoGenerateSuccess")}</span>
        </div>
      )}

      {!exporting && <div className={`ins-body${editing ? " is-editing" : ""}${tourNode ? " has-tour" : ""}`}>
        <section className="ins-preview" aria-label={`${t("format.preview")} ${t("instruction.stepNumber", { number: current + 1 })}`}>
          <div className="ins-model">
          {exporting ? (
            <div className="ins-empty" role="status">{t("instruction.previewPaused")}</div>
          ) : total === 0 ? (
            <div className="ins-empty" data-testid="text-instructions-empty">
              <strong>{t("instruction.emptyModel")}</strong>
              <span>{t("instruction.emptyHint")}</span>
            </div>
          ) : (
            <BuilderCanvas
              showConstructionControls={false}
              hideConnections
              viewPartSelectionEnabled={false}
              muteModelLoadSound
              suppressModelLoadAnimation
              darkMode={darkMode}
              viewRotation={step.studioViewRotation ?? step.rotation}
              viewStepId={step.id}
              viewCamera={step.camera}
              viewStudioCameraScale={step.camera ? undefined : step.studioCameraScale}
              viewStudioCameraTarget={step.camera ? undefined : step.studioCameraTarget}
              hideConstructionGround
              automaticStepIds={!step.camera && !step.rotation && !step.studioViewRotation &&
                (step.id.startsWith("auto-step-") || selected.size > 0)
                ? [...new Set([...step.partIds, ...(step.mountPartIds ?? []), ...selected])] : undefined}
              onViewCameraChange={(camera, rotation) => patchStep({
                camera,
                // Pan and zoom keep the step's rotation; only a new one replaces it.
                ...(rotation ? { rotation, studioViewRotation: undefined } : {}),
              })}
              instructionFocusIds={focusIds}
              instructionSelectionIds={selected}
              instructionHighlightEnabled={highlight}
              instructionFadePreviousParts={fadePreviousParts}
              projectId={`${document.id}-instructions`}
              bricks={view.bricks}
              imported={view.imported}
              selectedId={null}
              selectedType="brick-2x4"
              selectedColor="#d75b3f"
              toolMode="view"
              onPlace={noop}
              onSelect={noop}
              onMove={noop}
            />
          )}
          </div>
          <nav className="ins-stepper" aria-label={t("instruction.steps")} data-testid="navigation-instructions-steps" {...swipe}>
            {plan.steps.length > 10 && (
              <button className="ins-icon" onClick={() => go(0)} disabled={current === 0}
                aria-label={t("instruction.firstStep")} title={t("instruction.firstStep")}
                data-testid="button-instructions-first-step"><ChevronsLeft size={19} /></button>
            )}
            <button className="ins-icon ins-step-button" onClick={() => go(current - 1)} disabled={current === 0}
              aria-label={t("instruction.previous")} data-testid="button-instructions-prev"><ChevronLeft size={20} /></button>
            <label className="ins-jump">
              <span className="sr-only">{t("instruction.stepNumberField")}</span>
              <input type="number" inputMode="numeric" min={1} max={plan.steps.length} value={current + 1}
                onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= 1) go(n - 1); }}
                data-testid="input-instructions-step-number" />
              <span>/ {plan.steps.length}</span>
            </label>
            <button className="ins-icon ins-step-button" onClick={() => go(current + 1)} disabled={current === plan.steps.length - 1}
              aria-label={t("instruction.next")} data-testid="button-instructions-next"><ChevronRight size={20} /></button>
            {plan.steps.length > 10 && (
              <button className="ins-icon" onClick={() => go(plan.steps.length - 1)} disabled={current === plan.steps.length - 1}
                aria-label={t("instruction.lastStep")} title={t("instruction.lastStep")}
                data-testid="button-instructions-last-step"><ChevronsRight size={19} /></button>
            )}
          </nav>
        </section>

        <button type="button" className="ins-edit-toggle" aria-expanded={editing} aria-controls="instructions-tools"
          onClick={() => setEditing(!editing)} data-testid="button-instructions-edit"
          data-tour-target={tourHighlight === "autoGenerate" && !editing ? "true" : undefined}>
          <Pencil size={16} aria-hidden="true" /> {t("instruction.edit")} <ChevronDown size={16} aria-hidden="true" />
        </button>

        <section className="ins-side" id="instructions-tools">
          <div className="ins-card">
            <button className="ins-ghost ins-auto-generate" onClick={() => {
              setConfirmDeleteAll(false);
              if (plan.steps.length <= 1) void generateSteps();
              else setShowAutoConfirm(true);
            }} disabled={!total || !!exporting || !!autoProgress}
              data-testid="button-instructions-auto-generate"
              data-tour-target={tourHighlight === "autoGenerate" && !showAutoConfirm ? "true" : undefined}>
              <ListOrdered size={15} /> {t("instruction.autoGenerate")}
            </button>
            {showAutoConfirm && (
              <div ref={scrollToQuestion} className="ins-auto-confirm" role="alertdialog" aria-label={t("instruction.autoGenerate")} data-testid="dialog-instructions-auto-generate">
                <p>{t(hasStudioSteps ? "instruction.autoGenerateConfirmStudio" : "instruction.autoGenerateConfirm")}</p>
                <p>{t("instruction.autoGenerateReliability")}</p>
                <div>
                  <button className="ins-ghost" onClick={() => setShowAutoConfirm(false)} data-testid="button-instructions-auto-cancel">{t("inventory.cancel")}</button>
                  <button className="ins-primary" onClick={() => void generateSteps()} data-testid="button-instructions-auto-confirm"
                    data-tour-target={tourHighlight === "autoGenerate" ? "true" : undefined}>
                    {t("instruction.autoGenerateProceed")}
                  </button>
                </div>
              </div>
            )}
            {autoProgress && (
              <div className="ins-auto-progress" role="status" data-testid="status-instructions-auto-generate">
                <LoaderCircle size={15} className="spin" />
                <span>{t(autoProgressMessage, {
                  done: autoProgress.completed, total: autoProgress.total,
                })}</span>
                <button className="ins-ghost" onClick={() => autoAbortRef.current?.controller.abort()} data-testid="button-instructions-auto-stop">{t("inventory.cancel")}</button>
                <progress className="ins-auto-progress-bar" value={autoProgress.completed}
                  max={autoProgress.total || 1} aria-label={t(autoProgressMessage, {
                    done: autoProgress.completed, total: autoProgress.total,
                  })} />
                {autoProgress.path && autoProgress.path.total > 0 && (
                  <small>{t("instruction.autoGeneratingPath", {
                    done: autoProgress.path.completed, total: autoProgress.path.total,
                  })}</small>
                )}
              </div>
            )}
            {autoError && <p className="ins-note is-error" role="alert" data-testid="status-instructions-auto-error">{autoError}</p>}
            <div className="ins-actions">
              {(step.rotation || rotation.some(angle => Math.abs(angle) > 0.0001)) && (
                <button className="ins-ghost" onClick={resetRotation} data-testid="button-instructions-rotation-reset">{t("instruction.resetRotation")}</button>
              )}
              <button className="ins-ghost" onClick={addStep} data-testid="button-instructions-add-step"><Plus size={15} /> {t("instruction.addStep")}</button>
              <button className="ins-ghost" onClick={() => moveStep(-1)} disabled={current === 0} aria-label={t("instruction.moveEarlier")} data-testid="button-instructions-move-earlier"><ChevronLeft size={15} /> {t("instruction.moveEarlierShort")}</button>
              <button className="ins-ghost" onClick={() => moveStep(1)} disabled={current === plan.steps.length - 1} aria-label={t("instruction.moveLater")} data-testid="button-instructions-move-later">{t("instruction.moveLaterShort")} <ChevronRight size={15} /></button>
              {confirmDelete ? (
                <span className="ins-confirm">
                  <button className="ins-danger ins-delete-step-confirm" onClick={deleteStep} data-testid="button-instructions-delete-confirm">{t("instruction.delete")}</button>
                  <button className="ins-ghost" onClick={() => setConfirmDelete(false)} data-testid="button-instructions-delete-cancel">{t("instruction.no")}</button>
                </span>
              ) : (
                <button className="ins-ghost is-danger" onClick={() => setConfirmDelete(true)} disabled={plan.steps.length < 2}
                  aria-label={t("instruction.deleteStep")} data-testid="button-instructions-delete-step"><Trash2 size={15} /></button>
              )}
            </div>
            {confirmDelete && <p className="ins-hint">{t("instruction.deleteParts", { count: step.partIds.length, target: current > 0 ? t("instruction.stepNumber", { number: current }) : t("instruction.followingStep") })}</p>}
            <div className="ins-delete-all">
              <button className="ins-ghost is-danger" onClick={() => { setConfirmDelete(false); setShowAutoConfirm(false); setConfirmDeleteAll(true); }}
                disabled={!!exporting || !!autoProgress} aria-label={t("instruction.deleteAllSteps")} title={t("instruction.deleteAllSteps")}
                data-testid="button-instructions-delete-all"><Trash2 size={15} /> {t("instruction.deleteAllSteps")}</button>
            </div>
            {confirmDeleteAll && (
              <div ref={scrollToQuestion} className="ins-auto-confirm ins-delete-all-confirm" role="alertdialog" aria-label={t("instruction.deleteAllSteps")} data-testid="dialog-instructions-delete-all">
                <p>{t(plan.studioLayout ? "instruction.deleteAllStepsConfirmStudio" : "instruction.deleteAllStepsConfirm")}</p>
                <div>
                  <button className="ins-ghost" onClick={() => setConfirmDeleteAll(false)} data-testid="button-instructions-delete-all-cancel">{t("inventory.cancel")}</button>
                  <button className="ins-danger" onClick={deleteAllSteps} data-testid="button-instructions-delete-all-confirm">{t("instruction.deleteAllStepsProceed")}</button>
                </div>
              </div>
            )}
          </div>

          <div className="ins-card ins-options" role="group" aria-label={t("instruction.help.displayTitle")}>
            <button className="ins-ghost ins-highlight" role="switch" aria-checked={highlight}
              aria-label={t("instruction.highlight", { state: highlight ? t("instruction.on") : t("instruction.off") })}
              onClick={() => toggleExportOption("highlight")} data-testid="button-instructions-highlight">
              <ScanSquare size={18} aria-hidden="true" />
              <span>{t("instruction.highlightLabel")}</span>
              <i className="ins-switch-track" aria-hidden="true"><i /></i>
            </button>
            <button className="ins-ghost ins-highlight" role="switch" aria-checked={fadePreviousParts}
              aria-label={t("instruction.fadePrevious", { state: fadePreviousParts ? t("instruction.on") : t("instruction.off") })}
              onClick={() => toggleExportOption("fadePreviousParts")} data-testid="button-instructions-fade">
              <EyeDashed size={18} aria-hidden="true" />
              <span>{t("instruction.fadePreviousLabel")}</span>
              <i className="ins-switch-track" aria-hidden="true"><i /></i>
            </button>
            <button className="ins-ghost ins-highlight" role="switch" aria-checked={showBranding}
              disabled={!!exporting || !canCustomizeBranding} onClick={() => toggleExportOption("showBranding")}
              aria-label={t("instruction.footerBranding", { state: showBranding ? t("instruction.on") : t("instruction.off") })}
              title={t(canCustomizeBranding ? "instruction.footerBrandingLabel" : "instruction.footerBrandingPremium")}
              data-testid="button-instructions-footer-branding">
              <AppLogo size={15} />
              <span>{t("instruction.footerBrandingLabel")}</span>
              <i className="ins-switch-track" aria-hidden="true"><i /></i>
            </button>
          </div>

          <div className="ins-card ins-parts">
            <div className="ins-tabs" role="tablist">
              <button role="tab" aria-selected={scope === "step"} onClick={() => { setScope("step"); setLimit(PAGE); }} data-testid="tab-instructions-step-parts">{t("instruction.inThisStep", { count: step.partIds.length })}</button>
              <button role="tab" aria-selected={scope === "all"} onClick={() => { setScope("all"); setLimit(PAGE); }} data-testid="tab-instructions-all-parts">{t("instruction.allParts", { count: total })}</button>
            </div>
            <input className="ins-search" type="search" value={query} onChange={e => { setQuery(e.target.value); setLimit(PAGE); }} placeholder={t("instruction.searchPart")} aria-label={t("instruction.filterParts")} data-testid="input-instructions-part-search" />
            {selected.size > 0 && (
              <div className="ins-selbar" data-testid="status-instructions-selection">
                <span>{t("instruction.selected", { count: selected.size })}</span>
                <button className="ins-primary" onClick={() => assign([...selected], current)} data-testid="button-instructions-assign-selected">{t("instruction.assignTo", { number: current + 1 })}</button>
                <button className="ins-ghost" onClick={() => setSelection({ documentId: document.id, ids: new Set() })} data-testid="button-instructions-clear-selection">{t("instruction.clearSelection")}</button>
              </div>
            )}
            {listed.length === 0 ? (
              <p className="ins-hint" data-testid="text-instructions-no-parts">{query ? t("instruction.noResults") : scope === "step" ? t("instruction.emptyStep") : t("instruction.noPartsAvailable")}</p>
            ) : (
              <ul className="ins-list">
                {listed.slice(0, limit).map(id => {
                  const p = parts.get(id); const owner = stepOf.get(id) ?? 0;
                  return (
                    <li key={id} className={selected.has(id) ? "is-selected" : ""}>
                      <label>
                         <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)} aria-label={t("instruction.chooseName", { name: p?.label ?? id })} data-testid={`checkbox-instructions-part-${id}`} />
                        <i style={{ background: p?.color }} />
                         <span><b>{p?.label ?? id}</b><small>{t("instruction.ownedBy", { number: owner + 1 })}</small></span>
                      </label>
                      {owner !== current && (
                         <button className="ins-ghost" onClick={() => assign([id], current)} aria-label={t("instruction.movePartTo", { name: p?.label ?? id, number: current + 1 })} data-testid={`button-instructions-assign-${id}`}>{t("instruction.moveHere")}</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {listed.length > limit && (
              <button className="ins-ghost ins-more" onClick={() => setLimit(l => l + PAGE)} data-testid="button-instructions-more-parts">{t("instruction.showMore", { shown: Math.min(PAGE, listed.length - limit), total: listed.length - limit })}</button>
            )}
            {listed.length > 0 && (
              <button className="ins-ghost ins-more" onClick={() => setSelection({ documentId: document.id, ids: new Set(listed.slice(0, limit)) })} data-testid="button-instructions-select-visible">{t("instruction.selectVisible")}</button>
            )}
          </div>

          {plan.warnings.length > 0 && (
            <ul className="ins-note" data-testid="list-instructions-warnings">{plan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          )}
        </section>
      </div>}
    </div>
  );
}
