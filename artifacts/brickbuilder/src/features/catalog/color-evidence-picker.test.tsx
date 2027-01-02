// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EvidencedColorPicker from "./EvidencedColorPicker";
import { indexColorEvidence } from "./color-evidence";
import { colorBelongsToFamily, filterColorPalette } from "./color-evidence";
import { updateColorEvidenceState } from "./color-evidence-state";
import { installCatalogIndex } from "./state";

vi.mock("./client", async () => {
  const { useSyncExternalStore } = await import("react");
  const state = await import("./color-evidence-state");
  const catalog = await import("./state");
  return {
    ensureColorEvidence: async () => {},
    ensureCatalog: async () => {},
    useColorEvidence: () => useSyncExternalStore(state.subscribeColorEvidence, state.getColorEvidenceState, state.getColorEvidenceState),
    useCatalog: () => useSyncExternalStore(catalog.subscribeCatalog, catalog.getCatalogState, catalog.getCatalogState),
  };
});
let root: Root;
let container: HTMLDivElement;
const palette = [{ name: "Red", value: "#ff0000", ldrawCode: "4" }, { name: "Blue", value: "#0000ff", ldrawCode: "1" }];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installCatalogIndex({
    parts: {}, allColors: [],
    colors: {
      "4": [{ rb: "red", name: "Bright Red", hex: "#ff0000", transparent: false, ld: ["4"],
        bl: [{ id: "5", name: "Catalog Crimson", aliases: ["Catalog Crimson"] }] }],
      "1": [{ rb: "blue", name: "Dark Blue", hex: "#0000ff", transparent: false, ld: ["1"],
        bl: [{ id: "7", name: "Catalog Azure", aliases: ["Catalog Azure"] }] }],
    },
    coverage: { parts: 0, colors: 0, partRows: 0, colorRows: 0, ldrawParts: 0, confirmedParts: 0,
      ambiguousParts: 0, unknownParts: 0, ldrawColors: 0, confirmedColors: 0, ambiguousColors: 0, unknownColors: 0 },
  });
  updateColorEvidenceState({ status: "ready", index: indexColorEvidence({
    schema: 1, version: "test", snapshotDate: "2026-11-16",
    ldParts: [["base", "rb-base"], ["basep01", "rb-print"], ["second", "rb-second"],
      ["ambiguous", "rb-base"], ["ambiguous", "rb-print"]],
    ldColors: [["4", "100", "True", "True"], ["1", "101", "True", "True"]],
    pairs: { "rb-base": ["100", "101"], "rb-print": ["101"], "rb-second": ["100"] },
  }) });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  updateColorEvidenceState({ status: "idle" });
  installCatalogIndex();
  vi.unstubAllGlobals();
});
it("defaults to proven colors and shows a retained out-of-snapshot direct color without recoloring", async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["basep01"]} locked={false}
    current={[{ name: "Imported", value: "#abcdef", ldrawCode: "0x2ABCDEF" }]} onChange={onChange} />));
  expect(container.textContent).toContain("In diesen Farben gibt es das Teil.");
  expect(container.textContent).toContain("Listen offizieller Sets und Minifiguren");
  expect(container.querySelector('[aria-label="Blue auswählen"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Red auswählen"]')).toBeNull();
  expect(container.textContent).toContain("0x2ABCDEF");
  expect(container.querySelector('[data-testid="preserved-colors"]')?.textContent).toContain("nicht für alle ausgewählten Teile bekannt");
  expect(onChange).not.toHaveBeenCalled();
});
it("lets part 4162 deliberately select an unproven Dark Green color", async () => {
  updateColorEvidenceState({ status: "ready", index: indexColorEvidence({
    schema: 1, version: "test", snapshotDate: "2026-11-16",
    ldParts: [["4162", "rb-4162"]],
    ldColors: [["4", "100", "True", "True"], ["288", "101", "True", "True"]],
    pairs: { "rb-4162": ["100"] },
  }) });
  const colors = [
    { name: "Red", value: "#ff0000", ldrawCode: "4" },
    { name: "Dark_Green", value: "#00451a", ldrawCode: "288" },
  ];
  const onChange = vi.fn();
  await act(async () => root.render(<EvidencedColorPicker palette={colors} references={["4162"]}
    locked={false} current={[]} mobile onChange={onChange} />));
  const search = container.querySelector<HTMLInputElement>('[data-testid="color-search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "dark green");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector('[aria-label="Dark Green auswählen"]')).toBeNull();

  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="color-show-all-toggle"]')!.click());
  expect(container.querySelector('[data-testid="color-show-all-toggle"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[aria-label="Dark Green auswählen"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="color-override-notice"]')?.textContent)
    .toContain("gibt es das Teil vielleicht nicht");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Dark Green auswählen"]')!.click());
  expect(onChange).toHaveBeenCalledWith(colors[1], true);
});
it("starts the sampled-color tool from the color picker", async () => {
  const onStartColorSampling = vi.fn();
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["base"]}
    locked={false} current={[]} onChange={() => {}} onStartColorSampling={onStartColorSampling} />));

  const button = container.querySelector<HTMLButtonElement>('[data-testid="button-color-pipette"]')!;
  expect(button.textContent).toBe("Aufnehmen");
  expect(button.getAttribute("aria-label")).toContain("Farbe");
  await act(async () => button.click());
  expect(onStartColorSampling).toHaveBeenCalledOnce();
});
it("leaves unknown and ambiguous selections unrestricted with an explicit explanation", async () => {
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["unknown", "ambiguous"]}
    locked={false} current={[palette[0]]} onChange={() => {}} />));
  expect(container.textContent).toContain("Für dieses Teil gibt es keine Farbdaten");
  expect(container.textContent).toContain("nicht sicher zuordnen");
  expect(container.querySelectorAll(".swatch[aria-pressed]")).toHaveLength(2);
});
it("offers an intersection for mixed selections and locks all inventory recoloring", async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["base", "second", "unknown"]}
    locked={false} current={[palette[1]]} mobile onChange={onChange} />));
  expect(container.querySelector('[aria-label="Red auswählen"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Blue auswählen"]')).toBeNull();
  expect(container.textContent).toContain("keine Farbdaten, es schränkt die Auswahl nicht ein");
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["base"]}
    locked current={[palette[0]]} onChange={onChange} />));
  const red = container.querySelector<HTMLButtonElement>('[aria-label="Red auswählen"]')!;
  expect(red.disabled).toBe(true);
  await act(async () => red.click());
  expect(onChange).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Farbe ist für diese Auswahl festgelegt");
});

