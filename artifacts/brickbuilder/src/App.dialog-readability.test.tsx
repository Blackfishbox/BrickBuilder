// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Euler, Matrix4 } from "three";
import { readFileSync } from "node:fs";
import App from "./App";
import { I18nProvider, LANGUAGE_STORAGE_KEY } from "@/i18n/I18nProvider";
import { translate } from "@/i18n/messages";
import { getAppLogoUrl } from "@/platform/seasonal-branding";
import { createEmptyDocument } from "@/features/editor/model";
import { GESTURE_GUIDE_SECTIONS, HELP_BUTTON_SECTIONS, HELP_MODE_OVERVIEW } from "@/features/engine/gesture-guide";
import { CONTROL_SYMBOLS } from "@/features/engine/control-symbols";
import { GETTING_STARTED_STORAGE_KEY } from "@/features/engine/getting-started";
import { connectionFixture, partLine } from "@/features/connections/fixtures";
import { rotationAnchors } from "@/features/connections/rotation-anchors";
import { parseInventory } from "@/features/inventory/import";
import { parseLDraw } from "@/features/formats/ldraw/parser";
import { importInternal } from "@/features/formats/internal/adapter";
import { readStudioInstructions } from "@/features/instructions/studio";
import { sourceInstructionPlan } from "@/features/instructions/model";
import { COLOR_THEME_STORAGE_KEY } from "@/platform/color-theme";
import { ANDROID_BACK_EVENT, dismissAndroidBackLayer, installAndroidBackNavigation } from "@/platform/android-back";
const premium = vi.hoisted(() => ({ active: false, status: "ready" }));
const pdfExport = vi.hoisted(() => ({ run: vi.fn() }));
const backupDownload = vi.hoisted(() => ({
  exportFile: vi.fn(async (..._args: [Uint8Array, string, string]) => undefined),
}));
vi.mock("@/features/premium/usePremium", () => ({ usePremium: () => premium }));
vi.mock("@/platform/instruction-pdf-export", () => ({
  exportInstructionPdfFile: (options: unknown) => pdfExport.run(options),
}));
vi.mock("@/platform/export-file", async importOriginal => ({
  ...await importOriginal<typeof import("@/platform/export-file")>(),
  exportFile: backupDownload.exportFile,
}));
vi.mock("@/features/premium/PremiumDialog", () => ({
  default: ({ onClose, previewMode = false }: { onClose(): void; previewMode?: boolean }) => (
    <div data-testid="mock-premium-dialog" data-preview-mode={String(previewMode)}>
    <button type="button" data-testid="close-mock-premium-dialog" onClick={onClose}>Close Premium</button>
    </div>
  ),
}));
const soundPreference = vi.hoisted(() => ({ enabled: true, changed: vi.fn() }));
vi.mock("@/platform/sound-effects", () => ({
  areSoundEffectsEnabled: () => soundPreference.enabled,
  setSoundEffectsEnabled: (enabled: boolean) => {
    soundPreference.enabled = enabled;
    soundPreference.changed(enabled);
  },
}));

const darkThemeCss = readFileSync("src/dark-theme.css", "utf8");
const editorCss = readFileSync("src/components/mobile/editor.css", "utf8");
const floatingMenuCss = readFileSync("src/floating-menu-theme.css", "utf8");
const instructionsCss = readFileSync("src/features/instructions/instructions.css", "utf8");
const brandCss = readFileSync("src/brand-theme.css", "utf8");
const themeCss = readFileSync("src/index.css", "utf8");
const formatDialogCss = readFileSync("src/features/formats/format-dialog.css", "utf8");
const storageManagerCss = readFileSync("src/features/storage/storage-manager.css", "utf8");

const { editor, getStorageOverview, clearRemovableStorage, canvasProps } = vi.hoisted(() => ({
  editor: {} as Record<string, any>,
  getStorageOverview: vi.fn(),
  clearRemovableStorage: vi.fn(),
  canvasProps: { current: {} as Record<string, any> },
}));

vi.mock("@/features/editor/useBuilder", () => ({ useBuilder: () => editor }));
vi.mock("@/features/catalog/client", () => ({
  useCatalog: () => ({ status: "ready" }),
  catalogManifest: { version: "test", bytes: 1024 },
  resolveStoredInventory: async (inventory: { rows: { id: string; partId: string; colorId: string }[] }) => ({
    inventory,
    resolutions: Object.fromEntries(inventory.rows.map(row => [row.id, {
      parts: [{ ldrawId: row.partId, name: `Teil ${row.partId}` }],
      colors: [{ ldrawCode: row.colorId, name: `Farbe ${row.colorId}`, hex: "#b40000" }],
    }])),
  }),
  previewInventory: vi.fn(),
}));
vi.mock("@/features/engine/BuilderCanvas", () => ({
  default: (props: {
    showConstructionControls?: boolean;
    groupSelectionOpen?: boolean;
    onToggleGroupSelection?: () => void;
    [key: string]: any;
  }) => {
    canvasProps.current = props;
    return <div data-testid="mock-canvas" data-construction-controls={String(props.showConstructionControls)}
      onPointerDown={() => props.onSelect?.(null)}>
      <div data-testid="construction-controls">
        {props.toolMode === "select" && <button type="button"
          data-testid="button-group-selection" className={props.groupSelectionOpen ? "is-open" : ""}
          aria-label="Open multi-selection" title="Multi-selection" aria-expanded={Boolean(props.groupSelectionOpen)}
          onClick={props.onToggleGroupSelection}>
          <CONTROL_SYMBOLS.group size={20} aria-hidden="true" />
        </button>}
        {props.submodelActions}
      </div>
    </div>;
  },
}));
vi.mock("@/features/parts/PartsLibrary", () => ({
  default: (props: { selectedPartId?: string; highlightSearch?: boolean; onSelect?: (part: any) => unknown }) => <div><input
    aria-label="Search parts" data-testid="input-search-library"
    data-tour-target={props.highlightSearch ? "true" : undefined} />
    {!props.selectedPartId && <button type="button" data-testid="mock-part-choice"
      onClick={() => void props.onSelect?.({ ldrawId: "3003.dat", name: "Brick 2 x 2" })}>Choose part</button>}
  </div>,
}));
vi.mock("@/features/catalog/EvidencedColorPicker", () => ({
  default: (props: {
    current?: { ldrawCode: string }[];
    mobile?: boolean;
    highlightFirstColor?: boolean;
    onChange?: (color: { value: string; ldrawCode: string }, bypassEvidence?: boolean) => void;
  }) => <>
    {props.mobile && <input type="search" data-testid="color-search" aria-label="Search colors" />}
    {props.mobile && <button type="button" data-testid="mobile-current-color-option"
      onClick={() => props.onChange?.({ value: "#d75b3f", ldrawCode: props.current?.[0]?.ldrawCode ?? "4" })}>
      Current color
    </button>}
    {props.mobile && <button type="button" data-testid="mobile-unverified-color-option"
      data-tour-target={props.highlightFirstColor ? "true" : undefined}
      onClick={() => props.onChange?.({ value: "#00451A", ldrawCode: "288" }, true)}>
      Unverified Dark Green
    </button>}
    <button type="button" data-testid={props.mobile ? "mobile-color-option" : "mock-color-picker"}
      data-tour-target={props.highlightFirstColor ? "true" : undefined}
      onClick={() => props.onChange?.({ value: "#112233", ldrawCode: "1" })}>Farbauswahl</button>
  </>,
}));
vi.mock("@/features/inventory/InventoryThumbnail", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/features/parts/PreparedPartThumbnail", () => ({
  default: (props: { model: { instances: unknown[] }; partId: string }) =>
    <span data-testid="prepared-part-thumbnail" data-part-id={props.partId} data-instance-count={props.model.instances.length} />,
}));
vi.mock("@/storage/management", () => ({
  getStorageOverview,
  projectStorageBytes: vi.fn().mockResolvedValue(3 * 1024 * 1024),
  clearRemovableStorage,
  removeGeometrySnapshot: vi.fn(),
  removeInstalledPackage: vi.fn(),
  removeStoredProject: vi.fn(),
}));
vi.mock("@/storage/database", () => ({ loadProject: vi.fn() }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let textScaleStyle: HTMLStyleElement | undefined;
let oldWidth: number;
let oldHeight: number;
const originalNavigatorLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
const originalNavigatorLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
const originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");

afterEach(() => {
  vi.restoreAllMocks();
  premium.active = false; premium.status = "ready";
  pdfExport.run.mockReset();
  soundPreference.enabled = true;
  soundPreference.changed.mockClear();
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  textScaleStyle?.remove();
  textScaleStyle = undefined;
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  if (originalNavigatorLanguage) Object.defineProperty(navigator, "language", originalNavigatorLanguage);
  else Reflect.deleteProperty(navigator, "language");
  if (originalNavigatorLanguages) Object.defineProperty(navigator, "languages", originalNavigatorLanguages);
  else Reflect.deleteProperty(navigator, "languages");
  if (originalVisibilityState) Object.defineProperty(document, "visibilityState", originalVisibilityState);
  else Reflect.deleteProperty(document, "visibilityState");
  canvasProps.current = {};
  Object.defineProperty(window, "innerWidth", { configurable: true, value: oldWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: oldHeight });
});

async function mount(
  theme: "light" | "dark",
  withSelection = false,
  language: "en" | "de" = "de",
  options: {
    viewport?: { width: number; height: number };
    projects?: { id: string; name: string; brickCount: number }[];
    firstVisit?: boolean;
    savedTourStep?: number | null;
    platform?: "android" | "pwa";
    saveLanguage?: boolean;
    browserLanguage?: string;
    blockedPreferenceStorage?: boolean;
    loadingProject?: boolean;
  } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", options.platform === "pwa" ? "false" : "true");
  oldWidth = window.innerWidth;
  oldHeight = window.innerHeight;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: options.viewport?.width ?? 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: options.viewport?.height ?? 844 });
  if (options.browserLanguage) {
    Object.defineProperty(navigator, "language", { configurable: true, value: options.browserLanguage });
    Object.defineProperty(navigator, "languages", { configurable: true, value: [options.browserLanguage] });
  }
  localStorage.setItem(COLOR_THEME_STORAGE_KEY, theme);
  if (options.saveLanguage !== false) localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  else localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  if (options.firstVisit) localStorage.removeItem(GETTING_STARTED_STORAGE_KEY);
  else localStorage.setItem(GETTING_STARTED_STORAGE_KEY, JSON.stringify({
    seen: true, step: options.savedTourStep ?? null, version: 5,
  }));
  if (options.blockedPreferenceStorage) {
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (key) {
      if (key === COLOR_THEME_STORAGE_KEY || key === LANGUAGE_STORAGE_KEY) {
        throw new Error("preference storage disabled");
      }
      return getItem.call(this, key);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      if (key === COLOR_THEME_STORAGE_KEY || key === LANGUAGE_STORAGE_KEY) {
        throw new Error("preference storage disabled");
      }
      return setItem.call(this, key, value);
    });
  }

  const document = createEmptyDocument("Mobile-Dialoge");
  if (withSelection) {
    document.bricks = [
      { id: "selected-brick", type: "brick-2x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-brick", type: "brick-1x2", color: "#1e5aa8", x: 4, y: 0, z: 0, rotation: 0 },
    ];
  }
  document.inventory = parseInventory("part_id,color_id,quantity\n3001,5,2", "mobile.csv");
  Object.assign(editor, {
    isReady: !options.loadingProject,
    document,
    bricks: document.bricks,
    imported: undefined,
    selectedId: withSelection ? "selected-brick" : null,
    selectedInstance: null,
    selectedPart: null,
    selectedInventory: null,
    selectedType: "brick-2x4",
    selectedColor: "#d75b3f",
    selectedColorCode: "4",
    toolMode: withSelection ? "select" : "view",
    projectName: "Mobile-Dialoge",
    projects: options.projects ?? [],
    hasSavedProjectsAtStartup: (options.projects?.length ?? 0) > 0,
    brickCount: 0,
    canUndo: false,
    canRedo: false,
    isSaving: false,
    savedAt: null,
    saveError: "",
    saveRetryAvailable: false,
    newProjectError: null,
    partLoading: false,
    partError: "",
    cancelPartPreparation: vi.fn(),
    changeHeight: vi.fn(),
    deleteSelected: vi.fn(),
    duplicateSelected: vi.fn().mockReturnValue([]),
    changeSelectedParts: vi.fn().mockResolvedValue([]),
    importProject: vi.fn(),
    move: vi.fn(),
    nudgeSelected: vi.fn(),
    openProject: vi.fn(),
    place: vi.fn(),
    redo: vi.fn(),
    refreshProjects: vi.fn().mockResolvedValue([]),
    rotateSelected: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(),
    selectInventoryPart: vi.fn(),
    selectLibraryPart: vi.fn(),
    setInstructionPlan: vi.fn(),
    setProjectName: vi.fn(),
    setSelectedColor: vi.fn(),
    setSelectedRotation: vi.fn(),
    setSelectedImportedControlAngle: vi.fn(),
    setSelectedTilt: vi.fn(),
    beginSelectedRotationEdit: vi.fn(),
    endSelectedRotationEdit: vi.fn(),
    getConstructionGround: vi.fn(() => 0),
    setToolMode: vi.fn(),
    startNewProject: vi.fn(),
    undo: vi.fn(),
    replacePartsInventory: vi.fn(),
  });
  getStorageOverview.mockResolvedValue({
    browser: { usage: 4096, quota: 8192 },
    pendingPdfCacheCleanups: [],
    partImages: { count: 2, bytes: 4096 },
    pdfResumeData: { bytes: 256 },
    projects: [
      { id: editor.document.id, name: "Geöffnetes Modell", bytes: 1024, detail: "1 Teil" },
      { id: "older-project", name: "Früheres Modell", bytes: 2048, detail: "2 Teile" },
    ],
    packages: [{ id: "parts-package", name: "Teilepaket", bytes: 512, detail: "1 Teil · 1 Datei" }],
    snapshots: [{ id: "snapshot", name: "3001.dat", bytes: 128, detail: "1 Datei" }],
    catalogSnapshots: [],
  });

  host = documentRef.createElement("div");
  documentRef.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(documentRef.documentElement.classList.contains("dark")).toBe(theme === "dark");
  expect(documentRef.documentElement.style.colorScheme).toBe(theme);
  return host;
}

it("shows a failed blank-project save with a clear retry action", async () => {
  const container = await mount("light", false, "en");
  editor.startNewProject.mockRejectedValueOnce(new Error("disk"));
  editor.newProjectError = "Could not save the empty project. Your current project is still open; retry to try again.";
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-workshop-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-new-project"]')!.click());

  expect(container.querySelector('[data-testid="status-new-project-error"]')?.textContent)
    .toBe(editor.newProjectError);
  expect(container.querySelector('[data-testid="button-confirm-new"]')?.textContent?.trim()).toBe("Try again");
  expect(container.querySelector('[data-testid="status-save"]')?.textContent).toContain(editor.newProjectError);
  expect(container.querySelector('[data-testid="button-retry-save"]')).toBeNull();
});

it("offers a direct retry for a failed regular save", async () => {
  const container = await mount("light", false, "en");
  editor.saveError = "Storage write failed";
  editor.saveRetryAvailable = true;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  const retry = container.querySelector<HTMLButtonElement>('[data-testid="button-retry-save"]');
  expect(retry?.textContent?.trim()).toBe("Try again");
  expect(container.querySelector('[data-testid="status-save"]')?.textContent).toContain("Storage write failed");
  await act(async () => retry!.click());
  expect(editor.save).toHaveBeenCalledTimes(1);
});

it("exports an importable JSON backup of the open document after storage failure", async () => {
  const container = await mount("light", false, "en");
  editor.saveError = "Storage write failed";
  editor.saveRetryAvailable = true;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const original = editor.document;
  const backup = container.querySelector<HTMLButtonElement>('[data-testid="button-export-storage-backup"]')!;
  expect(backup.textContent).toContain("Download backup (JSON)");

  await act(async () => backup.click());

  expect(backupDownload.exportFile).toHaveBeenCalledTimes(1);
  const [bytes, filename, mime] = backupDownload.exportFile.mock.calls[0];
  expect(filename).toMatch(/\.json$/);
  expect(mime).toBe("application/json");
  const reopened = importInternal(bytes);
  expect(reopened.bricks).toEqual(original.bricks);
  expect(reopened.inventory).toEqual(original.inventory);
  expect(editor.document).toBe(original);
  expect(container.querySelector('[data-testid="status-storage-backup"]')?.textContent).toContain(filename);
});

it("reports backup export failures without changing the open document", async () => {
  const container = await mount("light", false, "en");
  editor.saveError = "Storage write failed";
  editor.saveRetryAvailable = true;
  backupDownload.exportFile.mockRejectedValueOnce(new Error("download unavailable"));
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const original = editor.document;

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-export-storage-backup"]')!.click());

  expect(container.querySelector('[data-testid="status-storage-backup"]')?.textContent).toBe("Export failed.");
  expect(container.querySelector('[data-testid="status-storage-backup"]')?.getAttribute("role")).toBe("alert");
  expect(editor.document).toBe(original);
});

it("renders and keeps language and theme controls usable when preference storage fails", async () => {
  const container = await mount("light", false, "de", {
    platform: "pwa",
    browserLanguage: "en-US",
    blockedPreferenceStorage: true,
  });
  expect(container.querySelector('[data-testid="button-toggle-theme"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="button-language-menu"]')?.getAttribute("aria-label")).toBe("Language");
  expect(documentRef.documentElement.lang).toBe("en");

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="language-option-de"]')!.click());
  expect(documentRef.documentElement.lang).toBe("de");
  expect(container.querySelector('[data-testid="button-language-menu"]')?.getAttribute("aria-label")).toBe("Sprache");

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-theme"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-theme"]')!.click());
  expect(documentRef.documentElement.classList.contains("dark")).toBe(true);
  expect(documentRef.documentElement.style.colorScheme).toBe("dark");
});

it("does not prompt on PWA browser back, close, or reload", async () => {
  const confirm = vi.spyOn(window, "confirm");
  const pushState = vi.spyOn(window.history, "pushState");
  await mount("light", false, "de", { platform: "pwa" });

  window.dispatchEvent(new PopStateEvent("popstate"));
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);

  expect(confirm).not.toHaveBeenCalled();
  expect(pushState).not.toHaveBeenCalled();
  expect(beforeUnload.defaultPrevented).toBe(false);
});

const documentRef = globalThis.document;

