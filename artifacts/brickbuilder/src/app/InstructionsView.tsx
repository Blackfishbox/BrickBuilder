import { Suspense, lazy, useRef } from 'react';
import type { Editor } from './editor-types';
import type { GettingStartedTourState } from './use-getting-started-tour';
import type { ThemePreference } from './use-theme-preference';
import GettingStartedTour from '@/features/engine/GettingStartedTour';
import { useI18n } from '@/i18n/I18nProvider';
import { type PreparedExport, sharePreparedExport } from '@/platform/export-file';

const InstructionsPanel = lazy(() => import('@/features/instructions/InstructionsPanel'));

interface InstructionsViewProps {
  editor: Editor;
  appearance: ThemePreference;
  tour: GettingStartedTourState;
  onClose: () => void;
}

/** Instruction editor with PDF export, loaded on first use. */
export default function InstructionsView({ editor, appearance, tour, onClose }: InstructionsViewProps) {
  const { theme } = appearance;
  const { tourStep, setTourStep, persistTour, advanceTour, pauseTour, skipTour } = tour;
  const { locale, t } = useI18n();
  const instructionExportRef = useRef<PreparedExport | null>(null);
  return (
    <Suspense fallback={<div role="status" className="canvas-loading">{t("editor.instructionsLoading")}</div>}>
      <InstructionsPanel key={editor.document.id} document={editor.document} darkMode={theme === 'dark'} onChange={editor.setInstructionPlan}
        onUndo={editor.canUndoInstructions ? editor.undo : undefined} onRedo={editor.canRedoInstructions ? editor.redo : undefined}
        tourNode={tourStep !== null
          ? <GettingStartedTour placement="inline" step={tourStep} onPause={pauseTour} onSkip={skipTour} onFinish={skipTour} />
          : undefined}
        tourHighlight={tourStep === 8 ? "autoGenerate" : tourStep === 9 ? "pdfExport" : undefined}
        onTourAutoGenerateComplete={() => { if (tourStep === 8) advanceTour(); }}
        onTourPdfExport={() => { if (tourStep === 9) skipTour(); }}
        onClose={() => {
          onClose();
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
    </Suspense>
  );
}
