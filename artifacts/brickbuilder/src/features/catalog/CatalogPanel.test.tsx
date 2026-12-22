// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import CatalogPanel from "./CatalogPanel";

const panelMocks = vi.hoisted(() => ({
  locale: "en",
  catalog: {
    status: "error",
    error: "Katalogdatei konnte nicht geladen werden (Failed to fetch). Full mapping catalog is unavailable.",
  },
  ensureCatalog: vi.fn(async () => {}),
}));

vi.mock("./client", () => ({
  catalogManifest: {
    version: "2026.12",
    bytes: 4,
    termsUrl: "https://rebrickable.com/terms/",
    attribution: "Approved public catalog data.",
  },
  ensureCatalog: panelMocks.ensureCatalog,
  searchFullCatalog: vi.fn(async () => []),
  useCatalog: () => panelMocks.catalog,
}));

vi.mock("@/i18n/I18nProvider", () => ({
  useI18n: () => ({
    locale: panelMocks.locale,
    t: (key: string) => ({
      "catalog.unavailable": panelMocks.locale === "en"
        ? "The full mapping catalog is unavailable. Verified mappings remain usable."
        : "Der vollständige Zuordnungskatalog ist nicht verfügbar. Geprüfte Zuordnungen bleiben nutzbar.",
      "catalog.retry": panelMocks.locale === "en" ? "Retry loading catalog" : "Katalog erneut laden",
    }[key] ?? key),
  }),
}));

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  panelMocks.locale = "en";
  panelMocks.catalog = {
    status: "error",
    error: "Katalogdatei konnte nicht geladen werden (Failed to fetch). Full mapping catalog is unavailable.",
  };
  vi.clearAllMocks();
});

async function renderPanel() {
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root!.render(<CatalogPanel />));
}

it("shows one localized error and an actionable retry above the collapsed catalog", async () => {
  await renderPanel();
  const retryPanel = container.querySelector('[data-testid="catalog-retry-panel"]');
  const details = container.querySelector('[data-testid="catalog-panel"]');
  expect(details?.querySelector("summary span")?.textContent).toBe("catalog.full · catalog.notLoaded");
  expect(details?.querySelector(".catalog-panel-content")).not.toBeNull();
  expect(retryPanel?.textContent).toBe(
    "The full mapping catalog is unavailable. Verified mappings remain usable.Retry loading catalog",
  );
  expect(retryPanel?.textContent).not.toContain("Katalogdatei");
  expect(details?.contains(retryPanel)).toBe(false);

  await act(async () => {
    retryPanel?.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(panelMocks.ensureCatalog).toHaveBeenCalledOnce();
});

it("keeps the catalog error and retry label German in German", async () => {
  panelMocks.locale = "de";
  await renderPanel();
  const retryPanel = container.querySelector('[data-testid="catalog-retry-panel"]');
  expect(retryPanel?.textContent).toContain("Der vollständige Zuordnungskatalog ist nicht verfügbar.");
  expect(retryPanel?.textContent).toContain("Katalog erneut laden");
  expect(retryPanel?.textContent).not.toContain("Full mapping catalog");
});
