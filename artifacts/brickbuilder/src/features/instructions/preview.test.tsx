// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createEmptyDocument, type BuilderDocument } from "../editor/model";
const premium = vi.hoisted(() => ({ active: false }));
const resume = vi.hoisted(() => ({
  native: false,
  ids: new Set<string>(),
  checks: new Map<string, () => Promise<boolean>>(),
}));
vi.mock("../premium/usePremium", () => ({ usePremium: () => premium }));
vi.mock("../../platform/pdf-resume-cache", () => ({
  supportsPdfResume: () => resume.native,
  hasPdfResumeCache: (id: string) => resume.checks.get(id)?.() ?? Promise.resolve(resume.ids.has(id)),
}));
import { LANGUAGE_STORAGE_KEY } from "../../i18n/I18nProvider";
import InstructionsPanel from "./InstructionsPanel";
import { generateAutomaticInstructionSteps } from "./auto-generate";
import { sourceInstructionPlan, updateInstructions } from "./model";
import { instructionPlanSchema } from "./types";
import type { InstructionPlan } from "./types";
import { parseLDraw } from "../formats/ldraw/parser";
import { ANDROID_BACK_EVENT, installAndroidBackNavigation } from "../../platform/android-back";
import { readStudioInstructions } from "./studio";
import {
  DEFAULT_INSTRUCTION_PHI,
  DEFAULT_INSTRUCTION_THETA,
  instructionRotationFromCameraPose,
} from "../engine/instruction-camera";

const { preview } = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock("../engine/BuilderCanvas", () => ({ default: (props: unknown) => { preview(props); return null; } }));
vi.mock("./StudioLayoutEditor", () => ({ default: () => <div data-testid="mock-studio-layout-editor" /> }));
vi.mock("./StepPartsBox", () => ({ default: () => <div data-testid="mock-instructions-parts-box" /> }));
vi.mock("./auto-generate", async importOriginal => {
  const actual = await importOriginal<typeof import("./auto-generate")>();
  return {
    ...actual,
    generateAutomaticInstructionSteps: vi.fn(actual.generateAutomaticInstructionSteps),
  };
});

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;

const openPdf = () => act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());

function documentWithInstructionSteps(count: number): BuilderDocument {
  const source = createEmptyDocument("Step navigation");
  source.instructions = {
    version: 1, edited: true, source: "manual", warnings: [],
    steps: Array.from({ length: count }, (_, index) => ({
      id: `step-${index + 1}`, title: `Step ${index + 1}`, notes: "", partIds: [],
    })),
  };
  return source;
}

it("uses Android back to close the help and PDF dialogs before leaving the instruction view", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("Synthetic back navigation");
  source.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const close = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const uninstall = installAndroidBackNavigation();
  const back = () => {
    const event = new Event(ANDROID_BACK_EVENT, { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  try {
    act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={close} onExportPDF={async () => {}} />));
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-help"]')!.click());
    expect(document.querySelector('[data-testid="dialog-instructions-help"]')).not.toBeNull();
    expect(back()).toBe(true);
    expect(document.querySelector('[data-testid="dialog-instructions-help"]')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    openPdf();
    expect(document.querySelector('[data-testid="dialog-instructions-pdf"]')).not.toBeNull();
    expect(back()).toBe(true);
    expect(document.querySelector('[data-testid="dialog-instructions-pdf"]')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="panel-instructions"]')).not.toBeNull();
    expect(back()).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  } finally { uninstall(); }
});
afterEach(() => {
  resume.native = false; resume.ids.clear(); resume.checks.clear();
  if (root) act(() => root!.unmount());
  host?.remove(); localStorage.clear(); vi.unstubAllGlobals(); vi.clearAllMocks();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
});

it("keeps the export switches per project across an app restart", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = { ...createEmptyDocument("Export switches"), bricks: [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }] } as BuilderDocument;
  const pressed = () => ["highlight", "fade"].map(name =>
    document.querySelector(`[data-testid="button-instructions-${name}"]`)!.getAttribute("aria-checked"));
  const open = (project: BuilderDocument) => {
    if (root) act(() => root!.unmount());
    host?.remove();
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    act(() => root!.render(<InstructionsPanel document={project} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  };
  open(source);
  openPdf();
  for (const name of ["highlight", "fade"]) {
    act(() => document.querySelector<HTMLButtonElement>(`[data-testid="button-instructions-${name}"]`)!.click());
  }
  open(source);
  openPdf();
  expect(pressed()).toEqual(["true", "true"]);
  open({ ...createEmptyDocument("Other project"), bricks: source.bricks });
  openPdf();
  expect(pressed()).toEqual(["false", "false"]);
});

it("does not show joint pose controls in the instruction view", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("No joint pose panel");
  source.bricks = [{ id: "manual-part", type: "brick-2x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = {
    version: 1, edited: true, source: "manual", warnings: [],
    steps: [{ id: "manual-step", title: "Step 1", notes: "", partIds: ["manual-part"] }],
  };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));
  expect(host.querySelector('[data-testid="card-instructions-joint-poses"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-capture-joint-poses"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-clear-joint-poses"]')).toBeNull();
});

it("renders the instruction 3D preview without the tap switch or connector overlays", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("Non-interactive instruction preview");
  source.bricks = [{ id: "preview-part", type: "brick-2x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = {
    version: 1, edited: true, source: "manual", warnings: [],
    steps: [{ id: "preview-step", title: "Step 1", notes: "", partIds: ["preview-part"] }],
  };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));
  expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({
    toolMode: "view",
    showViewTapToggle: false,
    hideConnections: true,
    showConstructionControls: false,
  }));
});

it("highlights checked native and imported parts without changing their steps", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("Instruction checkbox highlights");
  source.bricks = [
    { id: "native-part", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "native-next", type: "brick-1x2", color: "#00ff00", x: 0, y: 1, z: 0, rotation: 0 },
  ];
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat",
  ].join("\n");
  source.imported = {
    version: 1, format: "ldr", sourceName: "Instruction checkbox highlights",
    originalBytes: [], sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  const importedIds = source.imported.instances.map(instance => instance.id);
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Step 1", notes: "", partIds: ["native-part", importedIds[0]!] },
    { id: "step-two", title: "Step 2", notes: "", partIds: ["native-next", importedIds[1]!] },
  ] };
  const onChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={onChange}
    onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());

  const checkbox = (id: string) => host.querySelector<HTMLInputElement>(`[data-testid="checkbox-instructions-part-${id}"]`)!;
  for (const id of ["native-next", importedIds[1]!]) act(() => checkbox(id).click());
  const props = () => preview.mock.lastCall![0] as {
    instructionSelectionIds?: ReadonlySet<string>;
    selectedIds?: readonly string[];
    showViewTapToggle?: boolean;
    hideConnections?: boolean;
    bricks: { id: string }[];
    imported?: { instances: { id: string }[] };
  };
  expect(props().instructionSelectionIds).toEqual(new Set(["native-next", importedIds[1]!]));
  expect(props().selectedIds).toBeUndefined();
  expect(props().showViewTapToggle).toBe(false);
  expect(props().hideConnections).toBe(true);
  expect(props().bricks.map(part => part.id).sort()).toEqual(["native-next", "native-part"]);
  expect(props().imported?.instances.map(instance => instance.id).sort()).toEqual([...importedIds].sort());
  expect(onChange).not.toHaveBeenCalled();

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-clear-selection"]')!.click());
  expect(props().instructionSelectionIds).toEqual(new Set());
  expect(props().bricks.map(part => part.id)).toEqual(["native-part"]);
  expect(props().imported?.instances.map(instance => instance.id)).toEqual([importedIds[0]]);
  expect(onChange).not.toHaveBeenCalled();

  for (const id of ["native-next", importedIds[1]!]) act(() => checkbox(id).click());
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  expect(props().instructionSelectionIds).toEqual(new Set(["native-next", importedIds[1]!]));
  expect(onChange).not.toHaveBeenCalled();

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-clear-selection"]')!.click());
  expect(props().instructionSelectionIds).toEqual(new Set());
  expect(onChange).not.toHaveBeenCalled();
});

it("selects parts tapped in the 3D view and brings their rows into sight", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument("Tap to select");
  source.bricks = Array.from({ length: 200 }, (_, index) => ({
    id: `part-${index}`, type: "brick-1x2" as const, color: "#ff0000", x: index * 2, y: 0, z: 0, rotation: 0 }));
  const ids = source.bricks.map(part => part.id);
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Step 1", notes: "", partIds: ids.slice(0, 190) },
    { id: "step-two", title: "Step 2", notes: "", partIds: ids.slice(190) },
  ] };
  const onChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={onChange} onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  const props = () => preview.mock.lastCall![0] as {
    onViewPartTap(id: string): void; instructionSelectionIds: ReadonlySet<string>; automaticStepIds?: string[]; bricks: unknown[];
  };
  const row = (id: string) => host.querySelector(`[data-part-row="${id}"]`);
  const scope = () => host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute("data-testid");
  const bricks = props().bricks;

  act(() => props().onViewPartTap("part-195"));
  expect(props().instructionSelectionIds).toEqual(new Set(["part-195"]));
  expect(scope()).toBe("tab-instructions-step-parts");
  // The model on screen and the camera stay as they are.
  expect(props().bricks).toBe(bricks);
  expect(props().automaticStepIds).toBeUndefined();

  // A part of an earlier step is only in the full list; rows before its page are not drawn.
  const list = host.querySelector<HTMLElement>(".ins-side")!;
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this === list ? { top: 100, height: 300 }
      : this.className === "ins-selbar" ? { top: 300, height: 100 } : { top: 700, height: 40 }) as DOMRect;
  });
  act(() => props().onViewPartTap("part-130"));
  rect.mockRestore();
  expect(list.scrollTop).toBe(520);
  expect(scope()).toBe("tab-instructions-all-parts");
  expect(row("part-130")!.classList.contains("is-selected")).toBe(true);
  expect(row("part-119")).toBeNull();
  expect(host.querySelectorAll("[data-part-row]")).toHaveLength(60);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-earlier-parts"]')!.click());
  expect(row("part-119")).not.toBeNull();

  act(() => props().onViewPartTap("part-130"));
  expect(props().instructionSelectionIds).toEqual(new Set(["part-195"]));
  expect(onChange).not.toHaveBeenCalled();
});

