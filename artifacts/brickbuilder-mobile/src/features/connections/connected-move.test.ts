import { describe, expect, it } from "vitest";
import type { Brick } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { activeNativeBrickConnections, constructionTransform } from "./engine";
import { connectedPartComponent } from "./connected-move";
import { connectionFixture, partLine } from "./fixtures";
import type { ImportedModel } from "../formats/types";
import { readFileSync } from "node:fs";
import { Matrix4, Vector3 } from "three";
import { affine, describeConnections, matrix4, transformConnector } from "./description";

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

  it("updates mixed selection when an imported part moves between native bricks", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);
    const movedModel = (source: ImportedModel, x: number): ImportedModel => ({
      ...source,
      instances: source.instances.map(instance => instance.id === importedId
        ? { ...instance, matrix: brickLDrawMatrix({ ...importedTop, x }) }
        : instance),
    });

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );

    const movedAway = movedModel(model, 20);
    expect(connectedPartComponent(movedAway, bricks, [importedId])).toEqual(new Set([importedId]));
    expect(connectedPartComponent(movedAway, bricks, ["native-base"])).toEqual(new Set(["native-base"]));

    const movedToNearby = movedModel(movedAway, 5);
    expect(connectedPartComponent(movedToNearby, bricks, [importedId])).toEqual(
      new Set([importedId, "native-nearby"]),
    );
    expect(connectedPartComponent(movedToNearby, bricks, ["native-base"])).toEqual(new Set(["native-base"]));
  });

  it("drops removed imported occurrences while preserving other mixed connections", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);
    const removedInstance = {
      ...model.instances[0],
      id: "removed-imported-part",
      matrix: brickLDrawMatrix({ ...importedTop, x: 5 }),
    };
    model.instances.push(removedInstance);

    expect(connectedPartComponent(model, bricks, ["native-base"]))
      .toEqual(new Set(["native-base", importedId]));
    expect(connectedPartComponent(model, bricks, ["native-nearby"]))
      .toEqual(new Set(["native-nearby", removedInstance.id]));

    model.instances.splice(model.instances.findIndex(instance => instance.id === removedInstance.id), 1);

    expect(activeNativeBrickConnections(model, removedInstance.id, bricks)).toEqual([]);
    expect(connectedPartComponent(model, bricks, ["native-nearby"])).toEqual(new Set(["native-nearby"]));
    expect(connectedPartComponent(model, bricks, ["native-base"]))
      .toEqual(new Set(["native-base", importedId]));
  });

  it("updates mixed selection when native bricks move between imported connectors", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(
      new Set(["native-base", importedId]),
    );

    Object.assign(bricks[0], { x: 20 });

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(new Set([importedId]));
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(new Set(["native-base"]));

    Object.assign(bricks[1], { x: 0 });

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-nearby"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(new Set(["native-base"]));
    expect(connectedPartComponent(model, bricks, ["native-nearby"])).toEqual(
      new Set(["native-nearby", importedId]),
    );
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

  it("keeps native connector ownership stable after imported occurrences are reordered or reloaded", () => {
    const fixture = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedPlate = fixture.instances[1];
    const snapped = constructionTransform(fixture, importedPlate.id, { x: 0, y: 1.2, z: 0 });
    const shiftedMatrix = [...snapped.matrix] as typeof snapped.matrix;
    shiftedMatrix[3] += 20;
    const firstPlate = {
      ...importedPlate,
      sourceOccurrence: [1],
      matrix: snapped.matrix,
    };
    const secondPlate = {
      ...importedPlate,
      id: "second-imported-plate",
      sourceOccurrence: [2],
      matrix: snapped.matrix,
    };
    const thirdPlate = {
      ...importedPlate,
      id: "third-imported-plate",
      sourceOccurrence: [3],
      matrix: shiftedMatrix,
    };
    const makeModel = (instances: typeof fixture.instances): ImportedModel => ({
      ...fixture,
      instances,
    });
    const reordered = makeModel([secondPlate, firstPlate, thirdPlate]);
    const reopened = JSON.parse(JSON.stringify(reordered)) as ImportedModel;
    const bricks: Brick[] = [
      { id: "native-base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    for (const model of [reordered, reopened]) {
      expect(activeNativeBrickConnections(model, firstPlate.id, bricks)).toContain("native-base");
      expect(activeNativeBrickConnections(model, secondPlate.id, bricks)).not.toContain("native-base");
      expect(connectedPartComponent(model, bricks, [firstPlate.id]))
        .toEqual(new Set([firstPlate.id, "native-base", thirdPlate.id]));
      expect(connectedPartComponent(model, bricks, [secondPlate.id])).toEqual(new Set([secondPlate.id]));
    }
  });

  it("uses stable IDs to own native connectors for legacy occurrences without source paths", () => {
    const fixture = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedPlate = fixture.instances[1];
    const snapped = constructionTransform(fixture, importedPlate.id, { x: 0, y: 1.2, z: 0 });
    const withoutSourceOccurrence = (id: string) => {
      const { sourceOccurrence: _sourceOccurrence, ...legacyPlate } = importedPlate;
      return { ...legacyPlate, id, matrix: snapped.matrix };
    };
    const firstPlate = withoutSourceOccurrence("legacy-plate-a");
    const secondPlate = withoutSourceOccurrence("legacy-plate-b");
    const bricks: Brick[] = [
      { id: "native-base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];
    const makeModel = (instances: typeof fixture.instances): ImportedModel => ({
      ...fixture,
      instances,
    });
    const inReverseOrder = makeModel([secondPlate, firstPlate]);
    const inStableOrder = makeModel([firstPlate, secondPlate]);
    const reopened = JSON.parse(JSON.stringify(inReverseOrder)) as ImportedModel;
    const expectedOwner = new Set([firstPlate.id, "native-base"]);

    for (const model of [inReverseOrder, inStableOrder, reopened]) {
      expect(activeNativeBrickConnections(model, firstPlate.id, bricks)).toContain("native-base");
      expect(activeNativeBrickConnections(model, secondPlate.id, bricks)).not.toContain("native-base");
      expect(connectedPartComponent(model, bricks, [firstPlate.id])).toEqual(expectedOwner);
      expect(connectedPartComponent(model, bricks, [secondPlate.id])).toEqual(new Set([secondPlate.id]));
    }
  });

  it("keeps each rotated native 2x4 stud exclusive without hiding other studs", () => {
    const rotatedNative: Brick = {
      id: "native-rotated", type: "brick-2x4", color: "#fff",
      x: 0, y: 0, z: 0, rotation: 90,
    };
    const makePlate = (x: number, z: number) => {
      const fixture = connectionFixture([
        partLine("3001"),
        partLine("3024"),
      ].join("\n"));
      fixture.instances[0].matrix = brickLDrawMatrix(rotatedNative);
      const plate = fixture.instances[1];
      const snapped = constructionTransform(fixture, plate.id, { x, y: 1.2, z });
      if (!snapped.contacts.length) return undefined;
      return {
        instance: { ...plate, matrix: snapped.matrix },
        targetIds: snapped.contacts.map(contact => contact.targetConnectorId).sort(),
      };
    };
    const placements = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2].flatMap(x =>
      [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2].map(z => makePlate(x, z)))
      .filter((placement): placement is NonNullable<typeof placement> => !!placement);
    expect(placements.length).toBeGreaterThan(0);
    const firstPlacement = placements[0];
    const otherPlacement = placements.find(placement =>
      placement.targetIds.every(targetId => !firstPlacement.targetIds.includes(targetId)));
    expect(otherPlacement).toBeDefined();
    const firstStudPlate = { ...firstPlacement.instance, id: "a-first-stud-plate" };
    const duplicateStudPlate = { ...firstStudPlate, id: "duplicate-stud-plate" };
    const otherStudPlate = { ...otherPlacement!.instance, id: "other-stud-plate" };
    const model: ImportedModel = {
      ...connectionFixture(partLine("3024")),
      instances: [firstStudPlate, duplicateStudPlate, otherStudPlate],
    };
    const bricks = [rotatedNative];

    expect(activeNativeBrickConnections(model, firstStudPlate.id, bricks)).toContain(rotatedNative.id);
    expect(activeNativeBrickConnections(model, duplicateStudPlate.id, bricks)).not.toContain(rotatedNative.id);
    expect(activeNativeBrickConnections(model, otherStudPlate.id, bricks)).toContain(rotatedNative.id);
  });

  it("keeps tilted native 2x4 studs exclusive without hiding other studs", () => {
    const tiltedNative: Brick = {
      id: "native-tilted", type: "brick-2x4", color: "#fff",
      x: 0, y: 0, z: 0, rotation: 0, tiltX: 30, tiltZ: -15,
    };
    const nativeMatrix = brickLDrawMatrix(tiltedNative);
    const nativeConnectors = describeConnections("3001.dat").connectors
      .map(connector => transformConnector(connector, nativeMatrix))
      .filter((connector): connector is NonNullable<typeof connector> => !!connector && connector.gender === "M");
    const plateConnectors = describeConnections("3024.dat").connectors
      .filter(connector => connector.gender === "F");
    const makePlate = (nativeConnector: typeof nativeConnectors[number], offset: number) => {
      const fixture = connectionFixture([
        partLine("3024"),
      ].join("\n"));
      const plate = fixture.instances[0];
      const rotation = matrix4(nativeMatrix).setPosition(0, 0, 0);
      const targetFrame = matrix4(nativeConnector.frame);
      const targetPosition = new Vector3().setFromMatrixPosition(targetFrame)
        .addScaledVector(new Vector3().setFromMatrixColumn(targetFrame, 1).normalize(), offset);
      const candidates = plateConnectors.map(connector => {
        const sourcePosition = new Vector3(connector.frame[3], connector.frame[7], connector.frame[11])
          .applyMatrix4(rotation);
        const transform = rotation.clone().setPosition(targetPosition.clone().sub(sourcePosition));
        const model: ImportedModel = {
          ...fixture,
          instances: [{ ...plate, matrix: affine(transform) }],
        };
        return activeNativeBrickConnections(model, plate.id, [tiltedNative]).length
          ? { instance: model.instances[0], targetId: nativeConnector.id }
          : undefined;
      });
      return candidates.find((candidate): candidate is NonNullable<typeof candidate> => !!candidate);
    };
    const placements = nativeConnectors.flatMap(connector =>
      [-12, -8, -4, 0, 4, 8, 12].map(offset => makePlate(connector, offset)))
      .filter((placement): placement is NonNullable<typeof placement> => !!placement);
    expect(placements.length).toBeGreaterThan(0);
    const firstPlacement = placements[0];
    const otherPlacement = placements.find(placement =>
      placement.targetId !== firstPlacement.targetId);
    expect(otherPlacement).toBeDefined();

    const firstStudPlate = { ...firstPlacement.instance, id: "a-first-tilted-stud-plate" };
    const duplicateStudPlate = { ...firstStudPlate, id: "duplicate-tilted-stud-plate" };
    const otherStudPlate = { ...otherPlacement!.instance, id: "other-tilted-stud-plate" };
    const model: ImportedModel = {
      ...connectionFixture(partLine("3024")),
      instances: [firstStudPlate, duplicateStudPlate, otherStudPlate],
    };
    const bricks = [tiltedNative];

    expect(activeNativeBrickConnections(model, firstStudPlate.id, bricks)).toContain(tiltedNative.id);
    expect(activeNativeBrickConnections(model, duplicateStudPlate.id, bricks)).not.toContain(tiltedNative.id);
    expect(activeNativeBrickConnections(model, otherStudPlate.id, bricks)).toContain(tiltedNative.id);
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

  it("selects a native pin-bore connection without absorbing nearby incompatible bricks", () => {
    const model = connectionFixture(partLine("2780"));
    const importedId = model.instances[0].id;
    delete model.resources["parts/2780.dat"];
    const pinBore = describeConnections("2780.dat").connectors.find(connector =>
      connector.gender === "F" && connector.sections.some(section =>
        section.shape === "R" && section.radius === 4));
    const nativePin = describeConnections("3004.dat").connectors.find(connector =>
      connector.clearId === "stud3");
    expect(pinBore).toBeDefined();
    expect(nativePin).toBeDefined();
    expect(pinBore?.family).toBe("cylinder");
    expect(nativePin?.sections).toContainEqual({ shape: "R", radius: 4, length: 20 });

    // Align the imported pin's axial bore with the native 1x2 brick's
    // stud3 connector. This exercises the pin profile, not ordinary studs.
    const matrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    model.instances[0] = { ...model.instances[0], matrix: affine(matrix) };
    const bricks: Brick[] = [
      { id: "native-pin", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "nearby-incompatible", type: "brick-2x4", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(model.resources["parts/2780.dat"]).toBeUndefined();
    expect(connectedPartComponent(model, bricks, [importedId]))
      .toEqual(new Set([importedId, "native-pin"]));
    expect(connectedPartComponent(model, bricks, ["native-pin"]))
      .toEqual(new Set(["native-pin", importedId]));
    expect(connectedPartComponent(model, bricks, ["nearby-incompatible"]))
      .toEqual(new Set(["nearby-incompatible"]));
  });

  it("keeps competing imported pin bores off an occupied native pin connector", () => {
    const fixture = connectionFixture(partLine("2780"));
    const pin = fixture.instances[0];
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const firstPin = { ...pin, id: "first-imported-pin", sourceOccurrence: [1], matrix: affine(pinMatrix) };
    const duplicatePin = {
      ...pin,
      id: "duplicate-imported-pin",
      sourceOccurrence: [2],
      matrix: affine(pinMatrix),
    };
    const nearbyPinMatrix = pinMatrix.clone();
    nearbyPinMatrix.elements[12] += 1;
    const nearbyPin = {
      ...pin,
      id: "nearby-imported-pin",
      sourceOccurrence: [3],
      matrix: affine(nearbyPinMatrix),
    };
    const availablePinMatrix = pinMatrix.clone();
    availablePinMatrix.elements[12] += 100;
    const availablePin = {
      ...pin,
      id: "available-imported-pin",
      sourceOccurrence: [4],
      matrix: affine(availablePinMatrix),
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [duplicatePin, availablePin, nearbyPin, firstPin],
    };
    const bricks: Brick[] = [
      { id: "first-native-pin", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-pin", type: "brick-1x2", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toContain("first-native-pin");
    expect(activeNativeBrickConnections(model, duplicatePin.id, bricks)).not.toContain("first-native-pin");
    expect(activeNativeBrickConnections(model, duplicatePin.id, bricks)).not.toContain("second-native-pin");
    expect(activeNativeBrickConnections(model, nearbyPin.id, bricks)).not.toContain("first-native-pin");
    expect(activeNativeBrickConnections(model, nearbyPin.id, bricks)).not.toContain("second-native-pin");
    expect(activeNativeBrickConnections(model, availablePin.id, bricks)).toContain("second-native-pin");
    expect(connectedPartComponent(model, bricks, [duplicatePin.id])).toEqual(new Set([duplicatePin.id]));
    expect(connectedPartComponent(model, bricks, [nearbyPin.id])).toEqual(new Set([nearbyPin.id]));
    expect(connectedPartComponent(model, bricks, [availablePin.id]))
      .toEqual(new Set([availablePin.id, "second-native-pin"]));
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
