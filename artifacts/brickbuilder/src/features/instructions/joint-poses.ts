import { Matrix4 } from "three";
import { jointAngle, jointLine, partMatrix, type JointView } from "../connections/joints";
import type { BuilderDocument } from "../editor/model";
import { setJointAngle } from "../editor/joint-edit";
import type { InstructionJointPose } from "./types";

const rounded = (value: number) => Math.round(value * 10_000) / 10_000 || 0;
const formatVector = (values: readonly number[]) =>
  `(${values.map(value => String(Number(value.toFixed(3)))).join(", ")})`;

/** Instance IDs and the local joint line distinguish repeated catalog parts and hinges. */
export function instructionJointKey(joint: InstructionJointPose["joint"]): string {
  return JSON.stringify([
    joint.kind, joint.first, joint.second,
    joint.point.map(rounded), joint.axis.map(rounded),
  ]);
}

/** A readable local pivot and consistently oriented axis identify the captured line. */
export function instructionJointLineLabel(joint: InstructionJointPose["joint"]): {
  point: string;
  axis: string;
} {
  const axis = [...joint.axis];
  const main = axis.reduce((best, value) =>
    Math.abs(value) > Math.abs(best) + 1e-6 ? value : best, 0);
  if (main < 0) axis.forEach((value, index) => { axis[index] = -value; });
  return { point: formatVector(joint.point), axis: formatVector(axis) };
}

/** Capture only joints with a valid saved reference frame and live parts. */
export function captureInstructionJointPoses(document: BuilderDocument): InstructionJointPose[] {
  const unique = new Map<string, InstructionJointPose>();
  for (const joint of document.joints ?? []) {
    const first = partMatrix(document, joint.first), second = partMatrix(document, joint.second);
    if (!first || !second) continue;
    const angle = jointAngle(joint, first, second);
    if (angle === null) continue;
    unique.set(instructionJointKey(joint), {
      joint: {
        ...joint,
        point: [...joint.point],
        axis: [...joint.axis],
        zero: [...joint.zero],
        side: [...joint.side],
      },
      angle,
    });
  }
  return [...unique.values()];
}

/** Apply a step's recorded joint angles to a copy, leaving membership and source data intact. */
export function applyInstructionJointPoses(
  document: BuilderDocument,
  poses: readonly InstructionJointPose[] | undefined,
): BuilderDocument {
  if (!poses?.length) return document;
  let posed = document;
  for (const pose of poses) {
    const { joint } = pose;
    const first = partMatrix(posed, joint.first), second = partMatrix(posed, joint.second);
    if (!first || !second) continue;
    const angle = jointAngle(joint, first, second);
    if (angle === null || Math.abs(angle - pose.angle) < 0.05) continue;
    const ids = joint.side.filter(id => !!partMatrix(posed, id));
    if (!ids.length) continue;
    const line = jointLine(joint, second);
    const view = {
      key: instructionJointKey(joint),
      kind: joint.kind,
      point: line.point,
      axis: line.axis,
      setting: joint,
      saved: true,
      angle,
      side: ids,
      other: [],
    } satisfies JointView;
    posed = setJointAngle(posed, view, ids, pose.angle);
  }
  return posed;
}

/** Final world transforms for step rendering, keyed only by placed instance IDs. */
export function instructionJointPoseMatrices(
  document: BuilderDocument,
  poses: readonly InstructionJointPose[] | undefined,
): Map<string, Matrix4> {
  const posed = applyInstructionJointPoses(document, poses);
  const matrices = new Map<string, Matrix4>();
  for (const part of [...posed.bricks, ...(posed.imported?.instances ?? [])]) {
    const matrix = partMatrix(posed, part.id);
    if (matrix) matrices.set(part.id, matrix);
  }
  return matrices;
}