it("clears checked parts when switching to a document with matching part IDs", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = createEmptyDocument("First instruction model");
  first.bricks = [
    { id: "base", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "shared-part", type: "brick-1x2", color: "#00ff00", x: 0, y: 1, z: 0, rotation: 0 },
  ];
  first.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "first-step", title: "Step 1", notes: "", partIds: ["base"] },
    { id: "second-step", title: "Step 2", notes: "", partIds: ["shared-part"] },
  ] };
  const second = createEmptyDocument("Second instruction model");
  second.bricks = [...first.bricks];
  second.instructions = { ...first.instructions, steps: first.instructions.steps.map(step => ({ ...step })) };

  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={first} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const sharedCheckbox = () => host.querySelector<HTMLInputElement>('[data-testid="checkbox-instructions-part-shared-part"]')!;
  act(() => sharedCheckbox().click());
  expect(sharedCheckbox().checked).toBe(true);
  expect(host.querySelector('[data-testid="button-instructions-assign-selected"]')).not.toBeNull();

  act(() => root!.render(<InstructionsPanel document={second} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const previewProps = preview.mock.lastCall![0] as {
    instructionSelectionIds?: ReadonlySet<string>;
    bricks: { id: string }[];
  };
  expect(sharedCheckbox().checked).toBe(false);
  expect(host.querySelector('[data-testid="button-instructions-assign-selected"]')).toBeNull();
  expect(previewProps.instructionSelectionIds).toEqual(new Set());
  expect(previewProps.bricks.map(part => part.id)).toEqual(["base"]);
});

it("resets the instruction list and step when switching documents while filtered and paged", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const makeDocument = (name: string) => {
    const source = createEmptyDocument(name);
    source.bricks = Array.from({ length: 125 }, (_, index) => ({
      id: `part-${index}`,
      type: "brick-1x2" as const,
      color: "#ff0000",
      x: index * 2,
      y: 0,
      z: 0,
      rotation: 0,
    }));
    source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
      { id: "step-one", title: "Step 1", notes: "", partIds: source.bricks.slice(0, 65).map(part => part.id) },
      { id: "step-two", title: "Step 2", notes: "", partIds: source.bricks.slice(65).map(part => part.id) },
    ] };
    return source;
  };
  const first = makeDocument("First paged instruction model");
  const second = makeDocument("Second paged instruction model");
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={first} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const search = host.querySelector<HTMLInputElement>('[data-testid="input-instructions-part-search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "brick");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-more-parts"]')!.click());
  expect(host.querySelectorAll(".ins-list input[type=checkbox]")).toHaveLength(120);
  expect(host.querySelector<HTMLInputElement>('[data-testid="input-instructions-step-number"]')?.value).toBe("2");

  act(() => root!.render(<InstructionsPanel document={second} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));

  expect(host.querySelector<HTMLInputElement>('[data-testid="input-instructions-part-search"]')?.value).toBe("");
  expect(host.querySelector('[data-testid="tab-instructions-step-parts"]')?.getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector('[data-testid="tab-instructions-all-parts"]')?.getAttribute("aria-selected")).toBe("false");
  expect(host.querySelector<HTMLInputElement>('[data-testid="input-instructions-step-number"]')?.value).toBe("1");
  expect(host.querySelectorAll(".ins-list input[type=checkbox]")).toHaveLength(60);
  expect(host.querySelector('[data-testid="button-instructions-more-parts"]')).not.toBeNull();
});

it("keeps restart consent specific to each cached Android project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resume.native = true;
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument("Synthetic resume controls");
  source.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  resume.ids.add(source.id);
  const save = vi.fn(async (..._args: unknown[]) => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  openPdf();
  const restart = document.querySelector<HTMLInputElement>('[data-testid="checkbox-instructions-restart-export"]')!;
  expect(restart).not.toBeNull();
  expect(restart.checked).toBe(false);
  expect(restart.parentElement?.textContent).toContain(
    "Start this project's next PDF export from scratch and discard its saved rendering progress",
  );
  act(() => restart.click());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![6]).toBe(true);
  const other = { ...source, id: "another-model" };
  resume.ids.add(other.id);
  await act(async () => root!.render(<InstructionsPanel document={other} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  openPdf();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();
  const otherRestart = document.querySelector<HTMLInputElement>('[data-testid="checkbox-instructions-restart-export"]')!;
  expect(otherRestart.checked).toBe(false);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  await act(async () => root!.render(<InstructionsPanel document={other} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  expect(document.querySelector('[data-testid="checkbox-instructions-restart-export"]')?.parentElement?.textContent).toContain(
    "Den nächsten PDF-Export dieses Projekts von vorne beginnen und den gespeicherten Renderfortschritt verwerfen",
  );
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![6]).toBe(false);
});

it("waits for the selected project's PDF cache check before showing resume", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resume.native = true;
  const first = createEmptyDocument("First resume project");
  first.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const second = { ...first, id: "second-resume-project" };
  let resolveSecond!: (available: boolean) => void;
  resume.checks.set(first.id, async () => true);
  resume.checks.set(second.id, () => new Promise(resolve => { resolveSecond = resolve; }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);

  await act(async () => root!.render(<InstructionsPanel document={first} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  openPdf();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();

  act(() => root!.render(<InstructionsPanel document={second} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).toBeNull();

  await act(async () => { resolveSecond(true); });
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();
});

it.each(["en", "de"] as const)("explains that a fresh PDF export cannot resume after an unreadable cache (%s)", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  resume.native = true;
  const cached = createEmptyDocument("Cached resume project");
  cached.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  resume.ids.add(cached.id);
  const unreadable = { ...cached, id: "unreadable-resume-project" };
  resume.checks.set(unreadable.id, () => Promise.reject(new Error("Permission denied")));
  let finishExport!: () => void;
  const save = vi.fn(async (..._args: unknown[]) => await new Promise<void>(resolve => { finishExport = resolve; }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);

  await act(async () => root!.render(<InstructionsPanel document={cached} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  openPdf();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();

  await act(async () => root!.render(<InstructionsPanel document={unreadable} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  const unavailable = document.querySelector('[data-testid="status-instructions-resume-unavailable"]');
  expect(unavailable?.textContent).toContain(locale === "en" ? "could not be read" : "konnte nicht gelesen werden");
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')).toBeNull();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).toBeNull();
  expect(document.querySelector('[data-testid="checkbox-instructions-restart-export"]')).toBeNull();

  const exportButton = document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!;
  expect(exportButton.disabled).toBe(false);
  await act(async () => {
    exportButton.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![6]).toBe(false);
  expect(host.querySelector('[data-testid="status-instructions-resume-unavailable"]')?.textContent).toContain(
    locale === "en" ? "no resumable progress" : "kein fortsetzbarer Renderfortschritt verfügbar",
  );
  expect(host.querySelector('[data-testid="status-instructions-export"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="status-instructions-resume-unavailable"]')?.closest('[data-testid="status-instructions-export"]')).toBeNull();
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')).toBeNull();

  await act(async () => finishExport());
  openPdf();
  expect(document.querySelector('[data-testid="status-instructions-resume-unavailable"]')?.textContent).toContain(
    locale === "en" ? "could not be read" : "konnte nicht gelesen werden",
  );
});

it("keeps the unreadable-cache notice separate when PDF rendering also fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  resume.native = true;
  const source = createEmptyDocument("Unreadable resume cache and export error");
  source.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  resume.checks.set(source.id, () => Promise.reject(new Error("Permission denied")));
  const save = vi.fn(async () => { throw new Error("PDF rendering failed"); });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);

  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  await act(async () => { await Promise.resolve(); });
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')?.textContent).toContain("PDF rendering failed");
  expect(host.querySelector('[data-testid="toast-instructions-export-success"]')).toBeNull();
  openPdf();
  expect(document.querySelector('[data-testid="status-instructions-resume-unavailable"]')?.textContent).toContain("could not be read");
  expect(host.querySelector('[data-testid="status-instructions-export"]')).toBeNull();
});

it("rediscovers a cached export after reopening instructions and resumes by default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resume.native = true;
  const source = createEmptyDocument("Synthetic reopened export");
  source.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  // This set represents the app-private cache, which survives closing the panel.
  resume.ids.add(source.id);
  const save = vi.fn(async (..._args: unknown[]) => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);

  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  openPdf();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();

  act(() => root!.unmount());
  root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={save} />));
  openPdf();
  expect(document.querySelector('[data-testid="instructions-resume-cache"]')).not.toBeNull();
  expect(document.querySelector<HTMLInputElement>('[data-testid="checkbox-instructions-restart-export"]')!.checked).toBe(false);

  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![6]).toBe(false);
});

it("hides editable step names and keeps the singular instruction summary", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument();
  source.bricks = [{ id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [],
    steps: [{ id: "one", title: "Custom step name", notes: "", partIds: ["one"] }] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  expect(host.querySelector('[data-testid="input-instructions-step-title"]')).toBeNull();
  expect(host.querySelector(".ins-card")?.textContent).not.toContain("Custom step name");
  expect(host.querySelector('[data-testid="text-instructions-summary"]')!.textContent).toBe("1 step · 1 part");
  expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({
    muteModelLoadSound: true,
    suppressModelLoadAnimation: true,
  });
});

it("does not show the Android background-export note inside the instruction view", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "part", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  expect(host.textContent).not.toContain("Akku-Beschränkungen");
  expect(host.textContent).not.toContain("battery restrictions");
});

it("generates directly from zero or one current step without asking for confirmation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oneBrick = { id: "base", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 };
  const noPlan = createEmptyDocument();
  noPlan.bricks = [oneBrick];
  const oneStep = createEmptyDocument();
  oneStep.bricks = [oneBrick];
  oneStep.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "only", title: "Only step", notes: "", partIds: ["base"] },
  ] };

  for (const source of [noPlan, oneStep]) {
    let saved = source;
    function Harness() {
      const [doc, setDoc] = useState(source);
      return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
        const next = updateInstructions(current, plan);
        saved = next;
        return next;
      })} onClose={() => {}} onExportPDF={async () => {}} />;
    }
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(<Harness />));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')).toBeNull();
    expect(saved.instructions?.source).toBe("manual");
    expect(saved.instructions?.steps.some(step => step.partIds.includes("base"))).toBe(true);
    act(() => root!.unmount());
    root = undefined;
    host.remove();
  }
});

