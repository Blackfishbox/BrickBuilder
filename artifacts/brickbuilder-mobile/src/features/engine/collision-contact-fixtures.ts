import { Euler, Matrix4 } from "three";
import { connectionFixture, partLine } from "../connections/fixtures";
import { affine, matrix4 } from "../connections/description";
import type { Affine, ImportedModel } from "../formats/types";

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
