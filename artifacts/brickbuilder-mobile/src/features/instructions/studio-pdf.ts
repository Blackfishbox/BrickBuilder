import { instructionAxle } from "./axles";
import { appendAxleGuidePages, collectAxleGuides, nativeAxleGuideReferences, type AxleGuideCollection } from "./axle-guides";
import { yieldPdfExecution } from "../../platform/pdf-background";
import { XMLParser } from "fast-xml-parser";
import { GState, jsPDF } from "jspdf";
import { collectByteSource } from "../../types/byte-source";
import { instructionPdfChunks } from "./pdf-output";
import type { BuilderDocument } from "../editor/model";
import { readZip } from "../formats/zip";
import {
  instructionColorLabel, instructionPartGroups, instructionStepNumber, type InstructionPart,
} from "./parts";
import { instructionPartImage } from "./part-images";
import { studioPartImage, studioPartRasterSize } from "./studio-parts-image";
import { exportInstructionCalloutImage, instructionHighlightIds } from "./callouts";
import { renderInstructionImage, type InstructionImageRenderer } from "./render";
import { createExportInstructionRenderer } from "./export-renderer";
import { applyStudioLayout, inspectStudioLayout, studioNodes, type StudioNode } from "./studio-layout";
import {
  studioCalloutRect, studioChildren, studioModelRect, studioVector, supportedStudioArrow, supportedStudioCallout,
  studioBufferExchangeArrows, type StudioRect,
} from "./studio-objects";
import type { InstructionPlan, InstructionStep } from "./types";
import type { InstructionPdfOptions } from "./pdf";
import { effectiveInstructions } from "./model";
import { translate, type Locale } from "../../i18n/messages";
import { drawStudioArrow } from "./studio-pdf-arrow";
import { studioCalloutStep, studioFrameHeight, studioPdfStep, studioResizeSlots, type NativeSlotRect } from "./studio-native-layout";
import { studioPageArrowPoints, studioTextRect } from "./studio-objects";
import { drawStudioBom, planStudioBom, planStudioTotalInventory, studioBomParts, type StudioBomPage } from "./studio-bom";
import { drawInstructionPdfFooter } from "./pdf-footer";
import { studioCalloutArrowPoints, studioCalloutArrowRoute, studioCalloutCell, studioCalloutTarget } from "./studio-callout-layout";
import type { ProjectedPartBounds } from "./part-projection";
import { drawStudioSizeGuide } from "./studio-size-guide";
import { PdfPageBudget } from "./pdf-page-budget";
import { drawInstructionOverviewBackground, drawInstructionOverviewModel } from "./pdf-overview";
import { appendSavedCredits } from "./pdf-credits";

type XmlRecord = Record<string, unknown>;
type ComponentPlacement = "LeftTop" | "LeftBottom" | "RightTop" | "RightBottom" | "None";
type ComponentLayout = { quadrant: ComponentPlacement; padding?: [number, number] };
type StudioPageImage = {
  path: string; rect: [number, number, number, number]; rotation: number; depth: number;
  opacity: number; flipH: boolean; flipV: boolean; order: number;
};
type StudioColor = { rgb: [number, number, number]; alpha: number };
type StudioBoxStyle = {
  useBackground?: boolean; background?: StudioColor; useBorder?: boolean; border?: StudioColor;
  borderThickness?: number; radius?: number; padding?: [number, number, number, number];
};
type StudioFontStyle = {
  family: "helvetica" | "times" | "courier"; style: "normal" | "bold" | "italic" | "bolditalic";
  size?: number; color?: StudioColor;
};
type StudioPdfStyles = {
  unitScale: number; page: StudioBoxStyle; stepNumber: StudioFontStyle;
  partsList: StudioBoxStyle & { font: StudioFontStyle }; callout: StudioBoxStyle;
  calloutMultiplier: StudioFontStyle; showCalloutMultiplier: boolean;
  pageTitle: StudioFontStyle; stepSpacing?: [number, number];
  separators?: { columns: boolean; rows: boolean; color?: StudioColor; thickness: number };
  showStepNumber: boolean; showPartsList: boolean; showSubmodelPreview: boolean;
};
type StudioPdfPage = { sourceIndex: number; source: XmlRecord; images: StudioPageImage[]; slotRects?: [number, number, number, number][]; normalizedSlots?: NativeSlotRect[]; steps: {
  source: XmlRecord; planStep: InstructionStep; planIndex: number; displayNumber: number; placements: Partial<Record<string, ComponentLayout>>;
}[] };

function nodeRecord(node: StudioNode): XmlRecord {
  return Object.fromEntries(Object.entries(node.attributes).map(([key, value]) => [`@_${key}`, value]));
}

function objectStyle(node: StudioNode, nodes: StudioNode[], fallback: XmlRecord | undefined) {
  if (node.attributes.IsUseGlobalStyle?.toLowerCase() !== "false") return fallback;
  const record = nodeRecord(node);
  for (const entry of nodes.filter(candidate => candidate.parent === node.id)) record[entry.name] = nodeRecord(entry);
  return record;
}

const asRecord = (value: unknown): XmlRecord | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as XmlRecord : undefined;
const asList = (value: unknown): XmlRecord[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(asRecord).filter((item): item is XmlRecord => !!item);
const text = (value: unknown): string => typeof value === "string" || typeof value === "number" ? String(value) : "";
const attribute = (node: XmlRecord, name: string): string => text(node[`@_${name}`]);
const child = (node: XmlRecord | undefined, name: string): XmlRecord | undefined => asRecord(node?.[name]);

function decodeStudioText(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, encoded => {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  });
}

function parsedColor(value: unknown): StudioColor | undefined {
  const channels = text(value).trim().split(":").map(Number);
  if (channels.length !== 4 || !channels.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1)) return undefined;
  return { rgb: channels.slice(0, 3).map(channel => Math.round(channel * 255)) as [number, number, number], alpha: channels[3] };
}

function studioFont(node: XmlRecord | undefined, fallbackSize: number, fallbackColor: StudioColor): StudioFontStyle {
  const familyName = attribute(node ?? {}, "FontFamily").toLowerCase();
  const family = familyName.includes("times") ? "times" : familyName.includes("courier") ? "courier" : "helvetica";
  const rawStyle = attribute(node ?? {}, "FontStyle").toLowerCase();
  const bold = rawStyle.includes("bold"), italic = rawStyle.includes("italic");
  const size = Number(attribute(node ?? {}, "FontSize"));
  return {
    family,
    style: bold ? (italic ? "bolditalic" : "bold") : (italic ? "italic" : "normal"),
    size: Number.isFinite(size) && size > 0 ? size : fallbackSize,
    color: parsedColor(attribute(node ?? {}, "FontColor")) ?? fallbackColor,
  };
}

function studioBox(node: XmlRecord | undefined): StudioBoxStyle {
  const colors = child(node, "Colors");
  const padding = text(attribute(child(node, "Padding") ?? {}, "LRBT")).trim().split(/\s+/).map(Number);
  const validPadding = padding.length === 4 && padding.every(value => Number.isFinite(value) && value >= 0)
    ? padding as [number, number, number, number] : undefined;
  const thickness = Number(attribute(colors ?? {}, "BorderThickness"));
  const radius = Number(attribute(colors ?? {}, "BorderRadius"));
  return {
    useBackground: attribute(colors ?? {}, "IsUseBgColor").toLowerCase() !== "false",
    background: parsedColor(attribute(colors ?? {}, "BgColor")),
    useBorder: attribute(colors ?? {}, "IsUseBorder").toLowerCase() === "true",
    border: parsedColor(attribute(colors ?? {}, "BorderColor")),
    ...(Number.isFinite(thickness) && thickness >= 0 ? { borderThickness: thickness } : {}),
    ...(Number.isFinite(radius) && radius >= 0 ? { radius } : {}),
    ...(validPadding ? { padding: validPadding } : {}),
  };
}

function studioStyles(globalStyle: XmlRecord | undefined, unitScale: number): StudioPdfStyles {
  const ink = { rgb: [0, 0, 0] as [number, number, number], alpha: 1 };
  const stepNumber = child(globalStyle, "StepNumber");
  const partsList = child(globalStyle, "PartsList");
  const callout = child(globalStyle, "CallOut");
  const submodelPreview = child(globalStyle, "SubModelPreview");
  const page = child(globalStyle, "Page");
  const pageSize = child(page, "Colors");
  const fallbackPartsBackground = { rgb: [250, 249, 244] as [number, number, number], alpha: 1 };
  return {
    unitScale,
    page: {
      useBackground: attribute(pageSize ?? {}, "IsUseBgColor").toLowerCase() === "true",
      background: parsedColor(attribute(pageSize ?? {}, "BgColor")),
      useBorder: attribute(pageSize ?? {}, "IsUseBorder").toLowerCase() === "true",
      border: parsedColor(attribute(pageSize ?? {}, "BorderColor")),
      borderThickness: Number(attribute(pageSize ?? {}, "BorderThickness")) || 0,
      radius: Number(attribute(pageSize ?? {}, "BorderRadius")) || 0,
    },
    stepNumber: studioFont(child(stepNumber, "StepNumber"), 18, ink),
    partsList: {
      ...studioBox(partsList),
      background: parsedColor(attribute(child(partsList, "Colors") ?? {}, "BgColor")) ?? fallbackPartsBackground,
      font: studioFont(child(partsList, "PartCount"), 10, ink),
    },
    callout: studioBox(callout),
    calloutMultiplier: studioFont(child(callout, "Multiplier") ?? child(submodelPreview, "Multiplier"), 12, ink),
    showCalloutMultiplier: attribute(child(callout, "Multiplier") ?? child(submodelPreview, "Multiplier") ?? {}, "IsVisible").toLowerCase() !== "false",
    pageTitle: studioFont(child(child(globalStyle, "PageTitle"), "Font"), 18, ink),
    separators: {
      columns: attribute(pageSize ?? {}, "IsUseLineSeparatorColumns").toLowerCase() === "true",
      rows: attribute(pageSize ?? {}, "IsUseLineSeparatorRows").toLowerCase() === "true",
      color: parsedColor(attribute(pageSize ?? {}, "LineSeperatorColor")) ?? ink,
      thickness: Number(attribute(pageSize ?? {}, "LineSeperatorThickness")) || 1,
    },
    showStepNumber: attribute(stepNumber ?? {}, "IsVisible").toLowerCase() !== "false",
    showPartsList: attribute(partsList ?? {}, "IsVisible").toLowerCase() !== "false",
    showSubmodelPreview: attribute(child(globalStyle, "SubModelPreview") ?? {}, "IsVisible").toLowerCase() !== "false",
    stepSpacing: (() => {
      const values = text(attribute(page ?? {}, "SlotSpacing")).trim().split(/\s+/).map(Number);
      return values.length === 2 && values.every(value => Number.isFinite(value) && value >= 0)
        ? [values[0] * unitScale, values[1] * unitScale] as [number, number] : undefined;
    })(),
  };
}

