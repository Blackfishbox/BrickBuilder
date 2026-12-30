import { Matrix4, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { affine, matrix4 } from "../connections/description";
import { activeConnections } from "../connections/engine";
import { indexFor } from "../connections/engine-spatial";
import { connectionFixture, partLine } from "../connections/fixtures";
import type { ImportedModel } from "../formats/types";
import { jointFor, jointPermits, probableJoint } from "./joint-kinematics";

const ALONG_Z = "0 0 -1 0 1 0 1 0 0";
const connectors = (model: ImportedModel, part: number) => indexFor(model).entries.get(model.instances[part].id)!.connectors;
function joints(model: ImportedModel) {
  const [a, b] = model.instances;
  return activeConnections(model, a.id).filter(found => found.targetId === b.id).map(found => jointFor(0, 1,
    connectors(model, 0).find(connector => connector.id === found.movingConnectorId)!,
    connectors(model, 1).find(connector => connector.id === found.targetConnectorId)!));
}
const permits = (model: ImportedModel, part: number, x: number, y: number, z: number) => {
  const found = joints(model);
  expect(found.length).toBeGreaterThan(0);
  return found.every(joint => jointPermits(joint, part, new Vector3(x, y, z)));
};

describe("joint kinematics", () => {
  it("lets a brick leave its studs upwards only", () => {
    const model = connectionFixture([partLine("3001"), partLine("3001", 0, 24)].join("\n"));
    expect(permits(model, 0, 0, 1, 0)).toBe(true);
    expect(permits(model, 0, 0, -1, 0)).toBe(false);
    expect(permits(model, 0, 1, 0, 0)).toBe(false);
    expect(permits(model, 1, 0, -1, 0)).toBe(true);
    expect(permits(model, 1, 0, 1, 0)).toBe(false);
  });

  it("moves an axle through a bore along its own axis only", () => {
    const model = connectionFixture([partLine("3705", 0, 10, 0, ALONG_Z), partLine("3700")].join("\n"));
    expect(joints(model).every(joint => joint.axle === 0)).toBe(true);
    for (const z of [-1, 1]) expect(permits(model, 0, 0, 0, z)).toBe(true);
    expect(permits(model, 0, 0, 1, 0)).toBe(false);
  });

  it("stops a collared pin at its shoulder", () => {
    const model = connectionFixture([partLine("2780", 0, 10, 10, ALONG_Z), partLine("3700")].join("\n"));
    expect(permits(model, 0, 0, 0, 1)).toBe(true);
    expect(permits(model, 0, 0, 0, -1)).toBe(false);
  });

  it("still pairs a gear that was turned on its axle, but not one beside it", () => {
    const place = (angle: number, x = 0) => {
      const model = connectionFixture([partLine("3647", 0, 10, 0), partLine("3705", 0, 10, 0, ALONG_Z)].join("\n"));
      const gear = model.instances[0];
      gear.matrix = affine(new Matrix4().makeTranslation(x, 0, 0).multiply(matrix4(gear.matrix)).multiply(new Matrix4().makeRotationZ(angle)));
      return connectors(model, 0).flatMap(a => connectors(model, 1).flatMap(b => probableJoint(0, 1, a, b) ?? []));
    };
    expect(place(0.2)).not.toHaveLength(0);
    expect(place(0.2)[0].directions).toHaveLength(2);
    expect(place(0, 2)).toHaveLength(0);
  });
});