it.each([
  ["de", "Für 2 Teile ließ sich keine sichere Baureihenfolge prüfen. Sie sind enthalten, aber möglicherweise in dieser Reihenfolge nicht baubar."],
  ["en", "A safe build order could not be verified for 2 parts. They are included, but may not be physically buildable in this order."],
])("shows the localized fallback warning and keeps every generated part (%s)", async (language, warning) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  source.bricks = [
    { id: "supported", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "fallback", type: "brick-1x2", color: "#0000ff", x: 5, y: 0, z: 0, rotation: 0 },
  ];
  vi.mocked(generateAutomaticInstructionSteps).mockResolvedValueOnce({
    steps: [
      { id: "auto-step-1", title: "Step 1", notes: "", partIds: ["supported"] },
      { id: "auto-step-2", title: "Step 2", notes: "", partIds: ["fallback"] },
    ],
    unconnectedPartIds: [],
    missingGeometryPartIds: [],
    fallbackPartIds: ["supported", "fallback"],
    insertionWarningPartIds: ["supported", "fallback"],
    constrainedSteps: [2],
  });
  let saved = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
      const next = updateInstructions(current, plan);
      saved = next;
      return next;
    })} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });

  expect(host.querySelector('[data-testid="list-instructions-warnings"]')?.textContent).toContain(warning);
  expect(saved.instructions?.steps[0].insertionWarningPartIds).toEqual(["supported"]);
  expect(saved.instructions?.steps[1].insertionWarningPartIds).toEqual(["fallback"]);
  expect(preview.mock.lastCall![0].hideConstructionGround).toBe(true);
  expect(host.querySelector('[data-testid="list-instructions-warnings"]')?.textContent)
    .toContain(language === "de" ? "Schritten prüfen: 2." : "generated steps: 2.");
  expect(preview.mock.lastCall![0].automaticStepIds).toEqual(["supported"]);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  expect(preview.mock.lastCall![0].automaticStepIds).toEqual(["fallback"]);
  expect(saved.instructions?.steps.flatMap(step => step.partIds)).toEqual(["supported", "fallback"]);
  expect(new Set(saved.instructions?.steps.flatMap(step => step.partIds)).size).toBe(source.bricks.length);
});

it("shows step and route progress and cancels automatic generation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument();
  source.bricks = [
    { id: "base", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "top", type: "brick-1x2", color: "#0000ff", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "old-1", title: "Old step one", notes: "", partIds: ["base"] },
    { id: "old-2", title: "Old step two", notes: "", partIds: ["top"] },
  ] };
  let receivedSignal: AbortSignal | undefined;
  vi.mocked(generateAutomaticInstructionSteps).mockImplementationOnce((_document, signal, onProgress) => {
    receivedSignal = signal;
    onProgress?.({ phase: "steps", completed: 3, total: 12, path: { completed: 16, total: 48 } });
    return new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}}
    onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click());
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-confirm"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });

  const status = host.querySelector<HTMLElement>('[data-testid="status-instructions-auto-generate"]')!;
  expect(status.textContent).toContain("Assigning parts to steps · 3 / 12 parts");
  expect(status.textContent).toContain("Checking insertion route · 16 / 48 checks");
  expect(status.querySelector("progress")?.value).toBe(3);
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-stop"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(receivedSignal?.aborted).toBe(true);
  expect(host.querySelector('[data-testid="status-instructions-auto-generate"]')).toBeNull();
  expect(host.querySelector('[data-testid="toast-instructions-auto-generate-success"]')).toBeNull();
});

it.each([
  ["de", "Anleitungsschritte erfolgreich erstellt."],
  ["en", "Instruction steps generated successfully."],
] as const)("shows the instruction-generation success toast only after generation finishes in %s", async (language, message) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument("Generated instruction steps");
  source.bricks = [{ id: "base", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  let finishGeneration!: (result: Awaited<ReturnType<typeof generateAutomaticInstructionSteps>>) => void;
  vi.mocked(generateAutomaticInstructionSteps).mockImplementationOnce(() =>
    new Promise(resolve => { finishGeneration = resolve; }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  expect(host.querySelector('[data-testid="toast-instructions-auto-generate-success"]')).toBeNull();

  await act(async () => {
    finishGeneration({
      steps: [{ id: "generated-step-1", title: "Step 1", notes: "", partIds: ["base"] }],
      unconnectedPartIds: [],
      missingGeometryPartIds: [],
      fallbackPartIds: [],
      insertionWarningPartIds: [],
      constrainedSteps: [],
    });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(host.querySelector('[data-testid="toast-instructions-auto-generate-success"]')?.textContent).toContain(message);
});

it.each([
  ["de", ["", "Baue diese Baugruppe separat.", "Halte die übrigen Teile in Position und schiebe dann", "Setze die fertige Baugruppe als Ganzes ein."]],
  ["en", ["", "Build this subassembly separately.", "Hold the other parts in place, then push", "Attach the finished subassembly as one piece."]],
] as const)("explains steps that need more than adding parts (%s)", async (language, notes) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  source.bricks = ["base", "core", "axle"].map((id, x) => ({ id, type: "brick-1x2", color: "#ff0000", x: x * 3, y: 0, z: 0, rotation: 0 }));
  vi.mocked(generateAutomaticInstructionSteps).mockResolvedValueOnce({
    steps: [
      { id: "auto-step-1", title: "", notes: "", partIds: ["base"] },
      { id: "auto-step-2", title: "", notes: "", partIds: ["core"], assemblyPartIds: ["core", "axle"] },
      { id: "auto-step-3", title: "", notes: "", partIds: ["axle"], assemblyPartIds: ["core", "axle"] },
      { id: "auto-step-4", title: "", notes: "", partIds: [], mountPartIds: ["core", "axle"] },
    ],
    stepKinds: ["add", "add", "thread", "mount"],
    unconnectedPartIds: [], missingGeometryPartIds: [], fallbackPartIds: [], insertionWarningPartIds: [], constrainedSteps: [],
  });
  const onChange = vi.fn<(plan: InstructionPlan) => void>();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={onChange} onClose={() => {}} onExportPDF={async () => {}} />));
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  const { steps } = onChange.mock.lastCall![0];
  expect(steps).toHaveLength(notes.length);
  steps.forEach((step, index) => index ? expect(step.notes).toContain(notes[index]) : expect(step.notes).toBe(""));
});

it("discards deferred automatic generation after switching documents", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const first = createEmptyDocument("Generation source");
  first.bricks = [{ id: "first-part", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const second = createEmptyDocument("Generation destination");
  second.bricks = [
    { id: "second-part", type: "brick-1x2", color: "#0000ff", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "another-second-part", type: "brick-1x2", color: "#00ff00", x: 2, y: 0, z: 0, rotation: 0 },
  ];
  second.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "destination-step", title: "Keep this step", notes: "Keep this note", partIds: ["second-part"] },
    { id: "destination-step-two", title: "Keep this too", notes: "", partIds: ["another-second-part"] },
  ] };
  const expectedInstructions = JSON.stringify(second.instructions);
  let resolveGeneration!: (result: Awaited<ReturnType<typeof generateAutomaticInstructionSteps>>) => void;
  let generationSignal: AbortSignal | undefined;
  vi.mocked(generateAutomaticInstructionSteps).mockImplementationOnce((_document, signal) => {
    generationSignal = signal;
    return new Promise(resolve => { resolveGeneration = resolve; });
  });
  const onChange = vi.fn<(plan: InstructionPlan) => void>();

  function Harness() {
    const [current, setCurrent] = useState(first);
    onChange.mockImplementation(plan => setCurrent(document => updateInstructions(document, plan)));
    return <>
      <button data-testid="switch-generation-document" onClick={() => setCurrent(second)}>Switch document</button>
      <InstructionsPanel document={current} onChange={onChange}
        onClose={() => {}} onExportPDF={async () => {}} />
    </>;
  }

  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  expect(generationSignal).toBeDefined();

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="switch-generation-document"]')!.click());
  expect(generationSignal?.aborted).toBe(true);

  await act(async () => {
    resolveGeneration({
      steps: [{ id: "generated-step", title: "Step 1", notes: "", partIds: ["first-part"] }],
      unconnectedPartIds: [],
      missingGeometryPartIds: [],
      fallbackPartIds: [],
      insertionWarningPartIds: [],
      constrainedSteps: [],
    });
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  expect(onChange).not.toHaveBeenCalled();
  expect(JSON.stringify(second.instructions)).toBe(expectedInstructions);
  expect(host.querySelector('[data-testid="text-instructions-summary"]')?.textContent).toBe("2 steps · 2 parts");
  expect(host.querySelector('[data-testid="toast-instructions-auto-generate-success"]')).toBeNull();
});

it.each([
  ["de", "unconnected", "Für 2 Teile wurde keine bestätigte Verbindung gefunden: 2 × Imported part label with a deliberately long visible name. Prüfe ihre Platzierung in den erzeugten Schritten."],
  ["en", "unconnected", "No confirmed connection was found for 2 parts: 2 × Imported part label with a deliberately long visible name. Check their placement in the generated steps."],
  ["de", "missingGeometry", "Für 2 Teile (2 × Imported part label with a deliberately long visible name) fehlt die Form; ihre Verbindungen konnten daher nicht geprüft werden."],
  ["en", "missingGeometry", "The shape is missing for 2 parts (2 × Imported part label with a deliberately long visible name), so their connections could not be checked."],
] as const)("shows the localized generated-instruction review notice for %s %s", async (language, noticeType, notice) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat",
  ].join("\n");
  source.imported = {
    version: 1, format: "ldr", sourceName: "Generated review labels",
    originalBytes: [], sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  const parts = source.imported.instances;
  const label = "Imported part label with a deliberately long visible name";
  for (const part of parts) part.part.name = label;
  const partIds = parts.map(part => part.id);
  vi.mocked(generateAutomaticInstructionSteps).mockResolvedValueOnce({
    steps: [
      { id: "auto-step-1", title: "Step 1", notes: "", partIds: [partIds[0]!] },
      { id: "auto-step-2", title: "Step 2", notes: "", partIds: [partIds[1]!] },
    ],
    unconnectedPartIds: noticeType === "unconnected" ? partIds : [],
    missingGeometryPartIds: noticeType === "missingGeometry" ? partIds : [],
    fallbackPartIds: [],
  });
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => updateInstructions(current, plan))}
      onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />));

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });

  const warnings = host.querySelector('[data-testid="list-instructions-warnings"]');
  expect(warnings?.textContent).toContain(notice);
  expect(warnings?.textContent).not.toContain(noticeType === "unconnected"
    ? language === "de" ? "fehlt die Form" : "The shape is missing"
    : language === "de" ? "keine bestätigte Verbindung" : "No confirmed connection");
});

