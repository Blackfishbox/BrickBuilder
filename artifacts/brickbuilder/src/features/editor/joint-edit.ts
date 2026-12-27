import type { BuilderDocument } from "./model";
import type { JointSetting } from "./joint-types";
import type { JointView } from "../connections/joints";
import { splitAssembly } from "../connections/joint-assembly";
import { rotateMembersAroundLine } from "./ldraw-editing";

/** Which parts turn: the selected part's side, the opposite side, or the part alone. */
export type JointScope = "side" | "other" | "part";

export function jointScopeIds(view: JointView, scope: JointScope, selectedId: string): string[] {
  return scope === "side" ? view.side : scope === "other" ? view.other : [selectedId];
}

/** +1 if turning these parts raises the joint angle, -1 if it lowers it. */
export function jointSign(view: JointView, ids: readonly string[]): 1 | -1 {
  return ids.includes(view.setting.first) ? 1 : -1;
}

const sameJoint = (a: JointSetting, b: JointSetting) => a.first === b.first && a.second === b.second &&
  a.axis.every((value, index) => Math.abs(value - b.axis[index]) < 0.01) &&
  a.point.every((value, index) => Math.abs(value - b.point[index]) < 0.01);

function withSetting(document: BuilderDocument, setting: JointSetting): BuilderDocument {
  const joints = (document.joints ?? []).filter(entry => !sameJoint(entry, setting));
  return { ...document, updatedAt: new Date().toISOString(), joints: [...joints, setting] };
}

export const clampAngle = (angle: number, min = -180, max = 180) => Math.max(min, Math.min(max, angle));

/** Turn the joint to an absolute angle, starting from the unchanged `document`. */
export function setJointAngle(
  document: BuilderDocument, view: JointView, ids: readonly string[], angle: number,
): BuilderDocument {
  if (!Number.isFinite(angle) || !ids.length) return document;
  const degrees = (clampAngle(angle) - view.angle) * jointSign(view, ids);
  if (Math.abs(degrees) < 1e-9) return document;
  const source = view.split ? splitAssembly(document, view.split)?.document ?? document : document;
  const rotated = rotateMembersAroundLine(source, ids, view.point, view.axis, degrees);
  return rotated === source ? document : withSetting(rotated, view.setting);
}
