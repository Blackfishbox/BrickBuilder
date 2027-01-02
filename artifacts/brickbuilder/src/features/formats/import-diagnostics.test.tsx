import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { importDiagnostics, isImportWarning } from "./import-diagnostics";
import { resolveColor } from "./colors";
import { refreshModelColors } from "./model-colors";
import { parseLDraw } from "./ldraw/parser";
import { Report } from "./ImportReport";
import type { ImportedModel } from "./types";

function modelFor(text: string): ImportedModel {
  return {
    version: 1, format: "io", sourceName: "diagnostic.io",
    sourceText: text, originalBytes: Array.from(new TextEncoder().encode(text)),
    ...parseLDraw(text), resources: {}, legalDocuments: [],
  };
}

describe("catalog information versus real import warnings", () => {
  it.each([
    ["288", 80, "Dark Green", "#00451A"],
    ["297", 115, "Pearl Gold", "#AA7F2E"],
    ["8", 10, "Dark Gray", "#545955"],
  ])("uses verified BrickLink evidence for ordinary LDraw color %s", (code, id, name, hex) => {
    expect(resolveColor(code)).toMatchObject({ brickLinkId: id, brickLinkName: name, hex, alpha: 255 });
  });
  it("keeps missing geometry, unknown colors and conflicting catalog evidence visible", () => {
    for (const code of ["missing-part", "geometry-invalid", "geometry-color", "missing-color", "ambiguous-bl-part", "unexpected-code"]) {
      expect(isImportWarning({ code, message: "Diagnostic" })).toBe(true);
    }
    for (const code of ["missing-bl-part", "missing-bl-color", "io-scope", "geometry-fallback"]) {
      expect(isImportWarning({ code, message: "Information" })).toBe(false);
    }
  });
  it("presents scope and catalog gaps without a false warning banner", () => {
    const model = modelFor("0 Synthetic diagnostic fixture\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat");
    model.instances[0].part.status = "resolved";
    model.issues = [
      { code: "missing-bl-part", count: 12, message: "Catalog evidence not yet available" },
      { code: "io-scope", message: "Supported IO scope" },
      { code: "geometry-fallback", reference: "printed.dat", fallbackReference: "base.dat", message: "Unprinted base shown" },
    ];
    const html = renderToStaticMarkup(<Report model={model} bricks={[]} />);
    expect(html).toContain("Good to know (3)");
    expect(html).not.toContain('data-testid="import-warnings"');
    expect(html).not.toContain("12×");
    expect(html).toContain("base.dat");
    expect(html).toContain("printed.dat is shown without its print, using the shape of base.dat");
    model.issues.push({ code: "missing-part", reference: "unavailable.dat", message: "Geometrie fehlt" });
    const warned = renderToStaticMarkup(<Report model={model} bricks={[]} />);
    expect(warned).toContain('data-testid="import-warnings"');
    expect(warned).toContain("1 import warning");
    expect(warned).toContain("There is no shape for unavailable.dat");
  });
  it("shows affected parts and competing BrickLink color candidates in import warnings", () => {
    const model = modelFor([
      "1 999999 0 0 0 1 0 0 0 1 0 0 0 1 synthetic-unknown-color.dat",
      "1 777 0 0 0 1 0 0 0 1 0 0 0 1 synthetic-metallic-part.dat",
    ].join("\n"));
    model.issues = [
      { code: "missing-color", reference: "999999", count: 1, partReferences: ["synthetic-unknown-color.dat"], message: "Unknown color" },
      { code: "ambiguous-bl-color", reference: "777", count: 1, partReferences: ["synthetic-metallic-part.dat"], candidateIds: [15, 16], message: "Conflicting mapping" },
      { code: "geometry-color", reference: "999998", count: 1, partReferences: ["synthetic-fixed-surface-part.dat"], message: "Unknown fixed geometry color" },
    ];

    const html = renderToStaticMarkup(<Report model={model} bricks={[]} />);

    expect(html).toContain("Affected parts: synthetic-unknown-color.dat");
    expect(html).toContain("Affected parts: synthetic-metallic-part.dat");
    expect(html).toContain("Affected parts: synthetic-fixed-surface-part.dat");
    expect(html).toContain("several possible BrickLink colors for LDraw color 777 (15, 16)");
  });
  it("repairs stale catalog color warnings without changing original source data", () => {
    const model = modelFor(["288", "297", "8", "1009007"].map(code => `1 ${code} 0 0 0 1 0 0 0 1 0 0 0 1 3004.dat`).join("\n"));
    model.issues.push({ code: "missing-bl-color", reference: "288", message: "Old warning" });
    const before = JSON.stringify([model.sourceText, model.originalBytes, model.instances.map(i => [i.colorCode, i.matrix])]);
    refreshModelColors(model);
    expect(model.issues.filter(issue => issue.code === "missing-bl-color")).toHaveLength(0);
    expect(importDiagnostics(model).warnings).toMatchObject([{ code: "missing-color", reference: "1009007" }]);
    expect(JSON.stringify([model.sourceText, model.originalBytes, model.instances.map(i => [i.colorCode, i.matrix])])).toBe(before);
  });
});