function templateGrid(template: string): { columns: number; rows: number } | undefined {
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const match = /^(one|two|three|four|five|six|\d+)(?:by|x)(one|two|three|four|five|six|\d+)$/i.exec(template);
  if (!match) return undefined;
  const rows = words[match[1].toLowerCase()] ?? Number(match[1]);
  const columns = words[match[2].toLowerCase()] ?? Number(match[2]);
  return columns > 0 && columns <= 8 && rows > 0 && rows <= 8 ? { columns, rows } : undefined;
}

function parseSlotRect(node: XmlRecord): [number, number, number, number] | undefined {
  const raw = attribute(node, "rect") || attribute(node, "Rect") || attribute(node, "LayoutRect");
  const values = raw.trim().split(/\s+/).map(Number);
  if (values.length !== 4 || !values.every(Number.isFinite) || values[2] <= 0 || values[3] <= 0) return undefined;
  return values as [number, number, number, number];
}

function walkRecords(value: unknown, visit: (record: XmlRecord) => void, depth = 0) {
  if (depth > 32 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach(item => walkRecords(item, visit, depth + 1));
    return;
  }
  const record = value as XmlRecord;
  visit(record);
  for (const [key, childValue] of Object.entries(record)) {
    if (!key.startsWith("@_")) walkRecords(childValue, visit, depth + 1);
  }
}

function customTemplateSlotRects(customLayouts: XmlRecord | undefined, template: string) {
  let match: XmlRecord | undefined;
  walkRecords(customLayouts, record => {
    if (match) return;
    const names = ["Name", "name", "template", "Template", "LayoutName", "ID", "GUID"]
      .map(name => attribute(record, name));
    if (names.includes(template)) match = record;
  });
  if (!match) return undefined;
  const rects: [number, number, number, number][] = [];
  walkRecords(match, record => {
    const rect = parseSlotRect(record);
    if (rect && rects.length < 64) rects.push(rect);
  });
  return rects.length ? rects : undefined;
}

function componentPlacements(layout: unknown): Partial<Record<string, ComponentLayout>> {
  const record = asRecord(layout);
  const placements: Partial<Record<string, ComponentLayout>> = {};
  for (const quadrant of ["LeftTop", "LeftBottom", "RightTop", "RightBottom", "None"] as const) {
    const elements = asList(asRecord(record?.[quadrant])?.StepCompLayoutElem);
    for (const element of elements) {
      const component = attribute(element, "ComponentT");
      const rawPadding = attribute(element, "Padding").trim().split(/\s+/).map(Number);
      const padding = rawPadding.length === 2 && rawPadding.every(value => Number.isFinite(value) && value >= 0)
        ? rawPadding as [number, number] : undefined;
      if (component) placements[component] = { quadrant, ...(padding ? { padding } : {}) };
    }
  }
  return placements;
}

function studioImageNodes(page: XmlRecord): XmlRecord[] {
  return [
    ...asList(page.Image),
    ...asList(page.Slot).flatMap(slot => asList(slot.Image)),
  ];
}

export type StudioPageObject<T> = { depth: number; order: number; value: T };

/** Lower Studio depths render behind higher depths; source order breaks ties. */
export function orderStudioPageObjects<T>(objects: readonly StudioPageObject<T>[]): StudioPageObject<T>[] {
  return objects.map((object, sequence) => ({ object, sequence }))
    .sort((left, right) => left.object.depth - right.object.depth ||
      left.object.order - right.object.order || left.sequence - right.sequence)
    .map(({ object }) => object);
}

function nativeDepth(node: StudioNode | undefined): number {
  const raw = node?.attributes.Depth ?? node?.attributes.depth;
  if (raw === undefined || raw.trim() === "") return 0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function componentRect(
  placement: ComponentLayout | undefined,
  x: number,
  y: number,
  width: number,
  height: number,
  scale: number,
): [number, number, number, number] {
  const boxWidth = width * 0.34;
  const boxHeight = height * 0.27;
  const quadrant = placement?.quadrant ?? "LeftTop";
  const left = quadrant.startsWith("Left");
  const top = quadrant.endsWith("Top");
  const baseX = quadrant === "None" ? x + (width - boxWidth) / 2 : x + (left ? 0 : width - boxWidth);
  const baseY = quadrant === "None" ? y + (height - boxHeight) / 2 : y + (top ? 0 : height - boxHeight);
  const padX = Math.max(0, (placement?.padding?.[0] ?? 0) * scale);
  const padY = Math.max(0, (placement?.padding?.[1] ?? 0) * scale);
  return [baseX + padX, baseY + padY, Math.max(1, boxWidth - padX * 2), Math.max(1, boxHeight - padY * 2)];
}

function overlapArea(a: [number, number, number, number], b: [number, number, number, number]): number {
  return Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
}

/** Studio stacks components in each corner; a parts box must not push its number to another corner. */
function nativeComponentRects(
  entry: StudioPdfPage["steps"][number], slot: StudioRect, groups: number, scale: number,
  numberSize: number, partsStyle: StudioPdfStyles["partsList"],
): { parts: StudioRect; number: StudioRect } | undefined {
  const parts = entry.placements.PartsList, number = entry.placements.StepNumber;
  if (!parts || !number || parts.quadrant !== number.quadrant || parts.quadrant === "None") return undefined;
  const [x, y, width, height] = slot;
  const padX = (parts.padding?.[0] ?? 8) * scale;
  const padY = (parts.padding?.[1] ?? 8) * scale;
  const available = Math.max(8, width - 2 * padX);
  const [styleLeft, styleRight, styleBottom, styleTop] = paddingOf(partsStyle, scale);
  const availableContent = Math.max(1, available - styleLeft - styleRight);
  const columns = Math.max(1, Math.floor(availableContent / 32));
  const usedColumns = Math.max(1, Math.min(groups, columns));
  const rows = Math.max(1, Math.ceil(groups / usedColumns));
  const boxWidth = Math.min(available,
    usedColumns * 32 + Math.max(0, usedColumns - 1) + styleLeft + styleRight);
  const boxHeight = Math.min(height * 0.42,
    Math.max(34 + styleBottom + styleTop, rows * 34 + (rows - 1) + styleBottom + styleTop));
  const left = parts.quadrant.startsWith("Left") ? x + padX : x + width - padX - boxWidth;
  const top = parts.quadrant.endsWith("Top") ? y + padY : y + height - padY - boxHeight;
  const numberHeight = Math.max(7, numberSize * 25.4 / 72);
  return {
    parts: [left, top, boxWidth, boxHeight],
    number: [left, parts.quadrant.endsWith("Top") ? top + boxHeight + 2 : top - numberHeight - 2,
      available, numberHeight],
  };
}

export function partListRect(
  preferred: ComponentLayout | undefined,
  stepNumber: ComponentLayout | undefined,
  x: number, y: number, width: number, height: number, scale: number,
  minimumWidth = 32, minimumHeight = 34,
): [number, number, number, number] {
  const numberRect = componentRect(stepNumber, x, y, width, height, scale);
  const expand = (placement: ComponentLayout | undefined) => {
    const rect = componentRect(placement, x, y, width, height, scale);
    const targetWidth = Math.min(width * 0.6, Math.max(rect[2], minimumWidth));
    const targetHeight = Math.min(height * 0.45, Math.max(rect[3], minimumHeight));
    const quadrant = placement?.quadrant ?? "LeftTop";
    const left = quadrant.startsWith("Left") ? rect[0]
      : quadrant.startsWith("Right") ? rect[0] + rect[2] - targetWidth
        : rect[0] + (rect[2] - targetWidth) / 2;
    const top = quadrant.endsWith("Top") ? rect[1]
      : quadrant.endsWith("Bottom") ? rect[1] + rect[3] - targetHeight
        : rect[1] + (rect[3] - targetHeight) / 2;
    return [left, top, targetWidth, targetHeight] as [number, number, number, number];
  };
  const preferredRect = expand(preferred);
  if (overlapArea(numberRect, preferredRect) === 0) return preferredRect;
  const candidates = ["RightTop", "LeftBottom", "RightBottom", "None"] as const;
  const options = candidates.map(quadrant => expand({ quadrant }));
  return options.find(rect => overlapArea(numberRect, rect) === 0) ??
    options.reduce((best, rect) => overlapArea(numberRect, rect) < overlapArea(numberRect, best) ? rect : best);
}

const PAPER_SIZES: Record<string, [number, number]> = {
  A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420], A4: [210, 297], A5: [148, 210],
  Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8],
};

function studioUnitToMm(unit: unknown): number {
  switch (text(unit).trim().toLowerCase()) {
    // Studio's page designer "Pixels" are PDF points (verified against its
    // 595.2756 × 841.88983 custom A4 export), not CSS pixels at 96 dpi.
    case "pixel": case "pixels": case "px": return 25.4 / 72;
    case "inch": case "inches": case "in": return 25.4;
    case "centimeter": case "centimeters": case "cm": return 10;
    case "point": case "points": case "pt": return 25.4 / 72;
    case "millimeter": case "millimeters": case "mm": return 1;
    default: return 1;
  }
}