it("lists the colors of the model first, then common ones, then the rest by name", async () => {
  const colors = [["Aqua", "11"], ["Black", "0"], ["Coral", "353"], ["Red", "4"], ["White", "15"], ["Zebra", "9"]]
    .map(([name, ldrawCode]) => ({ name, value: "#123456", ldrawCode }));
  await act(async () => root.render(<EvidencedColorPicker palette={colors} references={["unknown"]}
    modelCodes={["353", "4", "16"]} locked={false} current={[]} mobile onChange={() => {}} />));
  const grid = container.querySelector(".mobile-color-grid")!;
  expect([...grid.children].map(element => element.textContent)).toEqual([
    "In diesem Modell", "Red", "Coral", "Häufige Farben", "White", "Black", "Weitere Farben", "Aqua", "Zebra",
  ]);
});

it("sorts palette colors by their display names and replaces underscores", async () => {
  const unordered = [
    { name: "Warm_Tan", value: "#aa8866", ldrawCode: "1003" },
    { name: "Blue", value: "#0000ff", ldrawCode: "1001" },
    { name: "Dark_Green", value: "#00451a", ldrawCode: "1002" },
  ];
  await act(async () => root.render(<EvidencedColorPicker palette={unordered} references={["unknown"]}
    locked={false} current={[]} mobile onChange={() => {}} />));
  const names = [...container.querySelectorAll(".mobile-color-option span:nth-child(2)")]
    .map(element => element.textContent);
  expect(names).toEqual(["Blue", "Dark Green", "Warm Tan"]);
});