it.each(["de", "en"])("keeps review notices for hundreds of affected parts within the stored length (%s)", async language => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  const sourceText = Array.from({ length: 300 }, (_, i) => `1 4 ${i * 20} 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat`).join("\n");
  source.imported = {
    version: 1, format: "ldr", sourceName: "Many unconfirmed parts",
    originalBytes: [], sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  source.imported.instances.forEach((part, i) => { part.part.name = `Technic part with its own name ${i}`; });
  const partIds = source.imported.instances.map(part => part.id);
  vi.mocked(generateAutomaticInstructionSteps).mockResolvedValueOnce({
    steps: [{ id: "auto-step-1", title: "Step 1", notes: "", partIds }],
    unconnectedPartIds: partIds, missingGeometryPartIds: partIds, fallbackPartIds: [],
  });
  let saved = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => {
      // The app validates every plan before it stores it.
      saved = updateInstructions(source, instructionPlanSchema.parse(plan)); setDoc(saved);
    }} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 5));
  });
  const warnings = saved.instructions!.warnings;
  expect(warnings).toHaveLength(3);
  expect(warnings[1]).toContain("300");
  expect(warnings[1]).toMatch(language === "de" ? /\d+ weitere/ : /\d+ more/);
});

it.each([
  ["de", "Schritte werden immer erstellt. Stützen und Einbauwege werden geprüft", "Die aktuelle Schrittfolge ersetzen?"],
  ["en", "Steps are always created. Supports and insertion paths are checked", "Replace the current step sequence?"],
])("shows the localized reliability note without a mapped Studio layout (%s)", async (language, reliabilityNote, confirmText) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  source.bricks = [
    { id: "base", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "top", type: "brick-1x2", color: "#0000ff", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "old", title: "Old order", notes: "", partIds: ["top", "base"] },
    { id: "old-2", title: "Second step", notes: "", partIds: [] },
  ] };
  let saved = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
      const next = updateInstructions(current, plan);
      saved = next;
      return next;
    })} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click());
  expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')?.textContent).toContain(reliabilityNote);
  expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')?.textContent).toContain(confirmText);
  expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')?.textContent).not.toContain("Studio");
  expect(saved.instructions?.steps[0].title).toBe("Old order");
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-confirm"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 100));
  });
  expect(saved.instructions?.source).toBe("manual");
  expect(saved.instructions?.edited).toBe(true);
  expect(saved.instructions?.steps.map(step => step.partIds)).toEqual([["base"], ["top"]]);
  expect(host.querySelector('[data-testid="dialog-instructions-auto-generate"]')).toBeNull();
});

it.each([
  ["de", "Das importierte Studio-Seitenlayout passt danach nicht mehr"],
  ["en", "The imported Studio layout will no longer match"],
])("shows the Studio replacement warning with the reliability note (%s)", (language, studioWarning) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  source.bricks = [
    { id: "base", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "top", type: "brick-1x2", color: "#0000ff", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  const studioSourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
  source.imported = {
    version: 1, format: "io", sourceName: "synthetic.io", sourceText: studioSourceText,
    ...parseLDraw(studioSourceText), resources: {}, legalDocuments: [],
  };
  source.instructions = { version: 1, edited: true, source: "studio", warnings: [], steps: [
    { id: "studio-step-1", title: "Step 1", notes: "", partIds: ["base"], sourceIndex: 0 },
    { id: "studio-step-2", title: "Step 2", notes: "", partIds: ["top"], sourceIndex: 1 },
  ], studioLayout: {
    sourceXml: '<Instruction><Pages><Page><Slot><Step SerializedIndex="0"/></Slot></Page></Pages></Instruction>',
    edits: [],
  } };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!.click());
  const confirmation = host.querySelector('[data-testid="dialog-instructions-auto-generate"]')?.textContent;
  expect(confirmation).toContain(studioWarning);
  expect(confirmation).toContain(language === "de"
    ? "Schritte werden immer erstellt. Stützen und Einbauwege werden geprüft"
    : "Steps are always created. Supports and insertion paths are checked");
});

it("confirms clearing all steps while preserving model parts", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument();
  source.bricks = [
    { id: "one", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "two", type: "brick-2x2", color: "#0000ff", x: 2, y: 0, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "first", title: "Step 1", notes: "Start", partIds: ["one"] },
    { id: "second", title: "Step 2", notes: "", partIds: ["two"] },
  ] };
  let saved = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
      const next = updateInstructions(current, plan);
      saved = next;
      return next;
    })} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-delete-all"]')!.click());
  expect(host.querySelector('[data-testid="dialog-instructions-delete-all"]')).not.toBeNull();
  expect(saved.instructions?.steps).toHaveLength(2);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-delete-all-cancel"]')!.click());
  expect(host.querySelector('[data-testid="dialog-instructions-delete-all"]')).toBeNull();
  expect(saved.instructions?.steps).toHaveLength(2);

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-delete-all"]')!.click());
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-delete-all-confirm"]')!.click());
  expect(saved.instructions?.source).toBe("manual");
  expect(saved.instructions?.steps).toHaveLength(1);
  expect(saved.instructions?.steps[0]).toMatchObject({ title: "Step 1", partIds: [], notes: "" });
  expect(saved.bricks.map(part => part.id)).toEqual(["one", "two"]);
});

it("persists manual preview camera changes independently for each step", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, edited: false, source: "manual", warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["b"] }, { id: "two", title: "Two", notes: "", partIds: [] },
  ] };
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(d => updateInstructions(d, plan))}
      onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  expect(preview.mock.lastCall![0].hideConstructionGround).toBe(true);
  const saved = { theta: 1.4, phi: 0.8, distance: 12, target: [1, 2, 3], referenceDistance: 20, referenceTarget: [0, 0, 0] };
  act(() => preview.mock.lastCall![0].onViewCameraChange(saved));
  expect(preview.mock.lastCall![0].viewCamera).toEqual(saved);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  expect(preview.mock.lastCall![0].viewCamera).toBeUndefined();
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-prev"]')!.click());
  expect(preview.mock.lastCall![0].viewCamera).toEqual(saved);
});

it("keeps the step navigation below the canvas and adds first/last shortcuts past ten steps", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = documentWithInstructionSteps(11);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));

  const previewSection = host.querySelector(".ins-preview");
  const stepper = host.querySelector<HTMLElement>('[data-testid="navigation-instructions-steps"]');
  expect(stepper?.parentElement).toBe(previewSection);
  expect(stepper?.previousElementSibling).toBe(host.querySelector(".ins-model"));
  expect(stepper?.closest(".ins-model")).toBeNull();
  const firstStep = host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-first-step"]');
  const lastStep = host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-last-step"]');
  expect(firstStep).not.toBeNull();
  expect(lastStep).not.toBeNull();
  expect(firstStep?.textContent).toBe("");
  expect(lastStep?.textContent).toBe("");

  act(() => lastStep!.click());
  expect(host.querySelector<HTMLInputElement>('[data-testid="input-instructions-step-number"]')?.value).toBe("11");
  act(() => firstStep!.click());
  expect(host.querySelector<HTMLInputElement>('[data-testid="input-instructions-step-number"]')?.value).toBe("1");
});

it("hides first/last page shortcuts for ten or fewer steps", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = documentWithInstructionSteps(10);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />));

  expect(host.querySelector('[data-testid="button-instructions-first-step"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-last-step"]')).toBeNull();
});

