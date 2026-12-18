import { describe, expect, it } from "vitest";
import type { Brick } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { activeNativeBrickConnections, constructionTransform } from "./engine";
import { connectedPartComponent } from "./connected-move";
import { connectionFixture, partLine } from "./fixtures";
import type { ImportedModel } from "../formats/types";
import { readFileSync } from "node:fs";

const plateLibrary = JSON.parse(readFileSync(
  new URL("../../../public/parts/ldraw-plates-2026-10-31.json", import.meta.url),
  "utf8",
)) as { files: { path: string; content: string }[] };
const supportGeometry = readFileSync(new URL("./fixtures/3795.dat", import.meta.url), "utf8");

describe("connected assembly selection", () => {
  it("selects the full native connected assembly from any starting brick", () => {
    const bricks: Brick[] = [
      { id: "base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "middle", type: "brick-1x2", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0 },
      { id: "top", type: "brick-1x2", color: "#fff", x: 0, y: 2.4, z: 0, rotation: 0 },
      { id: "separate", type: "brick-1x2", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(connectedPartComponent(undefined, bricks, ["middle"]))
      .toEqual(new Set(["middle", "base", "top"]));
  });

  it("selects the full verified imported assembly from either connected part", () => {
    const model = connectionFixture([
      partLine("3795", 0, -8),
      partLine("3023b", 160, -8),
    ].join("\n"));
    const catalogResources = Object.fromEntries(plateLibrary.files.map(file => [file.path, file])) as ImportedModel["resources"];
    model.resources = {
      ...model.resources,
      ...catalogResources,
      "parts/3795.dat": {
        ...catalogResources["parts/3020.dat"],
        path: "parts/3795.dat",
        content: supportGeometry,
      },
    };
    const lowerId = model.instances[0].id;
    const upperId = model.instances[1].id;
    const snapped = constructionTransform(model, upperId, { x: 0.03, y: 0.4, z: 0.52 });
    const connected: ImportedModel = {
      ...model,
      instances: model.instances.map(instance => instance.id === upperId
        ? { ...instance, matrix: snapped.matrix }
        : instance),
    };

    expect(connectedPartComponent(connected, [], [upperId])).toEqual(new Set([upperId, lowerId]));
    expect(connectedPartComponent(connected, [], ["missing"])).toEqual(new Set());
  });
});

describe("selecting mixed imported and native assemblies", () => {
  const nativeSizes = [
    { type: "brick-2x4", ldrawId: "3001" },
    { type: "brick-2x2", ldrawId: "3003" },
    { type: "brick-1x2", ldrawId: "3004" },
  ] as const;

  function mixedAssembly(
    importedBrick: Brick,
    nativeType: Brick["type"] = "brick-2x4",
    importedReference = "3001",
  ): { model: ImportedModel; bricks: Brick[]; importedId: string } {
    const model = connectionFixture(partLine(importedReference));
    const importedId = model.instances[0].id;
    model.instances[0].matrix = brickLDrawMatrix(importedBrick);
    const bricks: Brick[] = [
      { id: "native-base", type: nativeType, color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-nearby", type: "brick-2x4", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    return { model, bricks, importedId };
  }

  it.each(nativeSizes)("traverses verified $type connections in both directions", ({ type, ldrawId }) => {
    const importedTop: Brick = {
      id: "imported-top", type, color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop, type, ldrawId);

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(
      new Set(["native-base", importedId]),
    );
  });

  it.each(nativeSizes)("traverses an imported plate connected to native $type in both directions", ({ type, ldrawId }) => {
    const fixture = connectionFixture([
      partLine(ldrawId, 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedId = fixture.instances[1].id;
    const snapped = constructionTransform(fixture, importedId, { x: 0, y: 1.2, z: 0 });
    expect(snapped.contacts.length).toBeGreaterThan(0);
    const model: ImportedModel = {
      ...fixture,
      instances: [{ ...fixture.instances[1], matrix: snapped.matrix }],
    };
    const bricks: Brick[] = [
      { id: "native-base", type, color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-nearby", type: "brick-2x4", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(
      new Set(["native-base", importedId]),
    );
  });

  it("keeps a multi-step mixed assembly together without nearby disconnected parts", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 2.4, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);
    bricks.push({
      id: "native-middle", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    });
    const assembly = new Set([importedId, "native-base", "native-middle"]);

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(assembly);
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(assembly);
    expect(connectedPartComponent(model, bricks, ["native-middle"])).toEqual(assembly);
  });

  it("does not reuse an imported connector already occupied by another occurrence", () => {
    const model = connectionFixture([
      partLine("3001"),
      partLine("3001", 0, -24),
      partLine("3001", 0, -24),
    ].join("\n"));
    const upper = model.instances[1];
    const bricks: Brick[] = [
      { id: "native-occupied", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, upper.id, bricks)).not.toContain("native-occupied");
  });

  it("does not report a native stud already engaged by another imported plate", () => {
    const fixture = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedPlate = fixture.instances[1];
    const snapped = constructionTransform(fixture, importedPlate.id, { x: 0, y: 1.2, z: 0 });
    const shiftedMatrix = [...snapped.matrix] as typeof snapped.matrix;
    shiftedMatrix[3] += 20;
    const model: ImportedModel = {
      ...fixture,
      instances: [
        { ...importedPlate, matrix: snapped.matrix },
        { ...importedPlate, id: "second-imported-plate", matrix: snapped.matrix },
        { ...importedPlate, id: "third-imported-plate", matrix: shiftedMatrix },
      ],
    };
    const bricks: Brick[] = [
      { id: "native-base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections({ ...model, instances: [model.instances[1]] },
      "second-imported-plate", bricks)).toContain("native-base");
    expect(activeNativeBrickConnections(model, importedPlate.id, bricks)).toContain("native-base");
    expect(activeNativeBrickConnections(model, "second-imported-plate", bricks)).not.toContain("native-base");
    expect(activeNativeBrickConnections(model, "third-imported-plate", bricks)).toContain("native-base");
  });

  it("selects source-backed mixed connections without an imported render mesh", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);
    delete model.resources["parts/3001.dat"];
    bricks.push({
      id: "native-incompatible", type: "brick-2x4", color: "#fff", x: 0.5, y: 0, z: 0, rotation: 0,
    });

    expect(model.resources["parts/3001.dat"]).toBeUndefined();
    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );
  });

  it("does not connect overlapping like-facing or merely nearby parts", () => {
    const overlappingBrick: Brick = {
      id: "imported-overlap", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(overlappingBrick);

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(new Set([importedId]));
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(new Set(["native-base"]));
    expect(connectedPartComponent(model, bricks, ["native-nearby"])).toEqual(new Set(["native-nearby"]));
  });

  it("does not connect an imported plate when its connectors are misaligned", () => {
    const fixture = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedId = fixture.instances[1].id;
    const snapped = constructionTransform(fixture, importedId, { x: 0, y: 1.2, z: 0 });
    const offsetMatrix = [...snapped.matrix] as typeof snapped.matrix;
    offsetMatrix[3] += 10;
    const model: ImportedModel = {
      ...fixture,
      instances: [{ ...fixture.instances[1], matrix: offsetMatrix }],
    };
    const bricks: Brick[] = [
      { id: "native-base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-middle", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0 },
    ];

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(new Set([importedId]));
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(
      new Set(["native-base", "native-middle"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-middle"])).toEqual(
      new Set(["native-middle", "native-base"]),
    );
  });
});
