import { Euler, Matrix4, Vector3 } from "three";
import { connectionFixture, partLine } from "../connections/fixtures";
import { affine, describeConnections, matrix4, transformConnector } from "../connections/description";
import { axes, potentialPair } from "../connections/profiles";
import type { Affine, ImportedModel } from "../formats/types";
import type { Position3 } from "../editor/model";

export const contactTransforms = ["straight", "tilted", "rounded"] as const;
export type ContactTransform = typeof contactTransforms[number];
export const stackParts = ["3001", "3003", "3022"] as const;

/** Original licensed meshes, transformed like a Studio assembly, never edited. */
export function contactStack(bottom: string, top: string, transform: ContactTransform, penetration = 0): ImportedModel {
  const model = connectionFixture([
    partLine(bottom), partLine(top, 0, -(top === "3022" ? 8 : 24) + penetration),
  ].join("\n"));
  model.format = "io";
  return transformContacts(model, transform);
}

export function transformContacts(model: ImportedModel, transform: ContactTransform): ImportedModel {
  const rotation = transform === "straight" ? new Matrix4()
    : new Matrix4().makeRotationFromEuler(new Euler(.31, .22, -.24));
  return { ...model, instances: model.instances.map(instance => {
    const matrix = affine(rotation.clone().multiply(matrix4(instance.matrix)));
    return { ...instance, matrix: transform === "rounded"
      ? matrix.map(n => +n.toFixed(4)) as Affine : matrix };
  }) };
}

/** Place the moving fixture at a known connector-to-connector planar distance.
 * This keeps the reach boundary independent of each transform's translation
 * rounding while preserving its shared rotation and rounded basis. */
export function contactCaptureApproach(model: ImportedModel, distanceLdu: number): Position3 {
  const [target, moving] = model.instances;
  if (!target || !moving) throw new Error("Capture fixture requires two parts");
  const targetConnectors = describeConnections(target.reference, model).connectors
    .map(connector => transformConnector(connector, target.matrix))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  const movingConnectors = describeConnections(moving.reference, model).connectors
    .map(connector => transformConnector(connector, moving.matrix))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  const pairs = movingConnectors.flatMap(a => targetConnectors
    .filter(b => potentialPair(a, b)).map(b => ({ a, b })));
  if (!pairs.length) throw new Error("Capture fixture has no compatible connector pair");

  for (const { a, b } of pairs) {
    const aa = axes(a), bb = axes(b);
    const delta = aa.position.clone().sub(bb.position);
    const axial = delta.dot(bb.y);
    const planar = delta.clone().addScaledVector(bb.y, -axial);
    const directions = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0),
      new Vector3(0, 0, 1), new Vector3(0, 0, -1),
      new Vector3(1, 0, 1), new Vector3(-1, 0, 1),
      new Vector3(1, 0, -1), new Vector3(-1, 0, -1)]
      .map(direction => direction.addScaledVector(bb.y, -direction.dot(bb.y)))
      .filter(direction => direction.lengthSq() > 1e-8)
      .map(direction => direction.normalize());
    for (const direction of directions) {
      const shift = direction.clone().multiplyScalar(distanceLdu).sub(planar)
        .addScaledVector(bb.y, -axial);
      const keepsOtherPairsOutside = pairs.every(other => {
        if (other.a === a && other.b === b) return true;
        const otherDelta = axes(other.a).position.add(shift).sub(axes(other.b).position);
        otherDelta.addScaledVector(axes(other.b).y, -otherDelta.dot(axes(other.b).y));
        return otherDelta.length() > distanceLdu + 0.1;
      });
      if (!keepsOtherPairsOutside) continue;
      return {
        x: (moving.matrix[3] + shift.x) / 20,
        y: -(moving.matrix[7] + shift.y) / 20,
        z: (moving.matrix[11] + shift.z) / 20,
      };
    }
  }
  throw new Error("Capture fixture cannot isolate a single connector at this distance");
}