it("closes help and editor menus on Android back before permitting an exit request", async () => {
  const container = await mount("light", true);
  const uninstall = installAndroidBackNavigation();
  const back = () => {
    const event = new Event(ANDROID_BACK_EVENT, { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  try {
    for (const [opener, surface] of [
      ["button-gesture-help", '[data-testid="dialog-gesture-help"]'],
      ["button-project-menu", ".project-popover"],
      ["mobile-button-parts", '[data-testid="drawer-parts"]'],
      ["mobile-button-colors", '[data-testid="drawer-colors"]'],
    ]) {
      await act(async () => container.querySelector<HTMLButtonElement>(`[data-testid="${opener}"]`)!.click());
      expect(documentRef.querySelector(surface)).not.toBeNull();
      expect(back()).toBe(true);
      expect(documentRef.querySelector(surface)).toBeNull();
      expect(back()).toBe(false);
    }
  } finally { uninstall(); }
});

function cssRule(css: string, selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escapedSelector}\\s*\\{([^}]*)\\}`, "g"))];
  expect(matches.length, `Expected a CSS rule for ${selector}`).toBeGreaterThan(0);
  return matches.reduce<Record<string, string>>((declarations, match) => {
    for (const [, property, value] of match[1].matchAll(/([a-z-]+)\s*:\s*([^;]+);?/g)) {
      declarations[property] = value.trim();
    }
    return declarations;
  }, {});
}

it("shares the fine-adjustment palette across floating menus", () => {
  expect(floatingMenuCss).toContain("--floating-toggle-bg: hsl(var(--muted));");
  expect(floatingMenuCss).toContain("--floating-panel-bg: hsl(var(--card));");
  expect(floatingMenuCss).toContain("--floating-action-bg: hsl(var(--muted));");
  expect(floatingMenuCss).toContain(
    ":is(.fine-position-toggle, .tilt-controls-toggle, .camera-view-toggle)",
  );
  expect(floatingMenuCss).toContain(
    ":is(.fine-position-panel, .rotation-selection-panel, .tilt-panel, .camera-view-panel)",
  );
  expect(floatingMenuCss).toMatch(
    /\.dark \.tilt-anchor-control select option\s*\{[^}]*background-color:\s*hsl\(var\(--input\)\)[^}]*color:\s*hsl\(var\(--foreground\)\)/s,
  );
  expect(floatingMenuCss).toContain(".tilt-panel.is-dark .tilt-anchor-control select,\n.tilt-panel.is-dark .tilt-anchor-control select option");
  expect(floatingMenuCss).toContain("--floating-panel-bg: hsl(var(--card));");
  expect(floatingMenuCss).toContain("background-color: hsl(var(--input)) !important;");
  expect(floatingMenuCss).toContain(".dark {");
});

it("keeps part selection errors readable in dark mode", () => {
  expect(cssRule(darkThemeCss, ".dark :is(.plib, .parts-drawer) .plib-error").color)
    .toBe("hsl(8 80% 82%)");
  expect(cssRule(darkThemeCss, ".dark .plib .plib-alert")).toMatchObject({
    background: "hsl(8 38% 22%)",
    color: "hsl(8 80% 82%)",
  });
});

it("moves the getting-started tour to the right on short landscape screens", () => {
  const landscape = editorCss.slice(editorCss.indexOf("@media (orientation: landscape) and (max-height: 560px)"));
  const tourStart = landscape.indexOf(".getting-started-tour.is-main-menu-step {");
  const tourRule = landscape.slice(tourStart, landscape.indexOf("}", tourStart) + 1);
  expect(tourRule).toContain("left: auto;");
  expect(tourRule).toContain("right: max(12px, env(safe-area-inset-right));");
  expect(landscape.slice(0, tourStart)).not.toContain("right: max(12px, env(safe-area-inset-right));");
});

it.each(["de", "en"] as const)("shows the sound and language icons beside the theme button in %s", async language => {
  const container = await mount("light", false, language);
  const theme = container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-theme"]')!;
  const sound = container.querySelector<HTMLButtonElement>('[data-testid="button-toggle-sound"]')!;
  const languageButton = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  const languageControl = container.querySelector<HTMLElement>(".language-menu")!;
  const headerControls = [...container.querySelectorAll<HTMLElement>(".topbar-end .theme-toggle:not(.topbar-settings-trigger)")];
  expect(languageButton.getAttribute("aria-label")).toBe(language === "de" ? "Sprache" : "Language");
  expect(languageButton.getAttribute("aria-haspopup")).toBe("menu");
  expect(languageButton.textContent).toBe(language === "de" ? "Sprache: Deutsch" : "Language: English");
  expect(languageButton.querySelector("svg")).not.toBeNull();
  expect(headerControls.indexOf(sound)).toBe(headerControls.indexOf(theme) + 1);
  expect(languageControl.contains(languageButton)).toBe(true);
  expect(headerControls.indexOf(languageButton)).toBe(headerControls.indexOf(sound) + 1);
  expect(sound.getAttribute("aria-pressed")).toBe("true");
  expect(sound.getAttribute("aria-label")).toBe(language === "de" ? "Töne ausschalten" : "Turn sound effects off");
  await act(async () => sound.click());
  expect(sound.getAttribute("aria-pressed")).toBe("false");
  expect(sound.getAttribute("aria-label")).toBe(language === "de" ? "Töne einschalten" : "Turn sound effects on");
  expect(soundPreference.changed).toHaveBeenCalledWith(false);
  expect(container.querySelector('[role="menu"]')).toBeNull();

  await act(async () => languageButton.click());
  const dropdown = container.querySelector<HTMLElement>('[role="menu"]')!;
  expect(dropdown.closest('[role="dialog"]')).toBeNull();
  expect(dropdown.querySelector('[data-testid="language-option-en"]')?.textContent).toBe(language === "de" ? "Englisch" : "English");
  expect(dropdown.querySelector('[data-testid="language-option-de"]')?.textContent).toBe(language === "de" ? "Deutsch" : "German");
  expect(dropdown.querySelector(`[data-testid="language-option-${language}"]`)?.getAttribute("aria-checked")).toBe("true");
  await act(async () => languageButton.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  const menu = container.querySelector<HTMLElement>(".project-popover")!;
  expect(menu.querySelector(".popover-eyebrow")).toBeNull();
  for (const icon of menu.querySelectorAll(".popover-action svg")) {
    expect(icon.getAttribute("width")).toBe("20");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
  }
  expect(menu.querySelector('[data-testid="select-language"]')).toBeNull();
  expect(editorCss).toMatch(/\.popover-action\s*\{[^}]*min-height: 48px/);
  expect(editorCss).toMatch(/\.popover-action\s*\{[^}]*font-size: 14px/);
  expect(editorCss).toContain(".language-dropdown");
  expect(brandCss).toContain("max-width: calc(100vw - 24px)");
});

it.each([
  ["de", "Werkzeug", "Modus"],
  ["en", "Tool", "Mode"],
] as const)("uses a mode heading in landscape for %s", async (language, portraitLabel, landscapeLabel) => {
  const container = await mount("light", false, language, { viewport: { width: 844, height: 390 } });
  const heading = container.querySelector(".tool-rail .section-heading h2")!;
  expect(heading.querySelector(".section-heading-portrait")?.textContent).toBe(portraitLabel);
  expect(heading.querySelector(".section-heading-landscape")?.textContent).toBe(landscapeLabel);
  expect(editorCss).toMatch(/@media\s*\(orientation:\s*landscape\)\s*\{\s*\.section-heading-portrait\s*\{\s*display:\s*none/);
  expect(editorCss).toMatch(/\.section-heading-landscape\s*\{\s*display:\s*inline/);
});

it.each(["de", "en"] as const)("focuses the selected language option when the menu opens in %s", async language => {
  const container = await mount("light", false, language);
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;

  await act(async () => trigger.click());

  const selectedOption = container.querySelector<HTMLButtonElement>(`[data-testid="language-option-${language}"]`);
  expect(selectedOption).not.toBeNull();
  expect(document.activeElement).toBe(selectedOption);
});

it.each(["de", "en"] as const)("supports language menu keys from both options in %s", async language => {
  const container = await mount("light", false, language);
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  await act(async () => trigger.click());

  const keyCases = [
    { from: "en", key: "ArrowDown", to: "de" },
    { from: "en", key: "ArrowUp", to: "de" },
    { from: "en", key: "Home", to: "en" },
    { from: "en", key: "End", to: "de" },
    { from: "de", key: "ArrowDown", to: "en" },
    { from: "de", key: "ArrowUp", to: "en" },
    { from: "de", key: "Home", to: "en" },
    { from: "de", key: "End", to: "de" },
  ] as const;

  for (const { from, key, to } of keyCases) {
    const startingOption = container.querySelector<HTMLButtonElement>(`[data-testid="language-option-${from}"]`)!;
    const expectedOption = container.querySelector<HTMLButtonElement>(`[data-testid="language-option-${to}"]`)!;
    startingOption.focus();
    await act(async () => {
      startingOption.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(document.activeElement, `${language} locale, ${key} from ${from}`).toBe(expectedOption);
  }
});

it.each([
  ["Enter", "de"],
  ["Enter", "en"],
  [" ", "de"],
  [" ", "en"],
] as const)("selects the focused language with %s in %s", async (key, language) => {
  const container = await mount("light", false, language);
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  await act(async () => trigger.click());

  const targetLanguage = language === "en" ? "de" : "en";
  const targetOption = container.querySelector<HTMLButtonElement>(`[data-testid="language-option-${targetLanguage}"]`)!;
  targetOption.focus();
  await act(async () => {
    targetOption.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

  expect(documentRef.documentElement.lang).toBe(targetLanguage);
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe(targetLanguage);
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

it.each([
  { screen: "320px-wide screen", width: 320, height: 568 },
  { screen: "short landscape screen", width: 568, height: 320 },
])("keeps the project menu scrollable and within the screen at 200% text size on a $screen", async ({ width, height }) => {
  const lastProjectName = "Zuletzt gespeichertes Modell mit langem Namen";
  const container = await mount("light", false, "de", {
    viewport: { width, height },
    projects: Array.from({ length: 8 }, (_, index) => ({
      id: `saved-project-${index}`,
      name: index === 7 ? lastProjectName : `Gespeichertes Modell ${index + 1}`,
      brickCount: index + 1,
    })),
  });

  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());

  const menu = container.querySelector<HTMLElement>(".project-popover")!;
  const language = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]');
  const lastProject = menu.querySelector<HTMLButtonElement>('[data-testid="button-open-project-saved-project-7"]')!;
  const menuSizing = cssRule(editorCss, ".project-popover");
  const brandSizing = cssRule(brandCss, ".project-popover");
  const savedProjectText = cssRule(editorCss, ".saved-project-name");

  expect(textScaleStyle.textContent).toContain("text-size-adjust: 200%");
  expect(language).not.toBeNull();
  expect(menu.querySelector('[data-testid="select-language"]')).toBeNull();
  expect(lastProject.textContent).toContain(lastProjectName);
  expect(menuSizing.width).toBe("min(340px, calc(100vw - 28px))");
  expect(brandSizing["max-width"]).toBe("calc(100vw - 24px)");
  expect(brandSizing["max-height"]).toBe("min(76dvh, 680px)");
  expect(menuSizing["overflow-y"]).toBe("auto");
  expect(savedProjectText.overflow).toBe("hidden");
  expect(savedProjectText["-webkit-line-clamp"]).toBe("2");
  expect(savedProjectText["overflow-wrap"]).toBe("anywhere");
});

it("keeps an empty project-name draft while editing and saves the replacement on blur", async () => {
  const container = await mount("light");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  const input = container.querySelector<HTMLInputElement>('[data-testid="input-project-name"]')!;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  await act(async () => input.focus());
  await act(async () => {
    valueSetter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("");
  expect(editor.setProjectName).not.toHaveBeenCalled();

  await act(async () => {
    valueSetter.call(input, "Neuer Entwurf");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.blur();
  });
  expect(editor.setProjectName).toHaveBeenCalledWith("Neuer Entwurf");
});

it("does not accept a blank project name when editing ends", async () => {
  const container = await mount("light");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  const input = container.querySelector<HTMLInputElement>('[data-testid="input-project-name"]')!;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  await act(async () => input.focus());
  await act(async () => {
    valueSetter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("");

  await act(async () => input.blur());
  expect(editor.setProjectName).not.toHaveBeenCalled();
  expect(input.value).toBe("Mobile-Dialoge");
});

it("keeps keyboard focus visible through the project menu at 200% text size on a short mobile screen", async () => {
  const container = await mount("light", false, "en", {
    viewport: { width: 320, height: 280 },
    projects: Array.from({ length: 8 }, (_, index) => ({
      id: `keyboard-project-${index}`,
      name: `Saved model ${index + 1}`,
      brickCount: index + 1,
    })),
  });
  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);

  const opener = container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!;
  opener.focus();
  await act(async () => opener.click());
  const menu = container.querySelector<HTMLElement>("#project-menu")!;
  const focusableControls = [...menu.querySelectorAll<HTMLElement>("input:not([disabled]), button:not([disabled])")];
  const lastProject = menu.querySelector<HTMLButtonElement>('[data-testid="button-open-project-keyboard-project-7"]')!;
  const scrollIntoView = vi.fn();
  lastProject.scrollIntoView = scrollIntoView;

  expect(focusableControls.length).toBeGreaterThan(10);
  for (const control of focusableControls) {
    control.focus();
    expect(documentRef.activeElement).toBe(control);
  }
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  expect(editorCss).toMatch(/\.project-popover\s*\{[^}]*overflow-y:\s*auto/);
  expect(editorCss).toMatch(/\.project-popover\s*\{[^}]*overscroll-behavior-y:\s*contain/);

  await act(async () => {
    lastProject.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  expect(container.querySelector("#project-menu")).toBeNull();
  expect(documentRef.activeElement).toBe(opener);
});

it("shows the BrickBuilder logo instead of the hamburger in the main menu button", async () => {
  const container = await mount("light");
  const menuButton = container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!;

  expect(menuButton.querySelector(".project-dot")).toBeNull();
  expect(menuButton.querySelector(".lucide-menu")).toBeNull();
  expect(menuButton.querySelector<HTMLImageElement>(".brickbuilder-app-logo")?.getAttribute("src"))
    .toBe(getAppLogoUrl());
  expect(menuButton.querySelector(".lucide-chevron-down")).not.toBeNull();
});

it("closes the main menu when tapping outside while keeping inside taps open", async () => {
  const container = await mount("light");
  const opener = container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!;
  await act(async () => opener.click());
  const menu = container.querySelector<HTMLElement>("#project-menu")!;
  const nameInput = menu.querySelector<HTMLInputElement>("#project-name")!;
  await act(async () => nameInput.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(container.querySelector("#project-menu")).not.toBeNull();

  const outside = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;
  await act(async () => outside.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(container.querySelector("#project-menu")).toBeNull();
});

it("keeps keyboard focus visible in the parts drawer and restores its opener on Escape", async () => {
  const container = await mount("light", false, "en", { viewport: { width: 320, height: 280 } });
  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);

  const opener = container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-parts"]')!;
  opener.focus();
  await act(async () => opener.click());
  const drawer = container.querySelector<HTMLElement>('[data-testid="drawer-parts"]')!;
  const closeButton = drawer.querySelector<HTMLButtonElement>('[data-testid="button-close-parts"]')!;
  const catalogTab = drawer.querySelector<HTMLButtonElement>('[data-testid="tab-ldraw"]')!;
  const inventoryTab = drawer.querySelector<HTMLButtonElement>('[data-testid="tab-inventory"]')!;
  const search = drawer.querySelector<HTMLInputElement>('[aria-label="Search parts"]')!;
  const partChoice = drawer.querySelector<HTMLButtonElement>('[data-testid="mock-part-choice"]')!;
  const tabStops = [closeButton, catalogTab, search, partChoice];
  const scrollIntoView = vi.fn();
  for (const control of tabStops) control.scrollIntoView = scrollIntoView;

  expect(documentRef.activeElement).toBe(catalogTab);
  expect(catalogTab.tabIndex).toBe(0);
  expect(inventoryTab.tabIndex).toBe(-1);
  for (const control of tabStops) {
    control.focus();
    expect(documentRef.activeElement).toBe(control);
  }
  const disabledControl = documentRef.createElement("button");
  disabledControl.disabled = true;
  drawer.appendChild(disabledControl);
  closeButton.focus();
  const shiftFromFirst = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => closeButton.dispatchEvent(shiftFromFirst));
  expect(shiftFromFirst.defaultPrevented).toBe(true);
  expect(documentRef.activeElement).toBe(partChoice);
  partChoice.focus();
  const tabFromLast = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => partChoice.dispatchEvent(tabFromLast));
  expect(tabFromLast.defaultPrevented).toBe(true);
  expect(documentRef.activeElement).toBe(closeButton);

  opener.focus();
  const shiftFromOutside = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => opener.dispatchEvent(shiftFromOutside));
  expect(shiftFromOutside.defaultPrevented).toBe(true);
  expect(documentRef.activeElement).toBe(partChoice);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  expect(editorCss).toMatch(/\.parts-drawer\s*\{[^}]*max-height:\s*min\(86dvh,\s*720px\)/);
  expect(editorCss).toMatch(/\.parts-drawer\s*\{[^}]*overflow:\s*hidden/);
  expect(editorCss).toMatch(/\.dialog-scroll-content\s*\{[^}]*overflow-y:\s*auto/);
  expect(editorCss).toMatch(/\.parts-drawer :is\([^}]*\):focus\s*\{[^}]*scroll-margin-block:\s*12px/);

  await act(async () => {
    partChoice.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  expect(container.querySelector('[data-testid="drawer-parts"]')).toBeNull();
  expect(documentRef.activeElement).toBe(opener);
});

it("keeps the color search unfocused on open and restores its opener after Escape", async () => {
  const container = await mount("light", false, "en", { viewport: { width: 320, height: 280 } });
  const opener = container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-colors"]')!;
  opener.focus();
  await act(async () => opener.click());

  const drawer = container.querySelector<HTMLElement>('[data-testid="drawer-colors"]')!;
  const search = drawer.querySelector<HTMLInputElement>('[data-testid="color-search"]')!;
  const closeButton = drawer.querySelector<HTMLButtonElement>('[data-testid="button-close-colors"]')!;
  const colorOption = drawer.querySelector<HTMLButtonElement>('[data-testid="mobile-color-option"]')!;
  const scrollIntoView = vi.fn();
  colorOption.scrollIntoView = scrollIntoView;

  expect(documentRef.activeElement).toBe(closeButton);
  expect(documentRef.activeElement).not.toBe(search);
  colorOption.focus();
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  expect(editorCss).toMatch(/\.color-drawer\s*\{[^}]*overflow:\s*hidden/);
  expect(editorCss).toMatch(/\.dialog-scroll-content\s*\{[^}]*overflow-y:\s*auto/);
  expect(editorCss).toMatch(/\.color-drawer :is\([^}]*\):focus\s*\{[^}]*scroll-margin-block:\s*12px/);

  await act(async () => {
    colorOption.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  expect(container.querySelector('[data-testid="drawer-colors"]')).toBeNull();
  expect(documentRef.activeElement).toBe(opener);
});

it("returns focus to the color drawer opener after choosing a color", async () => {
  const container = await mount("light", false, "en");
  const opener = container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-colors"]')!;
  await act(async () => opener.click());
  const choice = container.querySelector<HTMLButtonElement>('[data-testid="mobile-color-option"]')!;

  await act(async () => choice.click());

  expect(container.querySelector('[data-testid="drawer-colors"]')).toBeNull();
  expect(documentRef.activeElement).toBe(opener);
});

it("returns focus to the parts drawer when a list update removes the focused part", async () => {
  const container = await mount("light", false, "en");
  const opener = container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-parts"]')!;
  await act(async () => opener.click());
  const drawer = container.querySelector<HTMLElement>('[data-testid="drawer-parts"]')!;
  const partChoice = drawer.querySelector<HTMLButtonElement>('[data-testid="mock-part-choice"]')!;
  const catalogTab = drawer.querySelector<HTMLButtonElement>('[data-testid="tab-ldraw"]')!;
  partChoice.focus();
  expect(documentRef.activeElement).toBe(partChoice);

  editor.selectedPart = { ldrawId: "3001.dat" };
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  expect(drawer.querySelector('[data-testid="mock-part-choice"]')).toBeNull();
  expect(documentRef.activeElement).toBe(catalogTab);
});

it.each(["light", "dark"] as const)("also verifies help examples in %s mode", async theme => {
  const container = await mount(theme, true);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const edgeExample = dialog.querySelector(".thick-edges-sample")!;
  expect(edgeExample.closest("li")!.textContent).toContain("Kanten");
  const heightButtons = container.querySelectorAll<HTMLElement>(".mobile-selection-actions > button:not(.mobile-selection-label)");
  expect(dialog.querySelector(".height-arrows")?.textContent).toBe(
    `${heightButtons[0]?.firstElementChild?.textContent} ${heightButtons[1]?.firstElementChild?.textContent}`,
  );
  expect(dialog.querySelector(".lucide-box, .lucide-panel-top, .lucide-folder-open")).toBeNull();
  const projects = [...dialog.querySelectorAll<HTMLElement>(".gesture-guide-text-only")]
    .find(entry => entry.querySelector("strong")?.textContent === "Auf diesem Gerät")!;
  expect(projects.querySelector("svg")).toBeNull();
  expect(projects.textContent).toContain("Auf diesem Gerät");
});

it.each(["de", "en"] as const)("shows a larger project menu without the workshop heading in %s", async language => {
  const container = await mount("light", false, language);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  const menu = container.querySelector<HTMLElement>(".project-popover")!;
  expect(menu.querySelector(".popover-eyebrow")).toBeNull();
  for (const icon of menu.querySelectorAll(".popover-action svg")) {
    expect(icon.getAttribute("width")).toBe("20");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
  }
  expect(menu.querySelector(".language-row")).toBeNull();
  expect(menu.querySelector('[data-testid="button-language-menu"]')).toBeNull();
  expect(menu.querySelector('[data-testid="select-language"]')).toBeNull();
  const languageButton = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  expect(languageButton.getAttribute("aria-label")).toBe(language === "de" ? "Sprache" : "Language");
  expect(editorCss).toMatch(/\.popover-action\s*\{[^}]*min-height: 48px/);
  expect(editorCss).toMatch(/\.popover-action\s*\{[^}]*font-size: 14px/);
  expect(brandCss).toContain("max-width: calc(100vw - 24px)");
});

it.each(["light", "dark"] as const)("uses real arrow and edge symbols in %s help", async theme => {
  const container = await mount(theme);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const edgeExample = dialog.querySelector(".thick-edges-sample")!;
  expect(edgeExample.closest("li")!.textContent).toContain("Kanten");
  expect(dialog.querySelector(".height-arrows")?.textContent).toBe("↑ ↓");
  expect(dialog.querySelector(".lucide-box, .lucide-panel-top, .lucide-folder-open")).toBeNull();
  const projects = [...dialog.querySelectorAll<HTMLElement>(".gesture-guide-text-only")]
    .find(entry => entry.querySelector("strong")?.textContent === "Auf diesem Gerät")!;
  expect(projects.querySelector("svg")).toBeNull();
  expect(projects.textContent).toContain("Auf diesem Gerät");
});
it("uses logo orange rather than violet for secondary interface accents", () => {
  expect(brandCss).toContain("--brand-highlight: 27 95% 43%");
  expect(brandCss).toContain("--brand-highlight: 32 100% 64%");
  expect(themeCss).toContain("--secondary: 32 100% 92%");
  expect(themeCss).toContain("--secondary: 28 60% 28%");
  expect(themeCss).not.toMatch(/--(?:brand-highlight|secondary|chart-2):\s*(?:26[7-9]|27\d|28\d)\s/u);
});

it("switches to selection mode and selects a tapped part from the view canvas", async () => {
  await mount("light");
  const onViewPartTap = canvasProps.current.onViewPartTap as (id: string) => void;
  expect(onViewPartTap).toBeTypeOf("function");

  act(() => onViewPartTap("imported-part-17"));

  expect(editor.setToolMode).toHaveBeenCalledWith("select");
  expect(editor.select).toHaveBeenCalledWith("imported-part-17");
});

it("exposes localized quick selection actions and applies marquee operations", async () => {
  const container = await mount("dark", true, "en");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  const panel = documentRef.body.querySelector<HTMLElement>(".rotation-selection-panel")!;
  expect(panel.querySelector('[data-testid="button-selection-invert"]')?.textContent).toBe("Invert");
  expect(panel.querySelector('[data-testid="button-selection-connected"]')?.textContent).toBe("Connected");
  expect(panel.querySelector('[data-testid="button-selection-same-part-color"]')?.textContent).toBe("Same part + color");

  await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid="button-selection-invert"]')!.click());
  expect(editor.select).toHaveBeenCalledWith("second-brick", true);

  await act(async () => {
    (canvasProps.current.onSelectParts as (ids: readonly string[], operation: "replace" | "add" | "subtract") => void)(
      ["second-brick"], "add",
    );
  });
  expect(panel.textContent).toContain("2 parts selected");
  await act(async () => {
    (canvasProps.current.onSelectParts as (ids: readonly string[], operation: "replace" | "add" | "subtract") => void)(
      ["second-brick"], "subtract",
    );
  });
  expect(panel.textContent).toContain("1 part selected.");
});

it("clears the editor selection and keeps the part list open after subtracting its final part", async () => {
  const container = await mount("light", true, "en");
  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  expect(container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')?.dataset.open).toBe("true");
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick"]);

  await act(async () => {
    (canvasProps.current.onSelectParts as (ids: readonly string[], operation: "replace" | "add" | "subtract") => void)(
      ["selected-brick"], "subtract",
    );
    root!.render(<I18nProvider><App /></I18nProvider>);
  });

  expect(editor.select).toHaveBeenCalledWith(null, false);
  expect(editor.selectedId).toBeNull();
  expect(canvasProps.current.selectedId).toBeNull();
  expect(canvasProps.current.selectedIds).toEqual([]);
  expect(container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')?.dataset.open).toBe("true");
  expect(container.querySelector(".canvas-stage")?.classList.contains("has-selection")).toBe(false);
});

it("clears the final selection made through submodel controls and closes multi-selection", async () => {
  premium.active = true;
  const container = await mount("light", true, "en");
  editor.document.groups = [{
    id: "selected-submodel", name: "Selected submodel", parentId: null, partIds: ["selected-brick"],
  }];
  editor.selectedId = null;
  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  expect(container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')?.dataset.open).toBe("true");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  const checkbox = () => documentRef.body.querySelector<HTMLInputElement>(
    '[data-testid="checkbox-submodel-selected-submodel"]',
  )!;

  await act(async () => checkbox().click());
  expect(editor.selectedId).toBe("selected-brick");
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick"]);
  expect(container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')?.dataset.open).toBe("true");

  await act(async () => checkbox().click());

  expect(editor.select).toHaveBeenLastCalledWith(null, false);
  expect(editor.selectedId).toBeNull();
  expect(canvasProps.current.selectedId).toBeNull();
  expect(canvasProps.current.selectedIds).toEqual([]);
  expect(container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')?.dataset.open).toBe("false");
  expect(container.querySelector(".canvas-stage")?.classList.contains("has-selection")).toBe(false);
});

it("keeps an unrelated selected part when unchecking the submodel containing the anchor", async () => {
  premium.active = true;
  const container = await mount("light", true, "en");
  editor.document.groups = [{
    id: "anchor-submodel", name: "Anchor submodel", parentId: null, partIds: ["selected-brick"],
  }];
  editor.selectedId = null;
  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  const checkbox = () => documentRef.body.querySelector<HTMLInputElement>(
    '[data-testid="checkbox-submodel-anchor-submodel"]',
  )!;
  await act(async () => checkbox().click());
  await act(async () => canvasProps.current.onToggleSelection("second-brick"));
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick", "second-brick"]);

  await act(async () => checkbox().click());

  expect(editor.select).toHaveBeenLastCalledWith("second-brick");
  expect(editor.selectedId).toBe("second-brick");
  expect(canvasProps.current.selectedId).toBe("second-brick");
  expect(canvasProps.current.selectedIds).toEqual(["second-brick"]);
  expect(container.querySelector(".canvas-stage")?.classList.contains("has-selection")).toBe(true);
  expect(checkbox().checked).toBe(false);
});

it("keeps submodel checkbox states synchronized with canvas selection", async () => {
  premium.active = true;
  const container = await mount("light", true, "en");
  editor.document.groups = [{
    id: "canvas-selection-submodel", name: "Canvas selection submodel", parentId: null,
    partIds: ["selected-brick", "second-brick"],
  }];
  editor.selectedId = null;
  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());

  const checkbox = () => documentRef.body.querySelector<HTMLInputElement>(
    '[data-testid="checkbox-submodel-canvas-selection-submodel"]',
  )!;
  expect(checkbox().checked).toBe(false);
  expect(checkbox().indeterminate).toBe(false);

  await act(async () => canvasProps.current.onSelectParts(["selected-brick"], "replace"));
  expect(checkbox().checked).toBe(false);
  expect(checkbox().indeterminate).toBe(true);

  await act(async () => canvasProps.current.onSelectParts(["selected-brick", "second-brick"], "replace"));
  expect(checkbox().checked).toBe(true);
  expect(checkbox().indeterminate).toBe(false);

  await act(async () => canvasProps.current.onSelectParts([], "replace"));
  expect(checkbox().checked).toBe(false);
  expect(checkbox().indeterminate).toBe(false);
});

it("promotes the first remaining part and syncs controls after subtracting multiple selected parts", async () => {
  const container = await mount("light", true, "en");
  const importedPart = {
    id: "imported-selection-part",
    reference: "3001.dat",
    colorCode: "4",
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    sourcePath: [],
    part: { ldrawId: "3001", name: "Imported brick", status: "resolved" },
  };
  const secondImportedPart = {
    ...importedPart,
    id: "second-imported-selection-part",
    matrix: [1, 0, 0, 120, 0, 1, 0, 0, 0, 0, 1, 0],
  };
  const importedModel = {
    resources: {},
    sourceText: "",
    sections: {},
    instances: [importedPart, secondImportedPart],
  };
  editor.document = { ...editor.document, imported: importedModel };
  editor.imported = importedModel;
  editor.select.mockImplementation((id: string | null) => {
    editor.selectedId = id;
    editor.selectedInstance = importedModel.instances.find(instance => instance.id === id) ?? null;
  });
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));

  await act(async () => canvasProps.current.onToggleSelection(importedPart.id));
  await act(async () => canvasProps.current.onToggleSelection("second-brick"));
  await act(async () => canvasProps.current.onToggleSelection(secondImportedPart.id));
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());

  const anchorCheckbox = () => documentRef.body.querySelector<HTMLInputElement>(
    '[data-testid="group-selection-item-selected-brick"] input',
  )!;
  const importedCheckbox = () => documentRef.body.querySelector<HTMLInputElement>(
    `[data-testid="group-selection-item-${importedPart.id}"] input`,
  )!;
  const remainingBrickCheckbox = () => documentRef.body.querySelector<HTMLInputElement>(
    '[data-testid="group-selection-item-second-brick"] input',
  )!;
  const secondImportedCheckbox = () => documentRef.body.querySelector<HTMLInputElement>(
    `[data-testid="group-selection-item-${secondImportedPart.id}"] input`,
  )!;
  expect(canvasProps.current.selectedIds).toEqual([
    "selected-brick", importedPart.id, "second-brick", secondImportedPart.id,
  ]);
  expect(anchorCheckbox().checked).toBe(true);
  expect(importedCheckbox().checked).toBe(true);
  expect(remainingBrickCheckbox().checked).toBe(true);
  expect(secondImportedCheckbox().checked).toBe(true);

  await act(async () => {
    (canvasProps.current.onSelectParts as (ids: readonly string[], operation: "replace" | "add" | "subtract") => void)(
      ["selected-brick", importedPart.id], "subtract",
    );
  });

  expect(editor.select).toHaveBeenLastCalledWith("second-brick", true);
  expect(editor.selectedId).toBe("second-brick");
  expect(canvasProps.current.selectedId).toBe("second-brick");
  expect(canvasProps.current.selectedIds).toEqual(["second-brick", secondImportedPart.id]);
  expect(anchorCheckbox().checked).toBe(false);
  expect(importedCheckbox().checked).toBe(false);
  expect(remainingBrickCheckbox().checked).toBe(true);
  expect(secondImportedCheckbox().checked).toBe(true);
  expect(documentRef.body.querySelector(".rotation-selection-panel")?.textContent).toContain("2 parts selected");
});

it("gathers appearance, sound and language behind one button for narrow screens", async () => {
  const container = await mount("light", false, "de");
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-topbar-settings"]')!;
  const items = container.querySelector<HTMLElement>("#topbar-settings")!;
  const open = () => items.dataset.open === "true";
  expect(open()).toBe(false);
  await act(async () => trigger.click());
  expect(open()).toBe(true);
  expect(items.textContent).toContain("Darstellung: Hell");
  expect(items.textContent).toContain("Sprache: Deutsch");
  await act(async () => items.querySelector<HTMLButtonElement>('[data-testid="button-toggle-sound"]')!.click());
  expect(items.textContent).toContain("Töne: Aus");
  expect(open()).toBe(true);
  await act(async () => items.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!.click());
  const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await escape();
  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect(open()).toBe(true);
  await escape();
  expect(open()).toBe(false);
  await act(async () => trigger.click());
  await act(async () => { documentRef.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(open()).toBe(false);
  const css = editorCss;
  // More specific than the dark rule for the buttons in the bar.
  expect(css).toContain(".topbar-settings .topbar-settings-items .theme-toggle {");
  expect(css).toMatch(/\.topbar-settings, \.topbar-settings-items \{ display: contents; \}/);
  expect(css).toMatch(/@media \(max-width: 560px\) \{\s*\.topbar-settings \{ position: relative; display: block; \}/);
});

it("opens the English gesture guide from the header after theme and language", async () => {
  const container = await mount("light", false, "en");
  const headerControls = [...container.querySelectorAll<HTMLElement>(".topbar-end .theme-toggle:not(.topbar-settings-trigger)")];
  const helpButton = container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!;
  const languageButton = container.querySelector<HTMLElement>('[data-testid="button-language-menu"]')!;
  expect(helpButton.getAttribute("aria-label")).toBe("Gesture help");
  expect(headerControls.indexOf(helpButton)).toBe(headerControls.indexOf(languageButton) + 1);
  expect(container.querySelector('[data-testid="button-save"]')).toBeNull();

  await act(async () => helpButton.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const helpHeader = dialog.querySelector<HTMLElement>(".gesture-guide-header")!;
  const helpIntro = dialog.querySelector<HTMLElement>(".gesture-guide-intro")!;
  const helpScrollArea = dialog.querySelector<HTMLElement>(".gesture-guide-scroll-area")!;
  expect(helpHeader.contains(helpIntro)).toBe(false);
  expect(helpScrollArea.contains(helpIntro)).toBe(true);
  expect(dialog.textContent).toContain("Open a section or search for a word.");
  expect(dialog.textContent).toContain("Build mode");
  expect(dialog.textContent).toContain("Long-press or right-click a selected part");
  expect(dialog.textContent).toContain("Duplicate copies all selected parts");
  expect(dialog.textContent).toContain("Double-tap empty space");
  expect(dialog.textContent).toContain("Double-tap a rotation or tilt slider");
  expect(dialog.textContent).not.toContain("Move connected upper parts");
  expect(dialog.textContent).toContain("Import file");
  expect(dialog.textContent).toContain("Android: the export can continue in the background or with the screen off for up to two hours.");
  expect(dialog.querySelectorAll(".gesture-guide-button-visual").length).toBeGreaterThan(20);
  const close = dialog.querySelector<HTMLButtonElement>(":scope > button")!;
  expect(close.textContent).toContain("Close");
  expect(close.classList.contains("dialog-close-button")).toBe(true);
  expect(editorCss).toMatch(/\.dialog-close-button\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px/s);
  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(false);
});

it("duplicates every part in the long-pressed selection and selects only the copies", async () => {
  const container = await mount("light", true, "en");
  editor.duplicateSelected.mockImplementation(() => {
    editor.document.bricks.push(
      { id: "copy-one", type: "brick-2x2", color: "#d75b3f", x: 8, y: 0, z: 0, rotation: 0 },
      { id: "copy-two", type: "brick-1x2", color: "#1e5aa8", x: 12, y: 0, z: 0, rotation: 0 },
    );
    editor.bricks = editor.document.bricks;
    return ["copy-one", "copy-two"];
  });
  editor.select.mockImplementation((id: string) => { editor.selectedId = id; });

  await act(async () => canvasProps.current.onLongPressSelected(
    ["selected-brick", "second-brick"], { x: 30, y: 40 },
  ));
  const menu = documentRef.body.querySelector<HTMLElement>('[data-testid="selection-context-menu"]')!;
  expect(menu).not.toBeNull();
  expect(menu.textContent).toContain("Duplicate selected parts (2)");
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-testid="button-duplicate-selected"]')!.click());

  expect(editor.duplicateSelected).toHaveBeenCalledWith(["selected-brick", "second-brick"]);
  expect(editor.select).toHaveBeenCalledWith("copy-one");
  expect(canvasProps.current.selectedIds).toEqual(["copy-one", "copy-two"]);
  expect(container.querySelector('[data-testid="selection-context-menu"]')).toBeNull();
});

it("merges the long-pressed selection and selects the new part", async () => {
  const container = await mount("light", true, "en");
  const bricks = [0, 2].map(x => ({ id: `half-${x}`, type: "brick-2x2", color: "#d75b3f", x, y: 0, z: 0, rotation: 0 }));
  editor.document.bricks.push(...bricks);
  editor.select.mockImplementation((id: string) => { editor.selectedId = id; });
  let finish!: (ids: string[]) => void;
  editor.changeSelectedParts.mockImplementation(() => new Promise<string[]>(resolve => { finish = resolve; }));

  const open = () => act(async () => canvasProps.current.onLongPressSelected(["half-0", "half-2"], { x: 30, y: 40 }));
  const menu = () => documentRef.body.querySelector<HTMLElement>('[data-testid="selection-context-menu"]');
  await open();
  const entry = menu()!.querySelector<HTMLButtonElement>('[data-testid="button-merge-selected"]')!;
  expect(entry.textContent).toBe("Merge into Brick 2 x 4");
  await act(async () => entry.click());
  const signal = editor.changeSelectedParts.mock.lastCall![2] as AbortSignal;
  expect(editor.changeSelectedParts).toHaveBeenCalledWith(["half-0", "half-2"], { type: "merge" }, signal);
  expect(menu()!.textContent).toContain("Loading part…");

  // Closing the menu while the part is loading stops the change.
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(menu()).toBeNull();
  expect(signal.aborted).toBe(true);
  await act(async () => finish([]));
  expect(editor.select).not.toHaveBeenCalled();

  await open();
  await act(async () => menu()!.querySelector<HTMLButtonElement>('[data-testid="button-merge-selected"]')!.click());
  await act(async () => finish(["half-0"]));
  expect(editor.select).toHaveBeenCalledWith("half-0");
  expect(menu()).toBeNull();
  expect(container.querySelector('[data-testid="selection-context-menu"]')).toBeNull();
});

it("guides first-time users through searching, connecting bricks, and creating instructions", async () => {
  const container = await mount("light", false, "en", { firstVisit: true });
  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  expect(welcome.textContent).toContain("Build your first model");
  expect(welcome.textContent).toContain("connect two parts");
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();

  editor.toolMode = "build";
  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Find Brick 2 x 2");
  expect(documentRef.activeElement?.textContent).toContain("Find Brick 2 x 2");
  expect(container.querySelector('[data-testid="mobile-button-parts"]')?.getAttribute("data-tour-target")).toBe("true");

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-tour-pause"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const help = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  await act(async () => help.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Find Brick 2 x 2");

  editor.selectLibraryPart = vi.fn().mockResolvedValue(true);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-parts"]')!.click());
  const partsDrawer = container.querySelector<HTMLElement>('[data-testid="drawer-parts"]')!;
  const partsTour = partsDrawer.querySelector<HTMLElement>('[data-testid="getting-started-tour"]')!;
  expect(partsTour.textContent).toContain("Find Brick 2 x 2");
  expect(partsDrawer.querySelector('[data-testid="mobile-button-parts"]')).toBeNull();
  expect(partsTour.compareDocumentPosition(
    partsDrawer.querySelector('[data-testid="tab-ldraw"]')!,
  ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const search = container.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
  expect(search.getAttribute("data-tour-target")).toBe("true");
  await act(async () => {
    search.value = "Brick 2 x 2";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(search.value).toBe("Brick 2 x 2");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mock-part-choice"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Place the first part");
  expect(container.querySelector('[data-testid="mobile-button-build"]')?.getAttribute("data-tour-target")).toBeNull();
  expect(container.querySelector('[data-testid="mock-canvas"]')?.parentElement?.parentElement?.getAttribute("data-tour-target")).toBe("true");

  const firstBrick = connectionFixture(partLine("3003", 0, -24));
  editor.document.imported = firstBrick;
  editor.imported = firstBrick;
  editor.brickCount = 1;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Connect the second part");
  expect(editor.brickCount).toBe(1);

  const connectedPair = connectionFixture(`${partLine("3003", 0, -24)}\n${partLine("3003", 0, -48)}`);
  editor.document.imported = connectedPair;
  editor.imported = connectedPair;
  editor.brickCount = 2;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Switch to Select");

  expect(container.querySelector('[data-testid="mobile-button-select"]')?.getAttribute("data-tour-target")).toBe("true");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-select"]')!.click());
  expect(container.querySelector('[data-testid="mobile-button-select"]')?.getAttribute("data-tour-target")).toBeNull();
  expect(container.querySelector('.canvas-stage')?.getAttribute("data-tour-target")).toBe("true");
  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => (canvasProps.current.onSelect as (id: string | null) => void)("part-1"));
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Move the selected part");
  await act(async () => (canvasProps.current.onMove as (...args: any[]) => void)("part-1", { x: 1, y: 0, z: 0 }));
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Change the selected part's color");
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).not.toContain("Select the other part");
  expect(editor.selectedId).toBe("part-1");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-colors"]')!.click());
  const colorDrawer = container.querySelector<HTMLElement>('[data-testid="drawer-colors"]')!;
  expect(colorDrawer.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Change the selected part's color");
  await act(async () => colorDrawer.querySelector<HTMLButtonElement>('[data-testid="mobile-current-color-option"]')!.click());
  expect(colorDrawer.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Change the selected part's color");
  const colorChoice = colorDrawer.querySelector<HTMLButtonElement>('[data-testid="mobile-unverified-color-option"]')!;
  expect(colorChoice.getAttribute("data-tour-target")).toBe("true");
  await act(async () => colorChoice.click());
  expect(editor.setSelectedColor).toHaveBeenCalledWith("#00451A", "288", ["part-1"], true);
  expect(container.querySelector('[data-testid="drawer-colors"]')).toBeNull();
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Open the instructions");
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.classList.contains("is-main-menu-step")).toBe(true);

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-instructions"]')!.click());
  await vi.waitFor(() => expect(
    container.querySelector('[data-testid="getting-started-tour"]')?.textContent,
  ).toContain("Generate instruction steps"));
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.classList.contains("is-main-menu-step")).toBe(false);
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Generate instruction steps");
  const tourSlot = container.querySelector<HTMLElement>('[data-testid="instructions-tour-slot"]')!;
  const instructionPanel = container.querySelector<HTMLElement>('[data-testid="panel-instructions"]')!;
  expect(instructionPanel.querySelector(".ins-head")?.nextElementSibling).toBe(tourSlot);
  expect(tourSlot.contains(container.querySelector('[data-testid="getting-started-tour"]'))).toBe(true);
  expect(instructionsCss).toMatch(/\.getting-started-tour\.is-inline\s*\{[^}]*position:\s*static/s);
  expect(instructionsCss).toMatch(/\.ins-body\s*\{[^}]*grid-row:\s*5/s);
  await vi.waitFor(() => expect(
    container.querySelector('[data-testid="button-instructions-auto-generate"]'),
  ).not.toBeNull());
  const autoGenerate = container.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!;
  expect(autoGenerate.getAttribute("data-tour-target")).toBe("true");
  await act(async () => autoGenerate.click());
  const autoConfirm = container.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-confirm"]');
  if (autoConfirm) {
    expect(autoConfirm.getAttribute("data-tour-target")).toBe("true");
    await act(async () => autoConfirm.click());
  }
  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Find the PDF export");
  });
  expect(container.querySelector('[data-testid="button-instructions-pdf"]')?.getAttribute("data-tour-target")).toBe("true");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());
  expect(document.querySelector('[data-testid="button-instructions-export-pdf"]')?.getAttribute("data-tour-target")).toBe("true");
  await act(() => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}")).toEqual({ seen: true, step: null, version: 5 });
  await vi.waitFor(() => expect(pdfExport.run).toHaveBeenCalledOnce());
});

it("lets users finish the final tour step without exporting the PDF", async () => {
  const container = await mount("light", false, "en", { savedTourStep: 9 });
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent)
    .toContain("Find the PDF export");

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-instructions"]')!.click());
  await vi.waitFor(() => expect(container.querySelector('[data-testid="panel-instructions"]')).not.toBeNull());

  const instructionTour = container.querySelector<HTMLElement>(
    '[data-testid="panel-instructions"] [data-testid="getting-started-tour"]',
  )!;
  const finishButton = instructionTour.querySelector<HTMLButtonElement>('[data-testid="button-tour-finish"]');
  expect(finishButton).not.toBeNull();
  expect(container.querySelector('[data-testid="button-instructions-pdf"]')).not.toBeNull();

  await act(async () => finishButton!.click());

  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(container.querySelector('[data-testid="status-instructions-export"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}"))
    .toEqual({ seen: true, step: null, version: 5 });
});

it("keeps the completed tour finished when a highlighted PDF export fails and retries", async () => {
  pdfExport.run
    .mockRejectedValueOnce(new Error("PDF generation failed"))
    .mockResolvedValueOnce(undefined);
  const container = await mount("light", true, "en", { savedTourStep: 9 });

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-instructions"]')!.click());
  await vi.waitFor(() => expect(document.querySelector('[data-testid="button-instructions-pdf"]')).not.toBeNull());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());

  const exportButton = document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!;
  expect(exportButton.getAttribute("data-tour-target")).toBe("true");
  await act(async () => exportButton.click());

  await vi.waitFor(() => expect(container.querySelector('[data-testid="status-instructions-export-error"]')?.textContent)
    .toContain("PDF generation failed"));
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}"))
    .toEqual({ seen: true, step: null, version: 5 });

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-retry"]')!.click());
  await vi.waitFor(() => expect(pdfExport.run).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="status-instructions-export-error"]')).toBeNull());

  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}"))
    .toEqual({ seen: true, step: null, version: 5 });
});

it("passes the browser-detected locale to both instruction PDF export paths", async () => {
  const container = await mount("light", false, "en", {
    saveLanguage: false,
    browserLanguage: "de-DE",
  });
  const sourceText = `${partLine("3003", 0, -24)}\n0 STEP\n${partLine("3004", 40, -24)}`;
  const imported = {
    version: 1 as const,
    format: "io" as const,
    sourceName: "locale-test.io",
    sourceText,
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  const sourcePlan = sourceInstructionPlan(imported);
  const slots = sourcePlan.steps.map((_, index) =>
    `<Slot Rect="0 ${index * 100} 200 100"><Step SerializedIndex="${index}"/></Slot>`,
  ).join("");
  const xml = `<Instruction><GlobalSetting>
    <PageSetup><PaperType>A4</PaperType><LengthUnit>Millimeters</LengthUnit><Margins>5 5 5 5</Margins></PageSetup>
    <GlobalStyle><StepNumber IsVisible="False"/><PartsList IsVisible="False"/>
    <SubModelPreview IsVisible="False"/></GlobalStyle></GlobalSetting>
    <Pages><Page template="OneByTwo">${slots}</Page></Pages></Instruction>`;
  editor.document.imported = imported;
  editor.document.instructions = readStudioInstructions(xml, sourcePlan);
  editor.imported = imported;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-instructions"]')!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await vi.waitFor(() => expect(container.querySelector('[data-testid="button-instructions-pdf"]')).not.toBeNull());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click());
  await vi.waitFor(() => expect(pdfExport.run).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="status-instructions-export"]')).toBeNull());

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());
  await act(async () => document.querySelector<HTMLInputElement>('[data-testid="radio-instructions-studio-pdf"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!.click());
  await vi.waitFor(() => expect(pdfExport.run).toHaveBeenCalledTimes(2));
  expect(pdfExport.run.mock.calls.map(([options]) => options)).toEqual([
    expect.objectContaining({ locale: "de" }),
    expect.objectContaining({ locale: "de", studio: true }),
  ]);
});

it.each([
  ["en", "Change the selected part's color", "Step 7 of 10"],
  ["de", "Farbe des ausgewählten Teils ändern", "Schritt 7 von 10"],
] as const)("restores and resumes the revised color step in %s", async (language, title, progress) => {
  const container = await mount("light", true, language, { savedTourStep: 6 });
  const tour = container.querySelector<HTMLElement>('[data-testid="getting-started-tour"]')!;
  expect(tour.textContent).toContain(title);
  expect(tour.textContent).toContain(progress);
  expect(container.querySelector('[data-testid="mobile-button-colors"]')?.getAttribute("data-tour-target")).toBe("true");

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-tour-pause"]')!.click());
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}")).toEqual({ seen: true, step: 6, version: 5 });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const help = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  await act(async () => help.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());

  const resumedTour = container.querySelector<HTMLElement>('[data-testid="getting-started-tour"]')!;
  expect(resumedTour.textContent).toContain(title);
  expect(resumedTour.textContent).toContain(progress);
  expect(container.querySelector('[data-testid="mobile-button-colors"]')?.getAttribute("data-tour-target")).toBe("true");
});

it("restores and resumes the saved color step on desktop with its selected brick", async () => {
  const container = await mount("light", true, "en", {
    savedTourStep: 6,
    viewport: { width: 1440, height: 960 },
  });
  const expectDesktopColorStep = () => {
    const tour = container.querySelector<HTMLElement>('[data-testid="getting-started-tour"]');
    expect(tour?.textContent).toContain("Change the selected part's color");
    expect(tour?.textContent).toContain("Step 7 of 10");
    expect(container.querySelector('[data-testid="mock-color-picker"]')?.getAttribute("data-tour-target")).toBe("true");
    expect(container.querySelector('[data-testid="mobile-button-colors"]')?.getAttribute("data-tour-target")).toBeNull();
    expect(container.querySelector('[data-testid="mobile-selected-part-color"]')?.getAttribute("data-tour-target")).toBeNull();
    expect(editor.selectedId).toBe("selected-brick");
  };
  expectDesktopColorStep();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-tour-pause"]')!.click());
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}"))
    .toEqual({ seen: true, step: 6, version: 5 });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const help = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  await act(async () => help.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  expectDesktopColorStep();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mock-color-picker"]')!.click());
  expect(editor.setSelectedColor).toHaveBeenCalledWith("#112233", "1", ["selected-brick"]);
});

it("keeps first-run tour buttons visible after the blank build project autosaves", async () => {
  const container = await mount("light", false, "en", { firstVisit: true });
  editor.toolMode = "build";
  editor.projects = [{ id: editor.document.id, name: "New model", brickCount: 0 }];
  editor.savedAt = new Date().toISOString();
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  expect(welcome).not.toBeNull();
  expect(welcome.querySelector('[data-testid="button-tour-start"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();

  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Find Brick 2 x 2");
});

it.each([
  ["en", "Find Brick 2 x 2"],
  ["de", "Brick 2 x 2 suchen"],
] as const)("uses Brick 2 x 2 in the welcome, guide, and selection step in %s", async (language, partStepTitle) => {
  const container = await mount("light", false, language, { firstVisit: true });
  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  expect(welcome.textContent).toContain("Brick 2 x 2");
  expect(welcome.textContent).not.toContain("3003");

  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-not-now"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const guide = documentRef.body.querySelector<HTMLElement>('[data-testid="getting-started-guide-entry"]')!;
  expect(guide.textContent).toContain("Brick 2 x 2");
  expect(guide.textContent).not.toContain("3003");

  editor.toolMode = "build";
  await act(async () => guide.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  const tour = container.querySelector<HTMLElement>('[data-testid="getting-started-tour"]')!;
  expect(tour.textContent).toContain(partStepTitle);
  expect(tour.textContent).toContain("Brick 2 x 2");
  expect(tour.textContent).not.toContain("3003");
});

it("lets first-time users change language from the welcome and active tour controls", async () => {
  const container = await mount("light", false, "en", { firstVisit: true });

  await act(async () => documentRef.body.querySelector<HTMLButtonElement>('[data-testid="button-tour-language-de"]')!.click());
  expect(documentRef.documentElement.lang).toBe("de");
  expect(documentRef.body.querySelector('[data-testid="dialog-gesture-help"]')?.textContent).toContain("Baue dein erstes Modell");
  expect(documentRef.body.querySelector('[data-testid="button-tour-language-de"]')?.getAttribute("aria-pressed")).toBe("true");

  await act(async () => documentRef.body.querySelector<HTMLButtonElement>('[data-testid="button-tour-language-en"]')!.click());
  expect(documentRef.documentElement.lang).toBe("en");
  expect(documentRef.body.querySelector('[data-testid="dialog-gesture-help"]')?.textContent).toContain("Build your first model");

  await act(async () => documentRef.body.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-tour-language-de"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Brick 2 x 2 suchen");
});

it("lets a first-time user dismiss the welcome and skip a restarted tour", async () => {
  const container = await mount("light", false, "de", { firstVisit: true });
  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-not-now"]')!.click());
  expect(documentRef.body.querySelector('[data-testid="dialog-gesture-help"]')).toBeNull();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const help = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  expect(help.textContent).toContain("Einführung: erstes Modell");
  await act(async () => help.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="language-option-en"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Find Brick 2 x 2");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-tour-skip"]')!.click());
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}")).toEqual({ seen: true, step: null, version: 5 });
});

it("guides desktop users through all revised tour highlights", async () => {
  const restored = await mount("light", false, "en", { savedTourStep: 2 });
  expect(restored.querySelector('[data-testid="getting-started-tour"]')?.textContent).toContain("Connect the second part");
  act(() => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;

  const desktop = await mount("light", false, "en", {
    firstVisit: true,
    viewport: { width: 1440, height: 960 },
  });
  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  editor.toolMode = "build";
  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());
  const expectTourStep = (current: number, title: string) => {
    const tour = desktop.querySelector<HTMLElement>('[data-testid="getting-started-tour"]');
    expect(tour?.textContent).toContain(`Step ${current} of 10`);
    expect(tour?.textContent).toContain(title);
  };
  expectTourStep(1, "Find Brick 2 x 2");
  expect(desktop.querySelector('[data-testid="button-selected-piece"]')?.getAttribute("data-tour-target")).toBe("true");
  editor.selectLibraryPart = vi.fn().mockResolvedValue(true);
  await act(async () => desktop.querySelector<HTMLButtonElement>('[data-testid="button-selected-piece"]')!.click());
  await act(async () => desktop.querySelector<HTMLButtonElement>('[data-testid="mock-part-choice"]')!.click());
  expectTourStep(2, "Place the first part");
  expect(desktop.querySelector(".canvas-stage")?.getAttribute("data-tour-target")).toBe("true");
  expect(desktop.querySelector('[data-testid="button-tool-build"]')?.getAttribute("data-tour-target")).toBeNull();
  expect(desktop.querySelector('[data-testid="button-selected-piece"]')?.getAttribute("data-tour-target")).toBeNull();

  editor.brickCount = 1;
  const firstBrick = connectionFixture(partLine("3003", 0, -24));
  editor.document.imported = firstBrick;
  editor.imported = firstBrick;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expectTourStep(3, "Connect the second part");
  expect(desktop.querySelector(".canvas-stage")?.getAttribute("data-tour-target")).toBe("true");

  const connectedPair = connectionFixture(`${partLine("3003", 0, -24)}\n${partLine("3003", 0, -48)}`);
  editor.document.imported = connectedPair;
  editor.imported = connectedPair;
  editor.brickCount = 2;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expectTourStep(4, "Switch to Select");
  const selectTool = desktop.querySelector<HTMLButtonElement>('[data-testid="button-tool-select"]')!;
  expect(selectTool.getAttribute("data-tour-target")).toBe("true");
  await act(async () => selectTool.click());
  expectTourStep(5, "Select a part");
  expect(desktop.querySelector(".canvas-stage")?.getAttribute("data-tour-target")).toBe("true");

  editor.select.mockImplementation((id: string | null) => { editor.selectedId = id; });
  await act(async () => (canvasProps.current.onSelect as (id: string | null) => void)("part-1"));
  expectTourStep(6, "Move the selected part");
  await act(async () => (canvasProps.current.onMove as (...args: any[]) => void)("part-1", { x: 1, y: 0, z: 0 }));
  expectTourStep(7, "Change the selected part's color");
  expect(desktop.querySelector(".canvas-stage")?.getAttribute("data-tour-target")).toBeNull();
  const desktopColorChoice = desktop.querySelector<HTMLButtonElement>('[data-testid="mock-color-picker"]')!;
  expect(desktopColorChoice.getAttribute("data-tour-target")).toBe("true");
  await act(async () => desktopColorChoice.click());
  expect(editor.setSelectedColor).toHaveBeenCalledWith("#112233", "1", ["part-1"]);
  expectTourStep(8, "Open the instructions");

  const projectMenu = desktop.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!;
  expect(projectMenu.getAttribute("data-tour-target")).toBe("true");
  await act(async () => projectMenu.click());
  const openInstructions = desktop.querySelector<HTMLButtonElement>('[data-testid="button-open-instructions"]')!;
  expect(openInstructions.getAttribute("data-tour-target")).toBe("true");
  await act(async () => openInstructions.click());
  await vi.waitFor(() => expectTourStep(9, "Generate instruction steps"));
  const autoGenerate = desktop.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-generate"]')!;
  expect(autoGenerate.getAttribute("data-tour-target")).toBe("true");
  await act(async () => autoGenerate.click());
  const autoConfirm = desktop.querySelector<HTMLButtonElement>('[data-testid="button-instructions-auto-confirm"]');
  if (autoConfirm) {
    expect(autoConfirm.getAttribute("data-tour-target")).toBe("true");
    await act(async () => autoConfirm.click());
  }
  await vi.waitFor(() => expectTourStep(10, "Find the PDF export"));
  expect(desktop.querySelector('[data-testid="button-instructions-pdf"]')?.getAttribute("data-tour-target")).toBe("true");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-pdf"]')!.click());
  const pdfExportButton = document.querySelector<HTMLButtonElement>('[data-testid="button-instructions-export-pdf"]')!;
  expect(pdfExportButton.getAttribute("data-tour-target")).toBe("true");
  await act(async () => pdfExportButton.click());
  expect(desktop.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}"))
    .toEqual({ seen: true, step: null, version: 5 });
});

it("keeps the current tour highlight on the visible control after resizing", async () => {
  const container = await mount("light", false, "en", {
    firstVisit: true,
    viewport: { width: 1440, height: 960 },
  });
  const welcome = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  await act(async () => welcome.querySelector<HTMLButtonElement>('[data-testid="button-tour-start"]')!.click());

  const tour = () => container.querySelector<HTMLElement>('[data-testid="getting-started-tour"]');
  const highlightedTargets = () => [...container.querySelectorAll<HTMLElement>('[data-tour-target="true"]')];
  const desktopPartButton = container.querySelector<HTMLElement>('[data-testid="button-selected-piece"]')!;
  const mobilePartsButton = container.querySelector<HTMLElement>('[data-testid="mobile-button-parts"]')!;

  expect(tour()?.textContent).toContain("Step 1 of 10");
  expect(desktopPartButton.getAttribute("data-tour-target")).toBe("true");
  expect(mobilePartsButton.getAttribute("data-tour-target")).toBeNull();
  expect(highlightedTargets()).toEqual([desktopPartButton]);

  await act(async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    window.dispatchEvent(new Event("resize"));
  });

  expect(tour()?.textContent).toContain("Step 1 of 10");
  expect(desktopPartButton.getAttribute("data-tour-target")).toBeNull();
  expect(mobilePartsButton.getAttribute("data-tour-target")).toBe("true");
  expect(highlightedTargets()).toEqual([mobilePartsButton]);

  // A phone held sideways shows the tool rail, not the bar at the bottom.
  const portraitHeight = window.innerHeight;
  await act(async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 740 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 360 });
    window.dispatchEvent(new Event("resize"));
  });
  expect(highlightedTargets()).toEqual([desktopPartButton]);
  Object.defineProperty(window, "innerHeight", { configurable: true, value: portraitHeight });

  await act(async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    window.dispatchEvent(new Event("resize"));
  });

  expect(tour()?.textContent).toContain("Step 1 of 10");
  expect(desktopPartButton.getAttribute("data-tour-target")).toBe("true");
  expect(mobilePartsButton.getAttribute("data-tour-target")).toBeNull();
  expect(highlightedTargets()).toEqual([desktopPartButton]);
});

it("does not show a first-run offer when saved projects already exist", async () => {
  const container = await mount("light", false, "en", {
    firstVisit: true,
    projects: [{ id: "saved-model", name: "Saved model", brickCount: 0 }],
  });
  expect(documentRef.body.querySelector('[data-testid="dialog-gesture-help"]')).toBeNull();
  expect(container.querySelector('[data-testid="getting-started-tour"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(GETTING_STARTED_STORAGE_KEY) ?? "{}")).toEqual({ seen: true, step: null, version: 5 });
});

it.each([
  { name: "a narrow phone", viewport: { width: 320, height: 280 } },
  { name: "a short landscape viewport", viewport: { width: 640, height: 360 } },
])("keeps every gesture guide section reachable on $name with enlarged text", async ({ viewport }) => {
  const container = await mount("light", false, "en", { viewport });
  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { font-size: 200%; -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const dialogSizing = cssRule(editorCss, ".gesture-guide-dialog");
  const scrollAreaSizing = cssRule(editorCss, ".gesture-guide-scroll-area");
  const titleSizing = cssRule(editorCss, ".gesture-guide-title");
  const descriptionSizing = cssRule(editorCss, ".gesture-guide-sections li p");
  const expectedSectionCount = 1 + HELP_BUTTON_SECTIONS.length + GESTURE_GUIDE_SECTIONS.length;
  const expectedGestureCount = GESTURE_GUIDE_SECTIONS.reduce((count, section) => count + section.gestures.length, 0);
  const visibleHelpButtonCount = HELP_BUTTON_SECTIONS
    .flatMap(section => section.buttons)
    .filter(item => !item.pwaOnly)
    .length;
  const shortLandscapeRule = [...editorCss.matchAll(
    /@media \(orientation: landscape\) and \(max-height: 560px\) \{([\s\S]*?)\n\}/g,
  )].map(match => match[1]).find(rule => rule.includes(".gesture-guide-buttons")) ?? "";

  expect(textScaleStyle.textContent).toContain("text-size-adjust: 200%");
  expect(dialogSizing["max-height"]).toBe("calc(100dvh - 24px)");
  expect(dialogSizing.overflow).toBe("hidden");
  expect(scrollAreaSizing["overflow-y"]).toBe("auto");
  expect(scrollAreaSizing["overscroll-behavior-y"]).toBe("contain");
  expect(titleSizing["font-size"]).toBe("1.25rem");
  expect(descriptionSizing["font-size"]).toBe(".75rem");
  expect(descriptionSizing["overflow-wrap"]).toBe("anywhere");
  expect(shortLandscapeRule).toContain(
    ".gesture-guide-buttons { grid-template-columns: minmax(0, 1fr); }",
  );
  expect(dialog.querySelectorAll(".gesture-guide-sections section")).toHaveLength(expectedSectionCount);
  expect(dialog.querySelectorAll(".gesture-guide-sections li")).toHaveLength(
    HELP_MODE_OVERVIEW.length + visibleHelpButtonCount + expectedGestureCount,
  );
  expect(dialog.textContent).toContain("Double-tap a rotation or tilt slider");
  expect(dialog.textContent).toContain("Android: the export can continue in the background or with the screen off for up to two hours.");
});

it("opens the help at the gestures of the current mode and finds entries by words", async () => {
  editor.toolMode = "select";
  const container = await mount("light", false, "de");
  editor.toolMode = "select";
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const sections = () => [...dialog.querySelectorAll<HTMLDetailsElement>(".gesture-guide-sections details")];
  const title = (section: Element) => section.querySelector("h3")!.textContent;
  expect(title(sections()[0])).toBe("Auswahlmodus");
  expect(sections().map(section => section.open)).toEqual(sections().map((_, index) => index === 0));
  await act(async () => sections()[1].querySelector("summary")!.click());
  expect(sections()[1].open).toBe(true);
  await act(async () => sections()[0].querySelector("summary")!.click());
  expect(sections()[0].open).toBe(false);

  const search = async (value: string) => act(async () => {
    const input = dialog.querySelector<HTMLInputElement>('[data-testid="input-help-search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await search("drehgriffe ANZEIGEN");
  expect(sections().every(section => section.open)).toBe(true);
  expect([...dialog.querySelectorAll(".gesture-guide-sections li strong")].map(entry => entry.textContent))
    .toContain("Drehgriffe anzeigen");
  expect(dialog.querySelectorAll(".gesture-guide-sections li").length).toBeLessThan(5);
  await search("xyzzy");
  expect(sections()).toHaveLength(0);
  expect(dialog.querySelector('[data-testid="help-no-results"]')).not.toBeNull();
  await search("");
  expect(sections()[1].open).toBe(true);
});

it("puts the actions for selected parts above the part and color choice", async () => {
  const container = await mount("light", false, "de");
  const order = () => [...container.querySelectorAll(".tool-rail .rail-section")].map(section => section.className.split(" ")[1]);
  expect(order()).toEqual([undefined, "parts-section", "selection-section"]);
  editor.toolMode = "select";
  editor.selectedId = "some-part";
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(order()).toEqual([undefined, "selection-section", "parts-section"]);
  expect([...container.querySelectorAll(".tool-rail .section-heading > span")].map(number => number.textContent)).toEqual(["01", "02", "03"]);
});

it("folds rarely used entries away above the saved projects, with the version at the very end", async () => {
  const container = await mount("light", false, "de", { projects: [{ id: "older", name: "Älteres Modell", brickCount: 3 }] });
  openProjectMenu(container);
  const more = container.querySelector<HTMLButtonElement>('[data-testid="button-project-more"]')!;
  expect(more.textContent?.trim()).toBe("Mehr");
  expect(more.getAttribute("aria-expanded")).toBe("false");
  const actionList = more.closest(".project-popover-actions")!;
  expect(actionList.lastElementChild).toBe(more);
  expect(actionList.nextElementSibling?.classList.contains("saved-projects")).toBe(true);
  expect(container.querySelector('[data-testid="button-open-privacy"]')).toBeNull();
  await act(async () => more.click());
  const actions = more.nextElementSibling!;
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(actions.lastElementChild?.textContent).toMatch(/^Version \d+\.\d+\.\d+$/);
  });
  expect(actionList.lastElementChild).toBe(actions);
  for (const id of ["button-open-storage", "button-open-privacy", "button-open-changelog"]) {
    expect(actions.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
  }
});

it("opens the changelog from the further entries and closes it on Android back", async () => {
  const container = await mount("light", false, "de");
  openMoreActions(container);
  const entry = container.querySelector<HTMLButtonElement>('[data-testid="button-open-changelog"]')!;
  await act(async () => entry.click());
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid="dialog-changelog"]')).not.toBeNull();
  });
  const dialog = container.querySelector<HTMLElement>('[data-testid="dialog-changelog"]')!;
  expect(container.querySelector("#project-menu")).toBeNull();
  const versions = [...dialog.querySelectorAll("h3")].map(heading => heading.textContent);
  expect(dialog.querySelectorAll(".changelog section").length).toBeGreaterThanOrEqual(10);
  expect(dialog.querySelectorAll(".changelog :is(li, p)").length).toBeGreaterThanOrEqual(34);
  expect(versions.at(-1)).toBe("Version 1.0.0");
  expect(dialog.querySelector('[data-testid="changelog-569"]')?.textContent).toContain("1. Januar 2027");
  expect(dialog.querySelector('[data-testid="changelog-569"]')?.textContent).toContain("Teile zusammenführen und aufteilen");
  // Earlier versions of the same day are part of that entry.
  expect(dialog.querySelectorAll('[data-testid="changelog-569"] li').length).toBeGreaterThan(1);
  const dates = [...dialog.querySelectorAll(".changelog time")].map(date => date.textContent);
  expect(new Set(dates).size).toBe(dates.length);
  await act(async () => { dismissAndroidBackLayer(); });
  expect(container.querySelector('[data-testid="dialog-changelog"]')).toBeNull();
});

it.each(["view", "build", "select", "delete"])("shows the project info of an imported model in %s mode", async toolMode => {
  const container = await mount("light", false, "en");
  const sourceText = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
  editor.imported = {
    version: 1, format: "io", sourceName: "house.io", originalBytes: new Uint8Array(2048), sourceText,
    ...parseLDraw(sourceText), resources: {}, legalDocuments: [],
  };
  editor.document = { ...editor.document, imported: editor.imported };
  editor.brickCount = 1;
  editor.toolMode = toolMode;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const count = container.querySelector<HTMLButtonElement>('[data-testid="button-project-info"]')!;
  expect(count.textContent).toContain("1 part");
  await act(async () => count.click());
  const dialog = container.querySelector<HTMLElement>('[data-testid="dialog-project-info"]')!;
  expect(dialog.textContent).toContain("house.io");
  // The dark colors of the import report depend on this class.
  expect(dialog.classList.contains("fmt-drawer")).toBe(true);
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
    expect(dialog.querySelector('[data-testid="project-storage"]')?.textContent).toBe("Takes up 3 MiB on this device");
  });
  expect(dialog.querySelector('[data-testid="import-file-details"]')?.textContent).toContain("2");
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="dialog-project-info-close"]')!.click());
  expect(container.querySelector('[data-testid="dialog-project-info"]')).toBeNull();
});

it("leaves the part count of projects built in the app as plain text", async () => {
  const container = await mount("light", true);
  expect(container.querySelector('[data-testid="text-brick-count"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="button-project-info"]')).toBeNull();
});

it("keeps format and storage dismiss controls visible on short screens with enlarged text", async () => {
  const container = await mount("light", false, "en", { viewport: { width: 320, height: 280 } });
  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { font-size: 200%; -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);

  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-export"]')!.click());
  const formats = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-formats"]')!;
  const formatClose = formats.querySelector<HTMLButtonElement>('[data-testid="button-close-formats"]')!;
  const formatHeader = formats.querySelector<HTMLElement>(".drawer-heading")!;
  const formatScroll = formats.querySelector<HTMLElement>('[data-testid="format-scroll-content"]')!;
  expect(formatHeader.contains(formatClose)).toBe(true);
  expect(formatClose.classList.contains("dialog-close-button")).toBe(true);
  expect(formatScroll.contains(formatHeader)).toBe(false);
  expect(formatScroll.contains(formats.querySelector('[data-testid="button-export-json"]'))).toBe(true);
  expect(cssRule(editorCss, ".parts-drawer").overflow).toBe("hidden");
  expect(cssRule(editorCss, ".dialog-scroll-content")["overflow-y"]).toBe("auto");
  expect(formats.querySelector('[data-testid="button-export-json"]')).not.toBeNull();
  await act(async () => formatClose.click());

  openMoreActions(container);
  const longProjectName = "VeryLongProjectName".repeat(10);
  getStorageOverview.mockResolvedValue({
    browser: { usage: 4096, quota: 8192 },
    pendingPdfCacheCleanups: [],
    partImages: { count: 2, bytes: 4096 },
    pdfResumeData: { bytes: 256 },
    projects: [
      { id: editor.document.id, name: "Geöffnetes Modell", bytes: 1024, detail: "1 Teil" },
      { id: "older-project", name: longProjectName, bytes: 2048, detail: "2 Teile" },
    ],
    packages: [{ id: "parts-package", name: "Teilepaket", bytes: 512, detail: "1 Teil · 1 Datei" }],
    snapshots: [{ id: "snapshot", name: "3001.dat", bytes: 128, detail: "1 Datei" }],
    catalogSnapshots: [{ id: "catalog", name: "Katalogdaten", bytes: 256, detail: "Gespeicherter Katalog-Snapshot 1" }],
  });
  clearRemovableStorage.mockResolvedValue({ projects: 1, packages: 1, snapshots: 1, catalogSnapshots: 1 });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-storage"]')!.click());
  await act(async () => { await Promise.resolve(); });
  const storage = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-storage"]')!;
  const storageClose = storage.querySelector<HTMLButtonElement>('[data-testid="button-close-storage"]')!;
  const storageHeader = storage.querySelector<HTMLElement>(".drawer-heading")!;
  const storageScroll = storage.querySelector<HTMLElement>('[data-testid="storage-scroll-content"]')!;
  expect(storageHeader.contains(storageClose)).toBe(true);
  expect(storageClose.classList.contains("dialog-close-button")).toBe(true);
  expect(storage.querySelector(".popover-eyebrow")).toBeNull();
  expect(storage.querySelector("#sm-title")?.textContent).toBe("Manage offline storage");
  expect(storage.querySelector('[data-testid="button-refresh-storage"]')).toBeNull();
  expect(storage.contains(storageHeader)).toBe(true);
  expect(storageScroll.contains(storageHeader)).toBe(false);
  expect(storageScroll.contains(storage.querySelector('[data-testid="status-browser-storage"]'))).toBe(true);
  expect(cssRule(storageManagerCss, ".parts-drawer.sm-drawer")["max-height"]).toBe("min(90dvh, 820px)");
  expect(storageScroll.classList.contains("dialog-scroll-content")).toBe(true);
  expect(storageManagerCss).toMatch(/\.sm-confirm \.confirm-actions\s*\{[^}]*position:\s*sticky/);
  expect(cssRule(storageManagerCss, ".sm-confirm")["box-sizing"]).toBe("border-box");
  expect(cssRule(storageManagerCss, ".sm-confirm .confirm-actions")["flex-wrap"]).toBe("wrap");
  expect(cssRule(storageManagerCss, ".sm-confirm-copy p")["overflow-wrap"]).toBe("anywhere");
  expect(cssRule(storageManagerCss, ".sm-confirm .confirm-actions button")["white-space"]).toBe("normal");
  expect(cssRule(storageManagerCss, ".sm-confirm .confirm-actions button")["overflow-wrap"]).toBe("anywhere");
  const clearAll = storage.querySelector<HTMLButtonElement>('[data-testid="button-clear-removable-storage"]')!;
  expect(clearAll.textContent).toContain("Delete all removable");
  await act(async () => clearAll.click());
  const clearConfirmation = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-confirm-storage"]')!;
  expect(clearConfirmation.textContent).toContain("1 other project");
  expect(clearConfirmation.textContent).toContain("1 saved catalog");
  expect(clearConfirmation.textContent).toContain("open project");
  await act(async () => clearConfirmation.querySelector<HTMLButtonElement>('[data-testid="button-confirm-storage-action"]')!.click());
  expect(clearRemovableStorage).toHaveBeenCalledWith(editor.document.id);
  expect(storage.querySelector('[data-testid="status-storage-notice"]')?.textContent).toContain("1 other project");

  await act(async () => storage.querySelector<HTMLButtonElement>('[data-testid="button-delete-project-older-project"]')!.click());
  const confirmation = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-confirm-storage"]')!;
  expect(confirmation.querySelector(".sm-confirm-copy")?.textContent).toContain(longProjectName);
  expect(confirmation.querySelector<HTMLButtonElement>('[data-testid="button-cancel-storage-action"]')?.disabled).toBe(false);
  expect(confirmation.querySelector<HTMLButtonElement>('[data-testid="button-confirm-storage-action"]')?.disabled).toBe(false);
  await act(async () => confirmation.querySelector<HTMLButtonElement>('[data-testid="button-cancel-storage-action"]')!.click());
  await act(async () => storageClose.click());

  openMoreActions(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-privacy"]')!.click());
  const privacy = documentRef.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const privacyScrollArea = privacy.querySelector<HTMLElement>(".overflow-y-auto.overscroll-contain")!;
  const privacyClose = [...privacy.querySelectorAll<HTMLButtonElement>("button")]
    .find(button => button.textContent?.includes("Close"))!;
  expect(privacy.className).toContain("overflow-hidden");
  expect(privacyScrollArea.className).toContain("max-h-[calc(85dvh-3rem)]");
  expect(privacyScrollArea.contains(privacyClose)).toBe(false);
  expect(privacyClose.parentElement).toBe(privacy);
});

it("keeps the gesture guide close button reachable and keyboard-operable at 200% text size", async () => {
  const container = await mount("light", false, "en", { viewport: { width: 320, height: 280 } });
  textScaleStyle = documentRef.createElement("style");
  textScaleStyle.textContent = "html { font-size: 200%; -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }";
  documentRef.head.appendChild(textScaleStyle);

  const helpButton = container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!;
  helpButton.focus();
  await act(async () => helpButton.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const scrollArea = dialog.querySelector<HTMLElement>(".gesture-guide-scroll-area")!;
  const closeButton = dialog.querySelector<HTMLButtonElement>(":scope > button")!;

  expect(scrollArea.contains(closeButton)).toBe(false);
  expect(closeButton.className).toContain("dialog-close-button--overlay");
  expect(closeButton.textContent).toContain("Close");
  closeButton.focus();
  expect(documentRef.activeElement).toBe(closeButton);

  await act(async () => {
    closeButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  expect(documentRef.body.querySelector('[data-testid="dialog-gesture-help"]')).toBeNull();
});

it.each(["de", "en"] as const)("keeps help labels and action descriptions aligned with controls in %s", async language => {
  const container = await mount("light", true, language);
  const projectMenu = container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!;
  openMoreActions(container);
  const menuControls = [
    ["project.newAction", "button-new-project", "Create a new empty project", "Erstellt ein neues leeres Projekt"],
    ["project.import", "button-open-import", "Import a model or parts list", "Importiert ein Modell oder eine Teileliste"],
    ["project.export", "button-open-export", "Export the model, its parts list or the current view", "Exportiert das Modell, dessen Teileliste oder die aktuelle Ansicht"],
    ["project.instructions", "button-open-instructions", "View or edit building steps", "Bauanleitungsschritte ansehen oder bearbeiten"],
    ["project.storage", "button-open-storage", "see how much space projects", "zeigt, wie viel platz projekte"],
    ["project.privacy", "button-open-privacy", "Manage privacy options", "Datenschutzoptionen verwalten"],
  ] as const;
  const menuLabels = menuControls.map(([title, testId, ...phrases]) => {
    const label = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.textContent!.trim();
    return { title, label, actionPhrase: language === "en" ? phrases[0] : phrases[1] };
  });
  await act(async () => projectMenu.click());

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  expect(dialog.querySelector(".gesture-guide-title")?.textContent).toBe(language === "de" ? "Hilfe" : "Help");
  expect(dialog.querySelector(".gesture-guide-header")?.classList.contains("text-left")).toBe(true);
  const headerSection = HELP_BUTTON_SECTIONS.find(section => section.title === "help.section.header")!;
  const projectSection = HELP_BUTTON_SECTIONS.find(section => section.title === "help.section.projectMenu")!;
  expect(container.querySelector(".topbar-end .language-menu")).not.toBeNull();
  expect(headerSection.buttons.map(item => item.title)).toContain("language");
  expect(headerSection.buttons.map(item => item.title)).toContain("help.button.sound");
  expect(projectSection.buttons.map(item => item.title)).not.toContain("language");
  const readHelpEntry = (title: string) => {
    const entries = [...dialog.querySelectorAll<HTMLElement>(".gesture-guide-sections li")];
    const entry = entries.find(candidate => candidate.querySelector("strong")?.textContent?.trim() === title);
    expect(entry, `Expected a help entry named "${title}"`).toBeDefined();
    return entry!;
  };
  const readButtonHelpEntry = (titleKey: string) => {
    const items = [...HELP_MODE_OVERVIEW, ...HELP_BUTTON_SECTIONS.flatMap(section => section.buttons).filter(item => !item.pwaOnly)];
    const index = items.findIndex(item => item.title === titleKey);
    expect(index, `Expected a help item keyed "${titleKey}"`).toBeGreaterThanOrEqual(0);
    const entries = [...dialog.querySelectorAll<HTMLElement>(".gesture-guide-buttons li")];
    expect(entries).toHaveLength(items.length);
    return entries[index];
  };
  const languageGuideEntry = readButtonHelpEntry("language");
  expect(languageGuideEntry.querySelector("strong")?.textContent?.trim()).toBe(language === "en" ? "Language" : "Sprache");
  expect(languageGuideEntry.querySelector("p")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "top bar" : "oben");
  const themeGuideEntry = readButtonHelpEntry("help.button.theme");
  expect(themeGuideEntry.querySelector("strong")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "system" : "system");
  expect(themeGuideEntry.querySelector("p")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "device" : "systemmodus");
  const soundGuideEntry = readButtonHelpEntry("help.button.sound");
  expect(soundGuideEntry.querySelector("p")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "saved on this device" : "auf diesem gerät gespeichert");
  const autosaveEntry = readButtonHelpEntry("help.autosave.title");
  expect(autosaveEntry.querySelector("strong")?.textContent?.trim())
    .toBe(language === "en" ? "Automatic local saving" : "Automatisches Speichern");
  expect(autosaveEntry.querySelector("p")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "automatically on this device" : "automatisch auf diesem gerät");

  const modeActions = language === "en"
    ? ["without editing it", "tap or drag on the floor", "Select, move, recolor", "Tap parts to remove them"]
    : ["ohne es zu bearbeiten", "mit Tipp oder Ziehen auf dem Boden", "Teile auswählen, bewegen", "Teile durch Antippen löschen"];
  const modes = [
    ["view", "View", "editor.viewMode"],
    ["build", "Build", "editor.buildMode"],
    ["select", "Select", "editor.selectMode"],
    ["delete", "Delete", "editor.deleteMode"],
  ] as const;
  for (const [index, [mode, englishLabel, titleKey]] of modes.entries()) {
    const control = container.querySelector<HTMLButtonElement>(`[data-testid="button-tool-${mode}"]`)!;
    const label = control.querySelector("span")!.textContent!.trim();
    if (language === "en") expect(label).toBe(englishLabel);
    const helpEntry = readHelpEntry(label);
    expect(helpEntry.querySelector("p")?.textContent?.toLocaleLowerCase())
      .toContain(modeActions[index].toLocaleLowerCase());
    expect(HELP_MODE_OVERVIEW.some(item => item.title === titleKey)).toBe(true);
  }

  const directControls = [
    ["button-gesture-help", "gesture.help", language === "en" ? "Open this guide" : "Öffnet diese Übersicht"],
    ["button-undo", "history.undo", language === "en" ? "Reverts the last change to the model" : "Macht die letzte Änderung am Modell rückgängig"],
    ["button-redo", "history.redo", language === "en" ? "Brings back a change that was undone" : "Stellt eine rückgängig gemachte Änderung wieder her"],
    ["mobile-button-colors", "editor.colorMode", language === "en" ? "Open the color picker" : "Öffnet die Farbauswahl"],
    ["mobile-button-parts", "editor.partsTool", language === "en" ? "Open the part chooser" : "Öffnet die Teileauswahl"],
  ] as const;
  for (const [testId, titleKey, actionPhrase] of directControls) {
    const control = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
    const label = testId === "mobile-button-colors"
      ? control.querySelector("span:last-child")?.textContent?.trim()
      : control.getAttribute("aria-label") ?? control.querySelector("span")?.textContent?.trim() ?? control.textContent!.trim();
    const guideItem = HELP_BUTTON_SECTIONS.flatMap(section => section.buttons).find(item => item.title === titleKey)!;
    expect(guideItem).toBeDefined();
    const entry = readButtonHelpEntry(titleKey);
    expect(entry.querySelector("strong")?.textContent?.trim()).toBe(label);
    expect(entry.querySelector("p")?.textContent?.toLocaleLowerCase()).toContain(actionPhrase.toLocaleLowerCase());
  }
  const colorHelp = readButtonHelpEntry("editor.colorMode").querySelector("p")?.textContent?.toLocaleLowerCase() ?? "";
  for (const phrase of language === "en"
    ? ["pipette", "sample a part's color", "tap other parts"]
    : ["pipette", "farbe eines teils aufnehmen", "per fingertipp auf andere teile"]) {
    expect(colorHelp).toContain(phrase);
  }

  const selectedControls = [
    ["fine.title", "button-fine-adjustment", "title", language === "en" ? "Opens fine positioning" : "Öffnet die Feinjustierung"],
    ["tilt.title", "button-tilt-controls", "title", language === "en" ? "Opens rotation and tilt" : "Öffnet Drehung und Neigung"],
    ["editor.remove", "button-delete-selected", "text", language === "en" ? "Delete the selected part or parts" : "Löscht das ausgewählte Teil"],
  ] as const;
  for (const [titleKey, testId, labelSource, actionPhrase] of selectedControls) {
    const control = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
    const label = labelSource === "title" ? control.getAttribute("title") : control.textContent?.trim();
    const entry = readButtonHelpEntry(titleKey);
    expect(entry.querySelector("strong")?.textContent?.trim()).toBe(label);
    expect(entry.querySelector("p")?.textContent?.toLocaleLowerCase()).toContain(actionPhrase.toLocaleLowerCase());
  }

  const spatialSelectionHelp = readHelpEntry(language === "en" ? "Draw a rectangle or lasso" : "Rechteck oder Lasso ziehen");
  const spatialSelectionDescription = spatialSelectionHelp.querySelector("p")?.textContent?.toLocaleLowerCase() ?? "";
  for (const phrase of language === "en"
    ? ["rectangle", "lasso", "replace", "add", "remove"]
    : ["rechteck", "lasso", "ersetzen", "hinzufügen", "entfernen"]) {
    expect(spatialSelectionDescription).toContain(phrase);
  }
  const helpItems = [...HELP_MODE_OVERVIEW, ...HELP_BUTTON_SECTIONS.flatMap(section => section.buttons).filter(item => !item.pwaOnly)];
  const groupSelectionIndex = helpItems.findIndex(item => item.description === "help.button.groupActions.description");
  expect(groupSelectionIndex).toBeGreaterThanOrEqual(0);
  const groupSelectionHelp = [...dialog.querySelectorAll<HTMLElement>(".gesture-guide-buttons li")][groupSelectionIndex];
  const groupSelectionDescription = groupSelectionHelp.querySelector("p")?.textContent?.toLocaleLowerCase() ?? "";
  for (const phrase of language === "en"
    ? ["invert", "connected assembly", "part number and color"]
    : ["kehren die auswahl um", "verbundenen bauabschnitt", "teilenummern samt farbe"]) {
    expect(groupSelectionDescription).toContain(phrase);
  }
  const selectionSection = HELP_BUTTON_SECTIONS.find(section => section.title === "help.section.selectedPart")!;
  const selectionHelp = [
    "help.selection.region",
    "help.selection.operation",
  ];
  for (const [index, titleKey] of selectionHelp.entries()) {
    const item = selectionSection.buttons.find(button => button.title === titleKey);
    expect(item?.icon).toBe(index === 0 ? CONTROL_SYMBOLS.selectionRegion : CONTROL_SYMBOLS.selectionOperation);
    const entry = readButtonHelpEntry(titleKey);
    expect(entry.querySelector(".gesture-guide-button-visual")?.children).toHaveLength(1);
    expect(entry.querySelector("p")?.textContent?.trim()).not.toBe("");
  }
  const regionGestureHelp = readHelpEntry(language === "en" ? "Draw a rectangle or lasso" : "Rechteck oder Lasso ziehen")
    .querySelector("p")?.textContent ?? "";
  if (language === "de") {
    expect(regionGestureHelp).toContain("Strg");
    expect(regionGestureHelp).not.toContain("Ctrl");
  } else {
    expect(regionGestureHelp).toContain("Ctrl");
  }

  const heightButtons = [...container.querySelectorAll<HTMLButtonElement>(
    ".mobile-selection-actions > button:not(.mobile-selection-label)",
  )].slice(0, 2);
  expect(heightButtons.map(button => button.getAttribute("aria-label"))).toEqual(language === "en"
    ? ["Move part up by one plate", "Move part down by one plate"]
    : ["Teil eine Plattenhöhe höher", "Teil eine Plattenhöhe tiefer"]);
  const heightHelp = readButtonHelpEntry("help.button.height");
  expect(heightHelp.querySelector("strong")?.textContent).toBe(language === "en" ? "Raise / lower" : "Höher / tiefer");
  expect(heightHelp.querySelector("p")?.textContent?.toLocaleLowerCase())
    .toContain(language === "en" ? "up or down by one plate step" : "in platten-schritten nach oben oder unten");

  for (const { title, label, actionPhrase } of menuLabels) {
    const guideItem = HELP_BUTTON_SECTIONS.flatMap(section => section.buttons).find(item => item.title === title)!;
    expect(guideItem).toBeDefined();
    const helpLabel = title === "project.privacy"
      ? language === "en" ? "Privacy" : "Datenschutz"
      : label;
    expect(label.toLocaleLowerCase()).toContain(helpLabel.toLocaleLowerCase());
    const entry = readButtonHelpEntry(title);
    expect(entry.querySelector("strong")?.textContent?.trim()).toBe(helpLabel);
    expect(entry.querySelector("p")?.textContent?.toLocaleLowerCase()).toContain(actionPhrase.toLocaleLowerCase());
  }

  // Only entries about something without a button of its own have no icon.
  const textOnlyItems = HELP_BUTTON_SECTIONS.flatMap(section => section.buttons).filter(item => !item.icon);
  expect(textOnlyItems.map(item => item.title)).toEqual(expect.arrayContaining(["project.device", "help.autosave.title"]));
  for (const item of textOnlyItems) {
    const entry = readButtonHelpEntry(item.title);
    expect(entry.querySelector("strong")?.textContent).toBe(translate(language, item.title));
    expect(entry.querySelector(".gesture-guide-button-visual, svg")).toBeNull();
    expect(item.icon).toBeUndefined();
  }
});

it("starts a new project without asking, and only shows a dialog if that fails", async () => {
  const container = await mount("light");
  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-new-project"]')!.click());
  expect(editor.startNewProject).toHaveBeenCalledOnce();
  expect(documentRef.body.querySelector('[data-testid="dialog-new-project"]')).toBeNull();

  editor.startNewProject.mockRejectedValue(new Error("disk"));
  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-new-project"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-new-project"]')!;
  const close = dialog.querySelector<HTMLButtonElement>('[data-testid="button-close-new"]')!;

  expect(dialog.classList.contains("app-dialog-surface")).toBe(true);
  expect(close.classList.contains("dialog-close-button")).toBe(true);
  await act(async () => close.click());
  expect(documentRef.body.querySelector('[data-testid="dialog-new-project"]')).toBeNull();

  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-new-project"]')!.click());
  expect(documentRef.body.querySelector('[data-testid="dialog-new-project"]')).not.toBeNull();
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(documentRef.body.querySelector('[data-testid="dialog-new-project"]')).toBeNull();
});

it.each(["pwa", "android"] as const)("shows the Android Play link only in the %s app", async platform => {
  const language = "de";
  const container = await mount("light", false, language, { platform });
  openMoreActions(container);
  expect(container.querySelector('[data-testid="button-open-premium"]') !== null).toBe(platform === "android");
  const link = container.querySelector<HTMLAnchorElement>('[data-testid="link-android-app"]');
  if (platform === "pwa") {
    expect(link?.getAttribute("href")).toBe("https://play.google.com/store/apps/details?id=brickbuilder.blackfishbox.de");
    expect(link?.textContent?.trim()).toBe("Android-App bei Google Play");
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toContain("noopener");
  } else {
    expect(link).toBeNull();
  }

  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const help = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;
  const linkHelp = [...help.querySelectorAll<HTMLElement>(".gesture-guide-buttons li")]
    .find(entry => entry.querySelector("strong")?.textContent?.trim() === "Android-App bei Google Play");
  expect(Boolean(linkHelp)).toBe(platform === "pwa");
  const premiumHelp = [...help.querySelectorAll<HTMLElement>(".gesture-guide-buttons li")]
    .find(entry => entry.querySelector("strong")?.textContent?.trim() === "Premium");
  expect(Boolean(premiumHelp)).toBe(platform === "android");
  if (premiumHelp) {
    expect(premiumHelp.textContent?.toLowerCase()).toContain("revenuecat-nutzer-id");
    expect(premiumHelp.textContent?.toLowerCase()).toContain("kopieren");
  }
});

it("shows every mode's gesture help in German", async () => {
  const container = await mount("dark", false, "de");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-gesture-help"]')!.click());
  const dialog = documentRef.body.querySelector<HTMLElement>('[data-testid="dialog-gesture-help"]')!;

  expect(dialog.textContent).toContain("Öffne einen Abschnitt oder suche nach einem Wort.");
  expect(dialog.textContent).toContain("Ansichtsmodus");
  expect(dialog.textContent).toContain("Auswahlmodus");
  expect(dialog.textContent).toContain("Baumodus");
  expect(dialog.textContent).toContain("Löschmodus");
  expect(dialog.textContent).toContain("Doppeltipp auf freie Fläche");
  expect(dialog.textContent).toContain("Doppeltipp auf einen Dreh- oder Neigungsregler");
  expect(dialog.textContent).not.toContain("Verbundene obere Teile mitbewegen");
  expect(dialog.textContent).toContain("Datei importieren");
  expect(dialog.textContent).toContain("Android: Der Export kann bis zu zwei Stunden im Hintergrund oder bei ausgeschaltetem Bildschirm weiterlaufen.");
  expect(dialog.querySelectorAll(".gesture-guide-button-visual").length).toBeGreaterThan(20);
  expect(editorCss).toContain(".dark .app-dialog-surface");
});

it("remembers the chosen edges and hands them to the 3D view", async () => {
  localStorage.removeItem("brickbuilder-thick-edges");
  await mount("light");
  expect(canvasProps.current.edgeMode).toBe("off");
  for (const mode of ["thin", "thin-white", "off", "thin-white"] as const) {
    act(() => canvasProps.current.onEdgeModeChange(mode));
    expect(canvasProps.current.edgeMode).toBe(mode);
    expect(localStorage.getItem("brickbuilder-thick-edges")).toBe(mode);
  }
  act(() => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  await mount("dark");
  expect(canvasProps.current.edgeMode).toBe("thin-white");
  localStorage.removeItem("brickbuilder-thick-edges");
});

it("offers undo and redo once, as full-size buttons above the model on touch screens", async () => {
  const container = await mount("light");
  for (const [name, label] of [["undo", "Rückgängig"], ["redo", "Wiederholen"]]) {
    const buttons = container.querySelectorAll(`[aria-label="${label}"]`);
    expect([...buttons].map(button => button.getAttribute("data-testid"))).toEqual([`button-${name}`]);
    expect(buttons[0].closest(".canvas-topline")).not.toBeNull();
  }
  expect(container.querySelectorAll(".mobile-dock button")).toHaveLength(6);
  const touch = editorCss.match(/@media \(max-width: 760px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  expect(touch).toMatch(/\.history-controls \.icon-button\.compact \{\s*width: 46px; height: 38px/);
  expect(editorCss).not.toMatch(/\.history-controls \{ display: none; \}/);
});

it.each([["de", "Höher Tiefer Fein Drehen Kopieren Löschen"], ["en", "Higher Lower Fine Rotate Copy Delete"]] as const)(
  "names the actions for the selected part below their symbols in %s", async (language, labels) => {
    const container = await mount("light", true, language);
    const actions = container.querySelector(".mobile-selection-actions")!;
    expect([...actions.querySelectorAll(".mobile-action-label")].map(label => label.textContent).join(" ")).toBe(labels);
    const rail = container.querySelectorAll(".tool-rail .mobile-action-label");
    expect([...rail].map(label => label.textContent).sort()).toEqual(labels.split(" ").slice(2, 4).sort());
  });

it("cleans the selected color name and fits color controls in short landscape views", async () => {
  const container = await mount("light", false, "de", { viewport: { width: 1000, height: 380 } });
  editor.selectedColor = "#582a12";
  editor.selectedColorCode = "70";
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector(".color-name")?.textContent).toBe("Reddish Brown");
  const landscape = editorCss.match(
    /@media \(orientation: landscape\) and \(max-height: 560px\) \{([\s\S]*?)\n\}/,
  )?.[1] ?? "";
  expect(landscape).toContain("grid-template-rows: 44px minmax(0,1fr)");
  expect(landscape).toContain("max-width: 100vw");
  expect(landscape).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  expect(landscape).toContain(".color-family-filters {");
  expect(landscape).toContain("flex-wrap: wrap");
  expect(landscape).toContain("overflow-x: hidden");
  expect(landscape).toContain(".rail-bottom .more-controls { display: none; }");
  expect(landscape).toContain(".piece-number-default,.piece-empty-default { display: none; }");
  expect(landscape).toContain(".piece-number-landscape,.piece-empty-landscape { display: block; }");
  expect(landscape).toContain("grid-template-columns: repeat(2, minmax(0, 1fr)) minmax(min-content, 1fr)");
  expect(landscape).toContain(".selection-control-row > .selection-actions { display: contents; }");
  expect(editorCss).toMatch(/\.dark \.color-grid \.swatch::before\s*\{[^}]*border:\s*1px solid rgba\(255,\s*255,\s*255,\s*\.82\)/s);
});

it("uses the landscape workspace on wide PWA screens without changing Android layout or theme", async () => {
  const pwa = await mount("dark", true, "de", {
    viewport: { width: 1440, height: 900 }, platform: "pwa",
  });
  const workspace = pwa.querySelector<HTMLElement>('[data-testid="editor-workspace"]')!;
  expect(workspace.classList.contains("pwa-editor")).toBe(true);
  expect(workspace.classList.contains("pwa-mobile-layout")).toBe(false);
  expect(documentRef.documentElement.classList.contains("dark")).toBe(true);
  const selectedPartDetail = pwa.querySelector<HTMLElement>('[data-testid="status-selected-brick"]');
  expect(selectedPartDetail?.querySelector("small")?.textContent).toBeTruthy();
  expect(selectedPartDetail?.querySelector("small")?.textContent).not.toBe("Kann bearbeitet werden");
  const landscape = editorCss.slice(editorCss.indexOf("@media (orientation: landscape) and (min-width: 761px)"));
  expect(landscape).toContain(".editor-shell.pwa-editor .selection-control-row");
  expect(landscape).toContain("grid-template-columns: repeat(2, minmax(0, 1fr)) minmax(min-content, 1fr)");
  expect(landscape).toContain(".editor-shell.pwa-editor .color-grid .swatch-label");
  expect(landscape).toContain("display: block;");
  expect(landscape).toContain(".editor-shell.pwa-editor .rail-bottom .more-controls { display: none; }");
  expect(landscape).toContain(".editor-shell.pwa-editor .mobile-dock { display: none; }");
  expect(landscape).not.toMatch(/background:\s*#|background:\s*rgba\(/);
  expect(brandCss).toContain(".dark .topbar, .dark .mobile-dock, .dark .tool-rail { background: hsl(var(--card) / .94); }");
  const selectionRow = pwa.querySelector<HTMLElement>(".selection-control-row");
  expect(selectionRow).not.toBeNull();
  expect(selectionRow?.querySelector('[data-testid="button-group-selection"]')).toBeNull();
  expect(pwa.querySelector('[data-testid="construction-controls"] [data-testid="button-group-selection"]')).not.toBeNull();
  for (const testId of ["button-fine-adjustment", "button-tilt-controls"]) {
    expect(selectionRow?.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  }
  await act(async () => pwa.querySelector<HTMLButtonElement>('[data-testid="button-fine-adjustment"]')!.click());
  expect(pwa.querySelector(".fine-position-panel")).not.toBeNull();
  expect(pwa.querySelector(".fine-position-panel.draggable-panel-portal")).toBeNull();

  await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  const compactPwa = await mount("light", true, "de", {
    viewport: { width: 874, height: 402 }, platform: "pwa",
  });
  // The tool rail stands beside the model: its panels open there and do not cover the model.
  expect(compactPwa.querySelector(".mobile-selection-actions")).toBeNull();
  for (const [toggle, panel] of [["button-fine-adjustment", ".fine-position-panel"], ["button-tilt-controls", ".tilt-panel"]]) {
    await act(async () => compactPwa.querySelector<HTMLButtonElement>(`[data-testid="${toggle}"]`)!.click());
    const opened = [...documentRef.querySelectorAll<HTMLElement>(`${panel}:not(.submodel-panel)`)].filter(element => !element.hidden);
    expect(opened).toHaveLength(1);
    expect(opened[0].closest(".tool-rail")).not.toBeNull();
    expect(opened[0].classList.contains("panel-flat")).toBe(true);
    expect(opened[0].classList.contains("draggable-panel-portal")).toBe(false);
  }

  await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  const android = await mount("light", true, "de", { viewport: { width: 874, height: 402 } });
  expect(android.querySelector('[data-testid="editor-workspace"]')?.classList.contains("pwa-editor")).toBe(false);
  await act(async () => android.querySelector<HTMLButtonElement>('[data-testid="button-fine-adjustment"]')!.click());
  expect(android.querySelector(".fine-position-panel")).not.toBeNull();
  expect(android.querySelector(".fine-position-panel.draggable-panel-portal")).toBeNull();
});

it("uses the phone portrait workspace on wide PWA screens without changing Android layout or theme", async () => {
  const pwa = await mount("dark", true, "de", {
    viewport: { width: 900, height: 1440 }, platform: "pwa",
  });
  const workspace = pwa.querySelector<HTMLElement>('[data-testid="editor-workspace"]')!;
  expect(workspace.classList.contains("pwa-editor")).toBe(true);
  expect(documentRef.documentElement.classList.contains("dark")).toBe(true);
  const portrait = editorCss.slice(editorCss.indexOf("@media (orientation: portrait) and (min-width: 761px)"));
  expect(portrait).toContain(".editor-shell.pwa-editor .tool-rail { display: none; }");
  expect(portrait).toContain(".editor-shell.pwa-editor .mobile-dock {");
  expect(portrait).toContain("display: flex;");
  expect(portrait).toContain(".editor-shell.pwa-editor .mobile-selection-actions {");
  expect(portrait).toContain("background: var(--floating-panel-bg);");
  expect(portrait).toContain("background: hsl(var(--card) / .94);");
  expect(portrait).not.toMatch(/background:\s*#|background:\s*rgba\(/);
  const selectionActions = pwa.querySelector<HTMLElement>(".mobile-selection-actions");
  expect(selectionActions).not.toBeNull();
  expect(selectionActions?.querySelector('[data-testid="button-group-selection"]')).toBeNull();
  expect(pwa.querySelector('[data-testid="construction-controls"] [data-testid="button-group-selection"]')).not.toBeNull();
  for (const testId of ["button-fine-adjustment", "button-tilt-controls"]) {
    expect(selectionActions?.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  }
  expect(pwa.querySelector('[data-testid="mobile-button-colors"]')).not.toBeNull();
  await act(async () => pwa.querySelector<HTMLButtonElement>('[data-testid="button-fine-adjustment"]')!.click());
  expect(documentRef.querySelector(".fine-position-panel.draggable-panel-portal")).not.toBeNull();

  await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  const android = await mount("dark", true, "de", { viewport: { width: 900, height: 1440 } });
  expect(android.querySelector('[data-testid="editor-workspace"]')?.classList.contains("pwa-editor")).toBe(false);
  await act(async () => android.querySelector<HTMLButtonElement>('[data-testid="button-fine-adjustment"]')!.click());
  expect(android.querySelector(".fine-position-panel")).not.toBeNull();
  expect(android.querySelector(".fine-position-panel.draggable-panel-portal")).toBeNull();
});

it("shows the landscape part label, number, and prepared preview", async () => {
  const container = await mount("light", false, "de", { viewport: { width: 1000, height: 380 } });
  expect(container.querySelector(".piece-empty-landscape")?.textContent).toBe("Teil auswählen");
  editor.selectedPart = { ldrawId: "3001", name: "Stein 2 × 4" };
  editor.placementPreview = { model: { instances: [] } };
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector(".piece-number-default")?.textContent).toBe("LDraw 3001");
  expect(container.querySelector(".piece-number-landscape")?.textContent).toBe("3001");
  expect(container.querySelector(".piece-copy .piece-name")?.textContent).toBe("Stein 2 × 4");
  expect(container.querySelector('[data-testid="prepared-part-thumbnail"]')?.getAttribute("data-part-id")).toBe("3001");
});

it("offers submodel visibility only in supported modes and keeps hidden parts in the project", async () => {
  const container = await mount("dark", false, "de", { viewport: { width: 390, height: 844 } });
  premium.active = true;
  expect(container.querySelector('[data-testid="button-submodels"]')).toBeNull();
  const sourceText = [
    "0 FILE Main.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 Cabin.ldr",
    "0 FILE Cabin.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ].join("\n");
  const imported = {
    ...parseLDraw(sourceText), sourceText, resources: {}, legalDocuments: [],
    version: 1 as const, format: "io" as const, sourceName: "synthetic.io", originalBytes: [],
  };
  editor.imported = imported;
  editor.document = { ...editor.document, imported };
  const rerender = () => act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  for (const mode of ["view", "build", "select"]) {
    editor.toolMode = mode;
    await rerender();
    expect(container.querySelector('[data-testid="button-submodels"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
    expect(documentRef.body.querySelectorAll('.submodel-panel input[type="checkbox"]').length).toBe(mode === "select" ? 1 : 0);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  }
  const original = JSON.stringify(editor.document);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  const panel = documentRef.body.querySelector<HTMLElement>(".submodel-panel")!;
  expect(panel.hidden).toBe(false);
  expect(panel.textContent).toContain("Cabin");
  expect(canvasProps.current.panelOpen).toBe(true);
  await act(async () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(editor.select).toHaveBeenLastCalledWith(imported.instances[0].id);
  // The mocked editor exposes selection changes on its next render.
  editor.selectedId = imported.instances[0].id;
  await rerender();
  expect(canvasProps.current.selectedIds).toEqual(imported.instances.map(part => part.id));
  expect(panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  await act(async () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(editor.select).toHaveBeenLastCalledWith(null, false);
  editor.selectedId = null;
  await rerender();
  await act(async () => panel.querySelector<HTMLButtonElement>(".submodel-eye")!.click());
  expect([...canvasProps.current.hiddenIds]).toEqual(imported.instances.map(part => part.id));
  expect(JSON.stringify(editor.document)).toBe(original);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid="button-submodels-show-all"]')!.click());
  expect(canvasProps.current.hiddenIds.size).toBe(0);
  await act(async () => {
    container.querySelector('[data-testid="mock-canvas"]')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(panel.hidden).toBe(true);
  editor.toolMode = "delete";
  await rerender();
  expect(container.querySelector('[data-testid="button-submodels"]')).toBeNull();
});

it.each([390, 1200])("isolates exact submodel placements from the part controls at width %s", async width => {
  const container = await mount("dark", false, "de", { viewport: { width, height: 844 } });
  premium.active = true;
  const ref = (name: string) => `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
  const sourceText = [
    "0 FILE Main.ldr", ref("Cabin.ldr"), ref("Other.ldr"), ref("3001.dat"),
    "0 FILE Cabin.ldr", ref("Seat.ldr"), ref("3002.dat"),
    "0 FILE Seat.ldr", ref("3003.dat"),
    "0 FILE Other.ldr", ref("3004.dat"),
  ].join("\n");
  const imported = {
    ...parseLDraw(sourceText), sourceText, resources: {}, legalDocuments: [],
    version: 1 as const, format: "io" as const, sourceName: "synthetic.io", originalBytes: [],
  };
  editor.imported = imported;
  editor.document = { ...editor.document, imported };
  editor.toolMode = "select";
  editor.selectedId = imported.instances[0].id;
  const original = JSON.stringify(editor.document);
  const rerender = () => act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  await rerender();
  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!;
  expect(toggle.closest(".canvas-topline")).toBeNull();
  const controls = toggle.closest('[data-testid="construction-controls"]')!;
  expect(controls).not.toBeNull();
  expect(toggle.closest('[data-testid="mock-canvas"]')).not.toBeNull();
  expect(toggle.closest(".mobile-selection-actions")).toBeNull();
  expect(toggle.closest(".tool-rail")).toBeNull();
  await act(async () => toggle.click());
  const panel = documentRef.body.querySelector<HTMLElement>(".submodel-panel")!;
  const rows = panel.querySelectorAll<HTMLElement>(".submodel-row");
  expect(rows).toHaveLength(3);
  // Isolate a nested placement: its parent must not hide it; root parts must disappear too.
  await act(async () => rows[1].querySelector<HTMLButtonElement>('[data-testid^="button-submodel-actions-"]')!.click());
  await act(async () => rows[1].querySelector<HTMLButtonElement>('[data-testid^="button-submodel-isolate-"]')!.click());
  const visibleId = imported.instances[0].id;
  expect(canvasProps.current.hiddenIds.has(visibleId)).toBe(false);
  for (const part of imported.instances.slice(1)) expect(canvasProps.current.hiddenIds.has(part.id)).toBe(true);
  for (const part of editor.document.bricks) expect(canvasProps.current.hiddenIds.has(part.id)).toBe(true);
  expect(rows[1].getAttribute("data-hidden")).toBeNull();
  // An isolated-away sibling can still be shown using its regular eye button.
  expect(rows[2].querySelector<HTMLButtonElement>(".submodel-eye")!.disabled).toBe(false);
  await act(async () => rows[2].querySelector<HTMLButtonElement>(".submodel-eye")!.click());
  expect(canvasProps.current.hiddenIds.has(imported.instances[2].id)).toBe(false);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid="button-submodels-show-all"]')!.click());
  expect(canvasProps.current.hiddenIds.size).toBe(0);
  expect(JSON.stringify(editor.document)).toBe(original);
});

