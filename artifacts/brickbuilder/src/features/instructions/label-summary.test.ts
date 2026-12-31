import { expect, it } from "vitest";
import { summarizeLabels } from "./label-summary";

const more = (count: number) => `${count} more`;

it("counts equal names, most frequent first, and keeps short lists complete", () => {
  expect(summarizeLabels(["Brick", "Cable", "Plate", "Cable"], more)).toBe("2 × Cable; Brick; Plate");
  expect(summarizeLabels([], more)).toBe("");
});
it("sums up what does not fit without losing a part", () => {
  const list = summarizeLabels(Array.from({ length: 500 }, (_, i) => `Technic part ${i}`), more);
  const entries = list.split("; ");
  expect(list.length).toBeLessThan(750);
  expect(entries.at(-1)).toBe(`${500 - (entries.length - 1)} more`);
});
it("shortens a single oversized name", () => {
  expect(summarizeLabels(["x".repeat(5000)], more)).toBe(`${"x".repeat(159)}…`);
});