function customPaperSize(value: unknown, unitScale: number): [number, number] | undefined {
  const dimensions = text(value).trim().split(/[\s,;]+/).map(Number);
  if (dimensions.length !== 2 || !dimensions.every(dimension => Number.isFinite(dimension) && dimension > 0)) return undefined;
  const millimeters = dimensions.map(dimension => dimension * unitScale);
  if (millimeters.some(dimension => dimension > 5000)) return undefined;
  return millimeters as [number, number];
}

function studioPages(document: BuilderDocument, input: InstructionPlan, locale: Locale, previewPageIndex?: number): {
  pages: StudioPdfPage[]; size: [number, number]; margins: [number, number, number, number];
  scale: number; loadImages: (page: StudioPdfPage) => Record<string, { data: string; format: "PNG" | "JPEG" }>;
  styles: StudioPdfStyles;
} {
  const layout = input.studioLayout;
  if (document.imported?.format !== "io" || !layout) {
    throw new Error(translate(locale, "instruction.pdf.noStudioLayout"));
  }
  if (!inspectStudioLayout(layout).pages.length) {
    throw new Error(translate(locale, "instruction.pdf.noReadableStudioPages"));
  }
  const parsed = new XMLParser({ ignoreAttributes: false, parseTagValue: false, parseAttributeValue: false }).parse(layout.sourceXml);
  const instruction = asRecord(parsed.Instruction);
  const settings = asRecord(asRecord(instruction?.GlobalSetting)?.PageSetup);
  const globalStyle = asRecord(asRecord(instruction?.GlobalSetting)?.GlobalStyle);
  const customLayouts = asRecord(instruction?.CustomLayouts);
  const globalStepLayout = asRecord(globalStyle?.StepItemLayout)?.StepCompLayout;
  const paper = text(settings?.PaperType) || "A4";
  const unitScale = studioUnitToMm(settings?.LengthUnit);
  const paperSize = paper.toLowerCase() === "custom"
    ? customPaperSize(settings?.CustomSize, unitScale)
    : PAPER_SIZES[paper];
  if (!paperSize) {
    if (paper.toLowerCase() === "custom") {
      throw new Error(translate(locale, "instruction.pdf.invalidCustomPaperSize"));
    }
    throw new Error(translate(locale, "instruction.pdf.unsupportedPaper", { paper }));
  }
  const portrait = text(settings?.IsPortrait).toLowerCase() !== "false";
  const size: [number, number] = portrait ? paperSize : [paperSize[1], paperSize[0]];
  const rawMargins = text(settings?.Margins).trim().split(/\s+/).map(Number);
  const marginValues = rawMargins.length === 4 && rawMargins.every(Number.isFinite) ? rawMargins : [40, 40, 40, 40];
  const margins = marginValues.map(value => Math.max(0, Math.min(size[0] / 3, value * unitScale))) as [number, number, number, number];
  const pageNodes = asList(asRecord(instruction?.Pages)?.Page);
  if (!pageNodes.length) throw new Error(translate(locale, "instruction.pdf.noStudioPages"));
  const nativeNodes = studioNodes(layout.sourceXml);
  const nativePages = nativeNodes.filter(node => node.name === "Page" && nativeNodes[node.parent ?? -1]?.name === "Pages");

  let displayNumber = 0;
  const allPages = pageNodes.map((page, pageIndex) => {
    const nativePage = nativePages[pageIndex];
    const slots = asList(page.Slot);
    const directSlotRects = slots.map(parseSlotRect);
    const template = attribute(page, "template");
    const slotRects = directSlotRects.length && directSlotRects.every((rect): rect is [number, number, number, number] => !!rect)
      ? directSlotRects : customTemplateSlotRects(customLayouts, template);
    const pageSteps = slots.flatMap(slot => asList(slot.Step).map(source => {
      const sourceIndex = Number(attribute(source, "SerializedIndex"));
      const planIndex = input.steps.findIndex((step, index) => (step.sourceIndex ?? index) === sourceIndex);
      if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || planIndex < 0) {
        throw new Error(translate(locale, "instruction.pdf.unmatchedSteps"));
      }
      const layout = slot.StepCompLayout ?? globalStepLayout;
      return { source, planStep: input.steps[planIndex], planIndex, displayNumber: ++displayNumber,
        placements: componentPlacements(layout) };
    }));
    const nativeSlotIds = nativeNodes.filter(node => node.name === "Slot" && node.parent === nativePage?.id).map(node => node.id);
    const nativeImageNodes = [
      ...nativeNodes.filter(node => node.name === "Image" && node.parent === nativePage?.id),
      ...nativeSlotIds.flatMap(slotId => nativeNodes.filter(node => node.name === "Image" && node.parent === slotId)),
    ];
    const images = studioImageNodes(page).flatMap((node, imageIndex) => {
      const path = attribute(node, "imagePath");
      const rect = attribute(node, "rect").trim().split(/\s+/).map(Number);
      if (!path || path.length > 300 || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") ||
          path.includes("\\") || path.split("/").some(segment => segment === "." || segment === "..") ||
          rect.length !== 4 || !rect.every(Number.isFinite) || rect[2] <= 0 || rect[3] <= 0) return [];
      const order = nativeImageNodes[imageIndex]?.id ?? Number.MAX_SAFE_INTEGER;
      const depthValue = Number(attribute(node, "Depth") || attribute(node, "depth"));
      return [{
        path, rect: rect as [number, number, number, number],
        rotation: Number(attribute(node, "rotation")) || 0,
        depth: Number.isFinite(depthValue) ? depthValue : 0,
        opacity: (() => {
          const value = Number(attribute(node, "opacity"));
          return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
        })(),
        flipH: attribute(node, "fliped_H").toLowerCase() === "true",
        flipV: attribute(node, "fliped_V").toLowerCase() === "true",
        order,
      }];
    });
    const attributes = (record: XmlRecord) => Object.fromEntries(Object.entries(record)
      .filter(([key]) => key.startsWith("@_")).map(([key, value]) => [key.slice(2), text(value)]));
    const normalizedSlots = studioResizeSlots(attributes(page), slots.map(attributes));
    return { sourceIndex: pageIndex, source: page, images, ...(slotRects ? { slotRects } : {}),
      ...(normalizedSlots ? { normalizedSlots } : {}), steps: pageSteps };
  });
  if (previewPageIndex !== undefined &&
      (!Number.isInteger(previewPageIndex) || previewPageIndex < 0 || previewPageIndex >= allPages.length)) {
    throw new Error(translate(locale, "instruction.pdf.noReadableStudioPages"));
  }
  const pages = previewPageIndex === undefined ? allPages : [allPages[previewPageIndex]];
  const scale = unitScale;
  // Decode used assets lazily, but retain the existing once-per-export behavior
  // for a logo/photo shared by several included Studio pages.
  const imageData: Record<string, { data: string; format: "PNG" | "JPEG" }> = Object.create(null);
  let archiveBytes: Uint8Array | undefined;
  const loadImages = (page: StudioPdfPage) => {
    const paths = [...new Set(page.images.map(image => image.path))].filter(path => !imageData[path]);
    if (paths.length) {
      const originalBytes = document.imported?.originalBytes;
      if (!originalBytes?.length) throw new Error(translate(locale, "instruction.pdf.missingStudioImages"));
      archiveBytes ??= new Uint8Array(originalBytes);
      const entries = readZip(archiveBytes, { names: paths, studioEncryption: true });
      for (const path of paths) {
        const entry = Object.entries(entries).find(([name]) => name.toLowerCase() === path.toLowerCase())?.[1];
        if (!entry || entry.length > 8 * 1024 * 1024) {
          throw new Error(translate(locale, "instruction.pdf.missingOrLargeStudioImage", { path }));
        }
        const format = entry[0] === 0x89 && entry[1] === 0x50 && entry[2] === 0x4e && entry[3] === 0x47
          ? "PNG" : entry[0] === 0xff && entry[1] === 0xd8 && entry[2] === 0xff ? "JPEG" : undefined;
        if (!format) throw new Error(translate(locale, "instruction.pdf.unsupportedStudioImage", { path }));
        let binary = "";
        for (let offset = 0; offset < entry.length; offset += 0x8000) {
          binary += String.fromCharCode(...entry.subarray(offset, Math.min(entry.length, offset + 0x8000)));
        }
        imageData[path] = { data: `data:image/${format.toLowerCase()};base64,${btoa(binary)}`, format };
      }
    }
    return imageData;
  };
  return { pages, size, margins, scale, loadImages, styles: studioStyles(globalStyle, unitScale) };
}

function fitImage(data: string, x: number, y: number, width: number, height: number, page: jsPDF, flipH = false) {
  const info = page.getImageProperties(data);
  const ratio = Math.min(width / info.width, height / info.height);
  const renderedWidth = info.width * ratio, renderedHeight = info.height * ratio;
  const imageX = x + (width - renderedWidth) / 2, imageY = y + (height - renderedHeight) / 2;
  page.saveGraphicsState();
  if (flipH) page.setCurrentTransformationMatrix(page.Matrix(-1, 0, 0, 1,
    (2 * imageX + renderedWidth) * page.internal.scaleFactor, 0));
  page.addImage(data, data.startsWith("data:image/png") ? "PNG" : "JPEG",
    imageX, imageY, renderedWidth, renderedHeight, undefined, "FAST");
  page.restoreGraphicsState();
}

