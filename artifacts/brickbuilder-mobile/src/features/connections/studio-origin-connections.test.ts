import { describe, expect, it, vi } from "vitest";
import { Matrix4, Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import { compilePart, installCompiledPart } from "../engine/ldraw-geometry";
import { studioGeometryOriginOffset } from "../engine/studio-geometry-origin";
import { affine, describeConnections, matrix4 } from "./description";
import { activeConnections, diagnosticMatingRegions, magneticConstructionTransform, previewConnections, snapConnection } from "./engine";

// Public synthetic geometry and connector evidence only; no uploaded models.
vi.mock("./dataset", () => ({
  hierarchyRecords: () => ({}),
  shadowRecords: () => ({
    "parts/70681.dat": { sha256: "a".repeat(64),
      text: "0 !LDCAD SNAP_CYL [gender=M] [secs=R 4 4] [caps=two] [pos=0 -4 -40]" },
    "parts/synthetic-socket.dat": { sha256: "b".repeat(64),
      text: "0 !LDCAD SNAP_CYL [gender=F] [secs=R 4 4] [caps=two]" },
    "parts/synthetic-axle-hole.dat": { sha256: "c".repeat(64),
      text: "0 !LDCAD SNAP_CYL [gender=F] [secs=A 4 4] [caps=two]" },
  }),
}));

type Source = "converted" | "ldr" | "mpd" | "embedded" | "centered" | "unrecognized" | "missing" | "incomplete";
function fixture(source: Source = "converted", yaw = 0, tilt = 0) {
  const basis = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(tilt));
  const matrix = affine(basis.clone().setPosition(4.6, -80, 3.4));
  const offset = source === "converted" ? 20 : 0;
  const connector = new Vector3(0, -4, -40 + offset).applyMatrix4(matrix4(matrix));
  const targetMatrix = affine(basis.clone().setPosition(connector));
  const content = [
    "0 Synthetic origin fixture", "0 Name: 70681.dat", "0 !LDRAW_ORG Part UPDATE 2023-03",
    "3 16 -10 -4 -50 10 24 10 -10 24 10",
    "2 24 -10 -4 -50 10 24 10",
  ].join("\n");
  const model: ImportedModel = {
    version: 1, format: source === "ldr" || source === "mpd" ? source : "io",
    sourceName: "synthetic-origin.io", sourceText: "unchanged source", originalBytes: [1, 2, 3],
    root: "main.ldr", sections: {}, issues: [], legalDocuments: [],
    resources: {
      "parts/70681.dat": { path: "parts/70681.dat", author: "Synthetic fixture", license: "CC-BY-4.0", content },
      "parts/synthetic-socket.dat": { path: "parts/synthetic-socket.dat", author: "Synthetic fixture",
        license: "Project-source", content: "0 Synthetic metadata-only socket" },
    },
    instances: [
      { id: "arch", reference: "70681.dat", matrix, colorCode: "15", sourcePath: [],
        part: { ldrawId: "70681", status: "resolved" } },
      { id: "socket", reference: "synthetic-socket.dat", matrix: targetMatrix, colorCode: "4", sourcePath: [],
        part: { ldrawId: "synthetic-socket", status: "resolved" } },
    ],
  };
  if (source === "embedded") model.resources["parts/70681.dat"].license = "Project-source";
  if (source === "centered") model.resources["parts/70681.dat"].content = content.replaceAll("-50", "-30");
  if (source === "unrecognized") model.resources["parts/70681.dat"].content = content.replace("0 Name: 70681.dat", "0 Name: custom.dat");
  if (source === "missing") {
    delete model.resources["parts/70681.dat"];
    model.instances[0].part.status = "missing";
  }
  if (source === "incomplete") model.resources["parts/70681.dat"].content += "\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 absent.dat";
  return { model, connector, matrix };
}
const position = (matrix: Affine) => ({ x: matrix[3] / 20, y: -matrix[7] / 20, z: matrix[11] / 20 });
const world = (point: Vector3) => point.clone().multiply(new Vector3(1 / 20, -1 / 20, 1 / 20));

