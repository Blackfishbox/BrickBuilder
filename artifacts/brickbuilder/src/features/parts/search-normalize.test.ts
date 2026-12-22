import { describe, expect, it } from "vitest";
import { matchesPartSearchText } from "./search-normalize";

describe("German part search aliases", () => {
  it.each([
    ["Noppe", "Brick 1 x 2 with Two Studs"],
    ["Noppen", "Brick 1 x 2 with Two Studs"],
    ["Verbinder", "Technic Axle Joiner 5L Sliding"],
    ["Stift", "Technic Axle Pin"],
    ["Stifte", "Technic Axle Pin"],
    ["Buchse", "Technic Bush"],
    ["Buchsen", "Technic Bush"],
    ["Klemme", "Bar 1.5L with Clip"],
    ["Klemmen", "Bar 1.5L with Clip"],
    ["Gelenk", "Steering Constant Velocity Joint"],
    ["Gelenke", "Steering Constant Velocity Joint"],
    ["Schlauch", "Technic Pneumatic Hose"],
    ["Schläuche", "Technic Pneumatic Hose"],
  ])("matches %s with %s", (query, partName) => {
    expect(matchesPartSearchText(query, partName)).toBe(true);
  });

  it("keeps English part names and identifiers searchable", () => {
    expect(matchesPartSearchText("studs", "Brick 1 x 2 with Two Studs")).toBe(true);
    expect(matchesPartSearchText("3001", "Brick 2 x 4 3001")).toBe(true);
  });

  it("matches dimensions with or without spaces", () => {
    expect(matchesPartSearchText("2x2", "Brick 2 x 2")).toBe(true);
    expect(matchesPartSearchText("2 x 2", "Brick 2x2")).toBe(true);
  });

  it("still requires every query term to match", () => {
    expect(matchesPartSearchText("Noppen 2 x 4", "Brick 1 x 2 with Two Studs")).toBe(false);
  });
});
