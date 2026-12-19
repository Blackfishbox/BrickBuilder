import { describe, expect, it } from "vitest";
import { BRICK_DEFINITIONS, type Brick } from "../editor/model";
import { createEmptyDocument } from "../editor/model";
import { commit, createHistory, redo, undo } from "../editor/history";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { editImported } from "../editor/ldraw-editing";
import { activeNativeBrickConnections, constructionTransform } from "./engine";
import { connectedPartComponent } from "./connected-move";
import { connectionFixture, partLine } from "./fixtures";
import type { ImportedModel } from "../formats/types";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { exportMPD } from "../formats/mpd/export";
import { exportInstructionMPD } from "../instructions/export";
import { parseLDraw } from "../formats/ldraw/parser";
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

  it("assigns a pin bore to only one of several arriving native bricks", () => {
    const model = connectionFixture(partLine("2780"));
    const importedId = model.instances[0].id;
    delete model.resources["parts/2780.dat"];
    const matrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    model.instances[0] = { ...model.instances[0], matrix: affine(matrix) };
    const bricks: Brick[] = [
      { id: "arriving-z", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "arriving-a", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, importedId, bricks)).toEqual(["arriving-a"]);
    expect(activeNativeBrickConnections(model, importedId, [...bricks].reverse())).toEqual(["arriving-a"]);
    expect(connectedPartComponent(model, bricks, [importedId]))
      .toEqual(new Set([importedId, "arriving-a"]));
    expect(connectedPartComponent(model, bricks, ["arriving-a"]))
      .toEqual(new Set([importedId, "arriving-a"]));
    expect(connectedPartComponent(model, bricks, ["arriving-z"]))
      .toEqual(new Set(["arriving-z"]));
  });

  it("restores meshless pin-bore selection through native-brick rotation undo and redo", () => {
    const imported = connectionFixture(partLine("2780"));
    const importedId = imported.instances[0].id;
    delete imported.resources["parts/2780.dat"];
    imported.instances[0] = {
      ...imported.instances[0],
      matrix: affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0)),
    };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Meshless pin-bore history"),
      imported,
      bricks: [nativePin],
    };
    const moved = {
      ...original,
      bricks: [{ ...nativePin, tiltX: 90 }],
    };
    const history = commit(createHistory(original), moved);
    const selection = (document: typeof original) =>
      connectedPartComponent(document.imported, document.bricks, [importedId]);
    const mixedSelection = new Set([importedId, nativePin.id]);

    expect(original.imported.resources["parts/2780.dat"]).toBeUndefined();
    expect(selection(original)).toEqual(mixedSelection);
    expect(history.document.bricks[0].tiltX).toBe(90);
    expect(selection(history.document)).toEqual(new Set([importedId]));
    expect(history.document.imported?.resources["parts/2780.dat"]).toBeUndefined();

    const undone = undo(history);
    expect(undone.document).toBe(original);
    expect(selection(undone.document)).toEqual(mixedSelection);
    expect(undone.document.imported?.resources["parts/2780.dat"]).toBeUndefined();

    const redone = redo(undone);
    expect(redone.document).toBe(moved);
    expect(selection(redone.document)).toEqual(new Set([importedId]));
    expect(redone.document.imported?.resources["parts/2780.dat"]).toBeUndefined();
  });

  it("preserves the rest of a meshless pin-bore assembly through native tilt undo and redo", () => {
    const imported = connectionFixture(partLine("2780"));
    const importedId = imported.instances[0].id;
    delete imported.resources["parts/2780.dat"];
    imported.instances[0] = {
      ...imported.instances[0],
      matrix: affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0)),
    };
    const pinned: Brick = {
      id: "native-pinned", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const middle: Brick = {
      id: "native-middle", type: "brick-1x2", color: "#fff", x: 0, y: 1.2, z: 0, rotation: 0,
    };
    const upper: Brick = {
      id: "native-upper", type: "brick-1x2", color: "#fff", x: 0, y: 2.4, z: 0, rotation: 0,
    };
    const originalBricks = [pinned, middle, upper];
    const original = {
      ...createEmptyDocument("Meshless pin-bore assembly history"),
      imported,
      bricks: originalBricks,
    };
    const moved = {
      ...original,
      bricks: [pinned, middle, { ...upper, tiltX: 90 }],
    };
    const selection = (document: typeof original) =>
      connectedPartComponent(document.imported, document.bricks, [importedId]);
    const intactSelection = new Set([importedId, pinned.id, middle.id]);
    const fullSelection = new Set([importedId, pinned.id, middle.id, upper.id]);

    expect(imported.resources["parts/2780.dat"]).toBeUndefined();
    expect(activeNativeBrickConnections(imported, importedId, originalBricks)).toEqual([pinned.id]);
    expect(selection(original)).toEqual(fullSelection);
    expect(activeNativeBrickConnections(imported, importedId, moved.bricks)).toEqual([pinned.id]);
    expect(selection(moved)).toEqual(intactSelection);

    const history = commit(createHistory(original), moved);
    const undone = undo(history);
    expect(undone.document).toBe(original);
    expect(selection(undone.document)).toEqual(fullSelection);

    const redone = redo(undone);
    expect(redone.document).toBe(moved);
    expect(selection(redone.document)).toEqual(intactSelection);
    expect(redone.document.imported?.resources["parts/2780.dat"]).toBeUndefined();
  });

  it("keeps meshless pin-bore selection correct across repeated rotation undo and redo", () => {
    const imported = connectionFixture(partLine("2780"));
    const importedId = imported.instances[0].id;
    delete imported.resources["parts/2780.dat"];
    imported.instances[0] = {
      ...imported.instances[0],
      matrix: affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0)),
    };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Repeated meshless pin-bore history"),
      imported,
      bricks: [nativePin],
    };
    const documents = [
      original,
      ...[90, 0, 90, 0].map(tiltX => ({
        ...original,
        bricks: [{ ...nativePin, tiltX }],
      })),
    ];
    const selection = (document: typeof documents[number]) =>
      connectedPartComponent(document.imported, document.bricks, [importedId]);
    const expected = [
      new Set([importedId, nativePin.id]),
      new Set([importedId]),
      new Set([importedId, nativePin.id]),
      new Set([importedId]),
      new Set([importedId, nativePin.id]),
    ];
    const expectDocumentSelection = (
      document: typeof documents[number],
      value: Set<string>,
      connected: boolean,
    ) => {
      expect(selection(document)).toEqual(value);
      expect(connectedPartComponent(document.imported, document.bricks, [nativePin.id])).toEqual(
        connected ? value : new Set([nativePin.id]),
      );
    };
    let history = createHistory(documents[0]);

    expect(imported.resources["parts/2780.dat"]).toBeUndefined();
    expectDocumentSelection(documents[0], expected[0], true);
    for (let index = 1; index < documents.length; index++) {
      history = commit(history, documents[index]);
      expectDocumentSelection(history.document, expected[index], index % 2 === 0);
      expect(history.document.imported?.resources["parts/2780.dat"]).toBeUndefined();
    }

    for (let index = documents.length - 2; index >= 0; index--) {
      history = undo(history);
      expect(history.document).toBe(documents[index]);
      expectDocumentSelection(history.document, expected[index], index % 2 === 0);
      expect(history.document.imported?.resources["parts/2780.dat"]).toBeUndefined();
    }

    for (let index = 1; index < documents.length; index++) {
      history = redo(history);
      expect(history.document).toBe(documents[index]);
      expectDocumentSelection(history.document, expected[index], index % 2 === 0);
      expect(history.document.imported?.resources["parts/2780.dat"]).toBeUndefined();
    }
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
      { id: "native-axle-brick", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "nearby-incompatible", type: "brick-1x2", color: "#ffffff", x: 1, y: 0, z: 0, rotation: 0 },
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

    const document = {
      ...createEmptyDocument("Axle link without render geometry"),
      bricks,
      imported: {
        ...model,
        instances: model.instances.map(instance => ({
          ...instance,
          part: { ...instance.part, status: "missing" as const },
        })),
      },
    };
    const reopened = importInternal(exportInternal(document));
    const reopenedModel = reopened.imported!;
    const reopenedAxle = reopenedModel.instances[0];
    const expectedAssembly = new Set([reopenedAxle.id, "native-axle-brick"]);

    expect(reopenedModel.resources["parts/3705.dat"]).toBeUndefined();
    expect(reopenedAxle.part.status).toBe("missing");
    expect(connectedPartComponent(reopenedModel, reopened.bricks, [reopenedAxle.id]))
      .toEqual(expectedAssembly);
    expect(connectedPartComponent(reopenedModel, reopened.bricks, ["native-axle-brick"]))
      .toEqual(expectedAssembly);
    expect(connectedPartComponent(reopenedModel, reopened.bricks, ["nearby-incompatible"]))
      .toEqual(new Set(["nearby-incompatible"]));
  });

  it("keeps native axle receivers exclusive while allowing another receiver", () => {
    const fixture = connectionFixture(partLine("3705"));
    const axle = fixture.instances[0];
    const firstAxleMatrix = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    const secondAxleMatrix = firstAxleMatrix.clone();
    secondAxleMatrix.elements[12] += 100;
    const firstAxle = {
      ...axle,
      id: "first-imported-axle",
      sourceOccurrence: [1],
      matrix: affine(firstAxleMatrix),
    };
    const duplicateAxle = {
      ...axle,
      id: "duplicate-imported-axle",
      sourceOccurrence: [2],
      matrix: affine(firstAxleMatrix),
    };
    const separateAxle = {
      ...axle,
      id: "separate-imported-axle",
      sourceOccurrence: [3],
      matrix: affine(secondAxleMatrix),
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [duplicateAxle, separateAxle, firstAxle],
    };
    const bricks: Brick[] = [
      { id: "first-native-receiver", type: "brick-1x2", color: "#fff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-receiver", type: "brick-1x2", color: "#fff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toContain("first-native-receiver");
    expect(activeNativeBrickConnections(model, duplicateAxle.id, bricks)).not.toContain("first-native-receiver");
    expect(activeNativeBrickConnections(model, duplicateAxle.id, bricks)).not.toContain("second-native-receiver");
    expect(activeNativeBrickConnections(model, separateAxle.id, bricks)).toContain("second-native-receiver");
  });

  it("releases a native axle receiver when its imported owner is removed", () => {
    const fixture = connectionFixture([
      partLine("3705"),
      partLine("3705"),
    ].join("\n"));
    delete fixture.resources["parts/3705.dat"];
    const [sourceFirst, sourceSecond] = fixture.instances;
    const axleMatrix = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    const firstAxle = {
      ...sourceFirst,
      id: "first-imported-axle",
      matrix: affine(axleMatrix),
    };
    const remainingAxle = {
      ...sourceSecond,
      id: "remaining-imported-axle",
      matrix: affine(axleMatrix),
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [remainingAxle, firstAxle],
    };
    const bricks: Brick[] = [
      { id: "native-receiver", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toEqual(["native-receiver"]);
    expect(activeNativeBrickConnections(model, remainingAxle.id, bricks)).toEqual([]);
    expect(connectedPartComponent(model, bricks, [firstAxle.id]))
      .toEqual(new Set([firstAxle.id, "native-receiver"]));

    model.instances.splice(model.instances.findIndex(instance => instance.id === firstAxle.id), 1);

    expect(activeNativeBrickConnections(model, remainingAxle.id, bricks)).toEqual(["native-receiver"]);
    expect(connectedPartComponent(model, bricks, [remainingAxle.id]))
      .toEqual(new Set([remainingAxle.id, "native-receiver"]));
    expect(connectedPartComponent(model, bricks, ["native-receiver"]))
      .toEqual(new Set(["native-receiver", remainingAxle.id]));
  });

  it("restores axle ownership and connected selection after undoing deletion", () => {
    const fixture = connectionFixture([partLine("3705"), partLine("3705")].join("\n"));
    delete fixture.resources["parts/3705.dat"];
    const [sourceFirst, sourceSecond] = fixture.instances;
    const axleMatrix = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    const firstAxle = { ...sourceFirst, id: "first-imported-axle", matrix: affine(axleMatrix) };
    const nextAxle = { ...sourceSecond, id: "next-imported-axle", matrix: affine(axleMatrix) };
    const receiver: Brick = {
      id: "native-receiver", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Axle ownership history"),
      imported: { ...fixture, instances: [firstAxle, nextAxle] },
      bricks: [receiver],
    };
    const deleted = {
      ...original,
      imported: { ...original.imported!, edited: true, instances: [nextAxle] },
    };
    const history = commit(createHistory(original), deleted);
    const expectOwner = (document: typeof original, ownerId: string, inactiveId: string) => {
      expect(activeNativeBrickConnections(document.imported!, ownerId, document.bricks))
        .toContain(receiver.id);
      expect(activeNativeBrickConnections(document.imported!, inactiveId, document.bricks))
        .not.toContain(receiver.id);
      expect(connectedPartComponent(document.imported, document.bricks, [ownerId]))
        .toEqual(new Set([ownerId, receiver.id]));
      expect(connectedPartComponent(document.imported, document.bricks, [receiver.id]))
        .toEqual(new Set([receiver.id, ownerId]));
      expect(connectedPartComponent(document.imported, document.bricks, [inactiveId]))
        .toEqual(document.imported?.instances.some(instance => instance.id === inactiveId)
          ? new Set([inactiveId])
          : new Set());
    };

    expectOwner(original, firstAxle.id, nextAxle.id);
    expectOwner(history.document, nextAxle.id, firstAxle.id);

    const undone = undo(history);
    expect(undone.document).toBe(original);
    expectOwner(undone.document, firstAxle.id, nextAxle.id);

    const redone = redo(undone);
    expect(redone.document).toBe(deleted);
    expectOwner(redone.document, nextAxle.id, firstAxle.id);
  });

  it("transfers a native axle receiver when its imported owner moves away", () => {
    const fixture = connectionFixture([
      partLine("3705"),
      partLine("3705"),
    ].join("\n"));
    delete fixture.resources["parts/3705.dat"];
    const [sourceFirst, sourceSecond] = fixture.instances;
    const axleMatrix = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    const firstAxle = {
      ...sourceFirst,
      id: "first-imported-axle",
      matrix: affine(axleMatrix),
    };
    const nextAxle = {
      ...sourceSecond,
      id: "next-imported-axle",
      matrix: affine(axleMatrix),
    };
    const model: ImportedModel = {
      ...fixture,
      instances: [nextAxle, firstAxle],
    };
    const bricks: Brick[] = [
      { id: "native-receiver", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toEqual(["native-receiver"]);
    expect(activeNativeBrickConnections(model, nextAxle.id, bricks)).toEqual([]);
    expect(connectedPartComponent(model, bricks, [firstAxle.id]))
      .toEqual(new Set([firstAxle.id, "native-receiver"]));

    const movedMatrix = affine(axleMatrix.clone().setPosition(1000, 20, 0));
    for (let index = 0; index < firstAxle.matrix.length; index++) {
      firstAxle.matrix[index] = movedMatrix[index];
    }

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, nextAxle.id, bricks)).toEqual(["native-receiver"]);
    expect(connectedPartComponent(model, bricks, [firstAxle.id])).toEqual(new Set([firstAxle.id]));
    expect(connectedPartComponent(model, bricks, [nextAxle.id]))
      .toEqual(new Set([nextAxle.id, "native-receiver"]));
    expect(connectedPartComponent(model, bricks, ["native-receiver"]))
      .toEqual(new Set(["native-receiver", nextAxle.id]));
  });

  it("transfers native axle ownership when the receiver moves between stationary axles", () => {
    const fixture = connectionFixture([
      partLine("3705"),
      partLine("3705"),
      partLine("3705"),
    ].join("\n"));
    delete fixture.resources["parts/3705.dat"];
    const [sourceFirst, sourceFarther, sourceNearest] = fixture.instances;
    const axleMatrixAt = (x: number, y: number) =>
      affine(new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(x, y, 0));
    const firstAxle = {
      ...sourceFirst,
      id: "first-imported-axle",
      matrix: axleMatrixAt(-10, 20),
    };
    const fartherAxle = {
      ...sourceFarther,
      id: "farther-imported-axle",
      matrix: axleMatrixAt(90, 22),
    };
    const nearestAxle = {
      ...sourceNearest,
      id: "nearest-imported-axle",
      matrix: axleMatrixAt(90, 20.25),
    };
    const model: ImportedModel = { ...fixture, instances: [firstAxle, fartherAxle, nearestAxle] };
    const receiver: Brick = {
      id: "native-receiver", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const bricks = [receiver];

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toEqual([receiver.id]);
    expect(activeNativeBrickConnections(model, fartherAxle.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, nearestAxle.id, bricks)).toEqual([]);
    expect(connectedPartComponent(model, bricks, [firstAxle.id]))
      .toEqual(new Set([firstAxle.id, receiver.id]));
    expect(connectedPartComponent(model, bricks, [fartherAxle.id])).toEqual(new Set([fartherAxle.id]));
    expect(connectedPartComponent(model, bricks, [nearestAxle.id])).toEqual(new Set([nearestAxle.id]));

    Object.assign(receiver, { x: 5 });

    expect(activeNativeBrickConnections(model, firstAxle.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, fartherAxle.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, nearestAxle.id, bricks)).toEqual([receiver.id]);
    expect(connectedPartComponent(model, bricks, [firstAxle.id])).toEqual(new Set([firstAxle.id]));
    expect(connectedPartComponent(model, bricks, [fartherAxle.id])).toEqual(new Set([fartherAxle.id]));
    expect(connectedPartComponent(model, bricks, [nearestAxle.id]))
      .toEqual(new Set([nearestAxle.id, receiver.id]));
    expect(connectedPartComponent(model, bricks, [receiver.id]))
      .toEqual(new Set([receiver.id, nearestAxle.id]));
  });

  it("keeps native axle ownership stable after reordering and reopening the model", () => {
    const fixture = connectionFixture([
      partLine("3705"),
      partLine("3705"),
      partLine("3705"),
    ].join("\n"));
    delete fixture.resources["parts/3705.dat"];
    const [sourceFirst, sourceDuplicate, sourceSeparate] = fixture.instances;
    const firstAxleMatrix = new Matrix4().makeRotationZ(-Math.PI / 2).setPosition(-10, 20, 0);
    const separateAxleMatrix = firstAxleMatrix.clone();
    separateAxleMatrix.elements[12] += 100;
    const firstAxle = {
      ...sourceFirst,
      id: "first-imported-axle",
      matrix: affine(firstAxleMatrix),
      part: { ...sourceFirst.part, status: "missing" as const },
    };
    const duplicateAxle = {
      ...sourceDuplicate,
      id: "duplicate-imported-axle",
      matrix: affine(firstAxleMatrix),
      part: { ...sourceDuplicate.part, status: "missing" as const },
    };
    const separateAxle = {
      ...sourceSeparate,
      id: "separate-imported-axle",
      matrix: affine(separateAxleMatrix),
      part: { ...sourceSeparate.part, status: "missing" as const },
    };
    const reordered: ImportedModel = {
      ...fixture,
      instances: [duplicateAxle, separateAxle, firstAxle],
    };
    const bricks: Brick[] = [
      { id: "first-native-receiver", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-receiver", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    const reopened = importInternal(exportInternal({
      ...createEmptyDocument("Axle ownership"),
      bricks,
      imported: reordered,
    }));
    const reopenedModel = reopened.imported!;
    const reopenedFirst = reopenedModel.instances.find(instance => instance.sourceOccurrence?.[0] === 0)!;
    const reopenedDuplicate = reopenedModel.instances.find(instance => instance.sourceOccurrence?.[0] === 1)!;
    const reopenedSeparate = reopenedModel.instances.find(instance => instance.sourceOccurrence?.[0] === 2)!;
    const cases = [
      { model: reordered, first: firstAxle, duplicate: duplicateAxle, separate: separateAxle },
      {
        model: { ...reordered, instances: [separateAxle, firstAxle, duplicateAxle] },
        first: firstAxle,
        duplicate: duplicateAxle,
        separate: separateAxle,
      },
      {
        model: reopenedModel,
        first: reopenedFirst,
        duplicate: reopenedDuplicate,
        separate: reopenedSeparate,
      },
    ];

    for (const testCase of cases) {
      const { model, first, duplicate, separate } = testCase;
      expect(activeNativeBrickConnections(model, first.id, bricks)).toContain("first-native-receiver");
      expect(activeNativeBrickConnections(model, duplicate.id, bricks)).not.toContain("first-native-receiver");
      expect(activeNativeBrickConnections(model, duplicate.id, bricks)).not.toContain("second-native-receiver");
      expect(activeNativeBrickConnections(model, separate.id, bricks)).toContain("second-native-receiver");
      expect(connectedPartComponent(model, bricks, [first.id]))
        .toEqual(new Set([first.id, "first-native-receiver"]));
      expect(connectedPartComponent(model, bricks, [duplicate.id])).toEqual(new Set([duplicate.id]));
      expect(connectedPartComponent(model, bricks, [separate.id]))
        .toEqual(new Set([separate.id, "second-native-receiver"]));
    }
  });

  it("uses stable IDs for exclusive pin-bore ownership without source positions", () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const nearbyPinMatrix = pinMatrix.clone();
    nearbyPinMatrix.elements[12] += 1;
    const availablePinMatrix = pinMatrix.clone();
    availablePinMatrix.elements[12] += 100;
    const fixture = connectionFixture([
      partLine("2780"),
      partLine("2780"),
      partLine("2780"),
      partLine("2780"),
    ].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [sourceFirstPin, sourceDuplicatePin, sourceNearbyPin, sourceAvailablePin] = fixture.instances;
    const withoutSourceOccurrence = (instance: typeof sourceFirstPin, id: string) => {
      const { sourceOccurrence: _sourceOccurrence, ...legacyPin } = instance;
      return { ...legacyPin, id };
    };
    const firstPin = {
      ...withoutSourceOccurrence(sourceFirstPin, "legacy-pin-a"),
      matrix: affine(pinMatrix),
    };
    const duplicatePin = {
      ...withoutSourceOccurrence(sourceDuplicatePin, "legacy-pin-b"),
      matrix: affine(pinMatrix),
    };
    const nearbyPin = {
      ...withoutSourceOccurrence(sourceNearbyPin, "legacy-pin-nearby"),
      matrix: affine(nearbyPinMatrix),
    };
    const availablePin = {
      ...withoutSourceOccurrence(sourceAvailablePin, "legacy-pin-available"),
      matrix: affine(availablePinMatrix),
    };
    const makeModel = (instances: typeof fixture.instances): ImportedModel => ({
      ...fixture,
      instances,
    });
    const reordered = makeModel([duplicatePin, availablePin, nearbyPin, firstPin]);
    const stableOrder = makeModel([firstPin, duplicatePin, nearbyPin, availablePin]);
    const bricks: Brick[] = [
      { id: "first-native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-pin", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    const savedLegacyModel: ImportedModel = {
      ...reordered,
      instances: reordered.instances.map(instance => ({
        ...instance,
        part: { ...instance.part, status: "missing" as const },
      })),
    };
    const reopened = importInternal(exportInternal({
      ...createEmptyDocument("Legacy pin ownership"),
      bricks,
      imported: savedLegacyModel,
    })).imported!;
    expect(reopened.instances.map(instance => instance.id)).toEqual(
      reordered.instances.map(instance => instance.id),
    );

    for (const model of [reordered, stableOrder, reopened]) {
      expect(model.instances.every(instance => instance.sourceOccurrence === undefined)).toBe(true);
      const pins = [firstPin, duplicatePin, nearbyPin, availablePin];
      const ownership = (nativeBricks: Brick[]) => new Map(pins.map(pin => [
        pin.id,
        activeNativeBrickConnections(model, pin.id, nativeBricks),
      ]));
      const forwardOwnership = ownership(bricks);
      const reverseOwnership = ownership([...bricks].reverse());

      expect(reverseOwnership).toEqual(forwardOwnership);
      expect(forwardOwnership.get(firstPin.id)).toEqual(["first-native-pin"]);
      expect(forwardOwnership.get(duplicatePin.id)).toEqual([]);
      expect(forwardOwnership.get(nearbyPin.id)).toEqual([]);
      expect(forwardOwnership.get(availablePin.id)).toEqual(["second-native-pin"]);
      for (const nativeId of ["first-native-pin", "second-native-pin"]) {
        expect(pins.filter(pin => forwardOwnership.get(pin.id)?.includes(nativeId))).toHaveLength(1);
      }

      expect(connectedPartComponent(model, bricks, [firstPin.id]))
        .toEqual(new Set([firstPin.id, "first-native-pin"]));
      expect(connectedPartComponent(model, bricks, [duplicatePin.id])).toEqual(new Set([duplicatePin.id]));
      expect(connectedPartComponent(model, bricks, [nearbyPin.id])).toEqual(new Set([nearbyPin.id]));
      expect(connectedPartComponent(model, bricks, [availablePin.id]))
        .toEqual(new Set([availablePin.id, "second-native-pin"]));
    }
  });

  it("keeps pin-bore ownership stable when native bricks are reordered", () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [sourceFirstPin, sourceSecondPin] = fixture.instances;
    const withoutSourceOccurrence = (instance: typeof sourceFirstPin, id: string) => {
      const { sourceOccurrence: _sourceOccurrence, ...legacyPin } = instance;
      return { ...legacyPin, id, matrix: affine(pinMatrix) };
    };
    const firstPin = withoutSourceOccurrence(sourceFirstPin, "legacy-pin-a");
    const secondPin = withoutSourceOccurrence(sourceSecondPin, "legacy-pin-b");
    const model: ImportedModel = { ...fixture, instances: [secondPin, firstPin] };
    const bricks: Brick[] = [
      { id: "native-pin-a", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-pin-b", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
    ];
    const ownership = (nativeBricks: Brick[]) => new Map(
      [firstPin, secondPin].map(pin => [
        pin.id,
        activeNativeBrickConnections(model, pin.id, nativeBricks),
      ]),
    );
    const forwardOwnership = ownership(bricks);
    const reverseOwnership = ownership([...bricks].reverse());

    expect(reverseOwnership).toEqual(forwardOwnership);
    for (const nativeBrick of bricks) {
      expect([firstPin, secondPin].filter(pin =>
        forwardOwnership.get(pin.id)?.includes(nativeBrick.id),
      )).toHaveLength(1);
    }
  });

  it("keeps pin-bore ownership stable after reordering and reopening the model", () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const nearbyPinMatrix = pinMatrix.clone();
    nearbyPinMatrix.elements[12] += 1;
    const availablePinMatrix = pinMatrix.clone();
    availablePinMatrix.elements[12] += 100;
    const sourceLine = (matrix: Matrix4) => {
      const m = affine(matrix);
      return `1 4 ${m[3]} ${m[7]} ${m[11]} ${m[0]} ${m[1]} ${m[2]} ${m[4]} ${m[5]} ${m[6]} ${m[8]} ${m[9]} ${m[10]} 2780.dat`;
    };
    const fixture = connectionFixture([
      sourceLine(pinMatrix),
      sourceLine(pinMatrix),
      sourceLine(nearbyPinMatrix),
      sourceLine(availablePinMatrix),
    ].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [firstSourcePin, duplicateSourcePin, nearbySourcePin, availableSourcePin] = fixture.instances;
    const firstPin = { ...firstSourcePin, id: "first-imported-pin" };
    const duplicatePin = { ...duplicateSourcePin, id: "duplicate-imported-pin" };
    const nearbyPin = { ...nearbySourcePin, id: "nearby-imported-pin" };
    const availablePin = { ...availableSourcePin, id: "available-imported-pin" };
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
    const mpdDocument = {
      ...createEmptyDocument("Pin-bore ownership MPD"),
      bricks,
      imported: serializableModel,
    };
    const mpdText = new TextDecoder().decode(exportMPD(mpdDocument));
    const parsedMPD = parseLDraw(mpdText);
    const reopenedMPD: ImportedModel = {
      ...serializableModel,
      format: "mpd",
      sourceName: "pin-bore-ownership.mpd",
      sourceText: mpdText,
      originalBytes: [...new TextEncoder().encode(mpdText)],
      ...parsedMPD,
    };
    const mpdPinByOccurrence = (occurrence: number) => reopenedMPD.instances.find(
      instance => instance.sourceOccurrence?.[0] === occurrence,
    )!;
    const reopenedFirstPin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 0)!;
    const reopenedDuplicatePin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 1)!;
    const reopenedNearbyPin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 2)!;
    const reopenedAvailablePin = reopened.instances.find(instance => instance.sourceOccurrence?.[0] === 3)!;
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
      {
        model: reopenedMPD,
        first: mpdPinByOccurrence(0),
        duplicate: mpdPinByOccurrence(1),
        nearby: mpdPinByOccurrence(2),
        available: mpdPinByOccurrence(3),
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

  it("keeps pin-bore ownership stable in repeated nested MPD and instruction exports", () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const nearbyPinMatrix = pinMatrix.clone();
    nearbyPinMatrix.elements[12] += 1;
    const availablePinMatrix = pinMatrix.clone();
    availablePinMatrix.elements[12] += 100;
    const sourceLine = (matrix: Matrix4) => {
      const m = affine(matrix);
      return `1 4 ${m[3]} ${m[7]} ${m[11]} ${m[0]} ${m[1]} ${m[2]} ${m[4]} ${m[5]} ${m[6]} ${m[8]} ${m[9]} ${m[10]} 2780.dat`;
    };
    const reference = (name: string, x: number) =>
      `1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
    const sourceText = [
      "0 FILE main.ldr",
      reference("outer.ldr", 0),
      reference("outer.ldr", 1000),
      "0 FILE outer.ldr",
      reference("pins.ldr", 0),
      reference("pins.ldr", 400),
      "0 FILE pins.ldr",
      sourceLine(pinMatrix),
      sourceLine(pinMatrix),
      sourceLine(nearbyPinMatrix),
      sourceLine(availablePinMatrix),
    ].join("\n");
    const resourceFixture = connectionFixture(partLine("2780"));
    delete resourceFixture.resources["parts/2780.dat"];
    const parsed = parseLDraw(sourceText);
    const model: ImportedModel = {
      ...resourceFixture,
      format: "mpd",
      sourceName: "nested-pin-ownership.mpd",
      sourceText,
      originalBytes: [...new TextEncoder().encode(sourceText)],
      ...parsed,
      instances: parsed.instances.map(instance => ({
        ...instance,
        part: { ...instance.part, status: "missing" as const },
      })),
    };
    const groupOffsets = [0, 400, 1000, 1400];
    const bricks: Brick[] = groupOffsets.flatMap(offset => [
      { id: `native-pin-${offset}`, type: "brick-1x2", color: "#ffffff", x: offset / 20, y: 0, z: 0, rotation: 0 },
      { id: `native-pin-${offset + 100}`, type: "brick-1x2", color: "#ffffff", x: (offset + 100) / 20, y: 0, z: 0, rotation: 0 },
    ]);
    const occurrenceKey = (instance: ImportedModel["instances"][number]) =>
      instance.sourceOccurrence!.join("/");
    const pinAt = (candidate: ImportedModel, outer: number, nested: number, leaf: number) =>
      candidate.instances.find(instance =>
        instance.sourceOccurrence?.[0] === outer &&
        instance.sourceOccurrence?.[1] === nested &&
        instance.sourceOccurrence?.[2] === leaf,
      )!;
    const selectionSignature = (
      candidate: ImportedModel,
      pin: ImportedModel["instances"][number],
      nativeBricks: Brick[],
    ) => [...connectedPartComponent(candidate, nativeBricks, [pin.id])].map(id => {
        const imported = candidate.instances.find(instance => instance.id === id);
        return imported ? `part:${occurrenceKey(imported)}` : `brick:${id}`;
      }).sort();
    const ownershipAndSelection = (
      candidate: ImportedModel,
      nativeBricks: Brick[] = bricks,
    ) => groupOffsets.map((offset, groupIndex) => {
      const outer = groupIndex < 2 ? 0 : 1;
      const nested = groupIndex % 2;
      const first = pinAt(candidate, outer, nested, 0);
      const duplicate = pinAt(candidate, outer, nested, 1);
      const nearby = pinAt(candidate, outer, nested, 2);
      const available = pinAt(candidate, outer, nested, 3);
      const firstNative = `native-pin-${offset}`;
      const availableNative = `native-pin-${offset + 100}`;
      expect(activeNativeBrickConnections(candidate, first.id, nativeBricks)).toEqual([firstNative]);
      expect(activeNativeBrickConnections(candidate, duplicate.id, nativeBricks)).toEqual([]);
      expect(activeNativeBrickConnections(candidate, nearby.id, nativeBricks)).toEqual([]);
      expect(activeNativeBrickConnections(candidate, available.id, nativeBricks)).toEqual([availableNative]);
      expect(connectedPartComponent(candidate, nativeBricks, [first.id]))
        .toEqual(new Set([first.id, firstNative]));
      expect(connectedPartComponent(candidate, nativeBricks, [duplicate.id])).toEqual(new Set([duplicate.id]));
      expect(connectedPartComponent(candidate, nativeBricks, [nearby.id])).toEqual(new Set([nearby.id]));
      expect(connectedPartComponent(candidate, nativeBricks, [available.id]))
        .toEqual(new Set([available.id, availableNative]));
      return [first, duplicate, nearby, available].map(pin => ({
        occurrence: occurrenceKey(pin),
        owner: activeNativeBrickConnections(candidate, pin.id, nativeBricks),
        selection: selectionSignature(candidate, pin, nativeBricks),
      }));
    });

    const before = ownershipAndSelection(model);
    expect(ownershipAndSelection(model, [...bricks].reverse())).toEqual(before);
    expect(ownershipAndSelection(model, [...bricks].sort((a, b) => a.id.localeCompare(b.id)))).toEqual(before);
    const mpdDocument = {
      ...createEmptyDocument("Nested pin-bore ownership"),
      bricks,
      imported: model,
    };
    const reopenedJson = importInternal(exportInternal(mpdDocument)).imported!;
    expect(ownershipAndSelection(reopenedJson)).toEqual(before);

    const mpdText = new TextDecoder().decode(exportMPD(mpdDocument));
    const reopenedMPD: ImportedModel = {
      ...model,
      sourceName: "nested-pin-ownership.mpd",
      sourceText: mpdText,
      originalBytes: [...new TextEncoder().encode(mpdText)],
      ...parseLDraw(mpdText),
    };

    expect(Math.max(...model.instances.map(instance => instance.sourceOccurrence!.length))).toBe(3);
    expect(ownershipAndSelection(reopenedMPD)).toEqual(before);

    const instructionDocument = {
      ...mpdDocument,
      instructions: {
        version: 1 as const,
        edited: true,
        source: "manual" as const,
        warnings: [],
        steps: groupOffsets.map((offset, index) => ({
          id: `group-${index}`,
          title: `Group ${index + 1}`,
          notes: "",
          partIds: [
            ...model.instances.filter(instance =>
              instance.sourceOccurrence?.[0] === (index < 2 ? 0 : 1) &&
              instance.sourceOccurrence?.[1] === index % 2,
            ).map(instance => instance.id),
            ...bricks.filter(brick => brick.x === offset / 20 || brick.x === (offset + 100) / 20)
              .map(brick => brick.id),
          ],
        })),
      },
    };
    const instructionText = new TextDecoder().decode(exportInstructionMPD(instructionDocument));
    expect(instructionText.match(/^0 FILE brickbuilder-/gm)?.length ?? 0).toBeGreaterThan(1);
    const reopenedInstructions: ImportedModel = {
      ...model,
      sourceName: "nested-pin-instructions.mpd",
      sourceText: instructionText,
      originalBytes: [...new TextEncoder().encode(instructionText)],
      ...parseLDraw(instructionText),
    };
    const sourceOccurrenceByPosition = (candidate: ImportedModel) => {
      const counts = new Map<number, number>();
      return new Map(candidate.instances.map(instance => {
        const x = Math.round(instance.matrix[3]);
        const ordinal = counts.get(x) ?? 0;
        counts.set(x, ordinal + 1);
        return [instance.id, `x:${x}:${ordinal}`];
      }));
    };
    const stableOwnershipAndSelection = (candidate: ImportedModel) => {
      const occurrenceLabels = sourceOccurrenceByPosition(candidate);
      // Generated instruction sections change numeric LDraw line-index paths.
      // World position plus source-order ordinal keeps each source occurrence identifiable.
      const stableSelectionSignature = (pin: ImportedModel["instances"][number]) =>
        [...connectedPartComponent(candidate, bricks, [pin.id])].map(id => {
          const imported = occurrenceLabels.get(id);
          return imported ? `part:${imported}` : `brick:${id}`;
        }).sort();
      return groupOffsets.flatMap(offset => {
        const at = (x: number, ordinal = 0) => candidate.instances
          .filter(instance => Math.round(instance.matrix[3]) === x)[ordinal];
        const pins = [at(offset), at(offset, 1), at(offset + 1), at(offset + 100)];
        expect(pins.every(Boolean)).toBe(true);
        const expectedOwners = [
          [`native-pin-${offset}`],
          [],
          [],
          [`native-pin-${offset + 100}`],
        ];
        return pins.map((pin, index) => {
          const owner = activeNativeBrickConnections(candidate, pin.id, bricks);
          expect(owner).toEqual(expectedOwners[index]);
          return {
            occurrence: occurrenceLabels.get(pin.id),
            owner,
            selection: stableSelectionSignature(pin),
          };
        });
      });
    };
    expect(stableOwnershipAndSelection(reopenedInstructions)).toEqual(stableOwnershipAndSelection(model));
  });

  it("preserves pin ownership after deleting one pin from a repeated nested MPD occurrence", () => {
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const nearbyPinMatrix = pinMatrix.clone();
    nearbyPinMatrix.elements[12] += 1;
    const availablePinMatrix = pinMatrix.clone();
    availablePinMatrix.elements[12] += 100;
    const sourceLine = (matrix: Matrix4) => {
      const m = affine(matrix);
      return `1 4 ${m[3]} ${m[7]} ${m[11]} ${m[0]} ${m[1]} ${m[2]} ${m[4]} ${m[5]} ${m[6]} ${m[8]} ${m[9]} ${m[10]} 2780.dat`;
    };
    const reference = (name: string, x: number) =>
      `1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 ${name}`;
    const sourceText = [
      "0 FILE main.ldr",
      reference("outer.ldr", 0),
      reference("outer.ldr", 1000),
      "0 FILE outer.ldr",
      reference("pins.ldr", 0),
      reference("pins.ldr", 400),
      "0 FILE pins.ldr",
      sourceLine(pinMatrix),
      sourceLine(pinMatrix),
      sourceLine(nearbyPinMatrix),
      sourceLine(availablePinMatrix),
    ].join("\n");
    const fixture = connectionFixture(sourceText);
    delete fixture.resources["parts/2780.dat"];
    fixture.format = "mpd";
    const [removed, surviving] = fixture.instances;
    const bricks: Brick[] = [0, 400, 1000, 1400].flatMap(offset => [
      { id: `native-pin-${offset}`, type: "brick-1x2", color: "#ffffff", x: offset / 20, y: 0, z: 0, rotation: 0 },
      { id: `native-pin-${offset + 100}`, type: "brick-1x2", color: "#ffffff", x: (offset + 100) / 20, y: 0, z: 0, rotation: 0 },
    ]);
    const model: ImportedModel = { ...fixture };
    expect(removed.sourceOccurrence).toEqual([0, 0, 0]);
    expect(surviving.sourceOccurrence).toEqual([0, 0, 1]);
    expect(activeNativeBrickConnections(model, removed.id, bricks)).toEqual(["native-pin-0"]);
    expect(activeNativeBrickConnections(model, surviving.id, bricks)).toEqual([]);

    model.instances = model.instances.filter(instance => instance.id !== removed.id);
    const mpdText = new TextDecoder().decode(exportMPD({
      ...createEmptyDocument("Nested pin removal"),
      bricks,
      imported: model,
    }));
    const reopenedMPD: ImportedModel = {
      ...model,
      sourceName: "nested-pin-removal.mpd",
      sourceText: mpdText,
      originalBytes: [...new TextEncoder().encode(mpdText)],
      ...parseLDraw(mpdText),
    };
    const pinsAt = (offset: number) => reopenedMPD.instances.filter(instance =>
      Math.abs(instance.matrix[3] - offset) < 1e-6,
    );
    const remainingAtRemovedBranch = pinsAt(0);
    expect(remainingAtRemovedBranch).toHaveLength(1);
    const replacementOwner = remainingAtRemovedBranch[0];
    expect(replacementOwner.reference).toBe("2780.dat");
    expect(activeNativeBrickConnections(reopenedMPD, replacementOwner.id, bricks))
      .toEqual(["native-pin-0"]);
    expect(connectedPartComponent(reopenedMPD, bricks, [replacementOwner.id]))
      .toEqual(new Set([replacementOwner.id, "native-pin-0"]));

    for (const offset of [400, 1000, 1400]) {
      const branchPins = pinsAt(offset);
      expect(branchPins).toHaveLength(2);
      const owners = branchPins.filter(pin =>
        activeNativeBrickConnections(reopenedMPD, pin.id, bricks).includes(`native-pin-${offset}`),
      );
      expect(owners).toHaveLength(1);
      expect(connectedPartComponent(reopenedMPD, bricks, [owners[0].id]))
        .toEqual(new Set([owners[0].id, `native-pin-${offset}`]));
      expect(branchPins.filter(pin => pin.id !== owners[0].id).every(pin =>
        !connectedPartComponent(reopenedMPD, bricks, [owners[0].id]).has(pin.id),
      )).toBe(true);
    }

    for (const offset of [0, 400, 1000, 1400]) {
      const nearbyPin = pinsAt(offset + 1)[0];
      const availablePin = pinsAt(offset + 100)[0];
      expect(nearbyPin).toBeDefined();
      expect(availablePin).toBeDefined();
      expect(activeNativeBrickConnections(reopenedMPD, nearbyPin.id, bricks)).toEqual([]);
      expect(connectedPartComponent(reopenedMPD, bricks, [nearbyPin.id]))
        .toEqual(new Set([nearbyPin.id]));
      expect(activeNativeBrickConnections(reopenedMPD, availablePin.id, bricks))
        .toEqual([`native-pin-${offset + 100}`]);
      expect(connectedPartComponent(reopenedMPD, bricks, [availablePin.id]))
        .toEqual(new Set([availablePin.id, `native-pin-${offset + 100}`]));
    }
    expect(reopenedMPD.instances.some(instance => instance.id === removed.id)).toBe(false);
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

  it("restores pin ownership when undoing deletion of its active occurrence", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [sourceFirstPin, sourceNextPin] = fixture.instances;
    const pinMatrix = affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0));
    const firstPin = { ...sourceFirstPin, id: "first-imported-pin", matrix: pinMatrix };
    const nextPin = { ...sourceNextPin, id: "next-imported-pin", matrix: pinMatrix };
    const imported: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Pin deletion history"),
      imported,
      bricks: [nativePin],
    };
    const removed = editImported(original, firstPin.id, () => null);
    const history = commit(createHistory(original), removed);

    const expectOwner = (
      document: typeof original,
      ownerId: string,
      inactiveId: string,
    ) => {
      expect(activeNativeBrickConnections(document.imported!, ownerId, document.bricks))
        .toContain(nativePin.id);
      expect(activeNativeBrickConnections(document.imported!, inactiveId, document.bricks))
        .not.toContain(nativePin.id);
      expect(connectedPartComponent(document.imported, document.bricks, [ownerId]))
        .toEqual(new Set([ownerId, nativePin.id]));
      expect(connectedPartComponent(document.imported, document.bricks, [inactiveId]))
        .toEqual(document.imported?.instances.some(instance => instance.id === inactiveId)
          ? new Set([inactiveId])
          : new Set());
      expect(connectedPartComponent(document.imported, document.bricks, [nativePin.id]))
        .toEqual(new Set([nativePin.id, ownerId]));
    };

    expectOwner(original, firstPin.id, nextPin.id);
    expectOwner(history.document, nextPin.id, firstPin.id);

    const undone = undo(history);
    expect(undone.document).toBe(original);
    expectOwner(undone.document, firstPin.id, nextPin.id);

    const redone = redo(undone);
    expect(redone.document).toBe(removed);
    expectOwner(redone.document, nextPin.id, firstPin.id);
  });

  it("reassigns exclusive pin-bore ownership after a native brick is removed", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const [sourceFirstPin, sourceNextPin] = fixture.instances;
    const withoutSourceOccurrence = (instance: typeof sourceFirstPin, id: string) => {
      const { sourceOccurrence: _sourceOccurrence, ...legacyPin } = instance;
      return { ...legacyPin, id, matrix: affine(pinMatrix) };
    };
    const firstPin = withoutSourceOccurrence(sourceFirstPin, "legacy-pin-a");
    const nextPin = withoutSourceOccurrence(sourceNextPin, "legacy-pin-b");
    const model: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const bricks: Brick[] = [
      { id: "native-pin-a", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-pin-b", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
    ];

    const initialOwners = [firstPin, nextPin].flatMap(pin =>
      activeNativeBrickConnections(model, pin.id, bricks).map(nativeId => [pin.id, nativeId]),
    );
    expect(initialOwners).toHaveLength(2);
    expect(new Set(initialOwners.map(([, nativeId]) => nativeId))).toEqual(
      new Set(["native-pin-a", "native-pin-b"]),
    );

    bricks.splice(bricks.findIndex(brick => brick.id === "native-pin-a"), 1);

    const remainingOwners = [firstPin, nextPin].flatMap(pin =>
      activeNativeBrickConnections(model, pin.id, bricks).map(nativeId => [pin.id, nativeId]),
    );
    expect(remainingOwners).toHaveLength(1);
    expect(remainingOwners[0][1]).toBe("native-pin-b");
    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toEqual(["native-pin-b"]);
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).toEqual([]);
    expect(connectedPartComponent(model, bricks, [firstPin.id]))
      .toEqual(new Set([firstPin.id, "native-pin-b"]));
    expect(connectedPartComponent(model, bricks, [nextPin.id])).toEqual(new Set([nextPin.id]));
  });

  it("keeps the remaining pin connected after MPD removal and reopening", () => {
    const pinMatrix = (x: number, colorCode: string) => {
      const matrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0);
      const m = affine(matrix);
      return `1 ${colorCode} ${m[3]} ${m[7]} ${m[11]} ${m[0]} ${m[1]} ${m[2]} ${m[4]} ${m[5]} ${m[6]} ${m[8]} ${m[9]} ${m[10]} 2780.dat`;
    };
    const sourceText = [
      "0 FILE main.ldr",
      pinMatrix(0, "14"),
      pinMatrix(0, "4"),
      pinMatrix(1, "2"),
      pinMatrix(100, "1"),
    ].join("\n");
    const fixture = connectionFixture(sourceText);
    delete fixture.resources["parts/2780.dat"];
    fixture.format = "mpd";
    fixture.edited = true;
    const [owner, remaining, nearby, available] = fixture.instances;
    const model: ImportedModel = { ...fixture, instances: [owner, remaining, nearby, available] };
    const bricks: Brick[] = [
      { id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "second-native-pin", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, owner.id, bricks)).toContain("native-pin");
    expect(activeNativeBrickConnections(model, remaining.id, bricks)).not.toContain("native-pin");
    expect(activeNativeBrickConnections(model, nearby.id, bricks)).not.toContain("native-pin");

    model.instances.splice(model.instances.findIndex(instance => instance.id === owner.id), 1);
    const mpdText = new TextDecoder().decode(exportMPD({
      ...createEmptyDocument("Pin owner removal"),
      bricks,
      imported: model,
    }));
    const reopenedMPD: ImportedModel = {
      ...model,
      sourceName: "pin-owner-removal.mpd",
      sourceText: mpdText,
      originalBytes: [...new TextEncoder().encode(mpdText)],
      ...parseLDraw(mpdText),
    };
    const reopenedPins = reopenedMPD.instances.filter(instance => instance.reference === "2780.dat");
    const reopenedRemaining = reopenedPins.find(instance => instance.colorCode === "4")!;
    const reopenedNearby = reopenedPins.find(instance => instance.colorCode === "2")!;
    const reopenedAvailable = reopenedPins.find(instance => instance.colorCode === "1")!;

    expect(reopenedPins).toHaveLength(3);
    expect(reopenedPins.some(instance => instance.colorCode === "14")).toBe(false);
    expect(activeNativeBrickConnections(reopenedMPD, reopenedRemaining.id, bricks)).toContain("native-pin");
    expect(activeNativeBrickConnections(reopenedMPD, reopenedNearby.id, bricks)).not.toContain("native-pin");
    expect(activeNativeBrickConnections(reopenedMPD, reopenedAvailable.id, bricks)).toContain("second-native-pin");
    expect(connectedPartComponent(reopenedMPD, bricks, [reopenedRemaining.id]))
      .toEqual(new Set([reopenedRemaining.id, "native-pin"]));
    expect(connectedPartComponent(reopenedMPD, bricks, [reopenedNearby.id]))
      .toEqual(new Set([reopenedNearby.id]));
    expect(connectedPartComponent(reopenedMPD, bricks, [reopenedAvailable.id]))
      .toEqual(new Set([reopenedAvailable.id, "second-native-pin"]));
    expect(reopenedMPD.instances.some(instance => instance.id === owner.id)).toBe(false);

    // Editing a surviving occurrence after reopening must not make the next
    // structured MPD export restore the removed owner or absorb nearby parts.
    reopenedRemaining.colorCode = "14";
    const secondMpdText = new TextDecoder().decode(exportMPD({
      ...createEmptyDocument("Pin owner removal second save"),
      bricks,
      imported: reopenedMPD,
    }));
    const parsedSecondMPD = parseLDraw(secondMpdText);
    const reopenedSecondMPD: ImportedModel = {
      ...reopenedMPD,
      sourceName: "pin-owner-removal-second-save.mpd",
      sourceText: secondMpdText,
      originalBytes: [...new TextEncoder().encode(secondMpdText)],
      ...parsedSecondMPD,
    };
    const secondSavePins = reopenedSecondMPD.instances.filter(instance => instance.reference === "2780.dat");
    const secondSaveRemaining = secondSavePins.find(instance => instance.colorCode === "14")!;
    const secondSaveNearby = secondSavePins.find(instance => instance.colorCode === "2")!;
    const secondSaveAvailable = secondSavePins.find(instance => instance.colorCode === "1")!;

    expect(secondSavePins).toHaveLength(3);
    expect(activeNativeBrickConnections(reopenedSecondMPD, secondSaveRemaining.id, bricks))
      .toContain("native-pin");
    expect(activeNativeBrickConnections(reopenedSecondMPD, secondSaveNearby.id, bricks))
      .not.toContain("native-pin");
    expect(activeNativeBrickConnections(reopenedSecondMPD, secondSaveAvailable.id, bricks))
      .toContain("second-native-pin");
    expect(connectedPartComponent(reopenedSecondMPD, bricks, [secondSaveRemaining.id]))
      .toEqual(new Set([secondSaveRemaining.id, "native-pin"]));
    expect(connectedPartComponent(reopenedSecondMPD, bricks, [secondSaveNearby.id]))
      .toEqual(new Set([secondSaveNearby.id]));
    expect(connectedPartComponent(reopenedSecondMPD, bricks, [secondSaveAvailable.id]))
      .toEqual(new Set([secondSaveAvailable.id, "second-native-pin"]));
  });

  it("transfers a meshless native pin connector when its imported owner moves away", () => {
    const fixture = connectionFixture(partLine("2780"));
    delete fixture.resources["parts/2780.dat"];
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

    expect(model.resources["parts/2780.dat"]).toBeUndefined();
    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toContain("native-pin");
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).not.toContain("native-pin");

    const movedMatrix = affine(pinMatrix.clone().setPosition(1000, 4, 0));
    for (let index = 0; index < firstPin.matrix.length; index++) {
      firstPin.matrix[index] = movedMatrix[index];
    }

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toEqual([]);
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).toContain("native-pin");
    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, "native-pin"]));
    expect(connectedPartComponent(model, bricks, ["native-pin"]))
      .toEqual(new Set(["native-pin", nextPin.id]));
  });

  it("preserves the transferred meshless pin owner after saving and reopening", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [sourceFirstPin, sourceNextPin] = fixture.instances;
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const firstPin = {
      ...sourceFirstPin,
      id: "first-imported-pin",
      matrix: affine(pinMatrix),
      part: { ...sourceFirstPin.part, status: "missing" as const },
    };
    const nextPin = {
      ...sourceNextPin,
      id: "next-imported-pin",
      matrix: affine(pinMatrix),
      part: { ...sourceNextPin.part, status: "missing" as const },
    };
    const model: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const bricks = [nativePin];

    expect(connectedPartComponent(model, bricks, [firstPin.id]))
      .toEqual(new Set([firstPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id])).toEqual(new Set([nextPin.id]));

    firstPin.matrix = affine(pinMatrix.clone().setPosition(1000, 4, 0));

    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nativePin.id]))
      .toEqual(new Set([nativePin.id, nextPin.id]));

    model.instances = [nextPin, firstPin];

    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nativePin.id]))
      .toEqual(new Set([nativePin.id, nextPin.id]));

    const reopened = importInternal(exportInternal({
      ...createEmptyDocument("Transferred meshless pin owner"),
      bricks,
      imported: model,
    }));
    const reopenedModel = reopened.imported!;
    const reopenedFirstPin = reopenedModel.instances.find(instance =>
      instance.sourceOccurrence?.[0] === sourceFirstPin.sourceOccurrence?.[0])!;
    const reopenedNextPin = reopenedModel.instances.find(instance =>
      instance.sourceOccurrence?.[0] === sourceNextPin.sourceOccurrence?.[0])!;
    const expectedAssembly = new Set([reopenedNextPin.id, nativePin.id]);

    expect(reopenedModel.resources["parts/2780.dat"]).toBeUndefined();
    expect(connectedPartComponent(reopenedModel, reopened.bricks, [reopenedFirstPin.id]))
      .toEqual(new Set([reopenedFirstPin.id]));
    expect(connectedPartComponent(reopenedModel, reopened.bricks, [reopenedNextPin.id]))
      .toEqual(expectedAssembly);
    expect(connectedPartComponent(reopenedModel, reopened.bricks, [nativePin.id]))
      .toEqual(expectedAssembly);
  });

  it("preserves the transferred meshless pin owner after an MPD round trip", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [sourceFirstPin, sourceNextPin] = fixture.instances;
    const pinMatrix = new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 4, 0);
    const firstPin = {
      ...sourceFirstPin,
      id: "first-imported-pin",
      matrix: affine(pinMatrix),
      part: { ...sourceFirstPin.part, status: "missing" as const },
    };
    const nextPin = {
      ...sourceNextPin,
      id: "next-imported-pin",
      matrix: affine(pinMatrix),
      part: { ...sourceNextPin.part, status: "missing" as const },
    };
    const model: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const bricks = [nativePin];

    expect(connectedPartComponent(model, bricks, [firstPin.id]))
      .toEqual(new Set([firstPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id]));

    firstPin.matrix = affine(pinMatrix.clone().setPosition(1000, 4, 0));

    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nativePin.id]))
      .toEqual(new Set([nativePin.id, nextPin.id]));

    const mpdText = new TextDecoder().decode(exportMPD({
      ...createEmptyDocument("Transferred meshless pin owner MPD"),
      bricks,
      imported: model,
    }));
    const parsedMPD = parseLDraw(mpdText);
    const reopenedMPD: ImportedModel = {
      ...model,
      format: "mpd",
      sourceName: "transferred-meshless-pin-owner.mpd",
      sourceText: mpdText,
      originalBytes: [...new TextEncoder().encode(mpdText)],
      ...parsedMPD,
    };
    const reopenedFirstPin = reopenedMPD.instances.find(instance =>
      instance.sourceOccurrence?.[0] === sourceFirstPin.sourceOccurrence?.[0])!;
    const reopenedNextPin = reopenedMPD.instances.find(instance =>
      instance.sourceOccurrence?.[0] === sourceNextPin.sourceOccurrence?.[0])!;
    const expectedAssembly = new Set([reopenedNextPin.id, nativePin.id]);

    expect(reopenedMPD.resources["parts/2780.dat"]).toBeUndefined();
    expect(connectedPartComponent(reopenedMPD, bricks, [reopenedFirstPin.id]))
      .toEqual(new Set([reopenedFirstPin.id]));
    expect(connectedPartComponent(reopenedMPD, bricks, [reopenedNextPin.id]))
      .toEqual(expectedAssembly);
    expect(connectedPartComponent(reopenedMPD, bricks, [nativePin.id]))
      .toEqual(expectedAssembly);
  });

  it("transfers pin-bore ownership when a native brick moves to another occurrence", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [firstSourcePin, nextSourcePin] = fixture.instances;
    const pinMatrix = (x: number) =>
      affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0));
    const firstPin = { ...firstSourcePin, id: "first-imported-pin", matrix: pinMatrix(0) };
    const nextPin = { ...nextSourcePin, id: "next-imported-pin", matrix: pinMatrix(100) };
    const model: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const bricks = [nativePin];

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).toContain(nativePin.id);
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).not.toContain(nativePin.id);
    expect(connectedPartComponent(model, bricks, [firstPin.id]))
      .toEqual(new Set([firstPin.id, nativePin.id]));

    Object.assign(nativePin, { x: 5 });

    expect(activeNativeBrickConnections(model, firstPin.id, bricks)).not.toContain(nativePin.id);
    expect(activeNativeBrickConnections(model, nextPin.id, bricks)).toContain(nativePin.id);
    expect(connectedPartComponent(model, bricks, [firstPin.id])).toEqual(new Set([firstPin.id]));
    expect(connectedPartComponent(model, bricks, [nextPin.id]))
      .toEqual(new Set([nextPin.id, nativePin.id]));
    expect(connectedPartComponent(model, bricks, [nativePin.id]))
      .toEqual(new Set([nativePin.id, nextPin.id]));
  });

  it("recomputes exclusive pin-bore owners when several native bricks move together", () => {
    const fixture = connectionFixture([
      partLine("2780"),
      partLine("2780"),
      partLine("2780"),
    ].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [firstSourcePin, secondSourcePin, thirdSourcePin] = fixture.instances;
    const pinMatrix = (x: number) =>
      affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0));
    const firstPin = { ...firstSourcePin, id: "first-imported-pin", matrix: pinMatrix(0) };
    const secondPin = { ...secondSourcePin, id: "second-imported-pin", matrix: pinMatrix(100) };
    const thirdPin = { ...thirdSourcePin, id: "third-imported-pin", matrix: pinMatrix(200) };
    const model: ImportedModel = { ...fixture, instances: [thirdPin, firstPin, secondPin] };
    const initialBricks: Brick[] = [
      { id: "native-pin-a", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "native-pin-b", type: "brick-1x2", color: "#ffffff", x: 5, y: 0, z: 0, rotation: 0 },
      { id: "native-pin-c", type: "brick-1x2", color: "#ffffff", x: 10, y: 0, z: 0, rotation: 0 },
    ];

    expect(activeNativeBrickConnections(model, firstPin.id, initialBricks)).toEqual(["native-pin-a"]);
    expect(activeNativeBrickConnections(model, secondPin.id, initialBricks)).toEqual(["native-pin-b"]);
    expect(activeNativeBrickConnections(model, thirdPin.id, initialBricks)).toEqual(["native-pin-c"]);

    const movedBricks = initialBricks.map(brick => ({
      ...brick,
      x: brick.id === "native-pin-a" ? 15 : brick.id === "native-pin-b" ? 0 : 5,
    }));

    expect(activeNativeBrickConnections(model, firstPin.id, movedBricks)).toEqual(["native-pin-b"]);
    expect(activeNativeBrickConnections(model, secondPin.id, movedBricks)).toEqual(["native-pin-c"]);
    expect(activeNativeBrickConnections(model, thirdPin.id, movedBricks)).toEqual([]);

    expect(connectedPartComponent(model, movedBricks, [firstPin.id]))
      .toEqual(new Set([firstPin.id, "native-pin-b"]));
    expect(connectedPartComponent(model, movedBricks, [secondPin.id]))
      .toEqual(new Set([secondPin.id, "native-pin-c"]));
    expect(connectedPartComponent(model, movedBricks, [thirdPin.id]))
      .toEqual(new Set([thirdPin.id]));
    expect(connectedPartComponent(model, movedBricks, ["native-pin-a"]))
      .toEqual(new Set(["native-pin-a"]));
    expect(connectedPartComponent(model, movedBricks, ["native-pin-b"]))
      .toEqual(new Set(["native-pin-b", firstPin.id]));
    expect(connectedPartComponent(model, movedBricks, ["native-pin-c"]))
      .toEqual(new Set(["native-pin-c", secondPin.id]));

    const original = {
      ...createEmptyDocument("Multi-brick pin-bore history"),
      imported: model,
      bricks: initialBricks,
    };
    const moved = { ...original, bricks: movedBricks };
    const history = commit(createHistory(original), moved);
    const expectOwnership = (
      document: typeof original,
      owners: Record<string, string | undefined>,
    ) => {
      for (const [pinId, nativeId] of Object.entries(owners)) {
        expect(activeNativeBrickConnections(document.imported!, pinId, document.bricks))
          .toEqual(nativeId ? [nativeId] : []);
        expect(connectedPartComponent(document.imported, document.bricks, [pinId]))
          .toEqual(new Set(nativeId ? [pinId, nativeId] : [pinId]));
      }
      for (const brick of document.bricks) {
        const ownerId = Object.entries(owners).find(([, nativeId]) => nativeId === brick.id)?.[0];
        expect(connectedPartComponent(document.imported, document.bricks, [brick.id]))
          .toEqual(new Set(ownerId ? [brick.id, ownerId] : [brick.id]));
      }
    };
    const originalOwners = {
      [firstPin.id]: "native-pin-a",
      [secondPin.id]: "native-pin-b",
      [thirdPin.id]: "native-pin-c",
    };
    const movedOwners = {
      [firstPin.id]: "native-pin-b",
      [secondPin.id]: "native-pin-c",
      [thirdPin.id]: undefined,
    };

    expectOwnership(history.document, movedOwners);

    const undone = undo(history);
    expect(undone.document).toBe(original);
    expectOwnership(undone.document, originalOwners);

    const redone = redo(undone);
    expect(redone.document).toBe(moved);
    expectOwnership(redone.document, movedOwners);
  });

  it("restores pin-bore ownership after undoing and redoing a native move", () => {
    const fixture = connectionFixture([partLine("2780"), partLine("2780")].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [firstSourcePin, nextSourcePin] = fixture.instances;
    const pinMatrix = (x: number) =>
      affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0));
    const firstPin = { ...firstSourcePin, id: "first-imported-pin", matrix: pinMatrix(0) };
    const nextPin = { ...nextSourcePin, id: "next-imported-pin", matrix: pinMatrix(100) };
    const imported: ImportedModel = { ...fixture, instances: [firstPin, nextPin] };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Pin-bore ownership history"),
      imported,
      bricks: [nativePin],
    };
    const moved = {
      ...original,
      bricks: [{ ...nativePin, x: 5 }],
    };
    const history = commit(createHistory(original), moved);
    const expectOwnership = (
      document: typeof original,
      ownerId: string,
      inactiveId: string,
    ) => {
      expect(activeNativeBrickConnections(document.imported!, ownerId, document.bricks))
        .toContain(nativePin.id);
      expect(activeNativeBrickConnections(document.imported!, inactiveId, document.bricks))
        .not.toContain(nativePin.id);
      expect(connectedPartComponent(document.imported, document.bricks, [ownerId]))
        .toEqual(new Set([ownerId, nativePin.id]));
      expect(connectedPartComponent(document.imported, document.bricks, [inactiveId]))
        .toEqual(new Set([inactiveId]));
      expect(connectedPartComponent(document.imported, document.bricks, [nativePin.id]))
        .toEqual(new Set([nativePin.id, ownerId]));
    };

    expectOwnership(original, firstPin.id, nextPin.id);
    expectOwnership(history.document, nextPin.id, firstPin.id);

    const undone = undo(history);
    expect(undone.document).toBe(original);
    expectOwnership(undone.document, firstPin.id, nextPin.id);

    const redone = redo(undone);
    expect(redone.document).toBe(moved);
    expectOwnership(redone.document, nextPin.id, firstPin.id);
  });

  it("replaces an undone pin move without restoring its stale owner on redo", () => {
    const fixture = connectionFixture([
      partLine("2780"),
      partLine("2780"),
      partLine("2780"),
    ].join("\n"));
    delete fixture.resources["parts/2780.dat"];
    const [firstSourcePin, abandonedSourcePin, nextSourcePin] = fixture.instances;
    const pinMatrix = (x: number) =>
      affine(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 4, 0));
    const firstPin = { ...firstSourcePin, id: "first-imported-pin", matrix: pinMatrix(0) };
    const abandonedPin = {
      ...abandonedSourcePin,
      id: "abandoned-imported-pin",
      matrix: pinMatrix(100),
    };
    const nextPin = { ...nextSourcePin, id: "next-imported-pin", matrix: pinMatrix(200) };
    const imported: ImportedModel = {
      ...fixture,
      instances: [firstPin, abandonedPin, nextPin],
    };
    const nativePin: Brick = {
      id: "native-pin", type: "brick-1x2", color: "#ffffff", x: 0, y: 0, z: 0, rotation: 0,
    };
    const original = {
      ...createEmptyDocument("Pin-bore ownership after branching history"),
      imported,
      bricks: [nativePin],
    };
    const abandonedMove = {
      ...original,
      bricks: [{ ...nativePin, x: 5 }],
    };
    const afterFirstMove = commit(createHistory(original), abandonedMove);

    const expectOwner = (
      document: typeof original,
      expectedOwnerId: string,
    ) => {
      for (const pin of [firstPin, abandonedPin, nextPin]) {
        const ownsNativePin = pin.id === expectedOwnerId;
        expect(activeNativeBrickConnections(document.imported!, pin.id, document.bricks)
          .includes(nativePin.id)).toBe(ownsNativePin);
        expect(connectedPartComponent(document.imported, document.bricks, [pin.id]))
          .toEqual(ownsNativePin
            ? new Set([pin.id, nativePin.id])
            : new Set([pin.id]));
      }
      expect(connectedPartComponent(document.imported, document.bricks, [nativePin.id]))
        .toEqual(new Set([nativePin.id, expectedOwnerId]));
    };

    expectOwner(original, firstPin.id);
    expectOwner(afterFirstMove.document, abandonedPin.id);
    const undone = undo(afterFirstMove);
    expect(undone.document).toBe(original);
    expectOwner(undone.document, firstPin.id);

    const nextMove = {
      ...original,
      bricks: [{ ...nativePin, x: 10 }],
    };
    const branched = commit(undone, nextMove);

    expect(branched.future).toEqual([]);
    expect(branched.document).toBe(nextMove);
    expectOwner(branched.document, nextPin.id);
    expect(redo(branched)).toBe(branched);
    expectOwner(branched.document, nextPin.id);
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