it("uses imported Studio zoom until the user saves a custom step camera", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, edited: false, source: "studio", warnings: [], steps: [
    { id: "studio-step", title: "Schritt 1", notes: "", partIds: ["b"], studioCameraScale: 1.8,
      studioCameraTarget: [2, -1, 3], studioViewRotation: [12, 24, 36] },
  ] };
  let saved = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
      const updated = updateInstructions(current, plan);
      saved = updated;
      return updated;
    })} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  expect(preview.mock.lastCall![0].viewStudioCameraScale).toBe(1.8);
  expect(preview.mock.lastCall![0].viewStudioCameraTarget).toEqual([2, -1, 3]);
  expect(preview.mock.lastCall![0].hideConstructionGround).toBe(true);
  expect(preview.mock.lastCall![0].viewRotation).toEqual([12, 24, 36]);

  const camera = {
    theta: 1.1, phi: 0.9, distance: 8, target: [0, 0, 0] as [number, number, number],
    referenceDistance: 16, referenceTarget: [0, 0, 0] as [number, number, number],
  };
  act(() => preview.mock.lastCall![0].onViewCameraChange(camera));
  expect(preview.mock.lastCall![0].viewCamera).toEqual(camera);
  expect(preview.mock.lastCall![0].viewStudioCameraScale).toBeUndefined();
  expect(preview.mock.lastCall![0].viewStudioCameraTarget).toBeUndefined();
  // A pan or zoom must not turn the model.
  expect(preview.mock.lastCall![0].viewRotation).toEqual([12, 24, 36]);
  act(() => preview.mock.lastCall![0].onViewCameraChange(camera, [30, 0, 45]));
  expect(preview.mock.lastCall![0].viewRotation).toEqual([30, 0, 45]);
  expect(saved.instructions?.steps[0].studioViewRotation).toBeUndefined();
  expect(saved.instructions?.steps[0].studioCameraScale).toBe(1.8);
  expect(saved.instructions?.steps[0].studioCameraTarget).toEqual([2, -1, 3]);
});

it("removes instruction edit fields while keeping touch rotation and its reset", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "one", title: "One", notes: "Keep existing note data", partIds: ["b"], rotation: [0, 20, 0] },
  ] };
  let savedDocument = source;
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(current => {
      const updated = updateInstructions(current, plan);
      savedDocument = updated;
      return updated;
    })} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));

  for (const axis of ["x", "y", "z"]) {
    expect(host.querySelector(`[data-testid="input-instructions-rotation-${axis}"]`)).toBeNull();
  }
  expect(host.querySelector('[data-testid="input-instructions-step-notes"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-add-step"]')?.textContent).toContain("Schritt einfügen");

  const camera = {
    theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI, distance: 12,
    target: [1, 2, 3] as [number, number, number], referenceDistance: 20, referenceTarget: [0, 0, 0] as [number, number, number],
  };
  act(() => preview.mock.lastCall![0].onViewCameraChange(camera, [10, 20, 30]));
  expect(savedDocument.instructions?.steps[0].rotation).toEqual([10, 20, 30]);
  expect(host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-rotation-reset"]')?.getAttribute("aria-label"))
    .toBe("Drehung zurücksetzen");

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-rotation-reset"]')!.click());
  expect(preview.mock.lastCall![0].viewRotation).toBeUndefined();
  expect(preview.mock.lastCall![0].viewCamera).toMatchObject({ theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI, distance: 12, target: [1, 2, 3] });
  expect(savedDocument.instructions?.steps[0].notes).toBe("Keep existing note data");
});

it("keeps a legacy step view intact until the reset button is used", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const legacyCamera = {
    theta: 1.2, phi: 0.8, distance: 10, target: [2, 3, 4] as [number, number, number],
    referenceDistance: 20, referenceTarget: [0, 0, 0] as [number, number, number],
  };
  const legacyRotation: [number, number, number] = [15, 25, -35];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "legacy-step", title: "Legacy view", notes: "", partIds: ["b"], rotation: legacyRotation, camera: legacyCamera },
  ] };
  let savedDocument = source;
  function Harness({ document }: { document: BuilderDocument }) {
    const [currentDocument, setDocument] = useState(document);
    return <InstructionsPanel document={currentDocument} onChange={plan => {
      setDocument(current => {
        const updated = updateInstructions(current, plan);
        savedDocument = updated;
        return updated;
      });
    }} onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness document={savedDocument} />));

  const initialProps = preview.mock.lastCall![0];
  expect(initialProps.viewCamera).toEqual(legacyCamera);
  expect(initialProps.viewRotation).toEqual(legacyRotation);
  expect(host.querySelector('[data-testid="input-instructions-rotation-x"]')).toBeNull();

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-rotation-reset"]')!.click());
  const resetProps = preview.mock.lastCall![0];
  expect(resetProps.viewRotation).toBeUndefined();
  expect(resetProps.viewCamera).toEqual({
    ...legacyCamera, theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI,
  });
  savedDocument = JSON.parse(JSON.stringify(savedDocument)) as BuilderDocument;
  expect(savedDocument.instructions?.steps[0].rotation).toBeUndefined();
  expect(savedDocument.instructions?.steps[0].camera).toEqual(resetProps.viewCamera);

  act(() => root!.unmount());
  root = createRoot(host);
  act(() => root!.render(<Harness document={savedDocument} />));
  const reopenedProps = preview.mock.lastCall![0];
  expect(reopenedProps.viewRotation).toBeUndefined();
  expect(reopenedProps.viewCamera).toEqual(resetProps.viewCamera);
});

it("persists repeated multi-turn view updates without exposing angle fields", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["b"] },
  ] };
  function Harness() {
    const [doc, setDoc] = useState(source);
    return <InstructionsPanel document={doc} onChange={plan => setDoc(d => updateInstructions(d, plan))}
      onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));

  let rotation: [number, number, number] | undefined;
  const camera = {
    theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI, distance: 12,
    target: [1, 2, 3] as [number, number, number], referenceDistance: 20, referenceTarget: [0, 0, 0] as [number, number, number],
  };
  for (let gesture = 0; gesture < 24; gesture++) {
    const phi = gesture % 2 === 0 ? 0.25 : 1.42;
    rotation = instructionRotationFromCameraPose(
      DEFAULT_INSTRUCTION_THETA + Math.PI * 2 + 0.12,
      phi,
      rotation,
    );
    act(() => preview.mock.lastCall![0].onViewCameraChange(camera, rotation));
    expect(preview.mock.lastCall![0].viewRotation).toEqual(rotation);
    expect(host.querySelector('[data-testid="input-instructions-rotation-x"]')).toBeNull();
    expect(preview.mock.lastCall![0].viewCamera.distance).toBe(12);
    expect(preview.mock.lastCall![0].viewCamera.target).toEqual([1, 2, 3]);
  }
});

it("passes each saved rotation to the live view and resets it without changing model parts", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "brick", type: "brick-1x2", color: "#ff0000", x: 3, y: 0, z: 2, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["brick"], rotation: [0, 90, 0] },
    { id: "two", title: "Two", notes: "", partIds: [], rotation: [0, 0, 45] },
  ] };
  const original = structuredClone(source);
  function Harness() {
    const [document, setDocument] = useState<BuilderDocument>(source);
    return <InstructionsPanel document={document} onChange={plan => setDocument(doc => updateInstructions(doc, plan))}
      onClose={() => {}} onExportPDF={async () => {}} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  const rotation = () => preview.mock.lastCall![0].viewRotation;
  expect(rotation()).toEqual([0, 90, 0]);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  expect(rotation()).toEqual([0, 0, 45]);
  const camera = {
    theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI, distance: 14,
    target: [2, 3, 4] as [number, number, number], referenceDistance: 20, referenceTarget: [0, 0, 0] as [number, number, number],
  };
  act(() => preview.mock.lastCall![0].onViewCameraChange(camera, [30, 0, 45]));
  expect(rotation()).toEqual([30, 0, 45]);
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-rotation-reset"]')!.click());
  expect(rotation()).toBeUndefined();
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-prev"]')!.click());
  expect(rotation()).toEqual([0, 90, 0]);
  expect(source).toEqual(original);
});

