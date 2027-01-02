// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { builderDatabase } from "@/storage/database";
import type { CatalogIndex } from "../catalog/data";
import { installCatalogIndex } from "../catalog/state";
import PartsLibrary from "./PartsLibrary";
import { readRecentParts, readRecentSearchEntries, readRecentSearches } from "./recent-parts";
import { readFavoriteParts } from "./favorite-parts";

vi.mock("../catalog/CatalogPanel", () => ({ default: () => null }));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  installCatalogIndex();
  vi.unstubAllGlobals();
  localStorage.clear();
  await builderDatabase.delete();
});

it("refreshes the current local search after confirmed catalog mappings load", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  const fixture = {
    id: "test:catalog-search", packageId: "test", ldrawId: "catalogpart",
    name: "Unrelated local name", category: "Steine", keywords: [], file: "parts/catalogpart.dat",
  };
  await builderDatabase.libraryParts.put(fixture);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="input-search-library"]')).not.toBeNull(), {
      timeout: 15_000,
    });
    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "New Confirmed Name");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
      expect(host.querySelector('[data-testid="status-library-empty"]')).not.toBeNull();
    }, { timeout: 5_000 });

    const index: CatalogIndex = {
      parts: { catalogpart: [{ rb: "confirmed-row", name: "New Confirmed Name", bl: ["confirmed-id"] }] },
      colors: {},
      allColors: [],
      coverage: {
        parts: 0, colors: 0, partRows: 0, colorRows: 0,
        ldrawParts: 0, confirmedParts: 0, ambiguousParts: 0, unknownParts: 0,
        ldrawColors: 0, confirmedColors: 0, ambiguousColors: 0, unknownColors: 0,
      },
    };
    await act(async () => installCatalogIndex(index));
    await vi.waitFor(() => expect(host.querySelector('[data-testid="part-entry-catalogpart"]')).not.toBeNull(), {
      timeout: 5_000,
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("automatically shows offline parts, bounds rendered results, filters categories and selects a part", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = vi.fn();
  try {
    await act(async () => root.render(<PartsLibrary online={false} highlightSearch onSelect={select} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelectorAll(".plib-part")).toHaveLength(40);
    }, { timeout: 15_000 });
    expect(host.querySelector('[data-testid="button-category-Constraction"]')).toBeNull();
    const firstPart = host.querySelector<HTMLElement>(".plib-part-entry")!;
    expect(firstPart.querySelector(".plib-part-number")?.textContent).toMatch(/\d/);
    expect(firstPart.querySelector(".plib-part-number")?.textContent).not.toContain("LDraw");
    expect(firstPart.textContent).not.toContain("LDraw");
    // Common bricks and plates come first, not the alphabet or renamed entries.
    expect([...host.querySelectorAll(".plib-part-number")].slice(0, 3).map(node => node.textContent)).toEqual(["3001", "3023", "3024"]);
    expect(host.querySelector('[data-testid="part-entry-3023"]')?.textContent).toContain("Plate 1 x 2");
    expect(host.textContent).not.toContain("~Moved to");
    const searchInput = host.querySelector('[data-testid="input-search-library"]')!;
    expect(searchInput.getAttribute("data-tour-target")).toBe("true");
    const detailsHeading = host.querySelector("#plib-title")!;
    const catalogResults = host.querySelector('[aria-label="Gesamtkatalog-Treffer"]') ??
      host.querySelector(".plib-catalog-note")!;
    expect(Boolean(searchInput.compareDocumentPosition(detailsHeading) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(catalogResults.compareDocumentPosition(detailsHeading) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    const more = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Weitere Teile"))!;
    await act(async () => more.click());
    expect(host.querySelectorAll(".plib-part")).toHaveLength(80);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-category-Fliesen"]')!.click());
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelectorAll(".plib-part")).toHaveLength(33);
    });
    await act(async () => host.querySelector<HTMLButtonElement>(".plib-part")!.click());
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ category: "Fliesen", packageId: "ldraw-default-tiles" }));
    const chosen = readRecentParts()[0];
    const recent = host.querySelector<HTMLButtonElement>(`[data-testid="button-recent-part-${chosen.ldrawId}"]`)!;
    expect(recent).not.toBeNull();
    expect(Boolean(recent.compareDocumentPosition(searchInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    await act(async () => recent.click());
    expect(select).toHaveBeenCalledTimes(2);
    expect(readRecentParts()).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-category-Tiere"]')!.click());
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelectorAll(".plib-part")).toHaveLength(6);
    });
    expect(host.querySelector(".plib-part")?.textContent).toContain("Animal");
    select.mockReturnValueOnce(false);
    const second = host.querySelectorAll<HTMLButtonElement>(".plib-part")[1];
    await act(async () => second.click());
    expect(readRecentParts()).toHaveLength(1);
    expect(host.textContent).toContain("Offline");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => root.render(null));
    await act(async () => root.render(<PartsLibrary online={false} onSelect={select} />));
    expect(host.querySelector(`[data-testid="button-recent-part-${chosen.ldrawId}"]`)).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("lets the user choose a quantity and place that many local parts", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const place = vi.fn().mockResolvedValue(true);
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} onPlaceQuantity={place} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector('[data-testid="input-search-library"]')).not.toBeNull();
    }, { timeout: 15_000 });
    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "3001");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
      expect(host.querySelector('[data-testid="part-entry-3001"]')).not.toBeNull();
    }, { timeout: 5_000 });
    const entry = host.querySelector<HTMLElement>('[data-testid="part-entry-3001"]')!;
    expect(entry.querySelector('input[type="number"]')).toBeNull();
    const several = entry.querySelector<HTMLButtonElement>('[data-testid="button-several-3001"]')!;
    await act(async () => several.click());
    expect(several.getAttribute("aria-expanded")).toBe("true");
    const input = entry.querySelector<HTMLInputElement>('input[type="number"]')!;
    const button = entry.querySelector<HTMLButtonElement>(".plib-placement-button")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "6");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button.click());
    expect(place).toHaveBeenCalledWith(expect.objectContaining({ ldrawId: "3001" }), 6);
    expect(readRecentParts()[0].ldrawId).toBe("3001");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("loads and selects search results when browser storage reads and writes are blocked", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage access denied");
  });
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage access denied");
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = vi.fn();
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={select} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector('[data-testid="input-search-library"]')).not.toBeNull();
    }, { timeout: 15_000 });

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "3001");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
      expect(host.querySelector('[data-testid="part-entry-3001"]')).not.toBeNull();
    }, { timeout: 5_000 });

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-library-part-3001"]')!.click());
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ ldrawId: "3001" }));
    expect(host.querySelector(".plib-results [role=\"alert\"]")).toBeNull();
    expect(getItem).toHaveBeenCalled();
    expect(setItem).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    getItem.mockRestore();
    setItem.mockRestore();
  }
});

