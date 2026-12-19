import { describe, expect, it } from "vitest";
import { BRICK_DEFINITIONS, type Brick } from "../editor/model";
import { createEmptyDocument } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { activeNativeBrickConnections, constructionTransform } from "./engine";
import { connectedPartComponent } from "./connected-move";
import { connectionFixture, partLine } from "./fixtures";
import type { ImportedModel } from "../formats/types";
import { exportInternal, importInternal } from "../formats/internal/adapter";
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

  it("updates mixed selection after an imported occurrence moves in place", () => {
    const importedTop: Brick = {
      id: "imported-top", type: "brick-2x4", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const { model, bricks, importedId } = mixedAssembly(importedTop);
    const importedInstance = model.instances[0];

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-base"]),
    );

    importedInstance.matrix = brickLDrawMatrix({ ...importedTop, x: 5 });

    expect(model.instances[0]).toBe(importedInstance);
    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(
      new Set([importedId, "native-nearby"]),
    );
    expect(connectedPartComponent(model, bricks, ["native-base"])).toEqual(new Set(["native-base"]));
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

  it("updates mixed selection when a native brick rotates and changes aligned studs", () => {
    const placePlate = (native: Brick, x: number, z: number) => {
      const fixture = connectionFixture([partLine("3001"), partLine("3024")].join("\n"));
      fixture.instances[0].matrix = brickLDrawMatrix(native);
      const plate = fixture.instances[1];
      const snapped = constructionTransform(fixture, plate.id, { x, y: 1.2, z });
      return snapped.contacts.length ? { ...plate, matrix: snapped.matrix } : undefined;
    };
    const native: Brick = {
      id: "native-rotated", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const rotatedNative = { ...native, rotation: 90 };
    const positions = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2].flatMap(x =>
      [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2].map(z => [x, z] as const));
    const connectionFor = (plate: NonNullable<ReturnType<typeof placePlate>>, brick: Brick) => {
      const model = { ...connectionFixture(partLine("3024")), instances: [plate] };
      return activeNativeBrickConnections(model, plate.id, [brick]).includes(brick.id);
    };
    const oldPlate = positions
      .map(([x, z]) => placePlate(native, x, z))
      .find((plate): plate is NonNullable<typeof plate> =>
        !!plate && connectionFor(plate, native) && !connectionFor(plate, rotatedNative));
    const newPlate = positions
      .map(([x, z]) => placePlate(rotatedNative, x, z))
      .find((plate): plate is NonNullable<typeof plate> =>
        !!plate && !connectionFor(plate, native) && connectionFor(plate, rotatedNative));
    expect(oldPlate).toBeDefined();
    expect(newPlate).toBeDefined();

    const oldInstance = { ...oldPlate!, id: "old-alignment" };
    const newInstance = { ...newPlate!, id: "new-alignment" };
    const model: ImportedModel = {
      ...connectionFixture(partLine("3024")),
      instances: [oldInstance, newInstance],
    };
    const bricks = [native];

    expect(connectedPartComponent(model, bricks, [oldInstance.id]))
      .toEqual(new Set([oldInstance.id, native.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id])).toEqual(new Set([newInstance.id]));

    Object.assign(native, { rotation: rotatedNative.rotation });

    expect(connectedPartComponent(model, bricks, [oldInstance.id])).toEqual(new Set([oldInstance.id]));
    expect(connectedPartComponent(model, bricks, [native.id]))
      .toEqual(new Set([native.id, newInstance.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id]))
      .toEqual(new Set([newInstance.id, native.id]));
  });

  it("updates mixed selection when a native brick changes type", () => {
    const placePlate = (native: Brick, connectorId: string) => {
      const fixture = connectionFixture(partLine("3024"));
      const plate = fixture.instances[0];
      const nativeMatrix = brickLDrawMatrix(native);
      const nativeConnector = describeConnections(`${BRICK_DEFINITIONS[native.type].ldrawId}.dat`).connectors
        .map(connector => transformConnector(connector, nativeMatrix))
        .find(connector => connector?.id === connectorId && connector.gender === "M");
      const plateConnector = describeConnections("3024.dat").connectors
        .find(connector => connector.gender === "F");
      if (!nativeConnector || !plateConnector) return undefined;

      const nativeRotation = matrix4(nativeMatrix).setPosition(0, 0, 0);
      const targetPosition = new Vector3().setFromMatrixPosition(matrix4(nativeConnector.frame));
      const sourcePosition = new Vector3(
        plateConnector.frame[3], plateConnector.frame[7], plateConnector.frame[11],
      ).applyMatrix4(nativeRotation);
      const transform = nativeRotation.clone().setPosition(targetPosition.sub(sourcePosition));
      return { ...plate, matrix: affine(transform) };
    };
    const native: Brick = {
      id: "native-type-change", type: "brick-2x2", color: "#fff",
      x: 0, y: 0, z: 0, rotation: 0,
    };
    const changedNative = { ...native, type: "brick-1x2" as const };
    const connectedPlateFor = (brick: Brick, type: Brick["type"]) =>
      describeConnections(`${BRICK_DEFINITIONS[type].ldrawId}.dat`).connectors
        .map(connector => connector.gender === "M" ? placePlate(brick, connector.id) : undefined)
        .find((plate): plate is NonNullable<typeof plate> => {
          if (!plate) return false;
          const model = { ...connectionFixture(partLine("3024")), instances: [plate] };
          const candidate = { ...brick, type };
          return activeNativeBrickConnections(model, plate.id, [candidate]).includes(candidate.id);
        });

    const oldPlate = connectedPlateFor(native, "brick-2x2");
    const newPlate = connectedPlateFor(changedNative, "brick-1x2");
    expect(oldPlate).toBeDefined();
    expect(newPlate).toBeDefined();
    const oldInstance = { ...oldPlate!, id: "old-type-layout" };
    const newInstance = { ...newPlate!, id: "new-type-layout" };
    const model: ImportedModel = {
      ...connectionFixture(partLine("3024")),
      instances: [oldInstance, newInstance],
    };
    const bricks = [native];

    expect(connectedPartComponent(model, bricks, [oldInstance.id]))
      .toEqual(new Set([oldInstance.id, native.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id])).toEqual(new Set([newInstance.id]));

    Object.assign(native, { type: changedNative.type });

    expect(connectedPartComponent(model, bricks, [oldInstance.id])).toEqual(new Set([oldInstance.id]));
    expect(connectedPartComponent(model, bricks, [native.id]))
      .toEqual(new Set([native.id, newInstance.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id]))
      .toEqual(new Set([newInstance.id, native.id]));
  });

  it("updates mixed selection when native tilt removes an old link and creates a new one", () => {
    const placePlate = (native: Brick, connectorId: string) => {
      const fixture = connectionFixture(partLine("3024"));
      const plate = fixture.instances[0];
      const matrix = brickLDrawMatrix(native);
      const nativeConnector = describeConnections("3001.dat").connectors
        .map(connector => transformConnector(connector, matrix))
        .find(connector => connector?.id === connectorId && connector.gender === "M");
      if (!nativeConnector) return undefined;
      const plateConnector = describeConnections("3024.dat").connectors
        .find(connector => connector.gender === "F");
      if (!plateConnector) return undefined;

      const nativeRotation = matrix4(matrix).setPosition(0, 0, 0);
      const targetFrame = matrix4(nativeConnector.frame);
      const targetPosition = new Vector3().setFromMatrixPosition(targetFrame);
      const sourcePosition = new Vector3(
        plateConnector.frame[3], plateConnector.frame[7], plateConnector.frame[11],
      ).applyMatrix4(nativeRotation);
      const transform = nativeRotation.clone().setPosition(targetPosition.sub(sourcePosition));
      const instance = { ...plate, matrix: affine(transform) };
      const model: ImportedModel = { ...fixture, instances: [instance] };
      return activeNativeBrickConnections(model, instance.id, [native]).length ? instance : undefined;
    };
    const native: Brick = {
      id: "native-tilted", type: "brick-2x4", color: "#fff",
      x: 0, y: 0, z: 0, rotation: 0,
    };
    const tiltedNative = { ...native, tiltX: 30, tiltZ: -15 };
    const nativeConnectors = describeConnections("3001.dat").connectors
      .map(connector => transformConnector(connector, brickLDrawMatrix(native)))
      .filter(connector => connector?.gender === "M");
    const oldConnector = nativeConnectors[0];
    expect(oldConnector).toBeDefined();
    const oldPlate = placePlate(native, oldConnector!.id);
    expect(oldPlate).toBeDefined();
    const tiltedConnectors = describeConnections("3001.dat").connectors
      .map(connector => transformConnector(connector, brickLDrawMatrix(tiltedNative)))
      .filter(connector => connector?.gender === "M");
    const newPlate = tiltedConnectors
      .map(connector => connector && placePlate(tiltedNative, connector.id))
      .find((plate): plate is NonNullable<typeof plate> => !!plate);
    expect(newPlate).toBeDefined();

    const oldInstance = { ...oldPlate!, id: "old-tilt-alignment" };
    const newInstance = { ...newPlate!, id: "new-tilt-alignment" };
    const model: ImportedModel = {
      ...connectionFixture(partLine("3024")),
      instances: [oldInstance, newInstance],
    };
    const bricks = [native];

    expect(connectedPartComponent(model, bricks, [oldInstance.id]))
      .toEqual(new Set([oldInstance.id, native.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id])).toEqual(new Set([newInstance.id]));

    Object.assign(native, { tiltX: tiltedNative.tiltX, tiltZ: tiltedNative.tiltZ });

    expect(connectedPartComponent(model, bricks, [oldInstance.id])).toEqual(new Set([oldInstance.id]));
    expect(connectedPartComponent(model, bricks, [native.id]))
      .toEqual(new Set([native.id, newInstance.id]));
    expect(connectedPartComponent(model, bricks, [newInstance.id]))
      .toEqual(new Set([newInstance.id, native.id]));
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

  it("reassigns a native connector when its imported owner is removed", () => {
    const fixture = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3023b"),
    ].join("\n"));
    const importedPlate = fixture.instances[1];
    const snapped = constructionTransform(fixture, importedPlate.id, { x: 0, y: 1.2, z: 0 });
    const firstPlate = {
      ...importedPlate,
      id: "first-imported-plate",
      sourceOccurrence: [1],
      matrix: snapped.matrix,
    };
    const remainingPlate = {
      ...importedPlate,
      id: "remaining-imported-plate",
      sourceOccurrence: [2],
      matrix: snapped.matrix,
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [firstPlate, remainingPlate],
    };
    const bricks: Brick[] = [
      { id: "native-base", type: "brick-2x4", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstPlate.id, bricks)).toContain("native-base");
    expect(activeNativeBrickConnections(model, remainingPlate.id, bricks)).not.toContain("native-base");

    model.instances.splice(model.instances.findIndex(instance => instance.id === firstPlate.id), 1);

    expect(activeNativeBrickConnections(model, remainingPlate.id, bricks)).toContain("native-base");
    expect(connectedPartComponent(model, bricks, [remainingPlate.id]))
      .toEqual(new Set([remainingPlate.id, "native-base"]));
    expect(connectedPartComponent(model, bricks, ["native-base"]))
      .toEqual(new Set(["native-base", remainingPlate.id]));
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

  it.each([90, 180, 270])(
    "keeps each native 2x4 stud exclusive without hiding other studs at %s°",
    rotation => {
      const rotatedNative: Brick = {
        id: "native-rotated", type: "brick-2x4", color: "#fff",
        x: 0, y: 0, z: 0, rotation,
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
    },
  );

  it("keeps each rotated native 2x2 stud exclusive without hiding other studs", () => {
    const rotatedNative: Brick = {
      id: "native-rotated", type: "brick-2x2", color: "#fff",
      x: 0, y: 0, z: 0, rotation: 90,
    };
    const makePlate = (x: number, z: number) => {
      const fixture = connectionFixture([
        partLine("3003"),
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
    const placements = [-1, -0.5, 0, 0.5, 1].flatMap(x =>
      [-1, -0.5, 0, 0.5, 1].map(z => makePlate(x, z)))
      .filter((placement): placement is NonNullable<typeof placement> => !!placement);
    expect(placements.length).toBeGreaterThan(0);
    const firstPlacement = placements[0];
    const otherPlacement = placements.find(placement =>
      placement.targetIds.every(targetId => !firstPlacement.targetIds.includes(targetId)));
    expect(otherPlacement).toBeDefined();
    const firstStudPlate = { ...firstPlacement.instance, id: "a-first-2x2-stud-plate" };
    const duplicateStudPlate = { ...firstStudPlate, id: "duplicate-2x2-stud-plate" };
    const otherStudPlate = { ...otherPlacement!.instance, id: "other-2x2-stud-plate" };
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

  it("preserves tilted native connector ownership after saving and reopening", () => {
    const tiltedNative: Brick = {
      id: "native-tilted", type: "brick-2x4", color: "#ffffff",
      x: 0.13, y: 0.27, z: -0.19, rotation: 35, tiltX: 27, tiltZ: -18,
    };
    const nativeMatrix = brickLDrawMatrix(tiltedNative);
    const nativeConnectors = describeConnections("3001.dat").connectors
      .map(connector => transformConnector(connector, nativeMatrix))
      .filter((connector): connector is NonNullable<typeof connector> => !!connector && connector.gender === "M");
    const plateConnectors = describeConnections("3024.dat").connectors
      .filter(connector => connector.gender === "F");
    const fixture = connectionFixture(partLine("3024"));
    const catalogResources = Object.fromEntries(plateLibrary.files.map(file => [file.path, file])) as ImportedModel["resources"];
    const plate = fixture.instances[0];
    const nativeRotation = matrix4(nativeMatrix).setPosition(0, 0, 0);
    const makePlate = (nativeConnector: typeof nativeConnectors[number], offset: number) => {
      const targetFrame = matrix4(nativeConnector.frame);
      const targetPosition = new Vector3().setFromMatrixPosition(targetFrame)
        .addScaledVector(new Vector3().setFromMatrixColumn(targetFrame, 1).normalize(), offset);
      for (const connector of plateConnectors) {
        const sourcePosition = new Vector3(
          connector.frame[3], connector.frame[7], connector.frame[11],
        ).applyMatrix4(nativeRotation);
        const transform = nativeRotation.clone().setPosition(targetPosition.clone().sub(sourcePosition));
        const candidate = {
          ...fixture,
          instances: [{ ...plate, matrix: affine(transform) }],
        };
        if (activeNativeBrickConnections(candidate, plate.id, [tiltedNative]).includes(tiltedNative.id)) {
          return { instance: candidate.instances[0], targetConnectorId: nativeConnector.id };
        }
      }
      return undefined;
    };
    const placements = nativeConnectors.flatMap(connector =>
      [-12, -8, -4, 0, 4, 8, 12].map(offset => makePlate(connector, offset)))
      .filter((placement): placement is NonNullable<typeof placement> => !!placement);
    expect(placements.length).toBeGreaterThan(0);
    const firstPlacement = placements[0];
    const otherPlacement = placements.find(placement =>
      placement.targetConnectorId !== firstPlacement.targetConnectorId);
    expect(otherPlacement).toBeDefined();

    const firstPlate = {
      ...firstPlacement.instance, id: "first-tilted-plate", sourceOccurrence: [1],
    };
    const duplicatePlate = {
      ...firstPlate, id: "duplicate-tilted-plate", sourceOccurrence: [2],
    };
    const otherPlate = {
      ...otherPlacement!.instance, id: "other-tilted-plate", sourceOccurrence: [3],
    };
    const document = {
      ...createEmptyDocument("Tilted connector ownership"),
      bricks: [tiltedNative],
      imported: {
        ...fixture,
        resources: { ...fixture.resources, ...catalogResources },
        instances: [duplicatePlate, otherPlate, firstPlate],
      },
    };
    const reopened = importInternal(exportInternal(document));
    const reopenedInstances = reopened.imported!.instances;
    const reopenedFirst = reopenedInstances.find(instance => instance.sourceOccurrence?.[0] === 1)!;
    const reopenedDuplicate = reopenedInstances.find(instance => instance.sourceOccurrence?.[0] === 2)!;
    const reopenedOther = reopenedInstances.find(instance => instance.sourceOccurrence?.[0] === 3)!;
    const reopenedNative = reopened.bricks[0];

    expect(reopenedNative).toMatchObject({
      id: tiltedNative.id, tiltX: tiltedNative.tiltX, tiltZ: tiltedNative.tiltZ,
      rotation: tiltedNative.rotation, x: tiltedNative.x, y: tiltedNative.y, z: tiltedNative.z,
    });
    expect(brickLDrawMatrix(reopenedNative)).toEqual(nativeMatrix);
    expect(activeNativeBrickConnections(reopened.imported!, reopenedFirst.id, reopened.bricks))
      .toContain(reopenedNative.id);
    expect(activeNativeBrickConnections(reopened.imported!, reopenedDuplicate.id, reopened.bricks))
      .not.toContain(reopenedNative.id);
    expect(activeNativeBrickConnections(reopened.imported!, reopenedOther.id, reopened.bricks))
      .toContain(reopenedNative.id);
    expect(connectedPartComponent(reopened.imported, reopened.bricks, [reopenedFirst.id]))
      .toEqual(new Set([reopenedFirst.id, reopenedOther.id, reopenedNative.id]));
    expect(connectedPartComponent(reopened.imported, reopened.bricks, [reopenedDuplicate.id]))
      .toEqual(new Set([reopenedDuplicate.id]));
    expect(connectedPartComponent(reopened.imported, reopened.bricks, [reopenedOther.id]))
      .toEqual(new Set([reopenedFirst.id, reopenedOther.id, reopenedNative.id]));
  });

  it.each([
    { type: "brick-1x2" as const, ldrawId: "3004" },
    { type: "brick-2x2" as const, ldrawId: "3003" },
  ])("keeps tilted native $type studs exclusive without hiding other studs", ({ type, ldrawId }) => {
    const tiltedNative: Brick = {
      id: "native-tilted", type, color: "#fff",
      x: 0, y: 0, z: 0, rotation: 0, tiltX: 30, tiltZ: -15,
    };
    const nativeMatrix = brickLDrawMatrix(tiltedNative);
    const nativeConnectors = describeConnections(`${ldrawId}.dat`).connectors
      .map(connector => transformConnector(connector, nativeMatrix))
      .filter((connector): connector is NonNullable<typeof connector> => !!connector && connector.gender === "M");
    const plateConnectors = describeConnections("3024.dat").connectors
      .filter(connector => connector.gender === "F");
    const makePlate = (nativeConnector: typeof nativeConnectors[number], offset: number) => {
      const fixture = connectionFixture(partLine("3024"));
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

    const firstStudPlate = { ...firstPlacement.instance, id: `a-first-${type}-plate` };
    const duplicateStudPlate = { ...firstStudPlate, id: `duplicate-${type}-plate` };
    const otherStudPlate = { ...otherPlacement!.instance, id: `other-${type}-plate` };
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

    Object.assign(bricks[0], { x: 20 });

    expect(connectedPartComponent(model, bricks, [importedId])).toEqual(new Set([importedId]));
    expect(connectedPartComponent(model, bricks, ["native-pin"])).toEqual(new Set(["native-pin"]));

    Object.assign(bricks[0], { x: 0 });

    expect(model.resources["parts/2780.dat"]).toBeUndefined();
    expect(connectedPartComponent(model, bricks, [importedId]))
      .toEqual(new Set([importedId, "native-pin"]));
    expect(connectedPartComponent(model, bricks, ["native-pin"]))
      .toEqual(new Set(["native-pin", importedId]));
  });

  it("keeps a source-backed axle link without absorbing a nearby incompatible brick", () => {
    const model = connectionFixture(partLine("3705"));
    const importedId = model.instances[0].id;
    delete model.resources["parts/3705.dat"];
    // The native 1x2 brick's underside receiver is centered at -10 LDU in X.
    // The imported axle has a centered axle-profile connector on the same axis.
    const axleTransform = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    model.instances[0] = {
      ...model.instances[0],
      matrix: affine(axleTransform),
    };
    const bricks: Brick[] = [
      { id: "native-axle-brick", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "nearby-incompatible", type: "brick-1x2", color: "#fff", x: 1, y: 0, z: 0, rotation: 0 },
    ];

    const axle = describeConnections("3705.dat", model).connectors.find(connector =>
      connector.sections.some(section => section.shape === "A"));
    const nativeReceiver = describeConnections("3004.dat", model).connectors.find(connector =>
      connector.gender === "F");
    expect(axle?.sections.some(section => section.shape === "A")).toBe(true);
    expect(nativeReceiver?.sections.some(section => section.shape === "S")).toBe(true);
    expect(model.resources["parts/3705.dat"]).toBeUndefined();
    expect(activeNativeBrickConnections(model, importedId, bricks)).toEqual(["native-axle-brick"]);
    expect(connectedPartComponent(model, bricks, [importedId]))
      .toEqual(new Set([importedId, "native-axle-brick"]));
    expect(connectedPartComponent(model, bricks, ["native-axle-brick"]))
      .toEqual(new Set(["native-axle-brick", importedId]));
    expect(connectedPartComponent(model, bricks, ["nearby-incompatible"]))
      .toEqual(new Set(["nearby-incompatible"]));
  });

  it("keeps pin-bore ownership stable after reordering and reopening the model", () => {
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
      { id: "first-native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-pin", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    const reordered: ImportedModel = {
      ...model,
      instances: [availablePin, nearbyPin, firstPin, duplicatePin],
    };
    const serializableModel: ImportedModel = {
      ...reordered,
      instances: reordered.instances.map(instance => ({
        ...instance,
        // This fixture intentionally has no installed render mesh for 2780;
        // source-backed pin connectors remain available without that mesh.
        part: { ...instance.part, status: "missing" as const },
      })),
    };
    const reopened = importInternal(exportInternal({
      ...createEmptyDocument("Pin-bore ownership"),
      bricks,
      imported: serializableModel,
    })).imported!;
    const reopenedFirstPin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 1)!;
    const reopenedDuplicatePin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 2)!;
    const reopenedNearbyPin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 3)!;
    const reopenedAvailablePin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 4)!;
    const cases = [
      { model, first: firstPin, duplicate: duplicatePin, nearby: nearbyPin, available: availablePin },
      { model: reordered, first: firstPin, duplicate: duplicatePin, nearby: nearbyPin, available: availablePin },
      {
        model: reopened,
        first: reopenedFirstPin,
        duplicate: reopenedDuplicatePin,
        nearby: reopenedNearbyPin,
        available: reopenedAvailablePin,
      },
    ];

    for (const testCase of cases) {
      const { model: candidate, first, duplicate, nearby, available } = testCase;
      expect(activeNativeBrickConnections(candidate, first.id, bricks)).toContain("first-native-pin");
      expect(activeNativeBrickConnections(candidate, duplicate.id, bricks)).not.toContain("first-native-pin");
      expect(activeNativeBrickConnections(candidate, duplicate.id, bricks)).not.toContain("second-native-pin");
      expect(activeNativeBrickConnections(candidate, nearby.id, bricks)).not.toContain("first-native-pin");
      expect(activeNativeBrickConnections(candidate, nearby.id, bricks)).not.toContain("second-native-pin");
      expect(activeNativeBrickConnections(candidate, available.id, bricks)).toContain("second-native-pin");
      expect(connectedPartComponent(candidate, bricks, [duplicate.id])).toEqual(new Set([duplicate.id]));
      expect(connectedPartComponent(candidate, bricks, [nearby.id])).toEqual(new Set([nearby.id]));
      expect(connectedPartComponent(candidate, bricks, [available.id]))
        .toEqual(new Set([available.id, "second-native-pin"]));
    }
  });

  it("releases a native pin connector when its imported owner is removed", () => {
    const fixture = connectionFixture(partLine("2780"));
    const pin = fixture.instances[0];
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const firstPin = {
      ...pin,
      id: "first-imported-pin",
      sourceOccurrence: [1],
      matrix: affine(pinMatrix),
    };
    const nextPin = {
      ...pin,
      id: "next-imported-pin",
      sourceOccurrence: [2],
      matrix: affine(pinMatrix),
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [nextPin, firstPin],
    };
    const bricks: Brick[] = [
      { id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toContain("native-pin");
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).not.toContain("native-pin");

    model.instances.splice(model.instances.findIndex(instance => instance.id === firstPin.id), 1);

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).toContain("native-pin");
    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set());
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, "native-pin"]));
    expect(connectedPartComponent(model, bricks, ["native-pin"]))
      .toEqual(new Set(["native-pin", nextPin.id]));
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
