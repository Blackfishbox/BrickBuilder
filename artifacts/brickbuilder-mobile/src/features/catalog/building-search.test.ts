import { expect, it } from "vitest";
import { searchCatalog, searchCatalogPage, type CatalogData } from "./data";

const data: CatalogData = {
  schema: 1, version: "synthetic", attribution: "Synthetic search records", sources: {},
  parts: Array.from({ length: 85 }, (_, i) => [`rb${i}`, `Cone ${i} with a long name`, "20", "Plastic"])
    .concat([["figure", "Minifig Head Cone Pattern", "59", "Plastic"]]),
  colors: [], color_mappings: [],
  part_mappings: Array.from({ length: 85 }, (_, i) => [
    [`rb${i}`, "BL", `bl${i}`, "True", "True"],
    [`rb${i}`, "LD", `ld${i}`, "True", "True"],
  ]).flat(),
};

it("pages all metadata matches beyond the legacy sixty-result limit", () => {
  const first = searchCatalogPage(data, "cone", "parts");
  expect(first.total).toBe(86);
  expect(first.results).toHaveLength(40);
  const pages = [first, searchCatalogPage(data, "cone", "parts", 40), searchCatalogPage(data, "cone", "parts", 80)];
  expect(new Set(pages.flatMap(page => page.results.map(row => row.id))).size).toBe(86);
  expect(searchCatalog(data, "cone", "parts")).toHaveLength(60);
});

it("puts an exact-name catalog hit on the first page ahead of contains matches", () => {
  const withExactHit: CatalogData = {
    ...data,
    parts: [...data.parts, ["exact-cone", "Cone", "20", "Plastic"]],
    part_mappings: [...data.part_mappings, ["exact-cone", "LD", "exact-cone-id", "True", "True"]],
  };

  const firstPage = searchCatalogPage(withExactHit, "cone", "parts", 0, 40);
  expect(firstPage.total).toBe(87);
  expect(firstPage.results[0]).toMatchObject({ id: "exact-cone", name: "Cone" });
});

it("matches BrickLink and LDraw identifiers and retains missing or directional mappings", () => {
  expect(searchCatalogPage(data, "bl84", "parts").results[0]).toMatchObject({ id: "rb84", mappings: [
    ["rb84", "BL", "bl84", "True", "True"], ["rb84", "LD", "ld84", "True", "True"],
  ] });
  expect(searchCatalogPage(data, "ld84", "parts").results[0].id).toBe("rb84");
  expect(searchCatalogPage(data, "figure", "parts").results[0].mappings).toEqual([]);
  expect(searchCatalogPage(data, "missing", "parts")).toEqual({ results: [], total: 0 });
});

it("uses the existing building-category names without treating every cone pattern as a cone part", () => {
  expect(searchCatalogPage(data, "cone", "parts", 0, 40, "Schrägsteine").total).toBe(85);
  expect(searchCatalogPage(data, "cone", "parts", 0, 40, "Platten").total).toBe(0);
  expect(searchCatalogPage(data, "cone", "parts", -10, 999).results).toHaveLength(60);
});

it("matches touch-friendly dimension searches with or without spaces and multiplication signs", () => {
  const dimensions = {
    ...data,
    parts: [["size", "Cone 1 x 1 Inverted", "20", "Plastic"]],
    part_mappings: [["size", "BL", "alternate-1x1", "True", "True"]],
  };
  expect(searchCatalogPage(dimensions, "cone 1x1", "parts").total).toBe(1);
  expect(searchCatalogPage(dimensions, "CONE 1 X 1", "parts").total).toBe(1);
  expect(searchCatalogPage(dimensions, "cone 1×1", "parts").total).toBe(1);
  expect(searchCatalogPage(dimensions, "cone 1 x 1", "parts", 0, 40, "Schrägsteine").total).toBe(1);
  expect(searchCatalogPage(dimensions, "cone 1x1", "parts", 0, 40, "Platten").total).toBe(0);
  expect(searchCatalogPage(dimensions, "alternate-1x1", "parts", 0, 40, "Platten").total).toBe(0);
});

