import type { BuilderDocument } from "../features/editor/model";
import type { InstructionPlan } from "../features/instructions/types";
import { translate, type Locale } from "../i18n/messages";
import { isGeneratedProjectName } from "../i18n/project-name";
import { prepareExportFile, sharePreparedExport, type PreparedExport } from "./export-file";
import { withPdfBackgroundExport } from "./pdf-background";
import type { ByteSource } from "../types/byte-source";
import { premiumActive } from "../features/premium/store";
import { FREE_ANDROID_PDF_PAGES } from "../features/instructions/pdf-page-budget";
import { clearPdfResumeCache, supportsPdfResume, withPdfResumeLease } from "./pdf-resume-cache";

interface InstructionPdfFileOptions {
  document: BuilderDocument; plan: InstructionPlan; locale: Locale; signal: AbortSignal;
  highlight: boolean; fadePreviousParts: boolean; studio?: boolean; omitBranding?: boolean;
  restart?: boolean;
  onProgress: (done: number, total: number) => void;
  onPrepared: (file: PreparedExport) => void;
}

export async function exportInstructionPdfFile(options: InstructionPdfFileOptions): Promise<void> {
  if (!supportsPdfResume()) return performExport(options);
  return withPdfResumeLease(options.document.id, token => performExport(options, token),
    translate(options.locale, "instruction.background.busy"));
}

async function performExport(options: InstructionPdfFileOptions, lease?: symbol): Promise<void> {
  const { document, plan, locale, signal, highlight, fadePreviousParts, onProgress, studio, onPrepared } = options;
  const premium = premiumActive();
  const omitBranding = Boolean(options.omitBranding &&
    (import.meta.env.VITE_NATIVE_ANDROID !== "true" || premium));
  const maxContentPages = import.meta.env.VITE_NATIVE_ANDROID === "true" && !premium
    ? FREE_ANDROID_PDF_PAGES : undefined;
  const resumable = supportsPdfResume();
  signal.throwIfAborted();
  if (resumable && options.restart) await clearPdfResumeCache(document.id);
  const prepared = await withPdfBackgroundExport(locale, signal, onProgress, async (jobSignal, progress) => {
    const resume = resumable ? await (async () => {
      try {
        return await (await import("./pdf-render-resume")).createPdfRenderResume(
          document, plan, { locale, highlight, fadePreviousParts, studio: !!studio, omitBranding, maxContentPages },
          jobSignal, !!studio,
        );
      } catch {
        jobSignal.throwIfAborted();
        // A failed cache read must not prevent a fresh, non-resumable PDF export.
        return undefined;
      }
    })() : undefined;
    const exportPdf = studio
      ? (await import("../features/instructions/studio-pdf")).exportStudioLayoutPdfChunks
      : (await import("../features/instructions/pdf")).exportInstructionPdfChunks;
    let bytes: ByteSource;
    try {
      const pdfOptions = {
        signal: jobSignal,
        onProgress: resume
          ? (done: number, total: number) => progress(Math.min(total, Math.max(done, resume.cache.completed)), total)
          : progress,
        ...(resume ? { onCheckpoint: resume.cache.checkpoint } : {}),
        highlight, fadePreviousParts, locale, omitBranding, maxContentPages,
      };
      if (resume) {
        bytes = studio
          ? await (await import("../features/instructions/studio-pdf")).exportStudioLayoutPdfChunks(
            document, plan, pdfOptions, resume.createRenderer, resume.studioPart)
          : await (await import("../features/instructions/pdf")).exportInstructionPdfChunks(
            document, plan, pdfOptions, resume.createRenderer, resume.normalPart);
      } else bytes = await exportPdf(document, plan, pdfOptions);
    }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "PDF_WEBGL_CONTEXT_LOST") {
        throw new Error(translate(locale, resume ? "instruction.resume.contextLost" : "instruction.background.contextLost"));
      }
      throw error;
    }
    jobSignal.throwIfAborted();
    const title = isGeneratedProjectName(document.name) ? translate(locale, "project.new") : document.name;
    const name = title.replace(/[^a-zA-Z0-9_-]/g, "_") || translate(locale, "project.new");
    const suffix = translate(locale, studio ? "instruction.pdf.studioFilename" : "instruction.pdf.filename");
    const file = await prepareExportFile(bytes, `${name}-${suffix}.pdf`, "application/pdf", jobSignal);
    let confirmedSaved = false;
    const result: PreparedExport = resume ? {
      share: () => withPdfResumeLease(document.id, async () => {
        if (!file.saveDocument) throw new Error(translate(locale, "instruction.resume.saveUnavailable"));
        if (!confirmedSaved) {
          let saved: boolean;
          try { saved = await file.saveDocument(); }
          catch (error) { throw new Error(translate(locale, "instruction.resume.saveFailed"), { cause: error }); }
          if (!saved) throw new Error(translate(locale, "instruction.resume.saveCancelled"));
          confirmedSaved = true;
        }
        try { await clearPdfResumeCache(document.id); }
        catch (error) { throw new Error(translate(locale, "instruction.resume.cleanupFailed"), { cause: error }); }
      }, translate(locale, "instruction.background.busy"), lease),
    } : file;
    onPrepared(result);
    return result;
  });
  signal.throwIfAborted();
  await sharePreparedExport(prepared);
}