it("locks the hinge tool behind Android Premium and keeps it free in the PWA", async () => {
  const container = await mount("dark");
  const imported = connectionFixture([partLine("3937"), partLine("3938")].join("\n"));
  editor.imported = imported;
  editor.document = { ...editor.document, imported };
  editor.selectedId = imported.instances[0].id;
  editor.selectedInstance = imported.instances[0];
  editor.toolMode = "select";
  const rerender = () => act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  premium.status = "ready";
  await rerender();
  const button = () => documentRef.body.querySelector<HTMLButtonElement>('[data-testid="button-joint-controls"]')!;
  // The joints are searched in the background.
  for (let poll = 0; poll < 80 && !button(); poll++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  }
  expect(button().getAttribute("data-premium-locked")).toBe("true");
  await act(async () => button().click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  expect(documentRef.body.querySelector('[data-testid="joint-panel"]')).toBeNull();
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  await rerender();
  expect(button().hasAttribute("data-premium-locked")).toBe(false);
  await act(async () => button().click());
  expect(documentRef.body.querySelector('[data-testid="joint-panel"]')).not.toBeNull();
  // The joint can be turned while the search for its stops is still running.
  const slider = () => documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-joint-angle"]')!;
  // One act per poll, so state updates from the search are rendered in between.
  for (let poll = 0; poll < 80 && documentRef.body.querySelector('[data-testid="joint-checking"]'); poll++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  }
  expect(slider().disabled).toBe(false);
  expect(documentRef.body.querySelector('[data-testid="joint-checking"]')).toBeNull();
  // Stacked studs are no joint, so the button disappears.
  const studs = connectionFixture([partLine("3005"), partLine("3005", 0, -24)].join("\n"));
  editor.imported = studs;
  editor.document = { ...editor.document, imported: studs };
  editor.selectedId = studs.instances[1].id;
  editor.selectedInstance = studs.instances[1];
  await rerender();
  expect(documentRef.body.querySelector('[data-testid="button-joint-controls"]')).toBeNull();
});

it("gates Android submodel controls, restores visibility on revocation and keeps the PWA free", async () => {
  const container = await mount("dark");
  const sourceText = [
    "0 FILE Main.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 Assembly.ldr", partLine("3001"),
    "0 FILE Assembly.ldr", partLine("3002"),
  ].join("\n");
  const imported = {
    ...parseLDraw(sourceText), sourceText, resources: {}, legalDocuments: [],
    version: 1 as const, format: "io" as const, sourceName: "synthetic.io", originalBytes: [],
  };
  editor.imported = imported;
  editor.document = { ...editor.document, imported };
  const original = JSON.stringify(editor.document);
  const rerender = () => act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  for (const status of ["loading", "error", "ready"]) {
    premium.status = status;
    await rerender();
    expect(container.querySelector('[data-testid="button-submodels"]')?.getAttribute("data-premium-locked")).toBe("true");
    expect(documentRef.body.querySelector(".submodel-panel")).toBeNull();
    const flexBtn = container.querySelector('[data-testid="button-flex-tool"]');
    expect(flexBtn?.getAttribute("data-premium-locked")).toBe("true");
    expect(flexBtn?.querySelector(".submodel-toggle-badge")).not.toBeNull();
    expect(canvasProps.current.flexEditingActive).toBe(false);
  }
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-flex-tool"]')!.click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  expect(documentRef.body.querySelector(".flex-panel")).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  expect(documentRef.body.querySelector(".submodel-panel")).toBeNull();
  // A confirmed entitlement uses the same dialog and returns to the requested feature.
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  premium.active = true;
  await rerender();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  const panel = documentRef.body.querySelector<HTMLElement>(".submodel-panel")!;
  expect(panel.hidden).toBe(false);
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid^="button-submodel-isolate-"]')!.click());
  expect(canvasProps.current.hiddenIds.size).toBeGreaterThan(0);
  premium.active = false;
  await rerender();
  expect(canvasProps.current.hiddenIds.size).toBe(0);
  expect(documentRef.body.querySelector(".submodel-panel")).toBeNull();
  expect(JSON.stringify(editor.document)).toBe(original);
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  await rerender();
  expect(container.querySelector('[data-testid="button-submodels"]')?.hasAttribute("data-premium-locked")).toBe(false);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-submodels"]')!.click());
  expect(documentRef.body.querySelector<HTMLElement>(".submodel-panel")!.hidden).toBe(false);
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).toBeNull();
});

