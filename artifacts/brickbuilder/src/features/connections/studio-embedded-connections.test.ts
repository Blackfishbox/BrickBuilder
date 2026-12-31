import { describe, expect, it } from "vitest";
import { parseLDraw } from "../formats/ldraw/parser";
import { readStudioGeometry } from "../formats/io/studio-geometry";
import type { Affine, ImportedModel } from "../formats/types";
import { describeConnections } from "./description";
import { activeConnections } from "./engine";

// Synthetic archive: Studio ships primitives with its parts, sometimes flattened to triangles.
const shipped = [
  "0 FILE synthetic.io",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3023.dat",
  "0 NOFILE",
  "0 FILE 3023.dat", "0 Plate", "0 Name:  3023",
  "1 16 10 0 0 1 0 0 0 1 0 0 0 1 stud.dat", "1 16 -10 0 0 1 0 0 0 1 0 0 0 1 stud.dat",
  "0 NOFILE",
  "0 FILE beam.dat", "0 Synthetic beam",
  ...[-20, 0, 20].map(x => `1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 connhole.dat`),
  "0 NOFILE",
  "0 FILE pin.dat", "0 Synthetic double pin",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 connect.dat", "1 16 0 0 0 1 0 0 0 -1 0 0 0 1 connect.dat",
  "0 NOFILE",
  "0 FILE bush.dat", "0 Synthetic half bush", "1 16 0 0 0 1 0 0 0 10 0 0 0 1 axl2hole.dat", "0 NOFILE",
  "0 FILE rod.dat", "0 Synthetic axle", "1 16 0 0 0 1 0 0 0 60 0 0 0 1 axle.dat", "0 NOFILE",
  ...["stud", "connhole", "connect", "axl2hole", "axle"].flatMap(name =>
    [`0 FILE ${name}.dat`, "0 Flattened", "3 16 0 0 0 1 0 0 0 0 1", "0 NOFILE"]),
].join("\n");

function model(...placed: [string, Affine][]): ImportedModel {
  const text = placed.map(([name, m]) => `1 4 ${m[3]} ${m[7]} ${m[11]} ${[0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => m[i]).join(" ")} ${name}`).join("\n");
  const parsed = parseLDraw(text);
  return {
    version: 1, format: "io", sourceName: "synthetic.io", originalBytes: [], sourceText: text, ...parsed, legalDocuments: [],
    instances: parsed.instances.map((instance, i) => ({ ...instance, id: `p${i}`, part: { ...instance.part, status: "resolved" as const } })),
    resources: readStudioGeometry(new TextEncoder().encode(shipped), parsed.instances),
  };
}
const at = (x = 0, y = 0, z = 0): Affine => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const targets = (m: ImportedModel, id: string) => [...new Set(activeConnections(m, id).map(contact => contact.targetId))].sort();

describe("connections of parts shipped inside a Studio archive", () => {
  it("recognizes shipped primitives by their original name, even when flattened", () => {
    const m = model(["beam.dat", at()], ["bush.dat", at()]);
    expect(Object.keys(m.resources)).toContain("parts/bbio/connhole.dat");
    const holes = describeConnections("beam.dat", m).connectors;
    expect(holes.map(c => [c.gender, c.clearId, c.frame[3]])).toEqual([-20, 0, 20].map(x => ["F", "connhole", x]));
    expect(new Set(holes.map(c => c.id)).size).toBe(3);
    expect(describeConnections("bush.dat", m).connectors).toMatchObject([{ gender: "F", length: 10, sections: [{ shape: "A" }] }]);
  });
  it("uses the metadata of the current number for an outdated one", () => {
    const connectors = describeConnections("3023.dat", model(["3023.dat", at()])).connectors;
    expect(connectors.filter(c => c.gender === "M" && c.sections[0].radius === 6)).toHaveLength(2);
    expect(connectors.some(c => c.gender === "F")).toBe(true);
  });
  it("connects a pin with both parts it joins", () => {
    const m = model(["pin.dat", at()], ["beam.dat", at(0, 10)], ["beam.dat", at(0, -10)]);
    expect(targets(m, "p0")).toEqual(["p1", "p2"]);
    expect(targets(m, "p1")).toEqual(["p0"]);
  });
  it.each([[0.18, true], [0.24, true], [0.4, false]])("accepts Studio's rounding of hole circles: %s LDU sideways", (shift, connected) => {
    const m = model(["pin.dat", at(shift)], ["beam.dat", at(0, 10)]);
    expect(targets(m, "p0")).toEqual(connected ? ["p1"] : []);
  });
  it.each([[0.0002, true], [0.4, true], [3, false], [8, false]])("holds two neighbors on one axle that overlap by %s LDU", (overlap, connected) => {
    const m = model(["rod.dat", at()], ["bush.dat", at(0, 10)], ["bush.dat", at(0, 20 - overlap)]);
    expect(targets(m, "p1")).toEqual(connected ? ["p0"] : []);
    expect(targets(m, "p2")).toEqual(connected ? ["p0"] : []);
    expect(targets(m, "p0")).toEqual(["p1", "p2"]);
  });
});
