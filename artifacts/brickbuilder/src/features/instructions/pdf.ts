import { jsPDF } from "jspdf";
import { collectByteSource } from "../../types/byte-source";
import { instructionPdfChunks } from "./pdf-output";
import { yieldPdfExecution } from "../../platform/pdf-background";
import type { BuilderDocument } from "../editor/model";
import {
  effectiveInstructions, instructionPartIds, instructionPlanHasNativeStudioStructure, instructionVisiblePartIds,
} from "./model";
import type { InstructionPlan } from "./types";
import { renderInstructionImage, type InstructionImageRenderer } from "./render";
import { createExportInstructionRenderer } from "./export-renderer";
import { instructionColorLabel, instructionPartGroups, instructionStepNumber } from "./parts";
import { instructionPartImage } from "./part-images";
import { drawInstructionPartBox } from "./pdf-parts";
import { exportInstructionCalloutImage, instructionHighlightIds } from "./callouts";
import { translate, translatePlural, type Locale } from "../../i18n/messages";
import { appendAxleGuidePages, collectAxleGuides, type AxleGuideCollection } from "./axle-guides";
import { drawInstructionPdfFooter } from "./pdf-footer";
import { PdfPageBudget } from "./pdf-page-budget";
import { drawInstructionOverviewBackground, drawInstructionOverviewModel } from "./pdf-overview";
import { appendSavedCredits } from "./pdf-credits";

const A4_PAGE_WIDTH_MM = 210;
const A4_PAGE_HEIGHT_MM = 297;

export interface InstructionPdfOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Commit finished render work before proceeding to the next instruction page. */
  onCheckpoint?: (done: number, total: number) => Promise<void>;
  highlight?: boolean;
  fadePreviousParts?: boolean;
  locale?: Locale;
  omitBranding?: boolean;
  /** Full-export policy supplied by the platform, never used for previews. */
  maxContentPages?: number;
}

export function instructionParts(document: BuilderDocument, ids: string[]): string[] {
  return instructionPartGroups(document, ids).map(entry => `${entry.count} × ${entry.number} · ${instructionColorLabel(entry.colorName)}`);
}

export async function exportInstructionPDF(...args: Parameters<typeof exportInstructionPdfChunks>): Promise<Uint8Array> {
  return collectByteSource(await exportInstructionPdfChunks(...args));
}

