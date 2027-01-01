// @vitest-environment jsdom
import { act } from "react";
import { useI18n, I18nProvider, LANGUAGE_STORAGE_KEY } from "./I18nProvider";
import { translate } from "./messages";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import GestureHelpDialog from "@/features/engine/GestureHelpDialog";
import GettingStartedTour from "@/features/engine/GettingStartedTour";

function LanguageProbe() {
  const { locale, setLocale, t } = useI18n();
  return <div>
    <span data-testid="view-label">{t("editor.viewMode")}</span>
    <span data-testid="connection-label">{t("canvas.noConnection")}</span>
    <span data-testid="locale">{locale}</span>
    <button onClick={() => setLocale(locale === "en" ? "de" : "en")}>Switch</button>
  </div>;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");

function setBrowserLanguage(language: string, languages: string[] = [language]) {
  Object.defineProperty(navigator, "language", { configurable: true, value: language });
  Object.defineProperty(navigator, "languages", { configurable: true, value: languages });
}

afterEach(() => {
  vi.restoreAllMocks();
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  localStorage.clear();
  document.documentElement.lang = "";
  if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
  else Reflect.deleteProperty(navigator, "language");
  if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
  else Reflect.deleteProperty(navigator, "languages");
});

it("uses the browser language and allows session changes when preference storage fails", async () => {
  setBrowserLanguage("de-DE");
  const getItem = Storage.prototype.getItem;
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (key) {
    if (key === LANGUAGE_STORAGE_KEY) throw new Error("storage disabled");
    return getItem.call(this, key);
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
    if (key === LANGUAGE_STORAGE_KEY) throw new Error("storage disabled");
    return setItem.call(this, key, value);
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => root!.render(<I18nProvider><LanguageProbe /></I18nProvider>));
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("Ansicht");
  expect(document.documentElement.lang).toBe("de");

  await act(async () => host!.querySelector("button")!.click());
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("View");
  expect(document.documentElement.lang).toBe("en");
});

it("defaults to English, persists the selected language, and updates the document language", async () => {
  setBrowserLanguage("en-US");
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => root!.render(<I18nProvider><LanguageProbe /></I18nProvider>));
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("View");
  expect(host.querySelector('[data-testid="connection-label"]')?.textContent).toBe("No active connection");
  expect(document.documentElement.lang).toBe("en");
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();

  await act(async () => host!.querySelector("button")!.click());
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("Ansicht");
  expect(host.querySelector('[data-testid="connection-label"]')?.textContent).toBe("Keine aktive Verbindung");
  expect(document.documentElement.lang).toBe("de");
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("de");

  await act(async () => host!.querySelector("button")!.click());
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("View");
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
});

it.each([
  ["de-DE", ["de-DE", "en-US"], "de", "Ansicht", "Baue dein erstes Modell", "Brick 2 x 2 suchen"],
  ["de-AT", ["de-AT", "en-US"], "de", "Ansicht", "Baue dein erstes Modell", "Brick 2 x 2 suchen"],
  ["fr-FR", ["fr-FR", "de-DE"], "en", "View", "Build your first model", "Find Brick 2 x 2"],
  ["", ["de-DE"], "de", "Ansicht", "Baue dein erstes Modell", "Brick 2 x 2 suchen"],
  ["", [], "en", "View", "Build your first model", "Find Brick 2 x 2"],
] as const)("uses the primary browser language %s for first-start UI and tour", async (
  language, languages, expectedLocale, expectedView, expectedWelcome, expectedTour,
) => {
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  setBrowserLanguage(language, [...languages]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => root!.render(
    <I18nProvider>
      <LanguageProbe />
      <GestureHelpDialog welcome onClose={() => {}} onDismissWelcome={() => {}} />
      <GettingStartedTour step={0} onPause={() => {}} onSkip={() => {}} onFinish={() => {}} />
    </I18nProvider>,
  ));
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe(expectedView);
  expect(document.documentElement.lang).toBe(expectedLocale);
  expect(document.body.querySelector('[data-testid="dialog-gesture-help"]')?.textContent).toContain(expectedWelcome);
  expect(host.querySelector('[data-testid="getting-started-tour"] h2')?.textContent).toBe(expectedTour);
  expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
});

it("restores a previously selected German language over the browser preference", async () => {
  setBrowserLanguage("en-US");
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => root!.render(<I18nProvider><LanguageProbe /></I18nProvider>));
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("Ansicht");
  expect(document.documentElement.lang).toBe("de");
});

it("keeps a saved English choice when the browser prefers German", async () => {
  setBrowserLanguage("de-DE");
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => root!.render(<I18nProvider><LanguageProbe /></I18nProvider>));
  expect(host.querySelector('[data-testid="view-label"]')?.textContent).toBe("View");
  expect(document.documentElement.lang).toBe("en");
});

it("uses the accurate stud-connection label in both menu languages", () => {
  expect(translate("de", "tilt.anchor.cylinder")).toBe("Noppenverbindung");
  expect(translate("en", "tilt.anchor.cylinder")).toBe("Stud connection");
});

it("explains selected-part duplication in both help languages", () => {
  expect(translate("en", "gesture.select.longPress.title")).toBe("Long-press or right-click a selected part");
  expect(translate("en", "gesture.select.longPress.description")).toContain("Duplicate");
  expect(translate("de", "gesture.select.longPress.title")).toBe("Ausgewählten Stein lange antippen oder rechtsklicken");
  expect(translate("de", "gesture.select.longPress.description")).toContain("Auswahl duplizieren");
});
