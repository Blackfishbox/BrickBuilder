import { Box3 } from "three";
import type { BuilderDocument } from "../editor/model";
import { brickBounds } from "../editor/brick-transform";
import { rotateMembersAroundLine } from "../editor/ldraw-editing";
import { jointSign } from "../editor/joint-edit";
import type { JointView } from "../connections/joints";
import { diagnosticMatingRegions } from "../connections/engine";
import { importedWarningQuery } from "./imported-collision";
import { localPartBounds } from "./stacking";
import { worldMatrix } from "./ldraw-geometry";

const STEP = 5;

export interface JointLimits {
  min: number;
  max: number;
  /** Some neighbours could not be judged, e.g. because geometry is missing. */
  uncertain: boolean;
}

/**
 * Turn the parts step by step in both directions until they newly run into
 * another part. Overlaps that already exist at the current angle are ignored.
 */
export async function detectJointLimits(
  document: BuilderDocument, view: JointView, ids: readonly string[], signal: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<JointLimits> {
  const moving = new Set(ids);
  const model = document.imported;
  // Minifigure limbs and heads sit inside their neighbours' boxes, and held or
  // worn parts would stop them by mistake: they always turn freely at the pivot.
  const figurePart = (id: string) => model?.instances.some(instance => instance.id === id &&
    /^(?:parts\/)?(?:bl_)?(?:973|3626|381[5-9]|3820|970)/i.test(instance.reference));
  if (figurePart(view.setting.first) && figurePart(view.setting.second)) {
    onProgress?.(1);
    return { min: -180, max: 180, uncertain: false };
  }
  const query = model ? importedWarningQuery(model) : null;
  const mating = model ? diagnosticMatingRegions(model) : null;
  let uncertain = false;

  const boxes = (source: BuilderDocument, wanted: boolean) => {
    const result = new Map<string, Box3>();
    for (const brick of source.bricks) {
      if (moving.has(brick.id) === wanted) result.set(brick.id, brickBounds(brick));
    }
    for (const instance of source.imported?.instances ?? []) {
      if (moving.has(instance.id) !== wanted) continue;
      try {
        const box = localPartBounds(source.imported!, instance.reference).clone()
          .applyMatrix4(worldMatrix(instance.matrix));
        if (!box.isEmpty()) result.set(instance.id, box);
        else uncertain = true;
      } catch { uncertain = true; }
    }
    return result;
  };
  const still = boxes(document, false);
  const instances = new Map(model?.instances.map(instance => [instance.id, instance]));
  // Touching faces are not collisions.
  const overlapping = (a: Box3, b: Box3) => (["x", "y", "z"] as const)
    .every(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 0.025);

  let slice = performance.now();
  const pause = async () => {
    if (performance.now() - slice < 30) return;
    await new Promise(resolve => setTimeout(resolve));
    signal.throwIfAborted();
    slice = performance.now();
  };

  /** First new overlapping pair at this rotation, if any. */
  const collision = async (degrees: number, ignored: ReadonlySet<string>): Promise<string | null> => {
    signal.throwIfAborted();
    const turned = degrees ? rotateMembersAroundLine(document, ids, view.point, view.axis, degrees) : document;
    const turnedInstances = new Map(turned.imported?.instances.map(instance => [instance.id, instance]));
    for (const [id, box] of boxes(turned, true)) {
      for (const [otherId, other] of still) {
        const key = `${id}|${otherId}`;
        if (ignored.has(key) || !overlapping(box, other)) continue;
        const a = turnedInstances.get(id), b = instances.get(otherId);
        let hit = true; // Native bricks are solid boxes.
        if (a && b && query) {
          const result = query(a.reference, a.matrix, b.reference, b.matrix,
            mating!(a.reference, a.matrix, b.reference, b.matrix));
          if (result === "unknown") uncertain = true;
          hit = result === "overlap";
        }
        await pause();
        if (hit) return key;
      }
    }
    return null;
  };

  const sign = jointSign(view, ids);
  // Overlaps of the current and of the original 0° pose are part of the model,
  // so they never block the way back.
  const existing = new Set<string>();
  for (const pose of new Set([0, -sign * view.angle])) {
    for (let key = await collision(pose, existing); key; key = await collision(pose, existing)) existing.add(key);
  }

  // Search up to the end of the angle scale, which may be more than half a turn away.
  const reachable = (direction: 1 | -1) => Math.max(0, Math.floor(180 - direction * sign * view.angle));
  const total = reachable(1) + reachable(-1) || 1;
  let searched = 0;
  const sweep = async (direction: 1 | -1) => {
    const end = reachable(direction);
    let clear = 0;
    while (clear < end) {
      const degrees = Math.min(end, clear + STEP);
      if (await collision(direction * degrees, existing)) {
        for (let fine = clear + 1; fine < degrees; fine++) {
          if (await collision(direction * fine, existing)) break;
          clear = fine;
        }
        break;
      }
      clear = degrees;
      onProgress?.((searched + clear) / total);
      await pause();
    }
    // An early stop settles this direction as a whole.
    searched += end;
    onProgress?.(searched / total);
    return clear;
  };
  const forward = await sweep(1), backward = await sweep(-1);
  const a = view.angle + sign * forward, b = view.angle - sign * backward;
  // Contact tolerance can add a degree: 91° is the 90° stop of a real hinge.
  const tidy = (value: number) => {
    const detent = Math.round(value / 15) * 15;
    return Math.round(Math.max(-180, Math.min(180, Math.abs(value - detent) <= 1 ? detent : value)));
  };
  return {
    min: Math.min(tidy(Math.min(a, b)), view.angle),
    max: Math.max(tidy(Math.max(a, b)), view.angle),
    uncertain,
  };
}