function placeStudioImage(
  pdf: jsPDF,
  data: string,
  format: "PNG" | "JPEG",
  rect: [number, number, number, number],
  image: StudioPageImage,
) {
  const [x, y, width, height] = rect;
  pdf.saveGraphicsState();
  if (image.opacity < 1) pdf.setGState(new GState({ opacity: image.opacity, "stroke-opacity": image.opacity }));
  if (image.flipH || image.flipV) {
    const pageHeight = pdf.internal.pageSize.getHeight();
    const bottom = pageHeight - y - height;
    pdf.setCurrentTransformationMatrix(pdf.Matrix(
      image.flipH ? -1 : 1, 0, 0, image.flipV ? -1 : 1,
      image.flipH ? 2 * x + width : 0,
      image.flipV ? 2 * bottom + height : 0,
    ));
  }
  pdf.addImage(data, format, x, y, width, height, undefined, "FAST", image.rotation);
  pdf.restoreGraphicsState();
}

function drawStyledBox(
  pdf: jsPDF,
  x: number,
  y: number,
  width: number,
  height: number,
  style: StudioBoxStyle,
  scale: number,
  fallbackFill?: StudioColor,
) {
  const background = style.background ?? fallbackFill;
  const fill = !!background && (style.useBackground === true || (style.useBackground === undefined && !!fallbackFill));
  const border = style.useBorder === true;
  if (!fill && !border) return;
  pdf.saveGraphicsState();
  const fillAlpha = background?.alpha ?? 1, strokeAlpha = style.border?.alpha ?? 1;
  if ((fill && fillAlpha < 1) || (border && strokeAlpha < 1)) {
    pdf.setGState(new GState({
      ...(fill ? { opacity: fillAlpha } : {}),
      ...(border ? { "stroke-opacity": strokeAlpha } : {}),
    }));
  }
  if (background && fill) pdf.setFillColor(...background.rgb);
  if (style.border && border) pdf.setDrawColor(...style.border.rgb);
  else if (border) pdf.setDrawColor(0);
  const thickness = Math.max(0, (style.borderThickness ?? 0.4) * scale);
  const radius = Math.min(width / 2, height / 2, Math.max(0, (style.radius ?? 0) * scale));
  if (border) pdf.setLineWidth(thickness);
  const mode = fill && border ? "FD" : fill ? "F" : "D";
  if (radius > 0) pdf.roundedRect(x, y, width, height, radius, radius, mode);
  else pdf.rect(x, y, width, height, mode);
  pdf.restoreGraphicsState();
}

function withTextOpacity(pdf: jsPDF, color: StudioColor | undefined, draw: () => void) {
  const alpha = color?.alpha ?? 1;
  if (alpha < 1) {
    pdf.saveGraphicsState();
    pdf.setGState(new GState({ opacity: alpha }));
    draw();
    pdf.restoreGraphicsState();
  } else draw();
}

function applyFont(pdf: jsPDF, font: StudioFontStyle, unitScale: number, minimum = 5, maximum = 42) {
  pdf.setFont(font.family, font.style);
  const sourceSize = font.size ?? 12;
  const pointScale = 1;
  pdf.setFontSize(Math.max(minimum, Math.min(maximum, sourceSize * pointScale)));
  pdf.setTextColor(...(font.color?.rgb ?? [0, 0, 0]));
}

function paddingOf(style: StudioBoxStyle, scale: number): [number, number, number, number] {
  return style.padding?.map(value => Math.max(0, Math.min(30, value * scale))) as
    [number, number, number, number] ?? [0, 0, 0, 0];
}

async function renderNativeCallouts(
  pdf: jsPDF, wrapper: StudioNode, nodes: StudioNode[], slot: StudioRect,
  document: BuilderDocument, plan: InstructionPlan, renderer: InstructionImageRenderer, globalStyle: XmlRecord | undefined,
  scale: number, locale: Locale, signal?: AbortSignal, onlyItem?: StudioNode,
  highlight = false,
  fadePreviousParts = false,
) {
  if (!supportedStudioCallout(wrapper, nodes) || wrapper.attributes.IsVisible?.toLowerCase() === "false") return;
  const ink: StudioColor = { rgb: [0, 0, 0], alpha: 1 };
  for (const item of onlyItem ? [onlyItem] : studioChildren(wrapper, nodes, "CallOutItemData")) {
    signal?.throwIfAborted();
    if (item.attributes.IsVisible?.toLowerCase() === "false") continue;
    const rect = studioCalloutRect(studioVector(item.attributes.Rect, 4)!, slot);
    const [x, y, width, height] = rect;
    const styleNode = objectStyle(item, nodes, globalStyle);
    const box = studioBox(styleNode), padding = paddingOf(box, 1);
    const [pl, pr, pb, pt] = padding;
    drawStyledBox(pdf, x, y, width, height, box, scale);
    const entries = studioChildren(item, nodes, "CallOutStepItemData")
      .filter(entry => entry.attributes.IsVisible?.toLowerCase() !== "false");
    if (!entries.length) continue;
    const asRows = item.attributes.IsCalloutAsRows?.toLowerCase() !== "false";
    const max = Number(item.attributes.CalloutGridMaxPerLine);
    const automatic = Math.ceil(Math.sqrt(entries.length * (asRows ? width / height : height / width)));
    const perLine = Number.isInteger(max) && max > 0 ? Math.min(entries.length, max)
      : Math.max(1, Math.min(entries.length, automatic));
    const columns = asRows ? perLine : Math.ceil(entries.length / perLine);
    const rows = asRows ? Math.ceil(entries.length / perLine) : perLine;
    const multiplierNode = child(styleNode, "Multiplier");
    const multiplier = Number(item.attributes.MultiplierValue);
    const showMultiplier = attribute(multiplierNode ?? {}, "IsVisible").toLowerCase() !== "false" && multiplier > 1;
    const innerWidth = Math.max(1, width - pl - pr), innerHeight = Math.max(1, height - pt - pb - (showMultiplier ? 5 : 0));
    const visible = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      signal?.throwIfAborted();
      const source = studioChildren(entry, nodes, "Step")[0];
      const sourceIndex = Number(source.attributes.SerializedIndex);
      const step = plan.steps.find((step, index) => (step.sourceIndex ?? index) === sourceIndex);
      if (!step) throw new Error(translate(locale, "instruction.pdf.unmatchedSteps"));
      step.partIds.forEach(id => visible.add(id));
      const orientation = studioChildren(entry, nodes, "Orientation")[0];
      const preview = studioChildren(source, nodes, "StepPreview")[0];
      const angles = studioVector(orientation?.attributes.modelAngle ?? preview?.attributes.modelAngle ??
        preview?.attributes.DefaultCameraControlInfo_modelAngle, 3);
      const numberStyle = child(styleNode, "StepNumber");
      const showNumber = source.attributes.IsVisibleStepNumber?.toLowerCase() !== "false" &&
        attribute(numberStyle ?? {}, "IsVisible").toLowerCase() !== "false";
      const font = studioFont(numberStyle, 12, ink);
      const cell = studioCalloutCell([x, y, width, height - (showMultiplier ? 5 : 0)],
        padding, index, columns, rows, asRows, showNumber ? font.size ?? 12 : 0);
      const { col, row, cellX, cellY, cellWidth, cellHeight, imageRect } = cell;
      const calloutStep = {
        ...step, camera: undefined,
        ...(angles ? { rotation: angles.map(angle => angle * 180 / Math.PI) as [number, number, number] } : {}),
      };
      const renderStep = studioPdfStep(calloutStep, orientation?.attributes ?? preview?.attributes);
      const highlightIds = (highlight || fadePreviousParts) && [...visible].some(id => !step.partIds.includes(id))
        ? new Set(step.partIds) : undefined;
      fitImage(await renderInstructionImage(renderer, new Set(visible), studioCalloutStep(document, renderStep, [...visible]), highlightIds,
        imageRect[2] / imageRect[3], [],
        studioFrameHeight(orientation?.attributes ?? preview?.attributes, imageRect[3], pdf.internal.pageSize.getHeight()),
        { transparentBackground: true, studioEdges: true, studioDarkPartLift: true, silhouetteHighlight: true,
          highlightNewParts: highlight, fadePreviousParts }),
        ...imageRect, pdf, renderStep !== calloutStep);
      if (showNumber) renderStepNumber(pdf, index + 1,
        [cell.numberX, cell.numberY, cellWidth, cell.numberHeight], font, scale);
      const divider = child(styleNode, "Divider");
      if ((asRows ? row > 0 && col === 0 : col > 0 && row === 0) &&
          attribute(divider ?? {}, "IsVisible").toLowerCase() === "true") {
        const color = parsedColor(attribute(divider ?? {}, "DividerColor"));
        const thickness = Number(attribute(divider ?? {}, "DividerThickness")) || 1;
        drawStudioArrow(pdf, asRows ? [cellX, cellY, cellX + innerWidth, cellY] :
          [cellX, cellY, cellX, cellY + innerHeight], "NoHeads", "NoHeads", thickness,
        color ? [...color.rgb.map(channel => channel / 255), color.alpha].join(":") : "0:0:0:1", scale);
      }
    }
    if (showMultiplier) {
      const offset = studioVector(item.attributes.MultiplierPosition, 2) ?? [0, 0];
      const font = studioFont(multiplierNode, 12, ink);
      applyFont(pdf, font, scale);
      withTextOpacity(pdf, font.color, () =>
        pdf.text(`${multiplier}×`, x + width - pr + offset[0] * scale, y + height - pb + offset[1] * scale, { align: "right" }));
    }
  }
}