export async function exportInstructionPdfChunks(
  document: BuilderDocument,
  input: InstructionPlan,
  options: InstructionPdfOptions = {},
  createRenderer: (document: BuilderDocument, signal?: AbortSignal) => Promise<InstructionImageRenderer> = createExportInstructionRenderer,
  renderPart = instructionPartImage,
  renderCallout?: typeof import("./callouts").instructionCalloutImage,
): Promise<AsyncIterable<Uint8Array>> {
  const plan = effectiveInstructions({ ...document, instructions: input });
  const nativeStructureMatches = instructionPlanHasNativeStudioStructure(document, plan);
  const locale = options.locale ?? "de";
  options.signal?.throwIfAborted();
  const budget = new PdfPageBudget(options.maxContentPages);
  const progressTotal = Math.min(plan.steps.length, budget.limit);
  options.onProgress?.(0, progressTotal);
  const renderer = await createRenderer(document, options.signal);
  const calloutImage = renderCallout ?? ((doc, callout, signal) => exportInstructionCalloutImage(doc, callout, renderer, signal));
  try {
    const pdf = new jsPDF({ unit: "mm", format: "a4", compress: true });
    pdf.setProperties({
      title: `${document.name} – ${translate(locale, "instruction.pdf.title")}`,
      creator: "BrickBuilder",
    });
    const visible = new Set<string>();
    const axleGuides: AxleGuideCollection = new Map();
    let completedSteps = 0;
    let instructionsComplete = false;
    await budget.render(async () => {
    for (const [index, step] of plan.steps.entries()) {
      options.signal?.throwIfAborted();
      if (index) { budget.beforeNextPage(pdf); pdf.addPage(); }
      // Parts of a finished subassembly were already listed when they were added.
      collectAxleGuides(axleGuides, document, instructionHighlightIds(document, { ...step, mountPartIds: undefined }),
        translate(locale, "instruction.pdf.axlePageStep", { page: pdf.getNumberOfPages(), step: index + 1 }));
      pdf.setFont("helvetica", "bold"); pdf.setFontSize(17);
      pdf.text(instructionStepNumber(index + 1), 16, 20);
      let imageY = 24;
      const groups = instructionPartGroups(document, step.partIds);
      const callouts = step.callouts ?? [];
      const firstPageParts = callouts.length ? 6 : 12;
      if (groups.length || callouts.length) {
        imageY += await drawInstructionPartBox(
          pdf, document, groups.slice(0, firstPageParts), imageY, options.signal, renderPart,
          callouts.slice(0, 3), calloutImage, locale,
        ) + 4;
      }
      step.partIds.forEach(id => visible.add(id));
      const highlightEnabled = options.highlight ?? false;
      const fadeEnabled = options.fadePreviousParts ?? false;
      const highlightIds = (highlightEnabled || fadeEnabled) && index > 0 ? instructionHighlightIds(document, step) : undefined;
      const renderVisible = instructionVisiblePartIds(document, plan, index, nativeStructureMatches);
      const image = await renderInstructionImage(renderer, renderVisible, step, highlightIds, undefined, [], undefined, {
        highlightNewParts: highlightEnabled, fadePreviousParts: fadeEnabled,
        useStudioPreviewCamera: true,
      });
      pdf.addImage(image, image.startsWith("data:image/png") ? "PNG" : "JPEG", 15, imageY, 180, 136.8, undefined, "FAST");
      let y = imageY + 145;
      const continuationPage = (section: string) => {
        budget.beforeNextPage(pdf);
        pdf.addPage();
        pdf.setFont("helvetica", "bold"); pdf.setFontSize(13);
        const continued = translate(locale, "instruction.pdf.continued");
        const heading = pdf.splitTextToSize(`${instructionStepNumber(index + 1)} ${section} (${continued})`, 178) as string[];
        pdf.text(heading, 16, 20);
        return 24 + (heading.length - 1) * 6;
      };
      const text = (value: string, bold = false) => {
        pdf.setFont("helvetica", bold ? "bold" : "normal"); pdf.setFontSize(10);
        const lines = pdf.splitTextToSize(value, 178) as string[];
        for (const line of lines) {
          if (y > 277) y = continuationPage(translate(locale, "instruction.pdf.notes"));
          pdf.text(line, 16, y); y += 5;
        }
      };
      const partCount = step.partIds.length;
      const newParts = partCount ? translatePlural(locale, "instruction.pdf.newParts", partCount) : "";
      const calloutSummary = callouts.length
        ? ` · ${translatePlural(locale, "instruction.pdf.assemblies", callouts.length)}`
        : "";
      const cumulative = translatePlural(locale, "instruction.pdf.cumulativeParts", visible.size);
      text(`${newParts}${calloutSummary}${newParts || calloutSummary ? " · " : ""}${cumulative}`, true);
      const insertionWarningPartIds = (step.insertionWarningPartIds ?? [])
        .filter(id => step.partIds.includes(id));
      if (insertionWarningPartIds.length) {
        const warnedParts = instructionPartGroups(document, insertionWarningPartIds)
          .map(part => part.count > 1 ? `${part.count} × ${part.number}` : part.number)
          .join(", ");
        y += 3;
        pdf.setTextColor(155, 45, 20);
        text(translate(locale, "instruction.pdf.insertionRouteWarning", { parts: warnedParts }));
        pdf.setTextColor(0);
      }
      if (step.notes) { y += 3; text(step.notes); }
      const missing = document.imported?.instances.filter(part => visible.has(part.id) && part.part.status !== "resolved") ?? [];
      if (missing.length) {
        y += 3;
        pdf.setTextColor(155, 45, 20);
        text(translate(locale, "instruction.pdf.missingGeometry", { count: missing.length }));
        pdf.setTextColor(0);
      }
      for (let offset = 3; offset < callouts.length; offset += 12) {
        const y = continuationPage(translate(locale, "instruction.pdf.subassemblies"));
        await drawInstructionPartBox(pdf, document, [], y, options.signal, renderPart,
          callouts.slice(offset, offset + 12), calloutImage, locale);
      }
      for (let offset = firstPageParts; offset < groups.length; offset += 36) {
        y = continuationPage(translate(locale, "instruction.pdf.parts"));
        y += await drawInstructionPartBox(pdf, document, groups.slice(offset, offset + 36), y, options.signal,
          renderPart, [], calloutImage, locale) + 4;
      }
      completedSteps = index + 1;
      await options.onCheckpoint?.(Math.min(completedSteps, progressTotal), progressTotal);
      options.onProgress?.(Math.min(completedSteps, progressTotal), progressTotal);
      // Give Android a chance to repaint progress and deliver cancellation.
      await yieldPdfExecution();
    }
    instructionsComplete = true;
    const totalPartIds = instructionPartIds(document);
    if (instructionsComplete && totalPartIds.length) {
      budget.beforeNextPage(pdf);
      pdf.addPage();
      drawInstructionOverviewBackground(pdf, A4_PAGE_WIDTH_MM, A4_PAGE_HEIGHT_MM);
      await drawInstructionOverviewModel(pdf, renderer, new Set(totalPartIds), [15, 15, 180, 260], options.signal);

      const groups = instructionPartGroups(document, totalPartIds);
      for (let offset = 0; offset < groups.length; offset += 36) {
        options.signal?.throwIfAborted();
        budget.beforeNextPage(pdf);
        pdf.addPage();
        await drawInstructionPartBox(pdf, document, groups.slice(offset, offset + 36), 24,
          options.signal, renderPart, [], calloutImage, locale, "instruction.pdf.totalParts");
        await yieldPdfExecution();
      }
    }
    await appendAxleGuidePages(pdf, document, axleGuides, locale, options.signal, () => budget.beforeNextPage(pdf));
    });
    appendSavedCredits(pdf, document.imported?.resources ?? {},
      document.imported?.legalDocuments ?? [], locale);
    pdf.setPage(pdf.getNumberOfPages());
    budget.appendNotice(pdf, locale, options.signal);
    const count = pdf.getNumberOfPages();
    for (let page = 1; page <= count; page++) {
      pdf.setPage(page); pdf.setFontSize(8); pdf.setTextColor(95);
      if (!options.omitBranding) {
        await drawInstructionPdfFooter(pdf, translate(locale, "instruction.pdf.generatedWithBrickBuilder"));
      } else {
        pdf.text(document.name, 16, 290, { maxWidth: 150 });
      }
      pdf.text(`${page} / ${count}`, 194, 290, { align: "right" });
    }
    options.signal?.throwIfAborted();
    if (completedSteps < progressTotal) options.onProgress?.(progressTotal, progressTotal);
    return instructionPdfChunks(pdf, options.signal);
  } finally { renderer.dispose(); }
}