it("shows a single-part preview for the selected imported part", async () => {
  const container = await mount("dark", true, "de", { viewport: { width: 1024, height: 480 } });
  const selectedInstance = {
    id: "selected-import",
    reference: "3001.dat",
    colorCode: "4",
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    sourcePath: [],
    part: { ldrawId: "3001", status: "resolved" },
  };
  editor.imported = {
    resources: {},
    sourceText: "", sections: {},
    instances: [selectedInstance, { ...selectedInstance, id: "other-import", reference: "3002.dat" }],
  };
  editor.selectedInstance = selectedInstance;
  editor.selectedId = selectedInstance.id;
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));

  const preview = container.querySelector('[data-testid="selected-part-preview"] [data-testid="prepared-part-thumbnail"]');
  expect(preview?.getAttribute("data-part-id")).toBe("3001");
  expect(preview?.getAttribute("data-instance-count")).toBe("1");
  const name = () => container.querySelector('[data-testid="selected-part-name"]')?.textContent;
  // Without a name in the file there is still no bare number in its place.
  expect(name()).toBe("Teil");
  expect(container.querySelector('[data-testid="selected-part-number"]')?.textContent).toContain("3001 · ");
  editor.selectedInstance = { ...selectedInstance, part: { ...selectedInstance.part, name: "Brick  2 x  4" } };
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(name()).toBe("Brick 2 x 4");
});

