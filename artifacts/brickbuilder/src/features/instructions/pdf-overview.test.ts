import { jsPDF } from "jspdf";
import { expect, it, vi } from "vitest";
import { drawInstructionOverviewBackground } from "./pdf-overview";

it("draws a light, printable orange-and-cyan starburst in BrickBuilder colors", () => {
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const triangles = vi.spyOn(pdf, "triangle");
  const stars = vi.spyOn(pdf, "line");
  const fillColors = vi.spyOn(pdf, "setFillColor");
  const outlineColors = vi.spyOn(pdf, "setDrawColor");

  drawInstructionOverviewBackground(pdf, 210, 297);

  expect(triangles).toHaveBeenCalledTimes(32);
  expect(stars).toHaveBeenCalledTimes(80);
  expect(fillColors.mock.calls[0]).toEqual([255, 248, 238]);
  const rayColors = fillColors.mock.calls.slice(1);
  expect(rayColors).toHaveLength(32);
  expect(rayColors.every((color, index) =>
    color.join(",") === (index % 2 === 0 ? "255,232,211" : "219,243,246"))).toBe(true);
  expect(outlineColors.mock.calls).toEqual([
    [196, 91, 26], [32, 137, 151], [196, 91, 26], [32, 137, 151],
    [32, 137, 151], [196, 91, 26], [32, 137, 151], [196, 91, 26],
  ]);
});
