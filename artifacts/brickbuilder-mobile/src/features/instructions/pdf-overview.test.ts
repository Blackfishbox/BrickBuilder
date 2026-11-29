import { jsPDF } from "jspdf";
import { expect, it, vi } from "vitest";
import { drawInstructionOverviewBackground } from "./pdf-overview";

it("draws a full-page blue starburst background for the completed-model view", () => {
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const triangles = vi.spyOn(pdf, "triangle");
  const stars = vi.spyOn(pdf, "line");

  drawInstructionOverviewBackground(pdf, 210, 297);

  expect(triangles).toHaveBeenCalledTimes(32);
  expect(stars).toHaveBeenCalledTimes(80);
});
