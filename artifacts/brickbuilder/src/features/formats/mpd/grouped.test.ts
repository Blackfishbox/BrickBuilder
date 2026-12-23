import { describe, expect, it } from "vitest";
import { createEmptyDocument, type BuilderDocument } from "@/features/editor/model";
import { createGroup, groupsChanged, groupViews, renameGroup, setGroupLocked } from "@/features/editor/groups";
import { sourceInstructionPlan } from "@/features/instructions/model";
import { parseLDraw } from "../ldraw/parser";
import type { ImportedModel } from "../types";
import { readZip } from "../zip";
import { exportIO } from "../io/export";
import { exportMPD } from "./export";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const ref = (name: string, color = "16", x = 0) => `1 ${color} ${x} 0 0 1 0 0 0 1 0 0 0 1 ${name}`;

function imported(text: string): BuilderDocument & { imported: ImportedModel } {
  return { ...createEmptyDocument(), imported: {
    version: 1, format: "mpd", sourceName: "synthetic.mpd", sourceText: text,
    originalBytes: Array.from(new TextEncoder().encode(text)), ...parseLDraw(text), resources: {}, legalDocuments: [],
  } };
}

/** Re-import and compare group names with the positions of their parts. */
function reimport(text: string) {
  const document = imported(text);
  const x = new Map(document.imported.instances.map(part => [part.id, part.matrix[3]]));
  return {
    positions: [...x.values()].sort((a, b) => a - b),
    groups: groupViews(document).map(group => ({
      name: group.name, depth: group.depth, x: group.partIds.map(id => x.get(id)!).sort((a, b) => a - b),
    })),
  };
}

describe("submodel export", () => {
  const built = (): BuilderDocument => ({
    ...createEmptyDocument(),
    bricks: [0, 1, 2].map(i => ({ id: `b${i}`, type: "brick-2x2" as const, color: "#b40000", x: i * 4, y: 0, z: 0, rotation: 0 })),
  });

  it("writes own nested submodels of a built model to MPD and IO", () => {
    let document = createGroup(built(), "Rad: vorne", ["b0"], "wheel");
    document = createGroup(document, "Achse", ["b0", "b1"], "axle");
    const expected = [{ name: "Achse", depth: 0 }, { name: "Rad vorne", depth: 1 }];
    const mpd = reimport(decode(exportMPD(document)));
    expect(mpd.positions).toHaveLength(3);
    expect(mpd.groups).toMatchObject(expected);
    expect(mpd.groups.map(group => group.x.length)).toEqual([2, 1]);
    expect(reimport(decode(readZip(exportIO(document))["model.ldr"])).groups).toMatchObject(expected);
  });

  const source = [
    "0 FILE main.ldr", ref("Cabin.ldr", "4", 100), ref("a.dat", "1", 500),
    "0 FILE Cabin.ldr", "0 !LICENSE Synthetic fixture", "3 16 0 0 0 1 0 0 0 1 0", ref("a.dat", "16", 10),
    "0 STEP", ref("b.dat", "16", 20),
  ].join("\n");

  it("keeps the untouched source when only a lock changed", () => {
    const document = imported(source);
    const locked = setGroupLocked(document, groupViews(document)[0].id, true);
    expect(groupsChanged(locked)).toBe(false);
    expect(decode(exportMPD(locked))).toBe(source);
  });

  it("exports renamed and new submodels of an imported model with steps and surfaces", () => {
    const document = imported(source);
    let changed = renameGroup(document, groupViews(document)[0].id, "Kabine");
    changed = createGroup(changed, "Extra", [document.imported.instances[2].id], "extra");
    const text = decode(exportMPD(changed));
    const result = reimport(text);
    expect(result.positions).toEqual([110, 120, 500]);
    expect(result.groups.map(group => group.name)).toContain("Extra");
    expect(result.groups.filter(group => group.name.startsWith("Kabine")).flatMap(group => group.x)).toEqual([110, 120]);
    expect(text).toContain("0 !LICENSE Synthetic fixture");
    expect(text.match(/^3 16 /gm)).toHaveLength(1);
    expect(sourceInstructionPlan(imported(text).imported).steps)
      .toHaveLength(sourceInstructionPlan(document.imported).steps.length);
    expect(Object.keys(readZip(exportIO(changed)))).toContain("model.ins");
  });
});
