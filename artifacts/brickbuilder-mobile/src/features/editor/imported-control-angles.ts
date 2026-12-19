import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import type { Affine, ImportedInstance } from "../formats/types";
import { worldMatrix } from "../engine/ldraw-geometry";
import { normalizeTiltAngle } from "./brick-transform";

export interface ImportedControlAngles {
  rotationY: number;
  tiltX: number;
  tiltZ: number;
  baseRotationY: number;
  baseTiltX: number;
  baseTiltZ: number;
}

export function affineRotationQuaternion(matrix: Affine): Quaternion {
  const position = new Vector3(), quaternion = new Quaternion(), scale = new Vector3();
  const basisFlip = new Matrix4().makeScale(1, -1, 1);
  worldMatrix(matrix).multiply(basisFlip).decompose(position, quaternion, scale);
  return quaternion;
}

function affineAngles(matrix: Affine): [number, number, number] {
  const quaternion = affineRotationQuaternion(matrix);
  const euler = new Euler().setFromQuaternion(quaternion, "XYZ");
  return [
    normalizeTiltAngle(euler.x * 180 / Math.PI),
    normalizeTiltAngle(euler.y * 180 / Math.PI),
    normalizeTiltAngle(euler.z * 180 / Math.PI),
  ];
}

/** Report effective slider angles, including orientation already present in the source matrix. */
export function importedControlAngles(instance: ImportedInstance): ImportedControlAngles {
  const [matrixTiltX, matrixYaw, matrixTiltZ] = affineAngles(instance.matrix);
  const matrixQuaternion = affineRotationQuaternion(instance.matrix);
  const savedQuaternion = instance.controlRotation
    ? new Quaternion().setFromEuler(new Euler(
      instance.controlRotation[0] * Math.PI / 180,
      normalizeTiltAngle(instance.controlRotation[1]) * Math.PI / 180,
      instance.controlRotation[2] * Math.PI / 180,
      "XYZ",
    ))
    : null;
  const savedRotationMatchesMatrix = savedQuaternion !== null &&
    savedQuaternion.angleTo(matrixQuaternion) < 1e-5;
  const [tiltX, yaw, tiltZ] = savedRotationMatchesMatrix && instance.controlRotation
    ? instance.controlRotation
    : [matrixTiltX, matrixYaw, matrixTiltZ];
  const baseline = instance.rotationBaseMatrix ?? instance.tiltBaseMatrix ?? instance.matrix;
  const [baseTiltX, baseYaw, baseTiltZ] = affineAngles(baseline);
  const baseRotationY = (baseYaw + 360) % 360;
  return {
    rotationY: (yaw + 360) % 360,
    tiltX,
    tiltZ,
    baseRotationY,
    baseTiltX,
    baseTiltZ,
  };
}

export function importedRotationOffset(displayedAngle: number, baseline: number): number {
  return ((Math.round(displayedAngle - baseline) % 360) + 360) % 360;
}

export function importedTiltOffset(displayedAngle: number, baseline: number): number {
  return normalizeTiltAngle(displayedAngle - baseline);
}