it("includes cleaned color names in the landscape-capable desktop swatches", async () => {
  const namedColors = [{ name: "Reddish_Brown", value: "#582a12", ldrawCode: "70" }];
  await act(async () => root.render(<EvidencedColorPicker palette={namedColors} references={["unknown"]}
    locked={false} current={[]} onChange={() => {}} />));
  expect(container.querySelector(".swatch-label")?.textContent).toBe("Reddish Brown");
});

it("filters color families and sorts by name or numeric LDraw code", () => {
  const palette = [
    { name: "Metallic_Silver", value: "#aaa", ldrawCode: "80" },
    { name: "Trans_Dark_Blue", value: "#00f", ldrawCode: "41" },
    { name: "Dark_Green", value: "#040", ldrawCode: "288" },
    { name: "Medium_Blue", value: "#77a", ldrawCode: "73" },
    { name: "Blue", value: "#00f", ldrawCode: "1" },
    { name: "Glitter_Trans_Clear", value: "#fff", ldrawCode: "114" },
    { name: "Fabuland_Brown", value: "#a76", ldrawCode: "118" },
  ];
  expect(filterColorPalette(palette, "", "dark", "name-asc").map(color => color.name)).toEqual(["Dark_Green"]);
  expect(filterColorPalette(palette, "", "light", "name-asc")).toEqual([]);
  expect(filterColorPalette(palette, "", "medium", "name-asc").map(color => color.name)).toEqual(["Medium_Blue"]);
  expect(filterColorPalette(palette, "", "transparent", "name-asc").map(color => color.name))
    .toEqual(["Glitter_Trans_Clear", "Trans_Dark_Blue"]);
  expect(filterColorPalette(palette, "", "metallic", "name-asc").map(color => color.name)).toEqual(["Metallic_Silver"]);
  expect(filterColorPalette(palette, "", "special", "name-asc").map(color => color.name)).toEqual(["Glitter_Trans_Clear"]);
  expect(filterColorPalette(palette, "", "other", "name-asc").map(color => color.name)).toEqual(["Fabuland_Brown"]);
  expect(filterColorPalette(palette, "blue", "all", "name-asc").map(color => color.ldrawCode))
    .toEqual(["1", "73", "41"]);
  expect(filterColorPalette(palette, "118", "all", "name-asc").map(color => color.name)).toEqual(["Fabuland_Brown"]);
  expect(filterColorPalette(palette, "", "all", "code-asc").map(color => color.ldrawCode))
    .toEqual(["1", "41", "73", "80", "114", "118", "288"]);
  expect(colorBelongsToFamily(palette[6], "other")).toBe(true);
});

it("searches confirmed BrickLink names without changing labels or bypassing evidence", () => {
  const aliases = {
    "4": ["Catalog Crimson"], "1": ["Catalog Azure"],
  };
  expect(filterColorPalette(palette, "catalog crimson", "all", "name-asc", aliases).map(color => color.name))
    .toEqual(["Red"]);
  expect(filterColorPalette(palette, "catalog azure", "all", "name-asc", aliases).map(color => color.name))
    .toEqual(["Blue"]);
  expect(filterColorPalette(palette, "catalog", "all", "name-asc", aliases).map(color => color.name))
    .toEqual(["Blue", "Red"]);
  expect(filterColorPalette(palette, "unverified scarlet", "all", "name-asc", {
    ...aliases,
  })).toEqual([]);
});

