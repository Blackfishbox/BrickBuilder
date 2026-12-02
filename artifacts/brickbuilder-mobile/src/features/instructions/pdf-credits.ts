import type { jsPDF } from "jspdf";
import type { ImportedModel, ModelGeometryFile } from "../formats/types";
import { translate, type Locale } from "../../i18n/messages";

type LegalDocument = ImportedModel["legalDocuments"][number];

export function appendSavedCredits(
  pdf: jsPDF,
  files: Readonly<Record<string, ModelGeometryFile>>,
  documents: readonly LegalDocument[],
  locale: Locale,
): void {
  const savedFiles = Object.values(files).sort((a, b) => a.path.localeCompare(b.path));
  const savedDocuments = documents.filter(document =>
    document.name.trim() || document.sourceUrl.trim() || document.content.trim());
  if (!savedFiles.length && !savedDocuments.length) return;

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = Math.min(12, pageWidth * 0.08, pageHeight * 0.08);
  const contentWidth = Math.max(10, pageWidth - margin * 2);
  const fontSize = 7.5;
  const lineHeight = fontSize * 25.4 / 72 * 1.25;
  const bottom = pageHeight - margin;
  let y = margin;

  const heading = (continued = false) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(14);
    pdf.setTextColor(25);
    pdf.text(
      translate(locale, continued ? "instruction.pdf.creditsContinued" : "instruction.pdf.creditsTitle"),
      margin,
      y + 5,
      { maxWidth: contentWidth },
    );
    y += 11;
  };

  const nextPage = () => {
    pdf.addPage();
    y = margin;
    heading(true);
  };

  const writeWrapped = (value: string, size: number, bold = false) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    const height = size * 25.4 / 72 * 1.25;
    const lines = pdf.splitTextToSize(value, contentWidth) as string[];
    for (const line of lines) {
      if (y + height > bottom) {
        nextPage();
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        pdf.setFontSize(size);
      }
      pdf.text(line, margin, y + height * 0.8, { maxWidth: contentWidth });
      y += height;
    }
  };

  pdf.addPage();
  heading();

  if (savedFiles.length) {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    const section = translate(locale, "instruction.pdf.geometryCredits");
    if (y + lineHeight * 2 > bottom) nextPage();
    pdf.text(section, margin, y + lineHeight, { maxWidth: contentWidth });
    y += lineHeight * 1.5;
    for (const file of savedFiles) {
      const path = "sourceArchivePath" in file ? file.sourceArchivePath : file.path;
      const license = file.license === "Project-source"
        ? translate(locale, "instruction.pdf.projectGeometryLicense")
        : file.license;
      writeWrapped(`${path} · ${file.author} · ${license}`, fontSize);
      if (file.sourceUrl.trim()) {
        writeWrapped(translate(locale, "instruction.pdf.creditsSource", {
          source: file.sourceUrl.trim(),
        }), fontSize);
      }
      y += lineHeight * 0.3;
    }
    y += lineHeight * 0.6;
  }

  for (const document of savedDocuments) {
    if (y + lineHeight * 2 > bottom) nextPage();
    y += 2;
    if (document.name.trim()) writeWrapped(document.name.trim(), 9, true);
    if (document.sourceUrl.trim()) {
      writeWrapped(translate(locale, "instruction.pdf.creditsSource", {
        source: document.sourceUrl.trim(),
      }), fontSize);
    }
    for (const line of document.content.replace(/\r\n?/g, "\n").split("\n")) {
      if (!line.trim()) {
        if (y + lineHeight > bottom) nextPage();
        y += lineHeight * 0.55;
        continue;
      }
      writeWrapped(line.trimEnd(), fontSize);
    }
    y += lineHeight;
  }
  pdf.setTextColor(0);
}