it("opens colors from the selected-part preview and number", async () => {
  const container = await mount("light", true, "de", { viewport: { width: 390, height: 844 } });
  const button = container.querySelector<HTMLButtonElement>('[data-testid="mobile-selected-part-color"]')!;
  expect(button.textContent).toContain("3003");
  expect(button.querySelector(".mobile-selected-brick-preview")).not.toBeNull();
  expect(editorCss).toMatch(/\.mobile-selection-actions \.mobile-selection-label\s*\{[^}]*display:\s*flex[^}]*flex-flow:\s*row nowrap/s);
  await act(async () => button.click());
  expect(container.querySelector('[data-testid="drawer-colors"]')).not.toBeNull();

  editor.imported = {
    resources: {},
    sourceText: "", sections: {},
    instances: [{
      id: "selected-import", reference: "3001.dat", colorCode: "4",
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], sourcePath: [],
      part: { ldrawId: "3001", status: "resolved" },
    }],
  };
  editor.selectedInstance = editor.imported.instances[0];
  editor.selectedId = editor.selectedInstance.id;
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  const preview = container.querySelector('[data-testid="mobile-selected-part-preview"] [data-testid="prepared-part-thumbnail"]');
  expect(preview?.getAttribute("data-part-id")).toBe("3001");
});