it("reruns, removes, and clears saved searches from the parts library", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  localStorage.setItem("brickbuilder-language", "en");
  localStorage.setItem("brickbuilder-recent-searches", JSON.stringify(["3001", "Brick 2 x 4"]));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector('[data-testid="button-repeat-search"]')).not.toBeNull();
    }, { timeout: 15_000 });

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-category-Fliesen"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-repeat-search"]')!.click());
    expect(searchInput.value).toBe("3001");
    expect(host.querySelector<HTMLButtonElement>('[data-testid="button-category-all"]')?.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
      expect(host.querySelector('[data-testid="part-entry-3001"]')).not.toBeNull();
    }, { timeout: 5_000 });

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove recent search 3001"]')!.click());
    expect(host.querySelector('[aria-label="Search again for 3001"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="button-repeat-search"]')).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-clear-recent-searches"]')!.click());
    expect(host.querySelector('[data-testid="recent-searches"]')).toBeNull();
    expect(readRecentSearches()).toEqual([]);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const prefix of ["b", "ba", "bas", "base", "basep", "basepl", "basepla", "baseplat", "baseplate"]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, prefix);
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)); });
    expect(readRecentSearches()).toEqual([]);
    await act(async () => { searchInput.focus(); searchInput.blur(); });
    expect(readRecentSearches()).toEqual(["baseplate"]);
    // The new entry must not move the parts while the press that left the field is still going on.
    const shownSearches = () => [...host.querySelectorAll('[data-testid="button-repeat-search"]')].map(button => button.textContent);
    expect(shownSearches()).toEqual([]);
    await act(async () => { document.body.click(); });
    expect(shownSearches()).toEqual(["baseplate"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("stores the selected category with a recent search and restores it when repeated", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector('[data-testid="input-search-library"]')).not.toBeNull();
    }, { timeout: 15_000 });

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="button-category-Fliesen"]')!.click();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "3001");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)); });
    expect(readRecentSearchEntries()).toEqual([]);
    await act(async () => { searchInput.focus(); searchInput.blur(); });
    expect(readRecentSearchEntries()).toEqual([{ query: "3001", category: "Fliesen" }]);

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-category-Tiere"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-repeat-search"]')!.click());
    expect(searchInput.value).toBe("3001");
    expect(host.querySelector<HTMLButtonElement>('[data-testid="button-category-Fliesen"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector<HTMLButtonElement>('[data-testid="button-category-Tiere"]')?.getAttribute("aria-pressed")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("pins recurring searches through new history, and lets users unpin or remove them", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  localStorage.setItem("brickbuilder-language", "en");
  localStorage.setItem("brickbuilder-recent-searches", JSON.stringify(["Brick 2 x 4"]));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector('[data-testid="button-pin-search"]')).not.toBeNull();
    }, { timeout: 15_000 });

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Pin search Brick 2 x 4"]')!.click());
    expect(host.querySelector('[aria-label="Unpin search Brick 2 x 4"]')).not.toBeNull();
    expect(readRecentSearches()).toEqual([]);

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="input-search-library"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "3001");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)); });
    expect(readRecentSearches()).toEqual([]);
    await act(async () => { searchInput.focus(); searchInput.blur(); });
    expect(readRecentSearches()).toEqual(["3001"]);
    expect(host.querySelector('[aria-label="Unpin search Brick 2 x 4"]')).not.toBeNull();

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Unpin search Brick 2 x 4"]')!.click());
    expect(host.querySelector('[aria-label="Pin search Brick 2 x 4"]')).not.toBeNull();
    expect(readRecentSearches()[0]).toBe("Brick 2 x 4");

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-pin-search"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="button-clear-recent-searches"]')!.click());
    expect(readRecentSearches()).toEqual([]);
    expect(host.querySelector('[aria-label="Unpin search Brick 2 x 4"]')).not.toBeNull();

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove pinned search Brick 2 x 4"]')!.click());
    expect(host.querySelector('[data-testid="recent-searches"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps offline favorites after remount and uses accessible English and German labels", async () => {
  await builderDatabase.open();
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(readFileSync(resolve("public", url.replace(/^.*?parts\//, "parts/")))),
  ));
  localStorage.setItem("brickbuilder-favorite-parts", "{damaged");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    localStorage.setItem("brickbuilder-language", "de");
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector(".plib-part-entry")).not.toBeNull();
    }, { timeout: 15_000 });

    const entry = host.querySelector<HTMLElement>(".plib-part-entry")!;
    const ldrawId = entry.dataset.testid!.replace("part-entry-", "");
    const partName = entry.querySelector(".drawer-piece-copy strong")!.textContent!;
    const favorite = entry.querySelector<HTMLButtonElement>(`[data-testid="button-favorite-${ldrawId}"]`)!;
    expect(favorite.getAttribute("aria-label")).toContain("zu Favoriten hinzufügen");
    await act(async () => favorite.click());
    expect(readFavoriteParts()).toHaveLength(1);
    expect(readRecentParts()).toEqual([]);

    const favoritePart = host.querySelector<HTMLButtonElement>(`[data-testid="button-favorite-part-${ldrawId}"]`)!;
    expect(favoritePart.textContent).toContain(partName);
    expect(favoritePart.textContent).toContain(ldrawId);
    expect(favoritePart.querySelector(".plib-thumbnail")).not.toBeNull();
    expect(host.querySelector(`[data-testid="button-remove-favorite-${ldrawId}"]`)?.getAttribute("aria-label"))
      .toContain("aus Favoriten entfernen");

    await act(async () => root.render(null));
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    expect(host.querySelector(`[data-testid="button-favorite-part-${ldrawId}"]`)).not.toBeNull();

    localStorage.setItem("brickbuilder-language", "en");
    await act(async () => root.render(null));
    await act(async () => root.render(<PartsLibrary online={false} onSelect={vi.fn()} />));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect(host.querySelector(".plib-part-entry")).not.toBeNull();
    });
    const remove = host.querySelector<HTMLButtonElement>(`[data-testid="button-remove-favorite-${ldrawId}"]`)!;
    expect(remove.getAttribute("aria-label")).toContain("from favorites");
    await act(async () => remove.click());
    expect(readFavoriteParts()).toEqual([]);

    const englishEntry = host.querySelector<HTMLElement>(".plib-part-entry")!;
    const englishId = englishEntry.dataset.testid!.replace("part-entry-", "");
    expect(englishEntry.querySelector<HTMLButtonElement>(`[data-testid="button-favorite-${englishId}"]`)
      ?.getAttribute("aria-label")).toContain("to favorites");
    expect(host.querySelector('[data-testid="favorite-parts"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
