import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "vite";
import { describe, expect, it } from "vitest";
import { errorText } from "./error-text";

type Node = { type: string; start: number; end: number } & Record<string, any>;
const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sources(join(folder, entry.name))
    : /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(folder, entry.name)] : []);

/** Texts of all errors that the code creates, and of the replacements for unknown errors. */
function errorTexts(): string[] {
  const found = new Set<string>();
  for (const file of [...sources("src"), ...sources("../../lib/ldraw-source/src")]) {
    const code = readFileSync(file, "utf8");
    if (!code.includes("Error")) continue;
    const add = (node?: Node) => {
      if (node?.type === "Literal" && typeof node.value === "string") found.add(node.value);
      if (node?.type === "TemplateLiteral") found.add(node.quasis.map((quasi: any) => quasi.value.cooked).join("77"));
      if (node?.type === "TemplateLiteral") node.expressions.forEach(add);
      if (node?.type === "ConditionalExpression") [node.consequent, node.alternate].forEach(add);
      if (node?.type === "LogicalExpression") add(node.right);
    };
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== "object") return;
      const current = node as Node;
      if (current.type === "NewExpression" && /Error|Exception/.test(current.callee.name)) current.arguments.forEach(add);
      if (current.type === "ConditionalExpression" && /instanceof/.test(code.slice(current.test.start, current.test.end))) add(current.alternate);
      Object.values(current).forEach(visit);
    };
    visit(parseAst(code, { lang: file.endsWith("x") ? "tsx" : "ts" }));
  }
  return [...found];
}
const german = /[äöüß]|\b(nicht|kein|keine|keinen|der|die|das|den|dem|ist|sind|und|oder|ohne|fehlt|bei|beim|zu|werden|erneut|Doppelte|Doppeltes|Keine|Fehlende|Fehlendes|Unbekannter|Unbekanntes|Maximal|Zeile|Zeitlimit|Quelle|Geometrie\w*|Katalog\w*|Teile\w*|Anleitung\w*|abgebrochen|fehlgeschlagen|unterbrochen|verweigert|erforderlich)\b/i;

describe("error texts", () => {
  it("translates every German error of the app", () => {
    const all = errorTexts().filter(text => german.test(text));
    expect(all.length).toBeGreaterThan(180);
    expect(all.map(text => errorText(text, "en")).filter(text => german.test(text))).toEqual([]);
  });

  it("leaves texts in the right language and unknown texts unchanged", () => {
    for (const text of errorTexts().filter(text => german.test(text))) expect(errorText(text, "de")).toBe(text);
    expect(errorText(new Error("QuotaExceededError"), "en")).toBe("QuotaExceededError");
  });

  it("translates nested reasons and keeps their values", () => {
    const text = "LDraw 3001: Geometrie konnte nicht geladen werden. 3001.dat: Geometriequelle: HTTP 429 – gedrosselt; später erneut versuchen.. Nicht gerendert, Quelldaten erhalten.";
    expect(errorText(text, "en")).toBe("LDraw 3001: The geometry could not be loaded. 3001.dat: Geometry source: HTTP 429 – too many requests; try again later.. Not rendered, source data kept.");
    expect(errorText(new Error("BrickLink 3001, Farbe 5: Bestand aufgebraucht."), "en")).toBe("BrickLink 3001, color 5: no parts left.");
    expect(errorText(new Error("LDraw 3001: complete geometry is not available."), "de")).toBe("LDraw 3001: vollständige Geometrie ist nicht verfügbar.");
  });

  it("uses the replacement only when there is no text", () => {
    expect(errorText(new Error(""), "en", "Failed")).toBe("Failed");
    expect(errorText({ code: 7 }, "en", "Failed")).toBe("Failed");
    expect(errorText(undefined, "en")).toBe("undefined");
  });
});