it("always marks the parts of the selected step in the preview; the switches are for the PDF only", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = ["old", "new"].map(id => ({ id, type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }));
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["old"] },
    { id: "two", title: "Two", notes: "", partIds: ["new"] },
    { id: "empty", title: "Empty", notes: "", partIds: [] },
  ] };
  const original = structuredClone(source), onChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={onChange} onClose={() => {}} onExportPDF={async () => {}} />));
  const props = () => preview.mock.lastCall![0];
  const click = (id: string) => act(() => host.querySelector<HTMLButtonElement>(`[data-testid="button-instructions-${id}"]`)!.click());
  expect(props().instructionFocusIds).toBeUndefined(); // Everything is new in the first step.
  click("next");
  expect(props().bricks.map((b: { id: string }) => b.id)).toEqual(["old", "new"]);
  expect(props().instructionHighlightEnabled).toBe(true);
  expect(props().instructionFocusIds).toEqual(new Set(["new"]));
  click("next");
  expect(props().instructionFocusIds).toEqual(new Set());
  expect(props().bricks).toHaveLength(2);
  click("prev");
  expect(props().instructionFocusIds).toEqual(new Set(["new"]));

  openPdf();
  const toggle = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="button-instructions-${id}"]`)!;
  expect(toggle("highlight").getAttribute("role")).toBe("switch");
  for (const id of ["highlight", "fade"]) {
    expect(toggle(id).getAttribute("aria-checked")).toBe("false");
    act(() => toggle(id).click());
    expect(toggle(id).getAttribute("aria-checked")).toBe("true");
    expect(props().instructionHighlightEnabled).toBe(true);
    expect(props().instructionFadePreviousParts).toBe(true);
    expect(props().instructionFocusIds).toEqual(new Set(["new"]));
  }
  expect(onChange).not.toHaveBeenCalled();
  expect(source).toEqual(original);
});

it("passes independent highlight and fade settings to PDF export", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["new"] },
  ] };
  const onExportPDF = vi.fn(async () => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={onExportPDF} />));
  openPdf();
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-highlight"]')!.click());
  expect(document.querySelector('[data-testid="button-instructions-fade"]')!.getAttribute("aria-checked")).toBe("false");
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-fade"]')!.click());
  expect(document.querySelector('[data-testid="button-instructions-highlight"]')!.getAttribute("aria-checked")).toBe("true");
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(onExportPDF.mock.calls[0][3]).toBe(true);
  expect(onExportPDF.mock.calls[0][4]).toBe(true);
});

it("keeps instruction previews stationary across steps and ordinary PDF export", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [
    { id: "base", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "top", type: "brick-1x2", color: "#0000ff", x: 0, y: 1.2, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "first", title: "First", notes: "", partIds: ["base"] },
    { id: "second", title: "Second", notes: "", partIds: ["top"] },
  ] };
  const onExportPDF = vi.fn(async () => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={onExportPDF} />));
  const previewProps = () => preview.mock.calls.at(-1)?.[0];
  expect(previewProps()).toMatchObject({ suppressModelLoadAnimation: true, viewStepId: "first" });

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-next"]')!.click());
  expect(previewProps()).toMatchObject({ suppressModelLoadAnimation: true, viewStepId: "second" });
  openPdf();
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-highlight"]')!.click());
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-fade"]')!.click());
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 10));
  });

  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(onExportPDF.mock.calls[0][3]).toBe(true);
  expect(onExportPDF.mock.calls[0][4]).toBe(true);
  expect(previewProps()).toMatchObject({ suppressModelLoadAnimation: true, viewStepId: "second" });
});

it("shows footer branding enabled by default in the PWA and exports the disabled state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  const source = createEmptyDocument();
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const onExportPDF = vi.fn(async (..._args: unknown[]) => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const render = () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={onExportPDF} />);
  act(render);
  const branding = () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-footer-branding"]')!;
  openPdf();
  expect(branding()).not.toBeNull();
  expect(branding().disabled).toBe(false);
  expect(branding().querySelector("img.brickbuilder-app-logo")).not.toBeNull();
  expect(branding().getAttribute("aria-checked")).toBe("true");
  act(() => branding().click());
  expect(branding().getAttribute("aria-checked")).toBe("false");
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onExportPDF.mock.calls[0][5]).toBe(true);
});

it("hides the complete instruction body while a PDF is being created", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["new"] },
  ] };
  let finishExport!: () => void;
  const onExportPDF = vi.fn(() => new Promise<void>(resolve => { finishExport = resolve; }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={onExportPDF} />));
  expect(host.querySelector('[data-testid="panel-instructions"] .ins-body')).not.toBeNull();

  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 10));
  });

  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="status-instructions-export"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="panel-instructions"] .ins-body')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-export-cancel"]')).not.toBeNull();

  await act(async () => { finishExport(); await Promise.resolve(); });

  expect(host.querySelector('[data-testid="status-instructions-export"]')).toBeNull();
  expect(host.querySelector('[data-testid="panel-instructions"] .ins-body')).not.toBeNull();
});

it("retries sharing the prepared PDF without rendering it again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["new"] },
  ] };
  const onExportPDF = vi.fn(async () => { throw new Error("Share failed"); });
  const onRetryExport = vi.fn(async () => true);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={onExportPDF} onRetryExport={onRetryExport} />));
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')).not.toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-retry"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(onRetryExport).toHaveBeenCalledOnce();
  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')).toBeNull();
  expect(host.querySelector('[data-testid="toast-instructions-export-success"]')?.textContent).toContain("Anleitungs-PDF erfolgreich exportiert.");
});

it("shows the PDF success toast only after the export handler resolves", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  const source = createEmptyDocument("Successful PDF export");
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "Step 1", notes: "", partIds: ["new"] },
  ] };
  let finishExport!: () => void;
  const onExportPDF = vi.fn(() => new Promise<void>(resolve => { finishExport = resolve; }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={onExportPDF} />));

  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  expect(host.querySelector('[data-testid="toast-instructions-export-success"]')).toBeNull();
  await act(async () => finishExport());
  expect(host.querySelector('[data-testid="toast-instructions-export-success"]')?.textContent)
    .toContain("Anleitungs-PDF erfolgreich exportiert.");
});

it("rebuilds the PDF on retry only when no prepared share file exists", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["new"] },
  ] };
  const onExportPDF = vi.fn().mockRejectedValueOnce(new Error("PDF generation failed")).mockResolvedValue(undefined);
  const onRetryExport = vi.fn(async () => false);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={onExportPDF} onRetryExport={onRetryExport} />));
  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-retry"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(onRetryExport).toHaveBeenCalledOnce();
  expect(onExportPDF).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-testid="status-instructions-export-error"]')).toBeNull();
});

it("shows Studio PDF export without mounting layout editors or mutating the layout", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "local", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const onExportStudioPDF = vi.fn(async () => {});
  const onChange = vi.fn();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} onExportStudioPDF={onExportStudioPDF} />));
  openPdf();
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')).toBeNull();

  const singleStepText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat\n0 STEP\n";
  const singleImported = { version: 1 as const, format: "io" as const, sourceName: "single.io", originalBytes: [],
    sourceText: singleStepText, ...parseLDraw(singleStepText), resources: {}, legalDocuments: [] };
  const emptyXml = "<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType></PageSetup></GlobalSetting><Pages><Page template='OneByOne'><Slot /></Page></Pages></Instruction>";
  const noStepsLayout = { ...source, imported: singleImported,
    instructions: readStudioInstructions(emptyXml, sourceInstructionPlan(singleImported)) };
  act(() => root!.render(<InstructionsPanel document={noStepsLayout} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} onExportStudioPDF={onExportStudioPDF} />));
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')).toBeNull();

  const singleXml = "<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType></PageSetup></GlobalSetting><Pages><Page template='OneByOne'><Slot><Step SerializedIndex='0'/></Slot></Page></Pages></Instruction>";
  const singleStepLayout = { ...source, imported: singleImported,
    instructions: readStudioInstructions(singleXml, sourceInstructionPlan(singleImported)) };
  act(() => root!.render(<InstructionsPanel document={singleStepLayout} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} onExportStudioPDF={onExportStudioPDF} />));
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')).not.toBeNull();

  const multiStepText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat", "0 STEP",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 3003.dat", "0 STEP",
  ].join("\n");
  const multiImported = { ...singleImported, sourceName: "multiple.io", sourceText: multiStepText,
    ...parseLDraw(multiStepText) };
  const multiXml = "<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType></PageSetup></GlobalSetting><Pages><Page template='TwoByOne'><Slot><Step SerializedIndex='0'/></Slot><Slot><Step SerializedIndex='1'/></Slot></Page></Pages></Instruction>";
  const multiStepLayout = { ...source, imported: multiImported,
    instructions: readStudioInstructions(multiXml, sourceInstructionPlan(multiImported)) };
  act(() => root!.render(<InstructionsPanel document={multiStepLayout} onChange={onChange} onClose={() => {}} onExportPDF={async () => {}} onExportStudioPDF={onExportStudioPDF} />));
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="mock-studio-layout-editor"]')).toBeNull();
  expect(host.querySelector('[data-testid="mock-instructions-parts-box"]')).toBeNull();

  openPdf();
  act(() => document.querySelector<HTMLInputElement>('[data-testid="radio-instructions-studio-pdf"]')!.click());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(onChange).not.toHaveBeenCalled();
  expect(onExportStudioPDF).toHaveBeenCalledOnce();
  expect(onExportStudioPDF.mock.calls[0][0].studioLayout).toEqual(multiStepLayout.instructions?.studioLayout);
});

it("always shows the parts of the step, and pages by swiping over the step bar", () => {
  const step = (number: number) => ({ id: `step-${number}`, title: "", notes: "", partIds: [`brick-${number}`] });
  const document_ = createEmptyDocument("Swipe");
  document_.bricks = [1, 2, 3].map(number => ({
    id: `brick-${number}`, type: "brick-2x2" as const, color: "#d75b3f", x: number * 3, y: 0, z: 0, rotation: 0,
  }));
  document_.instructions = { version: 1, source: "manual", edited: true, steps: [1, 2, 3].map(step), warnings: [] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const render = (value: BuilderDocument) => act(() => root!.render(
    <InstructionsPanel key={value.id} document={value} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}} />,
  ));
  render(document_);
  const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)!;
  expect(find("tab-instructions-step-parts").closest(".ins-side")).not.toBeNull();
  expect(find("button-instructions-delete-all").parentElement)
    .not.toBe(find("button-instructions-move-later").parentElement);

  const number = () => find<HTMLInputElement>("input-instructions-step-number").value;
  const swipe = (target: HTMLElement, x: number, y = 0) => act(() => {
    for (const [type, dx, dy] of [["pointerdown", 0, 0], ["pointerup", x, y]] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 200 + dx, clientY: 20 + dy });
      Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    }
    target.click();
  });
  const next = find("button-instructions-next");
  swipe(next, -80);
  expect(number()).toBe("2"); // Not 3: the swipe does not press the button as well.
  swipe(next, 80);
  expect(number()).toBe("1");
  swipe(next, 3);
  expect(number()).toBe("2"); // An ordinary tap.
  const bar = find("navigation-instructions-steps");
  swipe(bar, -45, 60);
  expect(number()).toBe("2"); // Mostly vertical.

  const renderTour = (tourHighlight?: "autoGenerate" | "pdfExport") => act(() => root!.render(
    <InstructionsPanel key="tour" document={document_} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}}
      tourHighlight={tourHighlight} tourNode={tourHighlight && <aside />} />,
  ));
  const targets = () => [...document.querySelectorAll<HTMLElement>('[data-tour-target="true"]')].map(target => target.dataset.testid);
  renderTour("autoGenerate");
  expect(targets()).toEqual(["button-instructions-auto-generate"]);
  renderTour("pdfExport");
  expect(targets()).toEqual(["button-instructions-pdf"]);
  openPdf();
  expect(targets()).toContain("button-instructions-export-pdf");
});

it("names what changing a step does, and keeps its parts together", () => {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  const source = documentWithInstructionSteps(3);
  source.bricks = ["a", "b", "c"].map(id => ({ id, type: "brick-2x2" as const, color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 }));
  source.instructions!.steps.forEach((step, index) => { step.partIds = [source.bricks[index].id]; });
  let steps: string[][] = [];
  function Harness() {
    const [value, setValue] = useState(source);
    return <InstructionsPanel document={value} onClose={() => {}} onExportPDF={async () => {}} onChange={plan => {
      steps = plan.steps.map(step => step.partIds);
      setValue({ ...value, instructions: plan });
    }} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="button-instructions-${id}"]`);
  const click = (id: string) => act(() => find(id)!.click());
  const menu = () => host.querySelector<HTMLElement>("#instructions-step-menu")!;
  click("next");
  expect(menu().hidden).toBe(true);
  expect(find("step-menu")!.textContent).toContain("Schritt 2 ändern");
  click("step-menu");
  expect(menu().hidden).toBe(false);
  expect([...menu().querySelectorAll("button")].map(button => button.textContent?.trim()))
    .toEqual(["Mit Schritt 1 tauschen", "Mit Schritt 3 tauschen", "VerschiebenOK", "Schritt 2 löschen"]);
  click("move-earlier");
  expect(steps).toEqual([["b"], ["a"], ["c"]]);
  expect(find("step-menu")!.textContent).toContain("Schritt 1 ändern"); // Follows the moved step.
  expect(find("move-earlier")).toBeNull();
  click("next");
  expect(menu().hidden).toBe(true);
});

