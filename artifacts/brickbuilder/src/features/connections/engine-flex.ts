import { Box3, type Camera, Vector3 } from "three";
import type { ImportedModel } from "../formats/types";
import { BRICK_DEFINITIONS, type Brick } from "../editor/model";
import { brickLDrawMatrix } from "../editor/brick-transform";
import { matrix4 } from "./description";
import { indexFor, buckets, type Entry } from "./engine-spatial";

export interface FlexEndpointSnap {
  worldScene: [number, number, number];
  /** Outward unit axis of the snapped stud/pin/connector in Three.js scene space. */
  axisWorldScene?: [number, number, number];
  targetId: string;
  connectorId: string;
}

export interface FlexSnapPointer {
  camera: Camera;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  maxScreenPx?: number;
}

/**
 * Magnetically snap a flexible part endpoint to the nearest connector or native
 * stud. Pointer matching checks all 3D depths before falling back to proximity.
 */
export function snapFlexEndpoint(
  model: ImportedModel | undefined,
  bricks: readonly Brick[],
  flexId: string,
  worldScenePoint: Vector3,
  offsetY: number,
  hiddenIds?: ReadonlySet<string>,
  reachStuds = 1.25,
  pointer?: FlexSnapPointer,
): FlexEndpointSnap | null {
  if (pointer && pointer.width > 0 && pointer.height > 0) {
    const maxPx = pointer.maxScreenPx ?? 48;
    const maxPxSq = maxPx * maxPx;
    pointer.camera.updateMatrixWorld();
    const camPos = new Vector3();
    pointer.camera.getWorldPosition(camPos);
    const tmp = new Vector3();
    const worldVec = new Vector3();
    let bestScore = Infinity;
    let bestScreen: FlexEndpointSnap | null = null;

    const considerWorldScene = (
      wx: number,
      wy: number,
      wz: number,
      targetId: string,
      connectorId: string,
      axisScene?: [number, number, number],
      priorityBonus = 0,
    ) => {
      worldVec.set(wx, wy, wz);
      tmp.copy(worldVec).project(pointer.camera);
      if (tmp.z < -1 || tmp.z > 1) return;
      const sx = (tmp.x * 0.5 + 0.5) * pointer.width;
      const sy = (-tmp.y * 0.5 + 0.5) * pointer.height;
      const dx = sx - pointer.screenX, dy = sy - pointer.screenY;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxPxSq) return;
      const camDist = camPos.distanceTo(worldVec);
      const score = Math.sqrt(distSq) + camDist * 0.35 - priorityBonus;
      if (score < bestScore) {
        bestScore = score;
        bestScreen = {
          worldScene: [wx, wy, wz],
          ...(axisScene ? { axisWorldScene: axisScene } : {}),
          targetId,
          connectorId,
        };
      }
    };

    if (model) {
      const index = indexFor(model);
      for (const entry of index.entries.values()) {
        if (entry.id === flexId || hiddenIds?.has(entry.id) || entry.connectors.length === 0) continue;
        for (const connector of entry.connectors) {
          const frame = connector.frame;
          const axisLdu = new Vector3(frame[1], frame[5], frame[9]);
          const axisLen = axisLdu.length();
          let axisScene: [number, number, number] | undefined;
          if (axisLen > 1e-4) {
            axisLdu.divideScalar(axisLen);
            // In LDraw, a non-centered stud/pin extends along -Y. Convert the
            // outward direction to Three.js scene coordinates.
            axisScene = [-axisLdu.x, axisLdu.y, -axisLdu.z];
          }
          const bonus = connector.gender === "M" ? 8 : 0;
          considerWorldScene(
            frame[3] / 20, -frame[7] / 20 + offsetY, frame[11] / 20,
            entry.id, connector.id, axisScene, bonus,
          );
          if (connector.length > 4 && axisLen > 1e-4) {
            const lo = connector.centered ? -connector.length * 0.5 : 0;
            const hi = connector.centered ? connector.length * 0.5 : connector.length;
            for (const endOffset of [lo, hi]) {
              if (Math.abs(endOffset) < 1e-3) continue;
              const px = frame[3] + axisLdu.x * endOffset;
              const py = frame[7] + axisLdu.y * endOffset;
              const pz = frame[11] + axisLdu.z * endOffset;
              considerWorldScene(
                px / 20, -py / 20 + offsetY, pz / 20,
                entry.id, connector.id, axisScene, bonus,
              );
            }
          }
        }
      }
    }

    for (const brick of bricks) {
      if (brick.id === flexId || hiddenIds?.has(brick.id)) continue;
      const definition = BRICK_DEFINITIONS[brick.type];
      const mat = matrix4(brickLDrawMatrix(brick));
      const upLdu = new Vector3(0, -1, 0).transformDirection(mat);
      const axisScene: [number, number, number] = [upLdu.x, -upLdu.y, upLdu.z];
      for (let sx = 0; sx < definition.studsX; sx++) {
        for (let sz = 0; sz < definition.studsZ; sz++) {
          const lx = (sx - (definition.studsX - 1) / 2) * 20;
          const lz = (sz - (definition.studsZ - 1) / 2) * 20;
          const studLdu = new Vector3(lx, 0, lz).applyMatrix4(mat);
          considerWorldScene(
            studLdu.x / 20, -studLdu.y / 20, studLdu.z / 20,
            brick.id, `stud-${sx}-${sz}`, axisScene, 8,
          );
        }
      }
    }
    if (bestScreen) return bestScreen;
  }

  const reachLdu = reachStuds * 20;
  const queryLdu = new Vector3(
    worldScenePoint.x * 20,
    -(worldScenePoint.y - offsetY) * 20,
    worldScenePoint.z * 20,
  );
  let bestDistSq = reachLdu * reachLdu;
  let best: FlexEndpointSnap | null = null;
  if (model) {
    const index = indexFor(model);
    const searchBox = new Box3(
      queryLdu.clone().addScalar(-reachLdu),
      queryLdu.clone().addScalar(reachLdu),
    );
    const candidates = new Set<Entry>(index.wide);
    buckets(searchBox, key => {
      for (const entry of index.cells.get(key) ?? []) candidates.add(entry);
    });
    for (const entry of candidates) {
      if (entry.id === flexId || hiddenIds?.has(entry.id) || !entry.box.intersectsBox(searchBox)) continue;
      for (const connector of entry.connectors) {
        const frame = connector.frame;
        const origin = new Vector3(frame[3], frame[7], frame[11]);
        let candidatePoint = origin;
        if (connector.length > 4) {
          const axis = new Vector3(frame[1], frame[5], frame[9]);
          const axisLen = axis.length();
          if (axisLen > 1e-4) {
            axis.divideScalar(axisLen);
            const lo = connector.centered ? -connector.length * 0.5 : 0;
            const hi = connector.centered ? connector.length * 0.5 : connector.length;
            const projection = Math.max(lo, Math.min(
              hi,
              queryLdu.clone().sub(origin).dot(axis),
            ));
            candidatePoint = origin.clone().addScaledVector(axis, projection);
          }
        }
        const distSq = queryLdu.distanceToSquared(candidatePoint);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          best = {
            worldScene: [
              candidatePoint.x / 20,
              -candidatePoint.y / 20 + offsetY,
              candidatePoint.z / 20,
            ],
            targetId: entry.id,
            connectorId: connector.id,
          };
        }
      }
    }
  }
  for (const brick of bricks) {
    if (brick.id === flexId || hiddenIds?.has(brick.id)) continue;
    const definition = BRICK_DEFINITIONS[brick.type];
    const mat = matrix4(brickLDrawMatrix(brick));
    for (let sx = 0; sx < definition.studsX; sx++) {
      for (let sz = 0; sz < definition.studsZ; sz++) {
        const lx = (sx - (definition.studsX - 1) / 2) * 20;
        const lz = (sz - (definition.studsZ - 1) / 2) * 20;
        const studLdu = new Vector3(lx, 0, lz).applyMatrix4(mat);
        const distSq = queryLdu.distanceToSquared(studLdu);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          best = {
            worldScene: [studLdu.x / 20, -studLdu.y / 20, studLdu.z / 20],
            targetId: brick.id,
            connectorId: `stud-${sx}-${sz}`,
          };
        }
      }
    }
  }
  return best;
}