it("uses dark surfaces for part search results and loading placeholders", () => {
  expect(darkThemeCss).toMatch(/\.dark \.plib :is\([^}]*\.plib-part[^}]*\)\s*\{[^}]*background:\s*hsl\(var\(--card\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.plib \.plib-part:is\(:hover,\s*\.chosen\)\s*\{[^}]*background:\s*hsl\(var\(--muted\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.plib :is\(\.plib-skel,\s*\.plib-row-skel\)\s*\{[^}]*background:\s*linear-gradient\(90deg,\s*hsl\(var\(--muted\)\),\s*hsl\(var\(--card\)\),\s*hsl\(var\(--muted\)\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.parts-drawer \.plib-favorite-toggle\s*\{[^}]*background-color:\s*hsl\(var\(--input\)\)[^}]*border-color:\s*hsl\(var\(--border\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.parts-drawer \.plib-favorite-toggle:hover,\s*\.dark \.parts-drawer \.plib-favorite-toggle\.is-favorite\s*\{[^}]*background-color:\s*hsl\(38 34% 22%\)[^}]*color:\s*hsl\(40 90% 72%\)/s);
});

it("keeps the axis label in its own horizontal field beside the angle input", () => {
  expect(editorCss).toMatch(/\.selection-rotation-readout\s*\{[^}]*display:\s*flex[^}]*flex-flow:\s*row nowrap[^}]*gap:\s*8px/s);
  expect(editorCss).toMatch(/\.selection-rotation-readout-axis\s*\{[^}]*flex:\s*0 0 auto[^}]*border:\s*0[^}]*background:\s*transparent/s);
  expect(editorCss).toMatch(/\.selection-rotation-angle-input\s*\{[^}]*flex:\s*0 0 76px[^}]*width:\s*76px/s);
  expect(editorCss).toMatch(/\.selection-rotation-degree\s*\{[^}]*flex:\s*0 0 10px/s);
});