it("moves selected parts to the neighboring, the displayed or a new step", () => {
  const source = createEmptyDocument("Assign");
  source.bricks = ["a", "b", "c", "d"].map((id, index) => ({
    id, type: "brick-2x2" as const, color: "#d75b3f", x: index * 3, y: 0, z: 0, rotation: 0,
  }));
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "one", title: "", notes: "", partIds: ["a", "b"] },
    { id: "two", title: "", notes: "", partIds: ["c"] },
    { id: "three", title: "", notes: "", partIds: ["d"] },
  ] };
  let steps: string[][] = [];
  function Harness() {
    const [value, setValue] = useState(source);
    return <InstructionsPanel document={value} onClose={() => {}} onExportPDF={async () => {}} onChange={plan => {
      steps = plan.steps.map(step => step.partIds);
      setValue({ ...value, instructions: plan });
    }} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));
  const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
  const click = (id: string) => act(() => find(id)!.click());
  const number = () => find<HTMLInputElement>("input-instructions-step-number")!.value;

  expect(find("text-instructions-assign-hint")).not.toBeNull();
  click("checkbox-instructions-part-a");
  const target = () => find<HTMLInputElement>("input-instructions-assign-selected")!;
  const move = () => find<HTMLButtonElement>("button-instructions-assign-selected")!;
  const enter = (id: string, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(find(id), value);
    find(id)!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(target().value).toBe("2"); // The next step is suggested.
  for (const invalid of ["1", "0", "4", "", "1.5"]) {
    enter("input-instructions-assign-selected", invalid);
    expect(move().disabled).toBe(true); // Already here or no such step.
  }
  enter("input-instructions-assign-selected", "2");
  click("button-instructions-assign-selected");
  expect(steps).toEqual([["b"], ["c", "a"], ["d"]]);
  expect(find("status-instructions-selection")).toBeNull();

  click("checkbox-instructions-part-b");
  click("button-instructions-assign-new");
  expect(steps).toEqual([[], ["b"], ["c", "a"], ["d"]]);
  expect(number()).toBe("2");

  click("checkbox-instructions-part-b"); // Keeps the selection while paging.
  click("button-instructions-next");
  click("button-instructions-next");
  expect(number()).toBe("4");
  expect(target().value).toBe("4"); // From elsewhere into the step shown.
  click("button-instructions-assign-selected");
  expect(steps).toEqual([[], [], ["c", "a"], ["d", "b"]]);

  click("checkbox-instructions-part-d");
  expect(target().value).toBe("3"); // After the last step only earlier ones are left.
  click("button-instructions-assign-selected");
  expect(steps).toEqual([[], [], ["c", "a", "d"], ["b"]]);
  click("checkbox-instructions-part-b");
  enter("input-instructions-assign-selected", "1");
  click("button-instructions-assign-selected");
  expect(steps).toEqual([["b"], [], ["c", "a", "d"], []]);

  click("button-instructions-prev"); // A whole step to any position.
  enter("input-instructions-move-to", "1");
  click("button-instructions-move-to");
  expect(steps).toEqual([["c", "a", "d"], ["b"], [], []]);
  expect(number()).toBe("1");
  expect(new Set(steps.flat()).size).toBe(4);
});

it("keeps the instruction header actions available at narrow mobile widths with and without Studio export", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
  const source = createEmptyDocument();
  source.bricks = [{ id: "local", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat", "0 STEP",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 3003.dat", "0 STEP",
  ].join("\n");
  const imported = { version: 1 as const, format: "io" as const, sourceName: "fixture.io", originalBytes: [],
    sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [] };
  const xml = "<Instruction><GlobalSetting><PageSetup><PaperType>A4</PaperType></PageSetup></GlobalSetting><Pages><Page template='TwoByOne'><Slot><Step SerializedIndex='0'/></Slot><Slot><Step SerializedIndex='1'/></Slot></Page></Pages></Instruction>";
  const withStudioLayout = { ...source, imported, instructions: readStudioInstructions(xml, sourceInstructionPlan(imported)) };
  const render = (document: BuilderDocument) => act(() => root!.render(
    <InstructionsPanel document={document} onChange={() => {}} onClose={() => {}} onExportPDF={async () => {}}
      onExportStudioPDF={async () => {}} />,
  ));
  host = document.createElement("div"); host.style.width = "320px"; document.body.appendChild(host); root = createRoot(host);

  render(source);
  const header = () => host.querySelector<HTMLElement>('[data-testid="header-instructions"]')!;
  openPdf();
  expect(header().querySelector('[data-testid="button-instructions-auto-generate"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="button-instructions-export-pdf"]')?.getAttribute("aria-label")).toBe("Anleitung als PDF exportieren");
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-close"]')?.getAttribute("aria-label")).toBe("Anleitung schließen");
  expect(host.querySelector(".ins-strip")).toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-prev"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="button-instructions-next"]')).not.toBeNull();
  const highlight = document.querySelector('[data-testid="button-instructions-highlight"]')!;
  expect(highlight.closest('[data-testid="dialog-instructions-pdf"]')).not.toBeNull();
  expect(host.contains(highlight)).toBe(false); // Not among the tools for the steps.
  expect(highlight.classList.contains("ins-highlight")).toBe(true);

  render(withStudioLayout);
  expect(document.querySelector('[data-testid="button-instructions-export-pdf"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="radio-instructions-studio-pdf"]')?.parentElement?.textContent).toContain("Studio-PDF");
  expect(document.querySelector<HTMLInputElement>('[data-testid="radio-instructions-brickbuilder-pdf"]')!.checked).toBe(true);
  expect(host.querySelector('[data-testid="button-instructions-close"]')?.getAttribute("aria-label")).toBe("Anleitung schließen");
  expect(host.querySelector('[data-testid="mock-studio-layout-editor"]')).toBeNull();
  expect(host.querySelector('[data-testid="mock-instructions-parts-box"]')).toBeNull();
  expect(host.querySelector('[data-testid="text-instructions-studio-note"]')).toBeNull();

  const css = readFileSync("src/features/instructions/instructions.css", "utf8");
  expect(css).toMatch(/\.ins-head\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto/);
  expect(css).toMatch(/\.ins-head-title strong\s*\{[^}]*overflow-wrap:\s*anywhere/);
  expect(css).toMatch(/\.ins-highlight\s*\{[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.ins-body\s*\{[^}]*grid-template-rows:\s*minmax\(170px,\s*\.8fr\) minmax\(0,\s*1fr\)/);
  expect(css).not.toMatch(/\.ins-side\s*\{[^}]*display:\s*none/);
  expect(css).toMatch(/\.ins-auto-progress\s*\{[^}]*border:\s*1px solid hsl\(var\(--border\)\)[^}]*background:\s*hsl\(var\(--background\)\)[^}]*color:\s*hsl\(var\(--foreground\)\)/);
  const darkCss = readFileSync("src/dark-theme.css", "utf8");
  expect(darkCss).toMatch(/\.dark \.ins-shell \.ins-auto-progress\s*\{[^}]*background:\s*hsl\(var\(--muted\)\)[^}]*border-color:\s*hsl\(var\(--border\)\)[^}]*color:\s*hsl\(var\(--foreground\)\)/);
  expect(darkCss).toMatch(/\.dark \.ins-shell \.ins-delete-all-confirm \.ins-danger\s*\{[^}]*color:\s*hsl\(var\(--destructive-foreground\)\)/);
  expect(darkCss).toMatch(/\.dark \.ins-shell \.ins-delete-step-confirm\s*\{[^}]*color:\s*hsl\(var\(--destructive-foreground\)\)\s*!important/);
});