function renderNativeCalloutArrow(
  pdf: jsPDF, wrapper: StudioNode, item: StudioNode, arrow: StudioNode,
  nodes: StudioNode[], slot: StudioRect, globalStyle: XmlRecord | undefined, scale: number,
  target?: [number, number],
) {
  if (!supportedStudioCallout(wrapper, nodes) || wrapper.attributes.IsVisible?.toLowerCase() === "false" ||
      item.attributes.IsVisible?.toLowerCase() === "false" || arrow.attributes.IsVisible?.toLowerCase() === "false") return;
  const rect = studioCalloutRect(studioVector(item.attributes.Rect, 4)!, slot);
  const styleNode = objectStyle(item, nodes, globalStyle);
  const arrowStyle = child(styleNode, "ArrowStyle");
  const position = studioVector(arrow.attributes.ArrowPosition, 4)!;
  const points = studioCalloutArrowPoints(rect, slot, position);
  if (target) points.splice(2, 2, ...target);
  const segments = studioCalloutArrowRoute(points, position);
  segments.forEach((segment, index) => drawStudioArrow(pdf, segment,
    "NoHeads", index === segments.length - 1 ? attribute(arrowStyle ?? {}, "Style") || "TriangleEmpty" : "NoHeads",
    Number(attribute(arrowStyle ?? {}, "Thickness")) || 2, attribute(arrowStyle ?? {}, "Color"), scale));
}

export function studioStepNumberLayout(
  rect: StudioRect,
  requestedFontSize: number,
): { x: number; y: number; width: number; fontSize: number; baseline: "top" } {
  const maxSize = Math.max(1, Math.min(96, Math.max(0.5, rect[3] - 0.5) * 72 / 25.4));
  return {
    x: rect[0],
    y: rect[1],
    width: Math.max(1, rect[2]),
    fontSize: Math.max(1, Math.min(maxSize, requestedFontSize)),
    baseline: "top",
  };
}

function renderStepNumber(
  pdf: jsPDF,
  stepNumber: number,
  rect: StudioRect,
  style: StudioFontStyle,
  unitScale: number,
) {
  const layout = studioStepNumberLayout(rect, style.size ?? 18);
  applyFont(pdf, style, unitScale, Math.min(6, layout.fontSize), layout.fontSize);
  withTextOpacity(pdf, style.color, () => pdf.text(instructionStepNumber(stepNumber),
    layout.x, layout.y, { maxWidth: layout.width, baseline: layout.baseline }));
}

export function studioPartCellLayout(
  cellX: number,
  cellY: number,
  cellWidth: number,
  rowHeight: number,
  numberLineCount: number,
  colorLineCount: number,
  numberFontSize: number,
  colorFontSize: number,
) {
  const numberLineHeight = numberFontSize * 1.15 * 25.4 / 72;
  const colorLineHeight = colorFontSize * 1.15 * 25.4 / 72;
  const gap = 1;
  const numberHeight = numberLineHeight * numberLineCount;
  const colorHeight = colorLineHeight * colorLineCount;
  const imageSize = Math.max(0.5, Math.min(20, cellWidth - 2, rowHeight - numberHeight - colorHeight - 2 * gap));
  const imageX = cellX + (cellWidth - imageSize) / 2;
  const imageY = cellY + numberHeight + gap;
  return {
    imageX, imageY, imageSize,
    textX: cellX + 1, textWidth: Math.max(1, cellWidth - 2), textCenterX: cellX + cellWidth / 2,
    numberY: cellY + numberLineHeight,
    colorY: imageY + imageSize + gap + colorLineHeight,
  };
}

/** Pick a dense parts-box grid without hiding entries when the native box is short. */
export function studioPartGridLayout(count: number, availableWidth: number, availableHeight: number) {
  const gap = 1;
  const maxColumns = Math.max(1, Math.min(count,
    Math.floor((availableWidth + gap) / 13)));
  let best = { columns: 1, rows: Math.max(1, count), gap, cellWidth: availableWidth,
    rowHeight: availableHeight / Math.max(1, count), score: Number.NEGATIVE_INFINITY };
  for (let columns = 1; columns <= maxColumns; columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = Math.max(1, (availableWidth - gap * (columns - 1)) / columns);
    const rowHeight = Math.max(0.25, (availableHeight - gap * (rows - 1)) / rows);
    const numberFontSize = Math.max(2, Math.min(12, cellWidth * 0.4, rowHeight * 0.2));
    const colorFontSize = Math.max(2, Math.min(8, cellWidth * 0.3, rowHeight * 0.13));
    const lineHeight = 1.15 * 25.4 / 72;
    const estimatedColorLines = cellWidth < 18 ? 2 : 1;
    const imageSize = Math.min(20, cellWidth - 2,
      rowHeight - numberFontSize * lineHeight - colorFontSize * lineHeight * estimatedColorLines - gap * 3);
    if (imageSize > best.score || (imageSize === best.score && cellWidth > best.cellWidth)) {
      best = { columns, rows, gap, cellWidth, rowHeight, score: imageSize };
    }
  }
  return best;
}

async function renderStudioPartList(
  pdf: jsPDF,
  document: BuilderDocument,
  step: InstructionStep,
  x: number,
  y: number,
  width: number,
  height: number,
  style: StudioPdfStyles["partsList"],
  unitScale: number,
  locale: Locale,
  signal?: AbortSignal,
  renderPart = studioPartImage,
): Promise<void> {
  const groups = instructionPartGroups(document, step.partIds);
  if (height <= 0 || groups.length === 0) return;
  drawStyledBox(pdf, x, y, width, height, style, unitScale,
    style.useBackground === undefined ? { rgb: [250, 249, 244], alpha: 1 } : undefined);
  const [padLeft, padRight, padBottom, padTop] = paddingOf(style, unitScale);
  const left = x + Math.max(2, padLeft), right = Math.max(2, padRight);
  const contentTop = y + Math.max(1, padTop);
  const contentBottom = y + height - Math.max(2, padBottom);
  const contentHeight = contentBottom - contentTop;
  if (contentHeight <= 0) {
    pdf.setTextColor(0);
    return;
  }
  const innerWidth = Math.max(1, width - left + x - right);
  const grid = studioPartGridLayout(groups.length, innerWidth, contentHeight);
  const { columns, rows, gap, rowHeight, cellWidth } = grid;
  for (let index = 0; index < groups.length; index++) {
    signal?.throwIfAborted();
    const entry: InstructionPart = groups[index];
    const col = Math.floor(index / rows);
    const row = index % rows;
    const cellX = left + col * (cellWidth + gap);
    const cellY = contentTop + row * (rowHeight + gap);
    const countFontSize = Math.max(2, Math.min(14, style.font.size ?? 12, cellWidth * 0.4, rowHeight * 0.2));
    const labelFontSize = Math.max(2, Math.min(9, cellWidth * 0.5,
      rowHeight * (entry.undersideWarning ? 0.13 : 0.25)));
    pdf.setFont(style.font.family, "normal");
    pdf.setFontSize(labelFontSize);
    const warningLines = entry.undersideWarning ? [
      ...pdf.splitTextToSize(`! ${entry.number.replace(/^LDraw\s+/, "")}`, Math.max(1, cellWidth - 2)) as string[],
      ...pdf.splitTextToSize(translate(locale, "instruction.checkUnderside"), Math.max(1, cellWidth - 2)) as string[],
    ] : [];
    const allColorLines = pdf.splitTextToSize(instructionColorLabel(entry.colorName),
      Math.max(1, cellWidth - 2)) as string[];
    const lineHeight = labelFontSize * 1.15 * 25.4 / 72;
    const countHeight = countFontSize * 1.15 * 25.4 / 72;
    const maxColorLines = Math.max(1, Math.floor((rowHeight - countHeight - 0.5 - gap * 2) / lineHeight) - warningLines.length);
    const colorLines = allColorLines.slice(0, maxColorLines);
    if (colorLines.length < allColorLines.length && colorLines.length) {
      const last = colorLines.length - 1;
      colorLines[last] = `${colorLines[last].replace(/[.…]+$/, "")}…`;
    }
    const cell = studioPartCellLayout(cellX, cellY, cellWidth, rowHeight, 1, colorLines.length + warningLines.length,
      countFontSize, labelFontSize);
    try {
      const image = await renderPart(document, entry, signal ?? new AbortController().signal,
        studioPartRasterSize(cell.imageSize, cell.imageSize));
      signal?.throwIfAborted();
      fitImage(image, cell.imageX, cell.imageY, cell.imageSize, cell.imageSize, pdf);
    } catch {
      signal?.throwIfAborted();
      pdf.setFont(style.font.family, "normal");
      pdf.setFontSize(7);
      pdf.setTextColor(142, 61, 40);
      pdf.text(translate(locale, "instruction.pdf.previewUnavailable"),
        cell.imageX + cell.imageSize / 2, cell.imageY + cell.imageSize / 2 + 2,
        { align: "center", maxWidth: cell.imageSize });
    }

    applyFont(pdf, style.font, unitScale, 2, 14);
    pdf.setFontSize(countFontSize);
    const axle = entry.kind === "imported" && instructionAxle(document, entry.part.reference);
    withTextOpacity(pdf, style.font.color, () =>
      pdf.text(`${entry.count}x${axle && axle.length ? ` · ${axle.length}` : ""}`,
      cell.textCenterX, cell.numberY, { align: "center", maxWidth: cell.textWidth }));
    pdf.setFont(style.font.family, "normal");
    pdf.setFontSize(labelFontSize);
    withTextOpacity(pdf, style.font.color, () =>
      pdf.text([...warningLines, ...colorLines], cell.textCenterX, cell.colorY,
        { align: "center", maxWidth: cell.textWidth, lineHeightFactor: 1.15 }));
  }
  pdf.setTextColor(0);
}

/** Builds one PDF page for each imported Studio page and uses its original step ordering and page setup. */
export async function exportStudioLayoutPDF(...args: Parameters<typeof exportStudioLayoutPdfChunks>): Promise<Uint8Array> {
  return collectByteSource(await exportStudioLayoutPdfChunks(...args));
}