it("uses catalog aliases in the picker only among evidence-approved colors", async () => {
  await act(async () => root.render(<EvidencedColorPicker palette={palette} references={["basep01"]}
    locked={false} current={[]} onChange={() => {}} />));
  const search = container.querySelector<HTMLInputElement>('[data-testid="color-search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "catalog crimson");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector(".swatch")).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "catalog azure");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector('[aria-label="Blue auswählen"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Dark Blue auswählen"]')).toBeNull();
});

it("searches, filters, and sorts the currently evidence-approved palette", async () => {
  const fullPalette = [
    { name: "Trans_Clear", value: "#fff", ldrawCode: "47" },
    { name: "Dark_Green", value: "#00451a", ldrawCode: "2" },
    { name: "Blue", value: "#0000ff", ldrawCode: "1" },
    { name: "Bright_Red", value: "#ff0000", ldrawCode: "4" },
    { name: "Dark_Blue", value: "#00008b", ldrawCode: "272" },
    { name: "Light_Gray", value: "#d3d3d3", ldrawCode: "71" },
  ];
  const onChange = vi.fn();
  await act(async () => root.render(<EvidencedColorPicker palette={fullPalette} references={["unknown"]}
    locked={false} current={[]} mobile onChange={onChange} />));
  const search = container.querySelector<HTMLInputElement>('[data-testid="color-search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "dark");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...container.querySelectorAll(".mobile-color-option span:nth-child(2)")].map(element => element.textContent))
    .toEqual(["Dark Green", "Dark Blue"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "dunkelblau");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...container.querySelectorAll(".mobile-color-option span:nth-child(2)")].map(element => element.textContent))
    .toEqual(["Dark Blue"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "hellgrau");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...container.querySelectorAll(".mobile-color-option span:nth-child(2)")].map(element => element.textContent))
    .toEqual(["Light Gray"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "rot");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...container.querySelectorAll(".mobile-color-option span:nth-child(2)")].map(element => element.textContent))
    .toEqual(["Bright Red"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "dark");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const transparent = container.querySelector<HTMLButtonElement>('[data-testid="color-family-transparent"]')!;
  await act(async () => transparent.click());
  expect(container.textContent).toContain("Keine Farben für diese Suche und Filter.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector('[data-testid="mobile-color-trans_clear"]')).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="color-family-all"]')!.click());
  const sort = container.querySelector<HTMLSelectElement>('[data-testid="color-sort"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sort, "code-asc");
    sort.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect([...container.querySelectorAll(".mobile-color-option span:nth-child(2)")].map(element => element.textContent))
    .toEqual(["Blue", "Dark Green", "Bright Red", "Trans Clear", "Light Gray", "Dark Blue"]);
});

it("keeps the filters of the side column behind a button that names the chosen family", async () => {
  await act(async () => root.render(<EvidencedColorPicker palette={[...palette, { name: "Dark_Blue", value: "#000055", ldrawCode: "272" }]}
    references={[]} locked={false} current={[]} onChange={() => {}} />));
  // Without a part there is no note about its colors.
  expect(container.querySelector('[data-testid="color-evidence-status"]')).toBeNull();
  const toggle = container.querySelector<HTMLButtonElement>('[data-testid="button-color-filter"]')!;
  const options = container.querySelector<HTMLElement>(".color-filter-options")!;
  expect(toggle.textContent).toBe("Filter");
  expect(toggle.getAttribute("aria-controls")).toBe(options.id);
  expect(options.hidden).toBe(true);
  await act(async () => toggle.click());
  expect(options.hidden).toBe(false);
  await act(async () => options.querySelector<HTMLButtonElement>('[data-testid="color-family-dark"]')!.click());
  expect(container.querySelectorAll(".swatch")).toHaveLength(1);
  await act(async () => toggle.click());
  // The closed filter stays visible as long as it is in effect.
  expect(toggle.textContent).toBe(options.querySelector('[data-testid="color-family-dark"]')!.textContent);
  expect(toggle.classList.contains("is-active")).toBe(true);
  expect(container.querySelectorAll(".swatch")).toHaveLength(1);
});
