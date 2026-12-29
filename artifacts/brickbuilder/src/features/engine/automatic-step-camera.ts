import { Box3, Ray, Vector3 } from "three";
import { DEFAULT_INSTRUCTION_PHI, DEFAULT_INSTRUCTION_THETA } from "./instruction-camera";

function gap(a: Box3, b: Box3) {
  return Math.hypot(...(["x", "y", "z"] as const).map(axis =>
    Math.max(0, a.min[axis] - b.max[axis], b.min[axis] - a.max[axis])));
}

function samples(box: Box3) {
  const center = box.getCenter(new Vector3());
  const points = [center];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) {
    for (const z of [box.min.z, box.max.z]) points.push(new Vector3(x, y, z).lerp(center, 0.18));
  }
  return points;
}

/** Work in displayed world coordinates, including the renderer's import offset. */
export function automaticStepCamera(boxes: ReadonlyMap<string, Box3>, ids: readonly string[], aspect: number, fov: number) {
  const fresh = new Set(ids);
  const added: Box3[] = [], built: Box3[] = [];
  for (const [id, box] of boxes) if (!box.isEmpty()) (fresh.has(id) ? added : built).push(box);
  if (!added.length) return;
  const frame = new Box3();
  const context = new Map<Box3, Box3>();
  for (const part of added) {
    frame.union(part);
    const center = part.getCenter(new Vector3());
    let nearest: Box3 | undefined, best = Infinity;
    for (const other of built) {
      const score = gap(part, other) + 0.001 * other.distanceToPoint(center);
      if (score < best) { best = score; nearest = other; }
    }
    if (!nearest) continue;
    // Keep the local mounting area in frame without zooming out to the whole model.
    const contact = nearest.clampPoint(center, new Vector3());
    const patch = nearest.clone().intersect(new Box3(contact.clone(), contact.clone()).expandByScalar(2));
    frame.union(patch);
    context.set(nearest, patch);
  }
  // Show nearby context around the current step, but leave unrelated sections
  // out so they do not make the new parts too small.
  const radius = Math.max(10, Math.min(32, frame.getSize(new Vector3()).length() * 3));
  const surrounding = frame.clone().expandByScalar(radius);
  for (const box of built) if (box.intersectsBox(surrounding)) frame.union(box.clone().intersect(surrounding));
  const target = frame.getCenter(new Vector3());
  const half = frame.getSize(new Vector3()).multiplyScalar(0.5);
  const tan = Math.tan(fov * Math.PI / 360) / 1.2;
  const probes = [...added.map(box => [box, samples(box)] as const),
    ...Array.from(context, ([box, patch]) => [box, samples(patch)] as const)];
  const obstacles = [...added, ...built];
  const ray = new Ray(), hit = new Vector3(), surface = new Vector3();
  let bestScore = -Infinity, result;
  // Favor an angle that exposes every part in this step and its local support.
  for (const phi of [DEFAULT_INSTRUCTION_PHI, 1.34, 0.36, 2.23]) for (let i = 0; i < 8; i++) {
    const theta = DEFAULT_INSTRUCTION_THETA + i * Math.PI / 4;
    const eye = new Vector3().setFromSphericalCoords(1, phi, theta);
    const right = new Vector3(Math.cos(theta), 0, -Math.sin(theta));
    const up = new Vector3().crossVectors(eye, right);
    // Solve the perspective frustum inequalities for every corner, including depth.
    let distance = 3;
    for (const x of [-half.x, half.x]) for (const y of [-half.y, half.y]) for (const z of [-half.z, half.z]) {
      const p = new Vector3(x, y, z);
      distance = Math.max(distance, p.dot(eye) + Math.max(0.3, Math.abs(p.dot(right)) / (tan * aspect), Math.abs(p.dot(up)) / tan));
    }
    distance *= 1.28;
    ray.origin.copy(eye).multiplyScalar(distance).add(target);
    const visibility = probes.map(([box, points]) => {
      let visible = 0;
      for (const point of points) {
        ray.direction.subVectors(point, ray.origin).normalize();
        if (!ray.intersectBox(box, surface)) continue;
        const depth = surface.distanceToSquared(ray.origin);
        if (!obstacles.some(other => other !== box && (other.containsPoint(ray.origin) ||
          ray.intersectBox(other, hit) && hit.distanceToSquared(ray.origin) < depth - 1e-5))) visible++;
      }
      return visible / points.length;
    });
    const current = visibility.slice(0, added.length);
    const support = Math.max(0, ...visibility.slice(added.length));
    const clearlyVisible = current.filter(v => v >= 0.34).length;
    const score = clearlyVisible * 24 + current.filter(v => v > 0).length * 12 +
      Math.min(...current) * 4 + current.reduce((sum, v) => sum + v, 0) / current.length * 2 +
      (support > 0 ? 3 : 0) + support * 0.3 -
      Math.abs(phi - DEFAULT_INSTRUCTION_PHI) * 0.24 - Math.log(distance) * 0.15;
    if (score > bestScore) {
      bestScore = score;
      result = { target, theta, phi, distance };
    }
  }
  return result;
}
