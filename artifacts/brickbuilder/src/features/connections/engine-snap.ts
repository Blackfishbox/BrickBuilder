import { Matrix4, Quaternion, Vector3 } from "three";
import type { Affine, ImportedModel } from "../formats/types";
import type { Position3 } from "../editor/model";
import { stackingBounds, localPartBounds } from "../engine/stacking";
import { worldMatrix } from "../engine/ldraw-geometry";
import { affine, matrix4, transformConnector } from "./description";
import { localConnections } from "./local-connections";
import { axes, intervals, potentialPair, profileOverlap } from "./profiles";
import type { Connector, ConnectionTransform } from "./types";
import { allContacts, hasUsableConnections, obstructed, occupied } from "./engine-contacts";
import { localStackedPosition } from "./engine-drag";
import {
  CAPTURE_REACH_LDU, EPS, boundsIndex, indexFor, neighbours,
} from "./engine-spatial";

const withinCaptureReach = (distance: number, reach = CAPTURE_REACH_LDU) => distance <= reach;

export function snapConnection(
  model: ImportedModel,
  id: string,
  desired: Position3,
  preferredY?: number,
  dragSurfaces = false,
): ConnectionTransform | null {
  const index = indexFor(model), original = index.entries.get(id), instance = original?.instance;
  if (!instance || !original?.connectors.length) return null;
  const desiredMatrix = [...instance.matrix] as Affine;
  desiredMatrix[3] = desired.x * 20;
  desiredMatrix[7] = -desired.y * 20;
  desiredMatrix[11] = desired.z * 20;
  const local = localConnections(model, instance.reference);
  let floor = -Infinity, hasMovingGeometry = false;
  try {
    const bounds = localPartBounds(model, instance.reference);
    if (!bounds.isEmpty()) {
      hasMovingGeometry = true;
      floor = Math.min(
        boundsIndex(model).floor,
        bounds.clone().applyMatrix4(worldMatrix(desiredMatrix)).min.y,
      );
    }
  } catch {
    // Connector evidence remains useful when the display mesh is not installed.
  }
  const moving = local.map(connector => transformConnector(connector, desiredMatrix))
    .filter((connector): connector is Connector => !!connector);
  const shift = new Vector3(
    desiredMatrix[3] - instance.matrix[3],
    desiredMatrix[7] - instance.matrix[7],
    desiredMatrix[11] - instance.matrix[11],
  );
  const query = original.box.clone().translate(shift).expandByScalar(CAPTURE_REACH_LDU);
  // Preserve collision-driven lifting for ordinary top-down dragging.
  const raised = localStackedPosition(model, id, desired);
  query.union(original.box.clone().translate(shift)
    .translate(new Vector3(0, -(raised.y - desired.y) * 20, 0))
    .expandByScalar(CAPTURE_REACH_LDU));
  const near = neighbours(index, query, id);
  const preserveOrientation = !!(instance.tiltX || instance.tiltZ);
  let best: ConnectionTransform | null = null, score = Infinity;
  const tried = new Set<string>();
  for (const a of moving) for (const entry of near) for (const b of entry.connectors) {
    if (!potentialPair(a, b)) continue;
    const aa = axes(a), bb = axes(b), distance = aa.position.distanceTo(bb.position);
    const planar = aa.position.clone().sub(bb.position);
    planar.addScaledVector(bb.y, -planar.dot(bb.y));
    if (!withinCaptureReach(planar.length())) continue;
    if (!withinCaptureReach(
      distance,
      Math.max(a.length, b.length) + CAPTURE_REACH_LDU + Math.abs(raised.y - desired.y) * 20,
    )) continue;
    for (const direction of [1, -1]) {
      let rotation: Matrix4;
      if (preserveOrientation) {
        if (!(a.family === "generic" && a.placement === "free" && b.placement === "free") &&
          aa.y.dot(bb.y) * direction < 1 - EPS) continue;
        rotation = new Matrix4();
      } else if (a.family === "generic" && a.placement === "free" && b.placement === "free") {
        rotation = new Matrix4();
      } else if (a.family === "generic") {
        rotation = matrix4(b.frame).setPosition(0, 0, 0)
          .multiply(matrix4(a.frame).setPosition(0, 0, 0).invert());
      } else {
        rotation = new Matrix4().makeRotationFromQuaternion(
          new Quaternion().setFromUnitVectors(aa.y, bb.y.clone().multiplyScalar(direction)),
        );
      }
      if (!preserveOrientation &&
        a.sections.some(section => ["A", "S"].includes(section.shape)) &&
        b.sections.some(section => ["A", "S"].includes(section.shape))) {
        const x = aa.x.clone().transformDirection(rotation);
        const angle = Math.atan2(bb.y.dot(x.clone().cross(bb.x)), x.dot(bb.x));
        const correction = angle - Math.round(angle / (Math.PI / 2)) * Math.PI / 2;
        rotation.premultiply(new Matrix4().makeRotationAxis(bb.y, correction));
      }
      const offsets = new Set<number>();
      const ai = intervals(a), bi = intervals(b);
      if (a.family === "generic") offsets.add(0);
      else {
        for (const x of ai.flatMap(segment => [segment.lo * direction, segment.hi * direction]))
          for (const y of bi.flatMap(segment => [segment.lo, segment.hi])) offsets.add(y - x);
        if (a.slide || b.slide) offsets.add(aa.position.clone().sub(bb.position).dot(bb.y));
      }
      for (const offset of offsets) {
        const roll = aa.x.clone().transformDirection(rotation).dot(bb.x);
        if (!profileOverlap(a, b, offset, direction, roll)) continue;
        const wanted = bb.position.clone().addScaledVector(bb.y, offset);
        const delta = wanted.clone().sub(aa.position);
        const horizontal = Math.hypot(delta.x, delta.z), vertical = Math.abs(delta.y);
        if (!withinCaptureReach(horizontal) ||
          !withinCaptureReach(vertical, CAPTURE_REACH_LDU + Math.abs(raised.y - desired.y) * 20)) continue;
        const sourceConnector = local.find(connector => connector.id === a.id)!;
        const transform = rotation.clone().multiply(matrix4(desiredMatrix).setPosition(0, 0, 0));
        const anchor = new Vector3(
          sourceConnector.frame[3], sourceConnector.frame[7], sourceConnector.frame[11],
        ).applyMatrix4(transform);
        const targetSource = localConnections(model, entry.instance.reference)
          .find(connector => connector.id === b.id)!;
        const targetAnchor = new Vector3(
          targetSource.frame[3], targetSource.frame[7], targetSource.frame[11],
        ).applyMatrix4(matrix4(entry.instance.matrix).setPosition(0, 0, 0));
        transform.setPosition(targetAnchor.addScaledVector(bb.y, offset).sub(anchor)
          .add(new Vector3(
            entry.instance.matrix[3], entry.instance.matrix[7], entry.instance.matrix[11],
          )));
        const matrix = affine(transform);
        if (preserveOrientation) {
          for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) matrix[i] = desiredMatrix[i];
        }
        const key = matrix.map(value => value.toFixed(5)).join(",");
        if (tried.has(key)) continue;
        tried.add(key);
        const transformed = local.map(connector => transformConnector(connector, matrix))
          .filter((connector): connector is Connector => !!connector);
        const contacts = allContacts(transformed, near, id, "candidate");
        if (!contacts.length || contacts.some(candidate => {
          const target = near.find(value => value.id === candidate.targetId)!.connectors
            .find(value => value.id === candidate.targetConnectorId)!;
          const source = transformed.find(value => value.id === candidate.movingConnectorId)!;
          return occupied(index, target, candidate.targetId, id, source);
        }) || hasMovingGeometry &&
          obstructed(model, id, matrix, contacts, transformed, near, floor, dragSurfaces)) continue;
        const cost = horizontal +
          Math.abs(matrix[7] + (preferredY ?? desired.y) * 20) * 0.05 +
          (1 - Math.abs(aa.y.dot(bb.y))) * 0.5 - contacts.length * 0.002;
        if (cost < score) {
          score = cost;
          best = { matrix, contacts, status: "candidate" };
        }
      }
    }
  }
  return best;
}

