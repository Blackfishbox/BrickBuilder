import { describe, expect, it } from "vitest";
import { normalizePartSearchText } from "@/features/parts/search-normalize";
import { meshFeatures } from "@/features/connections/mesh-evidence";
import { authorOf, certifiedWinding, declaredPartName, FILE_LINE, fileNames, isCustomBrick } from "./headers";

describe("LDraw headers", () => {
  it("reads sections, authors and names with either line ending", () => {
    for (const end of ["\n", "\r\n"]) {
      const text = ["0 FILE Main Model.ldr  ", "0 Name: none", " 0 Name:  a b.DAT ", "0 Author:  Someone Else ",
        "0  CustomBrick ", "0 file s\\part.dat", "  0 BFC CERTIFY cw"].join(end);
      expect(fileNames(text)).toEqual(["Main Model.ldr", "s\\part.dat"]);
      expect(declaredPartName(text)).toBe("a b.DAT");
      expect(authorOf(text)).toBe("Someone Else");
      expect(isCustomBrick(text)).toBe(true);
      expect(certifiedWinding(text)).toBe("CW");
    }
    expect("0 FILE a b.ldr".match(FILE_LINE)?.[1]).toBe("a b.ldr");
  });

  it("does not take a value from the following line", () => {
    const text = "0 Author:\n0 Name:\npart.dat\n0 FILE\nother.dat\n0 CustomBrick x\n";
    expect(authorOf(text)).toBeUndefined();
    expect(declaredPartName(text)).toBeUndefined();
    expect(fileNames(text)).toEqual([]);
    expect(isCustomBrick(text)).toBe(false);
    expect(FILE_LINE.test("0 FILE   ")).toBe(false);
  });

  // Expressions that backtrack need minutes for some of these.
  it("stays fast for crafted files", () => {
    const count = 400_000, lines = "\n".repeat(count), blanks = " ".repeat(count);
    const start = performance.now();
    for (const text of [lines, blanks, `0${blanks}`, `0 FILE${blanks}`, `0 Name:${blanks}x`, `0 Author:${lines}`, `0 CustomBrick${blanks}x`]) {
      expect(fileNames(text)).toEqual([]);
      expect([authorOf(text), declaredPartName(text), certifiedWinding(text)]).toEqual([undefined, undefined, undefined]);
      expect(isCustomBrick(text)).toBe(false);
      expect(FILE_LINE.test(text)).toBe(false);
    }
    expect(normalizePartSearchText("1".repeat(count))).toHaveLength(count);
    const ring = Array.from({ length: 17 }, (_, i) => [6 * Math.cos(i * Math.PI / 8), 6 * Math.sin(i * Math.PI / 8)].map(n => n.toFixed(5)));
    const at = (i: number, y: number) => `${ring[i % 16][0]} ${y} ${ring[i % 16][1]}`;
    const stud = Array.from({ length: 16 }, (_, i) =>
      `3 16 0 0 0 ${at(i, 0)} ${at(i + 1, 0)}\n4 16 ${at(i, 0)} ${at(i + 1, 0)} ${at(i + 1, 4)} ${at(i, 4)}`).join("\n");
    expect(meshFeatures(lines + stud)).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("keeps combined dimensions as before", () => {
    expect(normalizePartSearchText("Brick 12 x  24 × 3")).toBe("brick 12x24 x 3");
    expect(normalizePartSearchText("2 x x 4")).toBe("2 x x 4");
  });
});
