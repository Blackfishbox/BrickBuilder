// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createEmptyDocument } from "../editor/model";
import { parseLDraw } from "../formats/ldraw/parser";
import { I18nProvider, LANGUAGE_STORAGE_KEY, useI18n } from "../../i18n/I18nProvider";
import type { Locale } from "../../i18n/messages";
import { readStudioInstructions } from "./studio";
import { sourceInstructionPlan } from "./model";
import { exportInstructionPDF } from "./pdf";
import { exportStudioLayoutPDF } from "./studio-pdf";
import type { InstructionImageRenderer } from "./render";

const sourceText = [
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat",
  "0 STEP",
  "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  "0 STEP",
].join("\n");
const image = `data:image/png;base64,${readFileSync("public/icons/brickbuilder-512.png").toString("base64")}`;

function createStudioDocument(studioTextValue = "Studio text — do not translate", pageNotes?: string[]) {
  const imported = {
    version: 1 as const,
    format: "io" as const,
    sourceName: "language-test.io",
    sourceText,
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  const document = createEmptyDocument("Language test");
  document.imported = imported;
  const sourcePlan = sourceInstructionPlan(imported);
  const notesByPage = pageNotes ?? sourcePlan.steps.map(() => "Imported Studio note — keep this wording.");
  const pages = sourcePlan.steps.map((_, index) => `<Page template="OneByTwo">
    <BrickBuilderTitle>Imported Studio title — unchanged</BrickBuilderTitle>
    <BrickBuilderNotes>${notesByPage[index]}</BrickBuilderNotes>
    <Slot Rect="0 0 200 100"><Step SerializedIndex="${index}"/></Slot>
    ${index === 0 ? `<Text Rect="0 0 80 10" TextValue="${studioTextValue}"/>` : ""}
  </Page>`).join("");
  const xml = `<Instruction><GlobalSetting>
    <PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit><Margins>5 5 5 5</Margins></PageSetup>
    <GlobalStyle><StepNumber IsVisible="False"/><PartsList IsVisible="False"/>
    <SubModelPreview IsVisible="False"/></GlobalStyle></GlobalSetting>
    <Pages>${pages}</Pages></Instruction>`;
  document.instructions = readStudioInstructions(xml, sourcePlan);
  return document;
}

async function readPdfText(bytes: Uint8Array): Promise<string> {
  return (await readPdfPages(bytes)).join(" ");
}

async function readPdfPages(bytes: Uint8Array): Promise<string[]> {
  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      return content.items.filter((item): item is typeof item & { str: string } => "str" in item)
        .map(item => item.str).join(" ");
    }));
  } finally {
    await loadingTask.destroy();
  }
}

function LocaleProbe({ onLocale }: { onLocale: (locale: Locale) => void }) {
  const { locale } = useI18n();
  onLocale(locale);
  return null;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");

function setBrowserLanguage(language: string) {
  Object.defineProperty(navigator, "language", { configurable: true, value: language });
  Object.defineProperty(navigator, "languages", { configurable: true, value: [language] });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  localStorage.clear();
  if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
  else Reflect.deleteProperty(navigator, "language");
  if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
  else Reflect.deleteProperty(navigator, "languages");
});

it.each([
  ["German browser preference", "de-DE", undefined, "de", "Anleitung gerendert mit BrickBuilder"],
  ["non-German browser preference", "fr-FR", undefined, "en", "Instructions rendered with BrickBuilder"],
  ["saved German choice", "en-US", "de", "de", "Anleitung gerendert mit BrickBuilder"],
  ["saved English choice", "de-DE", "en", "en", "Instructions rendered with BrickBuilder"],
] as const)("uses the %s language in normal and Studio PDFs", async (_scenario, browserLanguage, savedLocale, expectedLocale, expectedText) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setBrowserLanguage(browserLanguage);
  if (savedLocale) localStorage.setItem(LANGUAGE_STORAGE_KEY, savedLocale);
  else localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  let locale: Locale | undefined;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <I18nProvider><LocaleProbe onLocale={value => { locale = value; }} /></I18nProvider>,
  ));

  expect(locale).toBe(expectedLocale);
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe(savedLocale ?? null);

  const modelDocument = createStudioDocument();
  const renderer: InstructionImageRenderer = { image: () => image, dispose: () => {} };
  const renderPart = async () => image;
  const normalPdf = await exportInstructionPDF(
    modelDocument, modelDocument.instructions!, { locale }, async () => renderer, renderPart,
  );
  const studioPdf = await exportStudioLayoutPDF(
    modelDocument, modelDocument.instructions!, { locale }, async () => renderer, renderPart,
  );

  const normalText = await readPdfText(normalPdf);
  const studioText = await readPdfText(studioPdf);
  expect(normalText).toContain(expectedText);
  expect(studioText).toContain(expectedText);
  expect(normalText).toContain("Imported Studio note — keep this wording.");
  expect(studioText).toContain("Imported Studio title — unchanged");
  expect(studioText).toContain("Studio text — do not translate");
});

it.each(["en", "de"] as const)("keeps imported Studio page notes on their source steps in %s PDFs", async locale => {
  const notes = ["Page one: place the base.", "Page two: add the top brick."];
  const modelDocument = createStudioDocument(undefined, notes);
  const steps = modelDocument.instructions!.steps;
  expect(steps.map(step => step.notes)).toEqual(notes);

  const renderer: InstructionImageRenderer = { image: () => image, dispose: () => {} };
  const pdf = await exportInstructionPDF(
    modelDocument, modelDocument.instructions!, { locale }, async () => renderer, async () => image,
  );
  const pages = await readPdfPages(pdf);

  expect(pages[0]).toContain(notes[0]);
  expect(pages[0]).not.toContain(notes[1]);
  expect(pages[1]).toContain(notes[1]);
  expect(pages[1]).not.toContain(notes[0]);
});

it("decodes valid Studio text escapes while preserving literal and malformed percent sequences", async () => {
  const modelDocument = createStudioDocument("Gr%C3%BC%C3%9Fe%20-%20100%25%20-%20bad%2G%");
  const renderer: InstructionImageRenderer = { image: () => image, dispose: () => {} };
  const studioPdf = await exportStudioLayoutPDF(
    modelDocument, modelDocument.instructions!, {}, async () => renderer, async () => image,
  );

  expect(await readPdfText(studioPdf)).toContain("Grüße - 100% - bad%2G%");
});