export async function exportStudioLayoutPdfChunks(
  document: BuilderDocument,
  input: InstructionPlan,
  options: InstructionPdfOptions & { previewPageIndex?: number } = {},
  createRenderer: (document: BuilderDocument, signal?: AbortSignal) => Promise<InstructionImageRenderer> = createExportInstructionRenderer,
  renderPart = studioPartImage,
): Promise<AsyncIterable<Uint8Array>> {
  const plan = effectiveInstructions({ ...document, instructions: input });
  if (plan.studioLayout) plan.studioLayout = { sourceXml: applyStudioLayout(plan.studioLayout), edits: [] };
  const locale = options.locale ?? "de";
  const axleGuides: AxleGuideCollection = new Map();
  const budget = new PdfPageBudget(options.previewPageIndex === undefined ? options.maxContentPages : undefined);
  const { pages: sourcePages, size, margins, scale, loadImages, styles } =
    studioPages(document, plan, locale, options.previewPageIndex);
  const nodes = studioNodes(plan.studioLayout!.sourceXml);
  const pageNodes = nodes.filter(node => node.name === "Page" && nodes[node.parent ?? -1]?.name === "Pages");
  const globalCallout = nodes.find(node => node.name === "CallOut" && nodes[node.parent ?? -1]?.name === "GlobalStyle");
  const calloutStyle: XmlRecord = globalCallout ? {
    ...nodeRecord(globalCallout),
    ...Object.fromEntries(nodes.filter(node => node.parent === globalCallout.id).map(node => [node.name, nodeRecord(node)])),
  } : {};
  const drawPageArrows = (
    pdf: jsPDF, parent: StudioNode, slot: StudioRect, onlyArrow?: StudioNode,
  ) => {
    for (const arrow of onlyArrow ? [onlyArrow] : studioChildren(parent, nodes, "Arrow")) {
      if (!supportedStudioArrow(arrow, nodes) || arrow.attributes.IsVisible?.toLowerCase() === "false") continue;
      const points = studioVector(arrow.attributes.PointList, 4)!;
      drawStudioArrow(pdf, studioPageArrowPoints(points, slot, scale),
        arrow.attributes.StartStyle ?? "NoHeads", arrow.attributes.EndStyle ?? "TriangleFilled",
        Number(arrow.attributes.Thickness ?? 2), arrow.attributes.Color ?? "0 0 0", scale);
    }
  };
  const drawPageText = (pdf: jsPDF, node: StudioNode, slot: StudioRect) => {
    if (node.attributes.IsVisible?.toLowerCase() === "false") return;
    const rect = studioVector(node.attributes.Rect, 4);
    if (!rect || rect[2] <= 0 || rect[3] <= 0 || !node.attributes.TextValue) return;
    const value = decodeStudioText(node.attributes.TextValue);
    const [x, y, width, height] = studioTextRect(rect, slot);
    const font = studioFont(nodeRecord(node), 14, { rgb: [0, 0, 0], alpha: 1 });
    applyFont(pdf, font, scale, 4, 96);
    drawStyledBox(pdf, x, y, width, height, {
      useBorder: node.attributes.ShowBorder?.toLowerCase() === "true",
      border: parsedColor(node.attributes.BorderColor ?? ""),
      borderThickness: Number(node.attributes.BorderThickness) || 1,
      radius: Number(node.attributes.BorderRadius) || 0,
    }, scale);
    const lines: string[] = pdf.splitTextToSize(value, width);
    const lineHeight = pdf.getFontSize() * 25.4 / 72 * pdf.getLineHeightFactor();
    const align = node.attributes.HAlign?.toLowerCase() === "right" ? "right"
      : node.attributes.HAlign?.toLowerCase() === "center" ? "center" : "left";
    const vertical = node.attributes.VAlign?.toLowerCase();
    const offset = vertical === "bottom" ? Math.max(0, height - lines.length * lineHeight)
      : vertical === "center" ? Math.max(0, (height - lines.length * lineHeight) / 2) : 0;
    withTextOpacity(pdf, font.color, () => pdf.text(lines,
      x + (align === "right" ? width : align === "center" ? width / 2 : 0), y + offset,
      { align, baseline: "top", angle: -(Number(node.attributes.Rotation) || 0) }));
  };
  options.signal?.throwIfAborted();
  const renderer = await createRenderer(document, options.signal);
  try {
    const [top, right, bottom, left] = margins;
    const pdf = new jsPDF({
      unit: "mm",
      format: size,
      orientation: size[0] > size[1] ? "landscape" : "portrait",
      compress: true,
    });
    pdf.setProperties({
      title: `${document.name} – ${translate(locale, "instruction.pdf.studioTitle")}`,
      creator: "BrickBuilder",
    });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentX = left, contentWidth = Math.max(20, pageWidth - left - right);
    const contentHeight = Math.max(30, pageHeight - top - bottom);
    type ExportPage = StudioPdfPage & {
      boms: { node: StudioNode; page: StudioBomPage }[];
      finalModelOverview?: boolean;
      automaticInventoryPage?: StudioBomPage;
    };
    const pages: ExportPage[] = [];
    const seenBomIds = new Set<string>();
    const hasPageContent = (page: StudioPdfPage) => {
      if (page.steps.length || page.images.length || text(page.source.BrickBuilderTitle)) return true;
      const native = pageNodes[page.sourceIndex];
      const parents = new Set([native?.id, ...studioChildren(native, nodes, "Slot").map(slot => slot.id)]);
      return nodes.some(node => node.parent !== undefined && parents.has(node.parent) &&
        ["BOM", "Text", "Arrow"].includes(node.name) &&
        node.attributes.IsVisible?.toLowerCase() !== "false");
    };
    const lastContentIndex = sourcePages.reduce((last, page, index) => hasPageContent(page) ? index : last, -1);
    for (const [sourceIndex, sourcePage] of sourcePages.entries()) {
      options.signal?.throwIfAborted();
      const nativePage = pageNodes[sourcePage.sourceIndex];
      const slots = studioChildren(nativePage, nodes, "Slot");
      // Studio can leave completely empty slots after its final inventory.
      // Retain covers/annotation pages and explicit layout previews, but do
      // not turn these empty trailing placeholders into blank PDF pages.
      if (options.previewPageIndex === undefined && sourceIndex > lastContentIndex) continue;
      const firstPage: ExportPage = { ...sourcePage, boms: [] };
      pages.push(firstPage);
      const boms = [...studioChildren(nativePage, nodes, "BOM"),
        ...slots.flatMap(slot => studioChildren(slot, nodes, "BOM"))];
      for (const bom of boms) {
        if (bom.attributes.IsVisible?.toLowerCase() === "false") continue;
        const id = bom.attributes.id;
        // Studio may persist additional page markers for the same auto-flow list.
        if (id && seenBomIds.has(id)) continue;
        if (id) seenBomIds.add(id);
        const slotIndex = slots.findIndex(slot => slot.id === bom.parent);
        const explicit = sourcePage.slotRects?.[slotIndex];
        const normalized = sourcePage.normalizedSlots?.[slotIndex];
        const inventoryWidth = pageWidth - left - right, inventoryHeight = pageHeight - top - bottom;
        const rect: StudioRect = explicit ? explicit.map(value => value * scale) as StudioRect
          : normalized ? [left + normalized[0] * inventoryWidth, top + normalized[1] * inventoryHeight,
            normalized[2] * inventoryWidth, normalized[3] * inventoryHeight]
            : [left, top, inventoryWidth, inventoryHeight];
        const inventoryPages = planStudioBom(pdf, document, bom, nodes, rect, scale, locale, options.signal);
        firstPage.boms.push({ node: bom, page: inventoryPages[0] });
        for (const page of inventoryPages.slice(1)) {
          pages.push({ ...sourcePage, steps: [], images: [], boms: [{ node: bom, page }] });
        }
      }
      if (boms.length && !firstPage.boms.length && !sourcePage.steps.length && !sourcePage.images.length) {
        pages.splice(pages.indexOf(firstPage), 1);
      }
    }
    if (options.previewPageIndex === undefined) {
      const inventoryPages: ExportPage[] = [];
      const instructionPages: ExportPage[] = [];
      const hasNonBomPageContent = (page: ExportPage) => {
        if (page.steps.length || page.images.length || text(page.source.BrickBuilderTitle)) return true;
        const native = pageNodes[page.sourceIndex];
        const parents = new Set([native?.id, ...studioChildren(native, nodes, "Slot").map(slot => slot.id)]);
        return nodes.some(node => node.parent !== undefined && parents.has(node.parent) &&
          ["Text", "Arrow", "SizeGuide"].includes(node.name) &&
          node.attributes.IsVisible?.toLowerCase() !== "false");
      };
      for (const page of pages) {
        if (page.boms.length) {
          for (const bom of page.boms) {
            inventoryPages.push({ ...page, steps: [], images: [], boms: [bom] });
          }
        }
        if (!page.boms.length || hasNonBomPageContent(page)) {
          instructionPages.push({ ...page, boms: [] });
        }
      }
      const hasSourceInventory = inventoryPages.some(page => page.boms.some(entry => entry.page.cells.length));
      const hasModelParts = studioBomParts(document).length > 0;
      const overviewSource = instructionPages.at(-1) ?? inventoryPages[0] ?? pages.at(-1) ?? sourcePages.at(-1);
      const overview: ExportPage | undefined = hasModelParts && overviewSource
        ? { ...overviewSource, steps: [], images: [], boms: [], finalModelOverview: true }
        : undefined;
      const generatedInventoryPages: ExportPage[] = hasModelParts && !hasSourceInventory && overviewSource
        ? planStudioTotalInventory(pdf, document,
          [contentX, top + 12, contentWidth, Math.max(12, contentHeight - 12)], locale, options.signal)
          .map(page => ({ ...overviewSource, steps: [], images: [], boms: [], automaticInventoryPage: page }))
        : [];
      pages.splice(0, pages.length, ...instructionPages, ...(overview ? [overview] : []),
        ...generatedInventoryPages, ...inventoryPages);
    }
    const progressTotal = Math.min(pages.length, budget.limit);
    options.onProgress?.(0, progressTotal);
    await budget.render(async () => {
    for (const [pageIndex, sourcePage] of pages.entries()) {
      options.signal?.throwIfAborted();
      if (pageIndex) { budget.beforeNextPage(pdf); pdf.addPage(size, size[0] > size[1] ? "landscape" : "portrait"); }
      if (sourcePage.finalModelOverview) {
        drawInstructionOverviewBackground(pdf, pageWidth, pageHeight);
        await drawInstructionOverviewModel(pdf, renderer,
          new Set([...document.bricks.map(part => part.id), ...(document.imported?.instances.map(part => part.id) ?? [])]),
          [left + 5, top + 5, Math.max(10, contentWidth - 10), Math.max(10, contentHeight - 10)],
          options.signal, true);
        await options.onCheckpoint?.(pageIndex + 1, progressTotal);
        options.onProgress?.(pageIndex + 1, progressTotal);
        await yieldPdfExecution();
        continue;
      }
      if (sourcePage.automaticInventoryPage) {
        drawStyledBox(pdf, 0, 0, pageWidth, pageHeight, styles.page, scale);
        pdf.setFont("helvetica", "bold"); pdf.setFontSize(13); pdf.setTextColor(35, 55, 46);
        pdf.text(translate(locale, "instruction.pdf.totalParts"), contentX, top + 7);
        await drawStudioBom(pdf, document, sourcePage.automaticInventoryPage, locale, options.signal, renderPart);
        pdf.setTextColor(0);
        await options.onCheckpoint?.(pageIndex + 1, progressTotal);
        options.onProgress?.(pageIndex + 1, progressTotal);
        await yieldPdfExecution();
        continue;
      }
      const imageData = loadImages(sourcePage);
      drawStyledBox(pdf, 0, 0, pageWidth, pageHeight, styles.page, scale);
      const entries = sourcePage.steps;
      const nativePage = pageNodes[sourcePage.sourceIndex];
      const nativeSteps = studioChildren(nativePage, nodes, "Slot").flatMap(slot => studioChildren(slot, nodes, "Step"));
      const pageObjects: StudioPageObject<() => void | Promise<void>>[] = [];
      const queuePageObject = (node: StudioNode | undefined, draw: () => void | Promise<void>, depth = nativeDepth(node)) => {
        pageObjects.push({ depth, order: node?.id ?? Number.MAX_SAFE_INTEGER, value: draw });
      };
      for (const image of sourcePage.images) {
        const asset = imageData[image.path];
        const [x, y, width, height] = image.rect.map(value => value * scale);
        pageObjects.push({
          depth: image.depth, order: image.order,
          value: () => placeStudioImage(pdf, asset.data, asset.format, [x, y, width, height], image),
        });
      }
      const template = attribute(sourcePage.source, "template");
      const grid = templateGrid(template);
      const autoColumns = Math.max(1, Math.ceil(Math.sqrt(entries.length)));
      const columns = grid?.columns ?? autoColumns;
      const rows = Math.max(grid?.rows ?? 1, Math.ceil(entries.length / columns), 1);
      const gapX = Math.min(styles.stepSpacing?.[0] ?? 4, contentWidth / (columns + 1));
      const gapY = Math.min(styles.stepSpacing?.[1] ?? 4, contentHeight / (rows + 1));
      const autoCellWidth = (contentWidth - gapX * (columns - 1)) / columns;
      const autoCellHeight = (contentHeight - gapY * (rows - 1)) / rows;
      const pageTitle = text(sourcePage.source.BrickBuilderTitle);
      if (pageTitle) {
        applyFont(pdf, styles.pageTitle, scale, 8, 60);
        withTextOpacity(pdf, styles.pageTitle.color,
          () => pdf.text(pageTitle, contentX, top + 5, { maxWidth: contentWidth }));
      }

      for (const [cellIndex, entry] of entries.entries()) {
        options.signal?.throwIfAborted();
        const step = entry.planStep;
        const built = new Set(plan.steps.slice(0, entry.planIndex + 1).flatMap(previous => previous.partIds));
        const scope = step.sourceAssembly;
        const visible = scope?.length && document.imported
          ? new Set(document.imported.instances.filter(part => built.has(part.id) &&
            scope.every((value, index) => part.sourceOccurrence?.[index] === value)).map(part => part.id))
          : built;
        const col = cellIndex % columns, row = Math.floor(cellIndex / columns);
        const normalized = sourcePage.normalizedSlots?.[cellIndex];
        const slotRect = sourcePage.slotRects?.[cellIndex] ?? (normalized ? [
          (contentX + normalized[0] * contentWidth + (normalized[0] > 0 ? gapX / 2 : 0)) / scale,
          (top + normalized[1] * contentHeight + (normalized[1] > 0 ? gapY / 2 : 0)) / scale,
          (normalized[2] * contentWidth - (normalized[0] > 0 ? gapX / 2 : 0) -
            (normalized[0] + normalized[2] < 0.99999 ? gapX / 2 : 0)) / scale,
          (normalized[3] * contentHeight - (normalized[1] > 0 ? gapY / 2 : 0) -
            (normalized[1] + normalized[3] < 0.99999 ? gapY / 2 : 0)) / scale,
        ] : undefined);
        const x = slotRect ? slotRect[0] * scale : contentX + col * (autoCellWidth + gapX);
        const y = slotRect ? slotRect[1] * scale : top + row * (autoCellHeight + gapY) + (pageTitle ? 8 : 0);
        const cellWidth = slotRect ? slotRect[2] * scale : autoCellWidth;
        const cellHeight = slotRect ? slotRect[3] * scale : autoCellHeight;
        const separators = styles.separators;
        if (separators && (sourcePage.normalizedSlots || grid)) {
          const color = separators.color ?? { rgb: [0, 0, 0] as [number, number, number], alpha: 1 };
          pdf.setDrawColor(...color.rgb);
          pdf.setLineWidth(separators.thickness * scale);
          if (separators.columns && x + cellWidth < contentX + contentWidth - 0.01) {
            pdf.line(x + cellWidth + gapX / 2, y, x + cellWidth + gapX / 2, y + cellHeight);
          }
          if (separators.rows && y + cellHeight < top + contentHeight - 0.01) {
            pdf.line(x, y + cellHeight + gapY / 2, x + cellWidth, y + cellHeight + gapY / 2);
          }
        }
        const stepNode = entry.source;
        const showNumber = styles.showStepNumber && attribute(stepNode, "IsVisibleStepNumber").toLowerCase() !== "false";
        const showParts = styles.showPartsList && attribute(stepNode, "IsVisiblePartsList").toLowerCase() !== "false";
        const showCallouts = styles.showSubmodelPreview && attribute(stepNode, "IsVisibleSubModelPreview").toLowerCase() !== "false";
        const stepNumber = entry.displayNumber;
        const previewHeight = cellHeight - (!slotRect && pageTitle ? 8 : 0);
        const previewY = y;
        const imageY = previewY;
        const nativeStep = nativeSteps[cellIndex];
        const nativeCallouts = nativeStep ? studioChildren(nativeStep, nodes, "CallOut") : [];
        const calloutPartIds: string[] = [];
        for (const wrapper of nativeCallouts) {
          for (const item of studioChildren(wrapper, nodes, "CallOutItemData")) {
            for (const callout of studioChildren(item, nodes, "CallOutStepItemData")) {
              const source = studioChildren(callout, nodes, "Step")[0];
              const sourceIndex = Number(source?.attributes.SerializedIndex);
              const calloutStep = plan.steps.find((step, index) => (step.sourceIndex ?? index) === sourceIndex);
              if (calloutStep) calloutPartIds.push(...calloutStep.partIds);
            }
          }
        }
        const partsStep = { ...step, partIds: [...new Set([...step.partIds, ...calloutPartIds])] };
        if (options.previewPageIndex === undefined) {
          const slotNode = nativeStep?.parent === undefined ? undefined : nodes[nativeStep.parent];
          const existingGuides = [
            ...studioChildren(nativePage, nodes, "SizeGuide"),
            ...(slotNode ? studioChildren(slotNode, nodes, "SizeGuide") : []),
          ];
          collectAxleGuides(axleGuides, document, instructionHighlightIds(document, partsStep),
            translate(locale, "instruction.pdf.axlePageStep", { page: pageIndex + 1, step: stepNumber }),
            nativeAxleGuideReferences(existingGuides));
        }
        const newParts = instructionHighlightIds(document, partsStep);
        const hasEarlierParts = [...visible].some(id => !newParts.has(id));
        const highlightEnabled = options.highlight ?? false;
        const fadeEnabled = options.fadePreviousParts ?? false;
        const highlightIds = (highlightEnabled || fadeEnabled) && hasEarlierParts ? newParts : undefined;
        const showNativeCallouts = attribute(calloutStyle, "IsVisible").toLowerCase() !== "false" &&
          attribute(stepNode, "IsVisibleCallOut").toLowerCase() !== "false";
        const slot: StudioRect = [x, imageY, cellWidth, previewHeight];
        const partGroups = instructionPartGroups(document, partsStep.partIds);
        const [partsPadLeft, partsPadRight, partsPadBottom, partsPadTop] = paddingOf(styles.partsList, scale);
        const minimumPartsWidth = Math.min(cellWidth * 0.6,
          Math.max(32 + partsPadLeft + partsPadRight,
            partGroups.length * 32 + Math.max(0, partGroups.length - 1) + partsPadLeft + partsPadRight));
        const minimumPartsHeight = Math.min(previewHeight * 0.45, 34 + partsPadBottom + partsPadTop);
        const components = nativeComponentRects(entry, slot, partGroups.length, scale,
          styles.stepNumber.size ?? 18, styles.partsList);
        const partsRect = components?.parts ?? partListRect(entry.placements.PartsList,
          showNumber ? entry.placements.StepNumber : undefined, ...slot, scale, minimumPartsWidth, minimumPartsHeight);
        const numberRect = components?.number ?? componentRect(entry.placements.StepNumber, ...slot, scale);
        const occupied: StudioRect[] = [];
        if (showParts) occupied.push(partsRect);
        if (showNumber) {
          const [nx, ny, nw, nh] = numberRect;
          occupied.push([nx, ny, nw, components ? nh : Math.min(9, previewHeight)]);
        }
        const modelPreview = nativeStep && studioChildren(nativeStep, nodes, "StepPreview")[0];
        const sourceFrame = studioFrameHeight(modelPreview?.attributes, previewHeight, pageHeight);
        if (showNativeCallouts && !sourceFrame) for (const wrapper of nativeCallouts) {
          if (!supportedStudioCallout(wrapper, nodes) || wrapper.attributes.IsVisible?.toLowerCase() === "false") continue;
          for (const item of studioChildren(wrapper, nodes, "CallOutItemData")) {
            if (item.attributes.IsVisible?.toLowerCase() !== "false") {
              occupied.push(studioCalloutRect(studioVector(item.attributes.Rect, 4)!, slot));
            }
          }
        }
        const [modelX, modelY, modelWidth, modelHeight] = studioModelRect(slot, occupied);
        let projectedParts: ProjectedPartBounds = new Map();
        let modelMirrored = false;
        let modelImageRect: StudioRect = [modelX, modelY, modelWidth, modelHeight];
        queuePageObject(modelPreview ?? nativeStep, async () => {
          const modelArrows = nativeStep ? studioBufferExchangeArrows(nativeStep, nodes, true) : [];
          const cameraStep = studioPdfStep(step, modelPreview?.attributes);
          const renderStep = scope?.length && !step.camera
            ? studioCalloutStep(document, cameraStep, [...visible], scope) : cameraStep;
          const data = await renderInstructionImage(renderer, visible, renderStep, highlightIds, modelWidth / modelHeight,
            modelArrows, step.camera ? undefined : studioFrameHeight(modelPreview?.attributes, modelHeight, pageHeight),
            { silhouetteHighlight: true, studioEdges: true, studioDarkPartLift: true,
              highlightNewParts: highlightEnabled, fadePreviousParts: fadeEnabled,
              ...(nativeCallouts.length ? { onPartBounds: (bounds: ProjectedPartBounds) => { projectedParts = bounds; } } : {}) });
          const info = pdf.getImageProperties(data);
          const ratio = Math.min(modelWidth / info.width, modelHeight / info.height);
          modelImageRect = [modelX + (modelWidth - info.width * ratio) / 2,
            modelY + (modelHeight - info.height * ratio) / 2, info.width * ratio, info.height * ratio];
          modelMirrored = renderStep !== step;
          fitImage(data, modelX, modelY, modelWidth, modelHeight, pdf, modelMirrored);
        });
        const resolvedStepNumber = Number.isFinite(stepNumber) ? stepNumber : entry.planIndex + 1;
        if (showParts) {
          const [partsX, partsY, partsWidth, partsHeight] = partsRect;
          await renderStudioPartList(pdf, document, partsStep, partsX, partsY, partsWidth, partsHeight,
            styles.partsList, styles.unitScale, locale, options.signal, renderPart);
        }
        if (showNumber) {
          renderStepNumber(pdf, resolvedStepNumber,
            [numberRect[0], numberRect[1], Math.max(10, numberRect[2] - 4), numberRect[3]],
            styles.stepNumber, scale);
        }
        const callouts = step.callouts ?? [];
        if (showCallouts && callouts.length && !nativeCallouts.some(node => supportedStudioCallout(node, nodes))) {
          const [calloutX, calloutY, calloutWidth, calloutHeight] = componentRect(
            entry.placements.SubModelPreview ?? entry.placements.SubmodelPreview, x, imageY, cellWidth, previewHeight, scale,
          );
          const modelOrder = modelPreview?.id ?? nativeStep?.id ?? stepNode.id;
          queuePageObject(modelPreview ?? nativeStep, async () => {
            const count = Math.min(callouts.length, 4);
            const [paddingLeft, paddingRight, paddingBottom, paddingTop] = paddingOf(styles.callout, scale);
            for (let calloutIndex = 0; calloutIndex < count; calloutIndex++) {
              const col = calloutIndex % 2, row = Math.floor(calloutIndex / 2);
              const thumbWidth = calloutWidth / 2, thumbHeight = calloutHeight / 2;
              const thumb = await exportInstructionCalloutImage(document, callouts[calloutIndex], renderer, options.signal);
              options.signal?.throwIfAborted();
              const thumbX = calloutX + col * thumbWidth, thumbY = calloutY + row * thumbHeight;
              drawStyledBox(pdf, thumbX, thumbY, thumbWidth, thumbHeight, styles.callout, scale);
              fitImage(thumb, thumbX + paddingLeft, thumbY + paddingTop,
                Math.max(1, thumbWidth - paddingLeft - paddingRight),
                Math.max(1, thumbHeight - paddingTop - paddingBottom), pdf);
              const multiplier = callouts[calloutIndex].occurrence.length;
              if (styles.showCalloutMultiplier && multiplier > 1) {
                const font = styles.calloutMultiplier;
                applyFont(pdf, font, scale, 5, 60);
                withTextOpacity(pdf, font.color, () =>
                  pdf.text(`${multiplier}×`, thumbX + thumbWidth - 2, thumbY + thumbHeight - 2, { align: "right" }));
              }
            }
            if (callouts.length > count) {
              pdf.setFont("helvetica", "bold"); pdf.setFontSize(6); pdf.setTextColor(35, 55, 46);
              pdf.text(`+${callouts.length - count}`, calloutX + calloutWidth - 2, calloutY + calloutHeight - 2, { align: "right" });
            }
          }, 0);
          pageObjects[pageObjects.length - 1].order = modelOrder + 0.5;
        }
        if (showNativeCallouts) {
          for (const wrapper of nativeCallouts) {
            for (const item of studioChildren(wrapper, nodes, "CallOutItemData")) {
              queuePageObject(item, () => renderNativeCallouts(pdf, wrapper, nodes,
                [x, imageY, cellWidth, previewHeight], document, plan, renderer, calloutStyle, scale, locale,
                options.signal, item, options.highlight, options.fadePreviousParts));
              for (const arrow of studioChildren(item, nodes, "CallOutArrowItemData")) {
                queuePageObject(arrow, () => {
                  const ids = studioChildren(item, nodes, "CallOutStepItemData").flatMap(entry => {
                    const source = studioChildren(entry, nodes, "Step")[0];
                    return plan.steps.find((part, index) => (part.sourceIndex ?? index) ===
                      Number(source?.attributes.SerializedIndex))?.partIds ?? [];
                  });
                  renderNativeCalloutArrow(pdf, wrapper, item, arrow,
                    nodes, [x, imageY, cellWidth, previewHeight], calloutStyle, scale,
                    studioCalloutTarget(ids, projectedParts, modelImageRect, modelMirrored));
                });
              }
            }
          }
        }
        if (nativeStep?.parent !== undefined) {
          const slotNode = nodes[nativeStep.parent];
          for (const arrow of studioChildren(slotNode, nodes, "Arrow")) {
            queuePageObject(arrow, () => drawPageArrows(pdf, slotNode, slot, arrow));
          }
          for (const node of studioChildren(slotNode, nodes, "Text")) {
            queuePageObject(node, () => drawPageText(pdf, node, slot));
          }
          for (const node of studioChildren(slotNode, nodes, "SizeGuide")) {
            queuePageObject(node, () => drawStudioSizeGuide(pdf, document, node, [contentX, top, contentWidth, contentHeight], locale));
          }
        }
      }
      for (const arrow of studioChildren(nativePage, nodes, "Arrow")) {
        queuePageObject(arrow, () => drawPageArrows(pdf, nativePage, [0, 0, pageWidth, pageHeight], arrow));
      }
      for (const node of studioChildren(nativePage, nodes, "Text")) {
        queuePageObject(node, () => drawPageText(pdf, node, [0, 0, pageWidth, pageHeight]));
      }
      for (const node of studioChildren(nativePage, nodes, "SizeGuide")) {
        queuePageObject(node, () => drawStudioSizeGuide(pdf, document, node, [contentX, top, contentWidth, contentHeight], locale));
      }
      for (const bom of sourcePage.boms) {
        queuePageObject(bom.node, () => drawStudioBom(pdf, document, bom.page, locale, options.signal, renderPart));
      }
      for (const { value: draw } of orderStudioPageObjects(pageObjects)) {
        options.signal?.throwIfAborted();
        await draw();
      }
      await options.onCheckpoint?.(pageIndex + 1, progressTotal);
      options.onProgress?.(pageIndex + 1, progressTotal);
      await yieldPdfExecution();
    }
    });
    pdf.setPage(pdf.getNumberOfPages());
    if (!budget.truncated) await budget.render(async () => {
      await appendAxleGuidePages(pdf, document, axleGuides, locale, options.signal, () => budget.beforeNextPage(pdf));
    });
    if (options.previewPageIndex === undefined) {
      appendSavedCredits(pdf, document.imported?.resources ?? {},
        document.imported?.legalDocuments ?? [], locale);
    }
    budget.appendNotice(pdf, locale, options.signal);
    if (options.previewPageIndex === undefined && !options.omitBranding) {
      const count = pdf.getNumberOfPages();
      for (let page = 1; page <= count; page++) {
        pdf.setPage(page);
        await drawInstructionPdfFooter(pdf, translate(locale, "instruction.pdf.generatedWithBrickBuilder"), bottom);
      }
    }
    options.signal?.throwIfAborted();
    return instructionPdfChunks(pdf, options.signal);
  } finally {
    renderer.dispose();
  }
}

export function hasStudioPdfLayout(document: BuilderDocument, plan: InstructionPlan): boolean {
  if (document.imported?.format !== "io" || !plan.studioLayout) return false;
  try {
    const mappedSteps = new Set(plan.steps.map((step, index) => step.sourceIndex ?? index));
    return inspectStudioLayout(plan.studioLayout).pages.some(page =>
      page.steps.some(stepIndex => mappedSteps.has(stepIndex)),
    );
  } catch {
    return false;
  }
}