it("matches German aliases without changing catalog labels, category filters, or English search", () => {
  const withAliases = {
    ...data,
    parts: [...data.parts, ["brick", "Brick 2 x 4", "20", "Plastic"], ["tile", "Tile 1 x 2", "20", "Plastic"]],
    part_mappings: [...data.part_mappings, ["brick", "LD", "3001", "True", "True"], ["tile", "LD", "tile-1x2", "True", "True"]],
  };
  const german = searchCatalogPage(withAliases, "Stein 2×4", "parts", 0, 40, "Steine");
  expect(german.total).toBe(1);
  expect(german.results[0]).toMatchObject({ id: "brick", name: "Brick 2 x 4" });
  expect(searchCatalogPage(withAliases, "BRICK 2x4", "parts", 0, 40, "Steine").results[0].id).toBe("brick");
  expect(searchCatalogPage(withAliases, "Fliese 1×2", "parts").results[0]).toMatchObject({
    id: "tile", name: "Tile 1 x 2",
  });
  expect(searchCatalogPage(withAliases, "Stein 2x4", "parts", 0, 40, "Platten").total).toBe(0);
  expect(searchCatalogPage(data, "Schrägsteine", "parts", 0, 40, "Schrägsteine").total).toBe(85);
});

it("matches common German color names while preserving English search and catalog order", () => {
  const colors: CatalogData = {
    ...data,
    colors: [
      ["red", "Bright Red", "c91a09", "False", "", "", "", ""],
      ["blue", "Dark Blue", "0d69ab", "False", "", "", "", ""],
      ["gray", "Light Gray", "9ba19d", "False", "", "", "", ""],
      ["green", "Bright Green", "4b9f4a", "False", "", "", "", ""],
    ],
    color_mappings: [
      ["red", "LD", "4", "[]", "True", "True"],
      ["red", "BL", "5", '["Catalog Crimson"]', "True", "True"],
      ["red", "BL", "6", '["Unverified Scarlet"]', "False", "True"],
      ["blue", "LD", "272", "[]", "True", "True"],
      ["blue", "BL", "7", '["Catalog Azure"]', "True", "True"],
      ["gray", "LD", "71", "[]", "True", "True"],
      ["gray", "BL", "8", '["Catalog Slate"]', "True", "True"],
      ["green", "LD", "2", '["Lime"]', "True", "True"],
    ],
  };

  const german = searchCatalogPage(colors, "rot", "colors");
  expect(german.results.map(color => color.name)).toEqual(["Bright Red"]);
  expect(searchCatalogPage(colors, "dunkelblau", "colors").results[0]).toMatchObject({
    id: "blue", name: "Dark Blue",
  });
  expect(searchCatalogPage(colors, "hellgrau", "colors").results[0]).toMatchObject({
    id: "gray", name: "Light Gray",
  });
  expect(searchCatalogPage(colors, "green", "colors").results[0]).toMatchObject({
    id: "green", name: "Bright Green",
  });
  expect(searchCatalogPage(colors, "catalog azure", "colors").results[0])
    .toMatchObject({ id: "blue", name: "Dark Blue" });
  expect(searchCatalogPage(colors, "catalog", "colors").results.map(color => [color.id, color.name]))
    .toEqual([["red", "Bright Red"], ["blue", "Dark Blue"], ["gray", "Light Gray"]]);
  expect(searchCatalogPage(colors, "scarlet", "colors").total).toBe(0);
  expect(searchCatalogPage(colors, "lime", "colors").total).toBe(0);
  expect(searchCatalogPage(colors, "blau", "colors").results.map(color => color.id)).toEqual(["blue"]);
  expect(searchCatalogPage(colors, "grau", "colors").results.map(color => color.id)).toEqual(["gray"]);
});

it("filters unbuildable identities before building pagination without changing the metadata inspector", () => {
  const filtered = {
    ...data, parts: [
      ...Array.from({ length: 45 }, (_, i) => [`unsupported${i}`, `Cone unsupported ${i}`, "20", "Plastic"]),
      ...data.parts,
    ],
    part_mappings: [
      ...data.part_mappings,
      ["unsupported0", "LD", "3001", "True", "False"],
      ["unsupported1", "LD", "../unsafe", "True", "True"],
    ],
  };
  const pages = [0, 40, 80].map(offset => searchCatalogPage(filtered, "cone", "parts", offset, 40, "", true));
  expect(pages.map(page => page.total)).toEqual([85, 85, 85]);
  expect(pages.map(page => page.results.length)).toEqual([40, 40, 5]);
  expect(new Set(pages.flatMap(page => page.results.map(row => row.id))).size).toBe(85);
  expect(pages.flatMap(page => page.results).every(row => row.id.startsWith("rb"))).toBe(true);
  expect(searchCatalogPage(filtered, "cone", "parts").total).toBe(131);
});