describe("connection frames after an actual Studio geometry conversion", () => {
  it.each([
    [0, 0], [Math.PI / 2, 0], [0.63, 0.4],
  ])("aligns committed contacts, suggestions and magnets at yaw %s / tilt %s", (yaw, tilt) => {
    const { model, matrix } = fixture("converted", yaw, tilt);
    const original = structuredClone(model);
    const local = structuredClone(describeConnections("70681.dat", model));
    const surfaces = compilePart(model, "70681.dat", "16");
    expect(studioGeometryOriginOffset(surfaces)).toEqual([0, 0, 20]);
    const expectedContact = new Vector3(0, -2, 0).applyMatrix4(matrix4(model.instances[1].matrix));
    const active = activeConnections(model, "arch");
    expect(active).toHaveLength(1);
    active[0].position.forEach((value, axis) => expect(value).toBeCloseTo(world(expectedContact).getComponent(axis)));
    expect(active[0].movingConnectorId).toBe(local.connectors[0].id);
    expect(active[0].evidence[0]).toEqual(local.connectors[0].evidence);
    expect(diagnosticMatingRegions(model)("70681.dat", matrix, "synthetic-socket.dat", model.instances[1].matrix)(
      world(expectedContact))).toBe(true);

    for (const id of ["arch", "socket"]) {
      const instance = model.instances.find(i => i.id === id)!;
      const desired = { ...position(instance.matrix), x: position(instance.matrix).x + 0.2 };
      const previews = previewConnections(model, id, desired);
      expect(previews).toHaveLength(1);
      previews[0].position.forEach((value, axis) => expect(value).toBeCloseTo(world(expectedContact).getComponent(axis)));
      const snap = snapConnection(model, id, desired);
      expect(snap?.contacts).toHaveLength(1);
      snap!.matrix.forEach((value, i) => expect(value).toBeCloseTo(instance.matrix[i], 8));
      const magnetic = magneticConstructionTransform(model, id, desired);
      expect(magnetic.latch).toBeDefined();
      magnetic.transform.matrix.forEach((value, i) => expect(value).toBeCloseTo(instance.matrix[i], 8));
      const committed = { ...model, instances: model.instances.map(i => i.id === id ? { ...i, matrix: snap!.matrix } : i) };
      expect(activeConnections(committed, id)).toHaveLength(1);
    }
    expect(describeConnections("70681.dat", model)).toEqual(local);
    expect(model).toEqual(original);
  });

  it("does not accept a phantom contact in the old unconverted frame", () => {
    const { model } = fixture();
    model.instances[1].matrix[11] -= 20;
    expect(activeConnections(model, "arch")).toHaveLength(0);
    expect(previewConnections(model, "arch", position(model.instances[0].matrix), 0.5)).toHaveLength(0);
    expect(snapConnection(model, "arch", position(model.instances[0].matrix))).toBeNull();
  });

  it("rotates magnetic placement around the corrected connector, not the old local origin", () => {
    const { model, connector } = fixture();
    model.instances[1].matrix = affine(new Matrix4().makeRotationX(Math.PI / 6).setPosition(connector));
    const original = structuredClone(model);
    const snap = snapConnection(model, "arch", position(model.instances[0].matrix));
    expect(snap?.contacts).toHaveLength(1);
    expect(snap!.matrix[6]).not.toBeCloseTo(0);
    const anchor = new Vector3(0, -4, -20).applyMatrix4(matrix4(snap!.matrix));
    anchor.toArray().forEach((value, axis) => expect(value).toBeCloseTo(connector.getComponent(axis), 8));
    const committed = { ...model, instances: [{ ...model.instances[0], matrix: snap!.matrix }, model.instances[1]] };
    expect(activeConnections(committed, "arch")).toHaveLength(1);
    expect(model).toEqual(original);
  });

  it.each<Source>(["ldr", "mpd", "embedded", "centered", "unrecognized", "missing", "incomplete"])(
    "does not invent a conversion for %s geometry or erase its source-backed connectors", source => {
      const { model } = fixture(source);
      const original = structuredClone(model);
      expect(activeConnections(model, "arch")).toHaveLength(1);
      for (const instance of model.instances) {
        const desired = { ...position(instance.matrix), x: position(instance.matrix).x + 0.1 };
        expect(previewConnections(model, instance.id, desired)).toHaveLength(1);
        const snap = snapConnection(model, instance.id, desired);
        expect(snap?.contacts).toHaveLength(1);
        snap!.matrix.forEach((value, i) => expect(value).toBeCloseTo(instance.matrix[i], 8));
      }
      expect(model).toEqual(original);
    },
  );

  it("retains the converted frame after worker-style cloning and cache installation", () => {
    const { model } = fixture();
    const cloned = structuredClone(compilePart(model, "70681.dat", "16"));
    const restored = { ...model };
    installCompiledPart(restored, "70681.dat", cloned);
    expect(studioGeometryOriginOffset(compilePart(restored, "70681.dat", "4"))).toEqual([0, 0, 20]);
    expect(activeConnections(restored, "arch")).toHaveLength(1);
    expect(snapConnection(restored, "socket", position(restored.instances[1].matrix))?.contacts).toHaveLength(1);
  });

  it("still rejects incompatible round-pin / axle-hole profiles in the corrected frame", () => {
    const { model } = fixture();
    model.instances[1].reference = "synthetic-axle-hole.dat";
    expect(activeConnections(model, "arch")).toHaveLength(0);
    expect(previewConnections(model, "arch", position(model.instances[0].matrix))).toHaveLength(0);
    expect(snapConnection(model, "arch", position(model.instances[0].matrix))).toBeNull();
  });
});
