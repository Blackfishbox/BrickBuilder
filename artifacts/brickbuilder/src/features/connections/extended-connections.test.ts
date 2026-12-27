import { describe, expect, it } from "vitest";
import { connectionFixture, partLine } from "./fixtures";
import { activeConnections, diagnoseConnectionPair, snapConnection } from "./engine";
import { describeConnections, transformConnector } from "./description";
import { hierarchyRecords } from "./dataset";
import { contact } from "./engine-contacts";
import { IDENTITY } from "../formats/ldraw/parser";

function custom(content: string) {
  const model = connectionFixture([partLine("example"), partLine("3003", 10, -24, 10)].join("\n"));
  model.resources = {
    ...model.resources,
    "parts/example.dat": {
      path: "parts/example.dat",
      sourceUrl: "",
      author: "test",
      license: "Project-source",
      sourceArchivePath: "example.dat",
      content,
    },
  };
  return model;
}
function stud() {
  const lines: string[] = [];
  const point = (i: number, y: number) =>
    [6 * Math.cos((i * Math.PI) / 8), y, 6 * Math.sin((i * Math.PI) / 8)].join(" ");
  for (let i = 0; i < 16; i++) {
    lines.push(`3 16 0 -4 0 ${point(i, -4)} ${point(i + 1, -4)}`);
    lines.push(`4 16 ${point(i + 1, -4)} ${point(i, -4)} ${point(i, 0)} ${point(i + 1, 0)}`);
  }
  return lines;
}

describe("local contact evidence", () => {
  it("keeps the four committed studs despite an unrelated body collision, but blocks placement", () => {
    const model = connectionFixture(
      [partLine("3001", 0, -24), partLine("3003", 0, -48), partLine("3003", 5, -48)].join("\n"),
    );
    const [base, top] = model.instances;
    expect(diagnoseConnectionPair(model, top.id, base.id).verified).toHaveLength(4);
    expect(snapConnection(model, top.id, { x: 0, y: 2.4, z: 0 })?.matrix).not.toEqual(top.matrix);
    top.matrix[3] = 2;
    expect(activeConnections(model, top.id)).toHaveLength(0);
    expect(diagnoseConnectionPair(model, top.id, base.id).rejected.position).toBeGreaterThan(0);
  });
  it("uses complete installed shape rather than variant names or paint", () => {
    const model = custom("");
    const path = "parts/3700.dat",
      source = model.resources[path];
    model.resources[path] = { ...source, sha256: hierarchyRecords()[path].sha256 };
    const variant = model.resources["parts/example.dat"];
    variant.content = source.content.replace(/^1 16 /gm, "1 4 ");
    const result = describeConnections("example.dat", model);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "equivalent-geometry", detail: path }),
    );
    expect(result.connectors.some((c) => c.clearId === "connhole")).toBe(true);
    model.resources = {
      ...model.resources,
      "parts/example.dat": { ...variant, content: variant.content.replace(/peghole\.dat/gi, "missing-rim.dat") },
    };
    expect(describeConnections("example.dat", model).connectors.some((c) => c.clearId === "connhole")).toBe(false);
  });
  it("recognizes low resolution and logo studs and genuine paired counterbores", () => {
    for (const ref of ["8/stud.dat", "stud-logo.dat", "stud2-logo.dat"]) {
      expect(
        describeConnections(ref).connectors.some((c) => c.gender === "M"),
        ref,
      ).toBe(true);
    }
    expect(describeConnections("22631.dat").connectors.some((c) => c.clearId === "connhole")).toBe(true);
    expect(describeConnections("example.dat", custom(partLine("peghole"))).connectors).toHaveLength(0);
  });
  it("snaps to a mesh-only stud and rejects an incomplete wall or cap", () => {
    const lines = stud();
    const model = custom(lines.join("\n"));
    const [base, top] = model.instances;
    expect(activeConnections(model, base.id)).toHaveLength(1);
    expect(snapConnection(model, top.id, { x: 0.54, y: 1.2, z: 0.51 })?.contacts).toHaveLength(1);
    for (const i of [0, 1])
      expect(
        describeConnections("example.dat", custom(lines.filter((_, j) => j !== i).join("\n"))).connectors,
      ).toHaveLength(0);
  });
  it("restores rounded assembly frames but keeps meaningful shear invalid", () => {
    const hand = describeConnections("16360p5i.dat");
    expect(hand.connectors.some((c) => c.evidence.path === "parts/3820.dat" && c.family === "clip")).toBe(true);
    const c = hand.connectors[0];
    expect(transformConnector(c, [1, 0.05, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toBeNull();
  });
  it("allows small stud misalignment without loosening profile or capture requirements", () => {
    const male = describeConnections("stud.dat").connectors[0];
    const female = { ...male, gender: "F" as const, frame: IDENTITY };
    const shifted = (x: number) => transformConnector(male, [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0])!;
    expect(contact(shifted(0.07), female, "a", "b", "verified")).not.toBeNull();
    expect(contact(shifted(0.1), female, "a", "b", "verified")).toBeNull();
    expect(
      contact(
        shifted(0.07),
        { ...female, sections: [{ shape: "R", radius: 5, length: 4 }] },
        "a",
        "b",
        "verified",
      ),
    ).toBeNull();
  });
});

it("does not label recessed or inward-facing discs as mesh studs", () => {
  for (const prefix of ["0 BFC CERTIFY CW", "3 16 0 -5 0 1 -5 0 0 -5 1"]) {
    const model = custom([prefix, ...stud()].join("\n"));
    expect(describeConnections("example.dat", model).connectors).toHaveLength(0);
  }
});

it("retains later committed contacts past the preview budget", () => {
  const positions = Array.from({ length: 65 }, (_, i) => i * 40);
  const model = custom(positions.map((x) => partLine("stud", x)).join("\n"));
  const top = model.instances[1];
  model.instances = [
    model.instances[0],
    ...positions.map((x) => ({ ...top, id: `top-${x}`, matrix: [...top.matrix] as typeof top.matrix })),
  ];
  positions.forEach((x, i) => {
    model.instances[i + 1].matrix[3] = x + 10;
  });
  const contacts = activeConnections(model, model.instances[0].id);
  expect(contacts).toHaveLength(65);
  expect(contacts.some((c) => c.targetId === "top-2560")).toBe(true);
});