it("opens the existing rotation controls when the canvas reports a part double tap", async () => {
  const host = await mount("light", true);
  const openControls = canvasProps.current.onOpenRotationControls as (id: string) => void;
  expect(openControls).toBeTypeOf("function");

  act(() => openControls("selected-brick"));

  expect(editor.setToolMode).toHaveBeenCalledWith("select");
  expect(editor.select).toHaveBeenCalledWith("selected-brick");
  expect(host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')?.dataset.open).toBe("true");
});

it("opens the rotation panel with the selected imported part's current values", async () => {
  const host = await mount("light", true);
  // The sliders report the orientation of the matrix, in editor (Y-up) angles.
  const r = new Matrix4().makeRotationFromEuler(
    new Euler(12 * Math.PI / 180, Math.PI / 2, -24 * Math.PI / 180, "XYZ")).elements;
  editor.selectedInstance = {
    id: "selected-import",
    reference: "3001.dat",
    colorCode: "4",
    matrix: [r[0], -r[4], r[8], 0, -r[1], r[5], -r[9], 0, r[2], -r[6], r[10], 0],
    part: { ldrawId: "3001", status: "resolved" },
    controlRotation: [12, 90, -24],
  };
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const menu = host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')!;
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-testid="button-tilt-controls"]')!.click());

  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')?.value).toBe("90");
  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')?.value).toBe("12");
  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-tilt-z"]')?.value).toBe("-24");
});

it("selects a source-backed pivot and passes it to rotation for an imported part without a mesh", async () => {
  const host = await mount("light", true);
  const selectedInstance = {
    id: "mesh-free-import",
    reference: "3820.dat",
    colorCode: "4",
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    sourcePath: [],
    part: { ldrawId: "3820", status: "missing" },
  };
  const imported = {
    format: "ldr",
    issues: [],
    resources: {},
    sourceText: "",
    sections: {},
    legalDocuments: [],
    instances: [selectedInstance],
  };
  editor.imported = imported;
  editor.document.imported = imported;
  editor.selectedInstance = selectedInstance;
  editor.selectedId = selectedInstance.id;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  const [anchor] = rotationAnchors(selectedInstance.reference, imported);
  expect(anchor).toBeDefined();
  expect(imported.resources["parts/3820.dat"]).toBeUndefined();
  const menu = host.querySelector<HTMLElement>('[data-testid="tilt-controls-menu"]')!;
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-testid="button-tilt-controls"]')!.click());
  const select = documentRef.body.querySelector<HTMLSelectElement>('[data-testid="select-rotation-anchor"]')!;
  expect([...select.options].map(option => option.value)).toContain(anchor.id);

  await act(async () => {
    select.value = anchor.id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select.value).toBe(anchor.id);

  const rotationSlider = documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(rotationSlider, "90");
  await act(async () => rotationSlider.dispatchEvent(new Event("input", { bubbles: true })));
  expect(editor.setSelectedImportedControlAngle).toHaveBeenCalledWith("y", 90, [selectedInstance.id], anchor.position);
});

it("previews rotation-menu slider movement without updating the editor until release", async () => {
  const host = await mount("light", true);
  const previewController = { begin: vi.fn(), previewMembers: vi.fn(), end: vi.fn() };
  canvasProps.current.rotationPreviewControllerRef.current = previewController;
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-tilt-controls"]')!.click());
  const slider = documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const pointer = (type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerType: { value: "mouse" }, clientX: { value: 10 }, clientY: { value: 10 } });
    return event;
  };

  act(() => {
    slider.dispatchEvent(pointer("pointerdown"));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "90");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  });

  expect(editor.beginSelectedRotationEdit).toHaveBeenCalledTimes(1);
  expect(editor.setSelectedRotation).not.toHaveBeenCalled();
  expect(previewController.begin).toHaveBeenCalledWith(["selected-brick"]);
  expect(frames).toHaveLength(1);
  act(() => frames.shift()?.(0));
  expect(previewController.previewMembers).toHaveBeenCalledTimes(1);
  expect(editor.setSelectedRotation).not.toHaveBeenCalled();

  act(() => slider.dispatchEvent(pointer("pointerup")));
  expect(editor.setSelectedRotation).toHaveBeenCalledWith(90, ["selected-brick"], null);
  expect(editor.endSelectedRotationEdit).toHaveBeenCalledTimes(1);
  expect(previewController.end).toHaveBeenCalledTimes(1);

  const tiltSlider = documentRef.body.querySelector<HTMLInputElement>('[data-testid="slider-tilt-x"]')!;
  act(() => {
    tiltSlider.dispatchEvent(pointer("pointerdown"));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(tiltSlider, "45");
    tiltSlider.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(editor.setSelectedTilt).not.toHaveBeenCalled();
  act(() => frames.shift()?.(0));
  expect(previewController.previewMembers).toHaveBeenCalledTimes(2);
  expect(editor.setSelectedTilt).not.toHaveBeenCalled();

  act(() => tiltSlider.dispatchEvent(pointer("pointerup")));
  expect(editor.setSelectedTilt).toHaveBeenCalledWith("x", 45, ["selected-brick"]);
  expect(editor.beginSelectedRotationEdit).toHaveBeenCalledTimes(2);
  expect(editor.endSelectedRotationEdit).toHaveBeenCalledTimes(2);
  expect(previewController.end).toHaveBeenCalledTimes(2);
});

it("starts in English and switches the visible app labels to German", async () => {
  const container = await mount("light", false, "en");
  expect(container.textContent).toContain("View");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="language-option-de"]')!.click());
  expect(documentRef.documentElement.lang).toBe("de");
  expect(container.textContent).toContain("Ansicht");
  expect(container.textContent).toContain("Bauen");
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("de");
});

it.each(["en", "de"] as const)("returns focus to the language trigger after selecting %s", async targetLanguage => {
  const initialLanguage = targetLanguage === "en" ? "de" : "en";
  const container = await mount("light", false, initialLanguage);
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  await act(async () => trigger.click());
  const option = container.querySelector<HTMLButtonElement>(`[data-testid="language-option-${targetLanguage}"]`)!;
  await act(async () => option.click());

  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect(documentRef.documentElement.lang).toBe(targetLanguage);
  expect(document.activeElement).toBe(trigger);
});