it.each([
  ["de", "3D-Vorschau und Schritte", "Fußzeile"],
  ["en", "3D preview and steps", "footer"],
] as const)("opens a localized, theme-aware explanation of the instruction view in %s", async language => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  const source = createEmptyDocument();
  source.bricks = [{ id: "part", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));
  const helpButton = host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-help"]')!;
  const closeButton = host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-close"]')!;
  expect(helpButton.parentElement).toBe(closeButton.parentElement);
  expect([...helpButton.parentElement!.children].indexOf(helpButton)).toBeLessThan([...helpButton.parentElement!.children].indexOf(closeButton));
  await act(async () => helpButton.click());
  const help = document.body.querySelector<HTMLElement>('[data-testid="dialog-instructions-help"]')!;
  expect(help.textContent).toContain(language === "de" ? "Die Anleitungsansicht verwenden" : "Using the instruction view");
  expect(help.textContent).toContain(language === "de" ? "3D-Vorschau und Schritte" : "3D preview and steps");
  expect(help.textContent).toContain(language === "de" ? "Fußzeile" : "footer");
  expect(help.querySelectorAll(".gesture-guide-sections section")).toHaveLength(4);
  expect(help.querySelectorAll(".gesture-guide-button-visual")).toHaveLength(12);
  expect(help.classList.contains("gesture-guide-dialog")).toBe(true);
  const helpIntro = help.querySelector<HTMLElement>(".gesture-guide-intro")!;
  expect(helpIntro.parentElement).toBe(help.querySelector(".gesture-guide-scroll-area"));
  expect(help.querySelector(".gesture-guide-header")?.contains(helpIntro)).toBe(false);
  expect(helpIntro.textContent).toContain(language === "de"
    ? "Hier legst du fest, welche Teile in welchem Schritt dazukommen."
    : "Decide here which parts are added in which step.");
  const helpAction = (key: string) => help.querySelector<HTMLElement>(`[data-testid="instruction-help-action-${key}"]`)!;
  expect(helpAction("instruction.autoGenerate").querySelector(".lucide-list-ordered")).not.toBeNull();
  expect(helpAction("instruction.autoGenerate").textContent).toContain(language === "de"
    ? "Sie dient nur zur Orientierung und garantiert weder, dass sich das Modell bauen lässt, noch dass alle Verbindungen stimmen."
    : "It is an orientation aid, not a guarantee that the model can be built or that every connection is correct.");
  expect(helpAction("instruction.highlightLabel").querySelector(".lucide-scan-square")).not.toBeNull();
  expect(helpAction("instruction.fadePreviousLabel").querySelector(".lucide-eye-dashed")).not.toBeNull();
  expect(helpAction("instruction.exportPdf").querySelector(".lucide-file-down")).not.toBeNull();
  expect(helpAction("instruction.exportStudioPdf").querySelector(".lucide-file-down")).not.toBeNull();
  expect(helpAction("instruction.help.dragTitle").querySelector(".gesture-guide-button-visual")).toBeNull();
  expect(helpAction("instruction.help.filterPartsTitle").querySelector(".gesture-guide-button-visual")).toBeNull();
  expect(helpButton.getAttribute("aria-expanded")).toBe("true");
  await act(async () => help.querySelector<HTMLButtonElement>(".gesture-guide-dialog > .dialog-close-button--overlay")!.click());
  expect(document.body.querySelector('[data-testid="dialog-instructions-help"]')).toBeNull();
  const helpCss = readFileSync("src/components/mobile/editor.css", "utf8");
  expect(helpCss).toMatch(/\.gesture-guide-dialog\s*\{[^}]*width:\s*min\(620px/);
  expect(helpCss).toMatch(/\.dark \.app-dialog-surface\s*\{/);
});

it("finds instruction parts by German aliases, English names, and identifiers", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument("Instruction part search");
  source.bricks = [
    { id: "part-classic", type: "brick-2x4", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "part-narrow", type: "brick-1x2", color: "#00ff00", x: 0, y: 0, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Step 1", notes: "", partIds: ["part-classic", "part-narrow"] },
  ] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const search = host.querySelector<HTMLInputElement>('[data-testid="input-instructions-part-search"]')!;
  const setQuery = (query: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const part = (id: string) => host.querySelector(`[data-testid="checkbox-instructions-part-${id}"]`);

  setQuery("stein");
  expect(part("part-classic")).not.toBeNull();
  expect(part("part-narrow")).not.toBeNull();
  expect(host.textContent).toContain("Classic brick");
  expect(host.textContent).toContain("Narrow brick");

  setQuery("Classic brick");
  expect(part("part-classic")).not.toBeNull();
  expect(part("part-narrow")).toBeNull();

  setQuery("part-narrow");
  expect(part("part-classic")).toBeNull();
  expect(part("part-narrow")).not.toBeNull();
});

it("finds imported instruction parts by LDraw and confirmed BrickLink IDs", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument("Imported instruction part search");
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat";
  source.imported = {
    version: 1, format: "ldr", sourceName: "Imported instruction part search",
    originalBytes: [], sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  source.imported.instances[0]!.part = {
    ...source.imported.instances[0]!.part, ldrawId: "3001", brickLinkId: "3001a", name: "Imported brick label",
    mapping: { status: "confirmed", candidates: [
      {
        ldrawId: "3001", brickLinkId: "3001a", name: "Catalog searchable name", variant: "Exact part",
        sourceUrl: "https://example.com/part", sourceLine: "verified mapping", sourceSha256: "a".repeat(64),
        author: "Test source", license: "CC0-1.0", mappingSet: "test", version: "1",
      },
      {
        ldrawId: "3001", brickLinkId: "3001a", name: "Second verified catalog name", variant: "Same confirmed ID",
        sourceUrl: "https://example.com/part", sourceLine: "second verified mapping", sourceSha256: "c".repeat(64),
        author: "Test source", license: "CC0-1.0", mappingSet: "test", version: "1",
      },
    ] },
  };
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Step 1", notes: "", partIds: [source.imported.instances[0]!.id] },
  ] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const search = host.querySelector<HTMLInputElement>('[data-testid="input-instructions-part-search"]')!;
  const setQuery = (query: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  setQuery("3001");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Imported brick label");

  setQuery("3001.dat");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Imported brick label");

  setQuery("3001a");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Imported brick label");

  setQuery(source.imported.instances[0]!.id);
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Imported brick label");

  setQuery("Imported brick label");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();

  setQuery("Catalog searchable name");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
  expect(host.textContent).toContain("Imported brick label");
  expect(host.textContent).not.toContain("Catalog searchable name");

  setQuery("Second verified catalog name");
  expect(host.querySelector(`[data-testid="checkbox-instructions-part-${source.imported.instances[0]!.id}"]`)).not.toBeNull();
});

it("does not search ambiguous or unknown BrickLink mapping names", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  const source = createEmptyDocument("Unconfirmed imported instruction part search");
  const sourceText = [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 parts/3001.dat",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 parts/3002.dat",
  ].join("\n");
  source.imported = {
    version: 1, format: "ldr", sourceName: "Unconfirmed imported instruction part search",
    originalBytes: [], sourceText, ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  const evidence = (ldrawId: string, brickLinkId: string, name: string) => ({
    ldrawId, brickLinkId, name, variant: "Candidate",
    sourceUrl: "https://example.com/part", sourceLine: "candidate mapping", sourceSha256: "b".repeat(64),
    author: "Test source", license: "CC0-1.0" as const, mappingSet: "test", version: "1",
  });
  const [ambiguous, unknown] = source.imported.instances;
  ambiguous!.part.mapping = { status: "ambiguous", candidates: [
    evidence("3001", "3001a", "Ambiguous catalog name"),
    evidence("3001", "3001b", "Another ambiguous catalog name"),
  ] };
  unknown!.part.mapping = { status: "unknown", candidates: [
    evidence("3002", "3002x", "Unknown catalog name"),
  ] };
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Step 1", notes: "", partIds: source.imported.instances.map(instance => instance.id) },
  ] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));

  act(() => host.querySelector<HTMLButtonElement>('[data-testid="tab-instructions-all-parts"]')!.click());
  const search = host.querySelector<HTMLInputElement>('[data-testid="input-instructions-part-search"]')!;
  const setQuery = (query: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const part = (id: string) => host.querySelector(`[data-testid="checkbox-instructions-part-${id}"]`);

  setQuery("Ambiguous catalog name");
  expect(part(ambiguous!.id)).toBeNull();
  expect(part(unknown!.id)).toBeNull();
  setQuery("Unknown catalog name");
  expect(part(ambiguous!.id)).toBeNull();
  expect(part(unknown!.id)).toBeNull();
});

it("keeps the step-delete confirmation readable in dark mode", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  const source = createEmptyDocument();
  source.bricks = [
    { id: "first", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 },
    { id: "second", type: "brick-1x2", color: "#00ff00", x: 20, y: 0, z: 0, rotation: 0 },
  ];
  source.instructions = { version: 1, source: "manual", edited: true, warnings: [], steps: [
    { id: "step-one", title: "Schritt 1", notes: "", partIds: ["first"] },
    { id: "step-two", title: "Schritt 2", notes: "", partIds: ["second"] },
  ] };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<InstructionsPanel document={source} onChange={() => {}} onClose={() => {}}
    onExportPDF={async () => {}} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="button-instructions-delete-step"]')!.click());
  expect(host.querySelector('[data-testid="button-instructions-delete-confirm"]')?.textContent).toBe("Löschen");
  expect(host.textContent).toContain("folgenden Schritt");
  const darkCss = readFileSync("src/dark-theme.css", "utf8");
  expect(darkCss).toMatch(/\.dark \.ins-shell \.ins-delete-step-confirm\s*\{[^}]*background:\s*hsl\(var\(--destructive\)\)[^}]*color:\s*hsl\(var\(--destructive-foreground\)\)\s*!important/);
});

it("exports the saved step unchanged without angle or note fields", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = createEmptyDocument();
  source.bricks = [{ id: "b", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 }];
  source.instructions = { version: 1, source: "manual", edited: false, warnings: [], steps: [
    { id: "one", title: "One", notes: "", partIds: ["b"], rotation: [0, 0, 0] },
  ] };
  const onExportPDF = vi.fn(async () => {});
  const onChange = vi.fn();
  function Harness() {
    return <InstructionsPanel document={source} onChange={onChange}
      onClose={() => {}} onExportPDF={onExportPDF} />;
  }
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root!.render(<Harness />));

  expect(host.querySelector('[data-testid="input-instructions-rotation-x"]')).toBeNull();
  expect(host.querySelector('[data-testid="input-instructions-step-notes"]')).toBeNull();

  openPdf();
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  expect(onChange).not.toHaveBeenCalled();
  expect(onExportPDF).toHaveBeenCalledOnce();
  expect(onExportPDF.mock.calls[0][0].steps[0].rotation).toEqual([0, 0, 0]);
  expect(source.instructions?.steps[0].rotation).toEqual([0, 0, 0]);
});
