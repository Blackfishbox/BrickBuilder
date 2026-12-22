import { afterEach, expect, it, vi } from "vitest";
import type { ImportedModel } from "./types";
import {
  baseGeometryFallback, geometryReferenceFor, isKnownGeometryRemapping,
  printedGeometryReference, sameGeometryFallbacks,
} from "./geometry-fallback";

afterEach(() => vi.restoreAllMocks());

it.each([
  ["85984pb176.dat", "85984.dat"],
  ["bl_3626cpb2914.dat", "3626c.dat"],
  ["parts/973pb3863.dat", "973.dat"],
  ["36036pb05.dat", "36036.dat"],
  ["4079b.dat", "4079.dat"],
])("selects a base shape for reviewed printed/molding variant %s", (reference, fallback) => {
  expect(baseGeometryFallback(reference)).toBe(fallback);
});

it.each(["62821b.dat", "2436c.dat", "softaxleendtip.dat", "25379.dat", "../973pb01.dat"])(
  "does not infer a base shape for unreviewed variant %s",
  reference => expect(baseGeometryFallback(reference)).toBeUndefined(),
);

it.each([
  ["bl_3070pb001.dat", "3070bph0.dat"],
  ["parts/25269pb003.dat", "25269p02.dat"],
  ["98138pb085.dat", "98138p09.dat"],
  ["bl_29685pb01.dat", "29685p01.dat"],
  ["85984pb127.dat", "85984ps1.dat"],
  ["bl_973pb0322.dat", "973p9y.dat"],
])("prefers only the exact reviewed printed geometry for %s", (reference, printed) => {
  expect(printedGeometryReference(reference)).toBe(printed);
  expect(isKnownGeometryRemapping(reference, printed)).toBe(true);
});

it.each(["bl_85984pb176.dat", "bl_973pb3863.dat", "bl_3626cpb2914.dat", "62821b.dat"])(
  "does not invent an exact printed geometry for %s",
  reference => expect(printedGeometryReference(reference)).toBeUndefined(),
);

it("uses only the stored, deterministic fallback and compares maps independent of key order", () => {
  const model = { geometryFallbacks: { "bl_973pb3863.dat": "973.dat" } } as ImportedModel;
  expect(geometryReferenceFor(model, "BL_973PB3863.DAT")).toBe("973.dat");
  expect(geometryReferenceFor(model, "62821b.dat")).toBe("62821b.dat");
  expect(sameGeometryFallbacks(model, { geometryFallbacks: { "another.dat": "x.dat", "bl_973pb3863.dat": "973.dat" } } as ImportedModel)).toBe(false);
  expect(sameGeometryFallbacks(
    { geometryFallbacks: { "a.dat": "b.dat", "c.dat": "d.dat" } } as ImportedModel,
    { geometryFallbacks: { "c.dat": "d.dat", "a.dat": "b.dat" } } as ImportedModel,
  )).toBe(true);
});