it.each(["Escape", "outside click"] as const)("closes the language dropdown with %s", async dismissal => {
  const container = await mount("light");
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!.click());
  expect(container.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => {
    if (dismissal === "Escape") {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    } else {
      documentRef.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    }
  });
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

it.each(["de", "en"] as const)("returns focus to the language trigger after Escape in %s", async language => {
  const container = await mount("light", false, language);
  const trigger = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;
  expect(trigger.getAttribute("aria-label")).toBe(language === "de" ? "Sprache" : "Language");
  await act(async () => trigger.click());
  const option = container.querySelector<HTMLButtonElement>('[data-testid="language-option-en"]')!;
  option.focus();
  expect(document.activeElement).toBe(option);

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("keeps the canvas buttons and pauses double-tap zoom for every open mobile selection menu", async () => {
  const container = await mount("light", true);
  const canvas = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;
  expect(canvasProps.current.panelOpen).toBe(false);

  for (const selector of [
    '[data-testid="group-selection-menu"]',
    '.mobile-selection-actions [data-testid="fine-position-menu"]',
    '.mobile-selection-actions [data-testid="tilt-controls-menu"]',
  ]) {
    const menu = container.querySelector<HTMLElement>(selector)!;
    const toggle = selector === '[data-testid="group-selection-menu"]'
      ? container.querySelector<HTMLElement>('[data-testid="button-group-selection"]')!
      : menu.querySelector<HTMLElement>(".fine-position-toggle, .tilt-controls-toggle")!;
    await act(async () => toggle!.click());
    expect(menu.dataset.open).toBe("true");
    expect(canvas.dataset.constructionControls).not.toBe("false");
    expect(canvasProps.current.panelOpen).toBe(true);
    expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(false);
    await act(async () => toggle!.click());
    expect(canvasProps.current.panelOpen).toBe(false);
    expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(true);
  }
});

it("closes the project menu when a canvas tap lands outside it", async () => {
  const container = await mount("light");
  const canvas = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;
  const tap = () => {
    const event = new Event("pointerdown", { bubbles: true });
    canvas.dispatchEvent(event);
  };

  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(true);
  act(tap);
  openProjectMenu(container);
  expect(container.querySelector(".project-popover")).not.toBeNull();
  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(false);
  act(tap);
  expect(container.querySelector(".project-popover")).toBeNull();
  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(true);
});

it("disables canvas actions while the language menu is open", async () => {
  const container = await mount("light");
  const languageButton = container.querySelector<HTMLButtonElement>('[data-testid="button-language-menu"]')!;

  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(true);
  await act(async () => languageButton.click());
  expect(container.querySelector("#language-dropdown")).not.toBeNull();
  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(false);

  await act(async () => languageButton.click());
  expect(canvasProps.current.emptyDoubleTapZoomEnabled).toBe(true);
});

it("marks open mobile control menus and closes each one on an outside tap", async () => {
  const container = await mount("light", true);
  const menus = [
    { selector: '[data-testid="group-selection-menu"]', toggle: "button-group-selection" },
    { selector: '.mobile-selection-actions [data-testid="fine-position-menu"]', toggle: "button-fine-adjustment" },
    { selector: '.mobile-selection-actions [data-testid="tilt-controls-menu"]', toggle: "button-tilt-controls" },
  ];
  const outside = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;

  for (const item of menus) {
    const menu = container.querySelector<HTMLElement>(item.selector)!;
    const toggle = item.toggle === "button-group-selection"
      ? container.querySelector<HTMLButtonElement>(`[data-testid="${item.toggle}"]`)!
      : menu.querySelector<HTMLButtonElement>(`[data-testid="${item.toggle}"]`)!;
    await act(async () => toggle.click());
    expect(menu.dataset.open).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.classList.contains("is-open")).toBe(true);

    await act(async () => outside.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(menu.dataset.open).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.classList.contains("is-open")).toBe(false);
  }
});

it("keeps multi-selection checkboxes in sync with viewport selection and applies color to all checked parts", async () => {
  const container = await mount("light", true);
  const menu = container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')!;
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());

  const primary = documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-selected-brick"] input')!;
  const secondary = documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-second-brick"] input')!;
  expect(primary.checked).toBe(true);
  expect(secondary.checked).toBe(false);
  expect(documentRef.body.textContent).toContain("Mehrfachauswahl");

  await act(async () => secondary.click());
  expect(secondary.checked).toBe(true);
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick", "second-brick"]);
  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-selected-brick"] input')!.checked).toBe(true);

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-colors"]')!.click());
  const colorButton = documentRef.body.querySelector<HTMLButtonElement>('[data-testid="drawer-colors"] [data-testid="mobile-color-option"]')!;
  await act(async () => colorButton.click());
  expect(editor.setSelectedColor).toHaveBeenCalledWith("#112233", "1", ["selected-brick", "second-brick"]);
});

it("keeps the part list open while selecting in the 3D view and closes it on a tap beside the model", async () => {
  const container = await mount("light", true);
  const canvas = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;
  const menu = container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')!;
  const rerender = () => act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const checked = (id: string) => documentRef.body.querySelector<HTMLInputElement>(`[data-testid="group-selection-item-${id}"] input`)!.checked;
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());

  await act(async () => canvasProps.current.onSelectParts(["selected-brick", "second-brick"], "replace"));
  expect(menu.dataset.open).toBe("true");
  expect(checked("second-brick")).toBe(true);

  await act(async () => canvasProps.current.onSelect("second-brick"));
  expect(editor.select).toHaveBeenLastCalledWith("second-brick");
  editor.selectedId = "second-brick";
  await rerender();
  expect(menu.dataset.open).toBe("true");
  expect(checked("selected-brick")).toBe(false);
  expect(checked("second-brick")).toBe(true);

  await act(async () => canvasProps.current.onSelectParts([], "replace"));
  expect(editor.select).toHaveBeenLastCalledWith(null, false);
  editor.selectedId = null;
  await rerender();
  expect(menu.dataset.open).toBe("true");
  expect(checked("second-brick")).toBe(false);

  // The selection stays; only the list goes.
  vi.mocked(editor.select).mockClear();
  await act(async () => canvas.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(menu.dataset.open).toBe("false");
  expect(editor.select).not.toHaveBeenCalled();
});

it("lists the parts for multi-selection only while the panel is open", async () => {
  const container = await mount("light", true);
  const rows = () => documentRef.body.querySelectorAll('[data-testid^="group-selection-item-"]').length;
  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!;
  expect(rows()).toBe(0);
  await act(async () => toggle.click());
  expect(rows()).toBe(2);
  await act(async () => toggle.click());
  expect(rows()).toBe(0);
});

it("finds multi-selection targets when dimension spacing is omitted", async () => {
  const container = await mount("light", true);
  const sourceText = "0 FILE synthetic.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
  const imported = {
    version: 1,
    sourceName: "synthetic.ldr",
    sourceText,
    originalBytes: Array.from(new TextEncoder().encode(sourceText)),
    ...parseLDraw(sourceText),
    resources: {},
    legalDocuments: [],
  };
  imported.instances[0].part.name = "Brick 2 x 2";
  editor.document = { ...editor.document, imported };
  editor.imported = imported;

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  const search = documentRef.body.querySelector<HTMLInputElement>(".rotation-selection-search input")!;
  const importedItem = `[data-testid="group-selection-item-${imported.instances[0].id}"]`;
  for (const query of ["2x2", "2 x 2"]) {
    await act(async () => {
      search.value = query;
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(documentRef.body.querySelector(importedItem)).not.toBeNull();
  }
});

it("syncs direct viewport multi-selection into the opened multi-selection menu", async () => {
  const container = await mount("light", true);
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick"]);

  await act(async () => canvasProps.current.onToggleSelection("second-brick"));
  expect(canvasProps.current.selectedIds).toEqual(["selected-brick", "second-brick"]);

  const menu = container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')!;
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-selected-brick"] input')!.checked).toBe(true);
  expect(documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-second-brick"] input')!.checked).toBe(true);
});

it("lets users start multi-selection from the menu before selecting a part", async () => {
  const container = await mount("light", true);
  editor.selectedId = null;
  editor.toolMode = "select";
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));

  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!;
  expect(toggle).not.toBeNull();
  expect(editor.selectedId).toBeNull();
  await act(async () => toggle.click());
  const checkbox = documentRef.body.querySelector<HTMLInputElement>('[data-testid="group-selection-item-selected-brick"] input')!;
  expect(checkbox).not.toBeNull();
  expect(checkbox.checked).toBe(false);

  editor.select.mockClear();
  await act(async () => checkbox.click());
  expect(editor.select).toHaveBeenCalledWith("selected-brick", true);
});

it("shows the selected part number and its color in the mobile action row", async () => {
  const container = await mount("light", true);
  const label = container.querySelector<HTMLElement>('[data-testid="mobile-selection-number"]');
  expect(container.querySelector('[data-testid="mobile-selection-name"]')?.textContent).toBe("Quadratischer Stein");
  const selectionButton = container.querySelector<HTMLButtonElement>('[data-testid="mobile-selected-part-color"]')!;

  expect(label?.textContent).toContain("3003");
  expect(label?.textContent).toMatch(/·\s*\S+/);
  expect(selectionButton.getAttribute("aria-label")).toContain(label?.textContent ?? "");
});

it("passes the direct multi-selection to delete, height and rotation controls", async () => {
  const container = await mount("light", true);
  await act(async () => canvasProps.current.onToggleSelection("second-brick"));
  const ids = ["selected-brick", "second-brick"];
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-delete-selected"]')!.click());
  expect(editor.deleteSelected).toHaveBeenCalledWith(ids);
  const heightButton = container.querySelector<HTMLButtonElement>(".mobile-selection-actions > button:not(.mobile-selection-label)");
  await act(async () => heightButton!.click());
  expect(editor.changeHeight).toHaveBeenCalledWith(0.4, ids);
  await act(async () => container.querySelector<HTMLButtonElement>('.mobile-selection-actions [data-testid="button-tilt-controls"]')!.click());
  const slider = document.querySelector<HTMLInputElement>('[data-testid="slider-rotation-y"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "90");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(editor.setSelectedRotation).toHaveBeenCalledWith(90, ids, null);
});

it("preserves part selection on the tap that closes a menu and allows selection on the next tap", async () => {
  const container = await mount("light", true);
  const menu = container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')!;
  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!;
  const canvas = container.querySelector<HTMLElement>('[data-testid="mock-canvas"]')!;
  await act(async () => toggle.click());
  editor.select.mockClear();

  await act(async () => canvas.dispatchEvent(new Event("pointerdown", { bubbles: true })));

  expect(menu.dataset.open).toBe("false");
  expect(editor.select).not.toHaveBeenCalled();

  await act(async () => canvas.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(editor.select).toHaveBeenCalledOnce();
  expect(editor.select).toHaveBeenCalledWith(null);
});

it("keeps all three mobile panels open on a grip tap and moves them only after dragging", async () => {
  const container = await mount("light", true);
  const menus = [
    { selector: '[data-testid="group-selection-menu"]', toggle: "button-group-selection", grip: "button-move-group-panel-mobile", panel: ".rotation-selection-panel" },
    { selector: '.mobile-selection-actions [data-testid="fine-position-menu"]', toggle: "button-fine-adjustment", grip: "button-move-fine-panel", panel: ".fine-position-panel" },
    { selector: '.mobile-selection-actions [data-testid="tilt-controls-menu"]', toggle: "button-tilt-controls", grip: "button-move-tilt-panel", panel: ".tilt-panel" },
  ];
  for (const item of menus) {
    const menu = container.querySelector<HTMLElement>(item.selector)!;
    const toggle = item.toggle === "button-group-selection"
      ? container.querySelector<HTMLButtonElement>(`[data-testid="${item.toggle}"]`)!
      : menu.querySelector<HTMLButtonElement>(`[data-testid="${item.toggle}"]`)!;
    await act(async () => toggle.click());
    const panel = documentRef.body.querySelector<HTMLElement>(`${item.panel}.draggable-panel-portal`)!;
    const grip = panel.querySelector<HTMLElement>(`[data-testid="${item.grip}"]`)!;
    expect(panel).not.toBeNull();
    expect(panel.parentElement).toBe(documentRef.body);
    const pointer = (target: EventTarget, type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerId: { value: 3 }, pointerType: { value: "touch" }, clientX: { value: x }, clientY: { value: y } });
      target.dispatchEvent(event);
    };
    await act(async () => {
      pointer(grip, "pointerdown", 80, 80);
      pointer(window, "pointerup", 80, 80);
      grip.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(menu.dataset.open).toBe("true");
    expect(panel.classList.contains("is-positioned")).toBe(false);
    await act(async () => {
      pointer(grip, "pointerdown", 80, 80);
      pointer(window, "pointermove", 112, 118);
      pointer(window, "pointerup", 112, 118);
    });
    expect(menu.dataset.open).toBe("true");
    expect(panel.classList.contains("is-positioned")).toBe(true);
    expect(Number.parseFloat(panel.style.left)).toBeGreaterThan(8);
  }
});

it("keeps the multi-selection list scrollable and selectable after dragging its mobile panel", async () => {
  const container = await mount("light", true);
  const menu = container.querySelector<HTMLElement>('[data-testid="group-selection-menu"]')!;
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-group-selection"]')!.click());
  const panel = documentRef.body.querySelector<HTMLElement>(".rotation-selection-panel.draggable-panel-portal")!;
  const grip = panel.querySelector<HTMLElement>('[data-testid="button-move-group-panel-mobile"]')!;
  const list = panel.querySelector<HTMLElement>(".rotation-selection-list")!;
  const checkbox = list.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const pointer = (target: EventTarget, type: string, x: number, y: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      pointerId: { value: 8 }, pointerType: { value: "touch" }, clientX: { value: x }, clientY: { value: y },
    });
    target.dispatchEvent(event);
  };

  await act(async () => {
    pointer(grip, "pointerdown", 80, 80);
    pointer(window, "pointermove", 112, 118);
    pointer(window, "pointerup", 112, 118);
  });
  const movedPosition = { left: panel.style.left, top: panel.style.top };
  expect(panel.classList.contains("is-positioned")).toBe(true);

  await act(async () => {
    pointer(list, "pointerdown", 90, 130);
    pointer(window, "pointermove", 90, 90);
    pointer(window, "pointerup", 90, 90);
    list.scrollTop = 48;
    list.dispatchEvent(new Event("scroll", { bubbles: true }));
    checkbox.click();
  });

  expect(list.scrollTop).toBe(48);
  expect(panel.style.left).toBe(movedPosition.left);
  expect(panel.style.top).toBe(movedPosition.top);
  expect(checkbox.checked).toBe(true);
  expect(cssRule(editorCss, ".rotation-selection-list")).toMatchObject({
    "overflow-y": "auto",
    "overscroll-behavior-y": "contain",
    "touch-action": "pan-y",
    "-webkit-overflow-scrolling": "touch",
  });
  expect(cssRule(editorCss, ".rotation-selection-panel.is-positioned").overflow).toBe("hidden");
});

function openProjectMenu(container: HTMLElement) {
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-project-menu"]')!.click());
}

function openMoreActions(container: HTMLElement) {
  openProjectMenu(container);
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-project-more"]')!.click());
}

async function selectImportFileFromMenu(container: HTMLElement) {
  const picker = container.querySelector<HTMLInputElement>('[data-testid="input-import-file-menu"]')!;
  const pickerClick = vi.spyOn(picker, "click").mockImplementation(() => {});
  openProjectMenu(container);
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-open-import"]')!.click());
  expect(pickerClick).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();
  Object.defineProperty(picker, "files", {
    configurable: true,
    // A backup would open at once, a model is checked first.
    value: [new File(["0 Picker test"], "picker.ldr", { type: "text/plain" })],
  });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();
  return container.querySelector<HTMLElement>('[data-testid="dialog-formats"]')!;
}

it("restores the existing 3D model after a canceled picker returns to the foreground", async () => {
  const container = await mount("light");
  const previousModel = { instances: [] };
  editor.imported = previousModel;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const picker = container.querySelector<HTMLInputElement>('[data-testid="input-import-file-menu"]')!;
  vi.spyOn(picker, "click").mockImplementation(() => {});
  openProjectMenu(container);

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-import"]')!.click());
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();

  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(async () => picker.dispatchEvent(new Event("cancel", { bubbles: true })));
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();

  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise<void>(resolve => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });
  });

  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).toBeNull();
  expect(container.querySelector('[data-testid="mock-canvas"]')).not.toBeNull();
  expect(canvasProps.current.imported).toBe(previousModel);
});

it("restores the 3D model after a canceled picker when the editor started with the loading screen", async () => {
  const container = await mount("light", false, "de", { loadingProject: true });
  expect(container.querySelector('[data-testid="status-loading-project"]')).not.toBeNull();
  editor.isReady = true;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  const picker = container.querySelector<HTMLInputElement>('[data-testid="input-import-file-menu"]')!;
  vi.spyOn(picker, "click").mockImplementation(() => {});
  openProjectMenu(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-import"]')!.click());
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();

  await act(async () => {
    picker.dispatchEvent(new Event("cancel", { bubbles: true }));
    await new Promise<void>(resolve => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });
  });

  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).toBeNull();
  expect(container.querySelector('[data-testid="mock-canvas"]')).not.toBeNull();
});

it("keeps the 3D scene released through import and restores it when the dialog closes", async () => {
  const container = await mount("light");
  const dialog = await selectImportFileFromMenu(container);
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).not.toBeNull();

  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="button-close-formats"]')!.click());
  expect(container.querySelector('[data-testid="canvas-suspended-for-import"]')).toBeNull();
});

it("offers Premium directly in the menu and keeps it among the further entries after purchase on Android", async () => {
  const container = await mount("light");
  openMoreActions(container);
  const privacy = container.querySelector('[data-testid="button-open-privacy"]')!;
  const purchase = container.querySelector('[data-testid="button-open-premium"]')!;
  expect(purchase.nextElementSibling).toBe(container.querySelector('[data-testid="button-project-more"]'));
  expect(privacy.querySelector("svg")?.classList.contains("lucide-shield-check")).toBe(true);
  const privacyHelpItem = HELP_BUTTON_SECTIONS.flatMap(section => section.buttons)
    .find(item => item.title === "project.privacy");
  expect(privacyHelpItem?.icon).toBe(CONTROL_SYMBOLS.privacy);
  expect(purchase.querySelector("svg")?.classList.contains("lucide-star")).toBe(true);
  expect(purchase.textContent).toContain("Premium kaufen");
  premium.active = true;
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  const ownedPremium = container.querySelector<HTMLButtonElement>('[data-testid="button-open-premium"]')!;
  expect(privacy.nextElementSibling).toBe(ownedPremium);
  expect(ownedPremium.textContent).toContain("Premium");
  expect(ownedPremium.textContent).not.toContain("Premium kaufen");
  await act(async () => ownedPremium.click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  premium.active = false; premium.status = "loading";
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector('[data-testid="button-open-premium"]')).toBeNull();
  premium.status = "ready";
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  act(() => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(container.querySelector('[data-testid="button-open-premium"]')).toBeNull();
});

it("opens the Android Premium preview from the Replit development PWA menu", async () => {
  const container = await mount("light", false, "de", { platform: "pwa" });
  openMoreActions(container);

  const preview = container.querySelector<HTMLButtonElement>('[data-testid="button-preview-android-premium"]');
  expect(preview?.textContent).toContain("Android-Premium-Vorschau");
  expect(container.querySelector('[data-testid="button-open-premium"]')).toBeNull();

  await act(async () => preview!.click());

  expect(container.querySelector('[data-testid="mock-premium-dialog"]')?.getAttribute("data-preview-mode")).toBe("true");
  expect(container.querySelector('[data-testid="button-preview-android-premium"]')).toBeNull();
});

it("opens Premium from the geometry setting and returns without changing consent", async () => {
  const container = await mount("light", false, "en");
  openMoreActions(container);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="button-open-privacy"]')!.click());
  const privacy = documentRef.body.querySelector<HTMLElement>(".privacy-dialog")!;
  const checkbox = privacy.querySelector<HTMLInputElement>(".privacy-geometry-consent input")!;
  expect(checkbox.checked).toBe(false);

  await act(async () => privacy.querySelector<HTMLButtonElement>('[data-testid="button-open-premium-from-privacy"]')!.click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).not.toBeNull();
  expect(documentRef.body.querySelector(".privacy-dialog")).toBe(privacy);
  expect(localStorage.getItem("brickbuilder.remote-geometry.v1")).toBeNull();

  premium.active = true;
  await act(async () => root!.render(<I18nProvider><App /></I18nProvider>));
  expect(privacy.querySelector<HTMLInputElement>(".privacy-geometry-consent input")?.checked).toBe(false);
  expect(privacy.querySelector<HTMLInputElement>(".privacy-geometry-consent input")?.disabled).toBe(false);
  expect(localStorage.getItem("brickbuilder.remote-geometry.v1")).toBeNull();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="close-mock-premium-dialog"]')!.click());
  expect(container.querySelector('[data-testid="mock-premium-dialog"]')).toBeNull();
  expect(documentRef.body.querySelector(".privacy-dialog")).toBe(privacy);
  expect(privacy.querySelector<HTMLInputElement>(".privacy-geometry-consent input")?.checked).toBe(false);
  expect(localStorage.getItem("brickbuilder.remote-geometry.v1")).toBeNull();
});

it.each(["light", "dark"] as const)(
  "opens the mobile format, storage, privacy and inventory surfaces in %s mode",
  async theme => {
    const container = await mount(theme);

    openProjectMenu(container);
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-open-export"]')!.click());
    let dialog = container.querySelector<HTMLElement>('[data-testid="dialog-formats"]')!;
    expect(dialog.textContent).toContain("Datei exportieren");
    expect(dialog.querySelector('[data-testid="button-export-json"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid="button-export-bricklink"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid^="tab-format-"]')).toBeNull();
    expect([...dialog.querySelectorAll(".fmt-section h3")].some(heading => /^(Importieren|Exportieren)$/.test(heading.textContent?.trim() ?? ""))).toBe(false);
    const closeButton = dialog.querySelector<HTMLButtonElement>('[data-testid="button-close-formats"]')!;
    expect(closeButton.classList.contains("dialog-close-button")).toBe(true);
    expect(cssRule(editorCss, ".dialog-close-button").width).toBe("48px");
    act(() => closeButton.click());

    dialog = await selectImportFileFromMenu(container);
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="input-import-file"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid^="tab-format-"]')).toBeNull();
    expect([...dialog.querySelectorAll(".fmt-section h3")].some(heading => /^(Importieren|Exportieren)$/.test(heading.textContent?.trim() ?? ""))).toBe(false);
    // Nothing in this file has to be loaded.
    expect(dialog.querySelector('[data-testid="warning-offline-import-incomplete"]')).toBeNull();
    act(() => dialog.querySelector<HTMLButtonElement>('[data-testid="button-close-formats"]')!.click());

    openMoreActions(container);
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-open-storage"]')!.click());
    await act(async () => { await Promise.resolve(); });
    dialog = document.body.querySelector<HTMLElement>('[data-testid="dialog-storage"]')!;
    expect(dialog.textContent).toContain("Belegter Speicher");
    expect(dialog.textContent).toContain("Früheres Modell");
    expect(dialog.querySelector('[data-testid="button-delete-project-older-project"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid="button-remove-package-parts-package"]')).not.toBeNull();
    act(() => dialog.querySelector<HTMLButtonElement>('[data-testid="button-delete-project-older-project"]')!.click());
    expect(document.body.querySelector('[data-testid="dialog-confirm-storage"]')?.textContent).toContain("nicht rückgängig gemacht");
    expect(document.body.querySelector('[data-testid="button-cancel-storage-action"]')).not.toBeNull();
    act(() => document.body.querySelector<HTMLButtonElement>('[data-testid="button-cancel-storage-action"]')!.click());
    act(() => dialog.querySelector<HTMLButtonElement>('[data-testid="button-close-storage"]')!.click());

    openMoreActions(container);
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="button-open-privacy"]')!.click());
    const privacy = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(privacy.textContent).toContain("Datenschutzeinstellungen");
    expect(privacy.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(privacy.querySelector("iframe")?.title).toBe("Datenschutzerklärung");
    act(() => privacy.querySelector<HTMLButtonElement>("button")!.click());

    act(() => container.querySelector<HTMLButtonElement>('[data-testid="mobile-button-parts"]')!.click());
    const parts = container.querySelector<HTMLElement>('[data-testid="drawer-parts"]')!;
    await act(async () => {
      parts.querySelector<HTMLButtonElement>('[data-testid="tab-inventory"]')!.click();
      await Promise.resolve();
    });
    const inventory = parts.querySelector<HTMLElement>('[data-testid="panel-inventory"]')!;
    expect(inventory.textContent).toContain("mobile.csv");
    expect(inventory.textContent).toContain("CSV-Vorlage");
    expect(inventory.querySelector('[data-testid="input-inventory-file"]')).not.toBeNull();
    expect(inventory.querySelector('[data-testid="input-inventory-search"]')).not.toBeNull();
    expect(inventory.querySelector('[data-testid^="button-inventory-use-"]')).not.toBeNull();
    expect(parts.querySelector('[data-testid="tab-inventory"]')?.getAttribute("aria-selected")).toBe("true");
  },
);

it("keeps dark inventory errors and storage details on readable theme tokens", () => {
  expect(darkThemeCss).toMatch(/\.dark \.inv-panel :is\(\.inv-error, \.inv-issue, \.inv-problems\)[\s\S]*?color:\s*hsl\(8 80% 82%\)/);
  expect(darkThemeCss).toMatch(/\.dark \.inv-panel :is\(\.inv-note, \.inv-template code\)[\s\S]*?color:\s*hsl\(var\(--foreground\)\)/);
  expect(darkThemeCss).toMatch(/\.dark \.sm-drawer :is\(\.sm-note, \.sm-row-copy small/);
  expect(darkThemeCss).toMatch(/\.dark \.sm-drawer \.sm-notice[\s\S]*?color:\s*hsl\(var\(--foreground\)\)/);
  expect(darkThemeCss).toMatch(/\.dark \.fmt-drawer :is\(input, select, textarea\)[\s\S]*?color:\s*hsl\(var\(--foreground\)\)/);
});

it("uses deep brand navy for dark import and instruction notices", () => {
  expect(darkThemeCss).toMatch(/\.dark \.fmt-drawer \.fmt-warn\s*\{[^}]*background:\s*hsl\(222 40% 13%\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.fmt-drawer \.fmt-details li\s*\{[^}]*color:\s*hsl\(var\(--foreground\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.fmt-drawer \.fmt-details li small\s*\{[^}]*color:\s*hsl\(var\(--muted-foreground\)\)/s);
  expect(formatDialogCss).toMatch(/\.dark \.fmt-offline-warning\s*\{[^}]*background:\s*hsl\(222 40% 13%\)/s);
  expect(formatDialogCss).toMatch(/\.dark \.fmt-offline-warning svg\s*\{[^}]*color:\s*hsl\(var\(--primary\)\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.ins-shell \.ins-note\s*\{[^}]*background:\s*hsl\(222 40% 13%\)/s);
  expect(darkThemeCss).toMatch(/\.dark \.ins-shell \.ins-auto-confirm\s*\{[^}]*background:\s*hsl\(222 40% 13%\)[^}]*color:\s*hsl\(var\(--foreground\)\)/s);
  expect(darkThemeCss).not.toMatch(/\.dark \.(fmt-warn|ins-note)[^{]*\{[^}]*background:\s*hsl\(44/);
});

it("uses shared dialog surfaces, close controls, and fixed headers in light and dark mode", () => {
  expect(cssRule(editorCss, ".app-dialog-surface").background).toBe("var(--dialog-surface-bg)");
  expect(cssRule(editorCss, ".dark .app-dialog-surface").background).toBe("var(--dialog-surface-bg)");
  expect(cssRule(editorCss, ".dialog-close-button").width).toBe("48px");
  expect(cssRule(editorCss, ".dialog-close-button").height).toBe("48px");
  expect(cssRule(editorCss, ".dialog-content-scroll > .app-dialog-header").position).toBe("sticky");
  expect(cssRule(editorCss, ".gesture-guide-scroll-area > .app-dialog-header").position).toBe("sticky");
  expect(cssRule(storageManagerCss, ".sm-confirm .confirm-actions").background).toBe("hsl(var(--card))");
  expect(cssRule(storageManagerCss, ".dark .sm-confirm .confirm-actions").background).toBe("hsl(var(--card))");
  expect(cssRule(storageManagerCss, ".sm-confirm .confirm-actions").position).toBe("sticky");
});

it("outlines color circles in dark mode", () => {
  expect(darkThemeCss).toMatch(/\.dark \.swatch\s*\{\s*border:\s*1px solid rgba\(255,\s*255,\s*255,\s*\.82\)/);
  expect(darkThemeCss).toMatch(/\.dark \.mobile-color-option > span:first-child,\s*\.dark \.dock-color-dot\s*\{[\s\S]*?border:\s*1px solid rgba\(255,\s*255,\s*255,\s*\.82\)/);
});
