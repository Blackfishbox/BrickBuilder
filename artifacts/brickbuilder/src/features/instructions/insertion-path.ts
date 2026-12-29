import { Box3, Matrix3, Matrix4, Vector3 } from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";
import type { Brick } from "../editor/model";
import { BRICK_DEFINITIONS, BRICK_HEIGHT } from "../editor/model";
import { brickLDrawMatrix, brickRotationMatrix, brickTransformMatrix } from "../editor/brick-transform";
import type { Affine, ImportedModel } from "../formats/types";
import { diagnosticMatingRegions, activeConnections } from "../connections/engine";
import { contact } from "../connections/engine-contacts";
import { indexFor } from "../connections/engine-spatial";
import { describeConnections, transformConnector } from "../connections/description";
import { localConnections } from "../connections/local-connections";
import { matingVolume } from "../connections/obstruction";
import type { Connector } from "../connections/types";
import { importedBrickWarningQuery, importedWarningQuery } from "../engine/imported-collision";
import { brickConstructionBounds } from "../engine/construction-floor";

const MAX_PATH_SAMPLES = 2048;
const PATH_STEP_STUDS = 0.25;
const PATH_YIELD_EVERY = 16;
const importedConnectorCache = new WeakMap<ImportedModel, Map<string, Connector[]>>();
const nativeConnectorCache = new WeakMap<ImportedModel, Map<string, Connector[]>>();

function cachedConnectors(
  cache: WeakMap<ImportedModel, Map<string, Connector[]>>,
  model: ImportedModel,
  reference: string,
  create: () => Connector[],
): Connector[] {
  let byReference = cache.get(model);
  if (!byReference) { byReference = new Map(); cache.set(model, byReference); }
  let result = byReference.get(reference);
  if (!result) { result = create(); byReference.set(reference, result); }
  return result;
}

function brickBody(brick: Brick): OBB {
  const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type];
  const rotation = brickRotationMatrix(brick);
  const center = new Vector3(0, BRICK_HEIGHT / 2, 0).applyMatrix4(brickTransformMatrix(brick));
  return new OBB(center, new Vector3(studsX / 2 - 1e-5, BRICK_HEIGHT / 2 - 1e-5, studsZ / 2 - 1e-5),
    new Matrix3().setFromMatrix4(rotation));
}

function shifted(matrix: Affine, direction: Vector3, distance: number): Affine {
  const result = [...matrix] as Affine;
  result[3] += direction.x * distance * 20;
  result[7] -= direction.y * distance * 20;
  result[11] += direction.z * distance * 20;
  return result;
}

function brickAt(brick: Brick, direction: Vector3, distance: number): OBB {
  const body = brickBody(brick);
  body.center.addScaledVector(direction, distance);
  return body;
}

export interface InsertionPathProgress {
  completed: number;
  total: number;
}

function nativeMatingRegion(
  model: ImportedModel,
  instanceId: string,
  instanceMatrix: Affine,
  brick: Brick,
): ((point: Vector3) => boolean) | undefined {
  const instance = model.instances.find(part => part.id === instanceId);
  if (!instance) return;
  const moving = cachedConnectors(importedConnectorCache, model, instance.reference,
    () => localConnections(model, instance.reference))
    .map(connector => transformConnector(connector, instanceMatrix))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
  const target = cachedConnectors(nativeConnectorCache, model, reference,
    () => describeConnections(reference, model).connectors)
    .map(connector => transformConnector(connector, brickLDrawMatrix(brick)))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  const volumes = moving.flatMap(source => target.flatMap(receiver =>
    contact(source, receiver, instanceId, brick.id, "verified") ? [matingVolume(source, receiver)] : []));
  if (!volumes.length) return;
  return point => {
    const ldu = point.clone().multiply(new Vector3(20, -20, 20));
    return volumes.some(contains => contains(ldu));
  };
}

function nativeConnectors(brick: Brick, model: ImportedModel) {
  const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
  return cachedConnectors(nativeConnectorCache, model, reference,
    () => describeConnections(reference, model).connectors)
    .map(connector => transformConnector(connector, brickLDrawMatrix(brick)))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
}

function directionsFor(
  id: string,
  placed: ReadonlySet<string>,
  model: ImportedModel | undefined,
  bricks: ReadonlyMap<string, Brick>,
  connections: ReadonlyMap<string, ReadonlySet<string>>,
): Vector3[] {
  const directions: Vector3[] = [];
  const addOne = (direction: Vector3) => {
    if (direction.lengthSq() < 0.9) return;
    direction.normalize();
    if (!directions.some(other => other.dot(direction) > 0.999)) directions.push(direction);
  };
  const add = (axis: Vector3) => {
    if (axis.lengthSq() < 0.9) return;
    axis.normalize();
    addOne(axis.clone().negate());
    addOne(axis.clone());
  };
  add(new Vector3(0, 1, 0));
  if (model) {
    const index = indexFor(model);
    const addConnector = (source: Connector) => {
      const frame = new Matrix4().set(
        source.frame[0], source.frame[1], source.frame[2], source.frame[3],
        source.frame[4], source.frame[5], source.frame[6], source.frame[7],
        source.frame[8], source.frame[9], source.frame[10], source.frame[11],
        0, 0, 0, 1,
      );
      const axis = new Vector3().setFromMatrixColumn(frame, 1);
      axis.y *= -1;
      if (source.family === "cylinder") {
        if (source.caps === "A") addOne(axis);
        else if (source.caps === "B" || (source.caps === "one" && source.gender === "F")) addOne(axis.negate());
        else if (source.caps === "one") addOne(axis);
        else add(axis);
      } else {
        for (const column of source.family === "generic" ? [0, 1, 2] : [0, 2]) {
          const vector = new Vector3().setFromMatrixColumn(frame, column);
          vector.y *= -1;
          add(vector);
        }
      }
    };
    for (const contact of activeConnections(model, id)) {
      if (!placed.has(contact.targetId)) continue;
      const source = index.entries.get(id)?.connectors.find(connector => connector.id === contact.movingConnectorId);
      if (source) addConnector(source);
    }
    const instance = model.instances.find(part => part.id === id);
    const importedMoving = instance ? index.entries.get(id)?.connectors ?? [] : [];
    const nativeMoving = bricks.get(id) ? nativeConnectors(bricks.get(id)!, model) : [];
    for (const obstacleId of placed) {
      if (!connections.get(id)?.has(obstacleId)) continue;
      const obstacleBrick = bricks.get(obstacleId);
      const obstacleInstance = model.instances.find(part => part.id === obstacleId);
      const sourceConnectors = instance ? importedMoving : nativeMoving;
      const targetConnectors = obstacleBrick ? nativeConnectors(obstacleBrick, model) :
        obstacleInstance ? index.entries.get(obstacleId)?.connectors ?? [] : [];
      for (const source of sourceConnectors) {
        if (targetConnectors.some(target => contact(source, target, id, obstacleId, "verified"))) addConnector(source);
      }
    }
  }
  return directions;
}

/** Require a straight, collision-free insertion path through the current assembly.
 * Unresolved geometry, collision-query uncertainty, and paths over budget fail closed.
 */
export async function hasClearInsertionPath(
  id: string,
  placed: ReadonlySet<string>,
  model: ImportedModel | undefined,
  importedBounds: ReadonlyMap<string, Box3>,
  bricks: ReadonlyMap<string, Brick>,
  connections: ReadonlyMap<string, ReadonlySet<string>>,
  signal?: AbortSignal,
  onProgress?: (progress: InsertionPathProgress) => void,
): Promise<boolean> {
  const checkAbort = () => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  };
  checkAbort();
  const movingInstance = model?.instances.find(instance => instance.id === id);
  const movingBrick = bricks.get(id);
  if (!movingInstance && !movingBrick) return false;
  const movingBounds = movingInstance ? importedBounds.get(id) : brickConstructionBounds(movingBrick!);
  if (!movingBounds) return false;
  const dirs = directionsFor(id, placed, model, bricks, connections);
  if (!dirs.length) return false;

  const allBounds = new Box3();
  for (const obstacleId of placed) {
    const box = importedBounds.get(obstacleId) ?? (bricks.has(obstacleId)
      ? brickConstructionBounds(bricks.get(obstacleId)!) : undefined);
    if (box) allBounds.union(box);
  }
  allBounds.union(movingBounds);
  const travel = Math.max(2, allBounds.isEmpty() ? 2 : allBounds.getSize(new Vector3()).length() + 2);
  const samples = Math.ceil(travel / PATH_STEP_STUDS);
  if (samples > MAX_PATH_SAMPLES) return false;
  const obstacles = [...placed].map(obstacleId => ({
    id: obstacleId,
    bounds: importedBounds.get(obstacleId) ?? (bricks.has(obstacleId)
      ? brickConstructionBounds(bricks.get(obstacleId)!) : undefined),
  })).filter((entry): entry is { id: string; bounds: Box3 } => !!entry.bounds);
  const totalSamples = dirs.reduce((total, direction) => {
    const swept = movingBounds.clone().union(movingBounds.clone().translate(direction.clone().multiplyScalar(travel)));
    return total + obstacles.filter(obstacle => swept.intersectsBox(obstacle.bounds)).length * (samples + 1);
  }, 0);
  let completedSamples = 0;
  onProgress?.({ completed: 0, total: totalSamples });
  const reportSample = async () => {
    completedSamples++;
    checkAbort();
    if (completedSamples % PATH_YIELD_EVERY === 0) {
      onProgress?.({ completed: completedSamples, total: totalSamples });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkAbort();
    }
  };

  const importedCollision = model && importedWarningQuery(model);
  const importedToBrick = model && importedBrickWarningQuery(model);
  const mating = model && diagnosticMatingRegions(model);
  const contacts = model && activeConnections(model, id);

  for (const direction of dirs) {
    checkAbort();
    const swept = movingBounds.clone().union(movingBounds.clone().translate(direction.clone().multiplyScalar(travel)));
    let clear = true;
    for (const obstacle of obstacles) {
      const obstacleId = obstacle.id;
      const obstacleInstance = model?.instances.find(instance => instance.id === obstacleId);
      const obstacleBrick = bricks.get(obstacleId);
      const obstacleBounds = obstacle.bounds;
      if (!swept.intersectsBox(obstacleBounds)) continue;

      // The model contains only resolved occurrences in this broad phase.
      if (movingInstance && obstacleInstance && importedCollision) {
        const permitted = contacts!.some(contact => contact.targetId === obstacleId);
        for (let sample = samples; sample >= 0; sample--) {
          await reportSample();
          const distance = travel * sample / samples;
          const pose = shifted(movingInstance.matrix, direction, distance);
          const box = movingBounds.clone().translate(direction.clone().multiplyScalar(distance));
          if (!box.intersectsBox(obstacleBounds)) continue;
          const allowed = permitted ? mating!(movingInstance.reference, pose,
            obstacleInstance.reference, obstacleInstance.matrix) : undefined;
          if (importedCollision(movingInstance.reference, pose, obstacleInstance.reference,
            obstacleInstance.matrix, allowed) !== "clear") { clear = false; break; }
        }
      } else if (movingInstance && obstacleBrick && importedToBrick) {
        for (let sample = samples; sample >= 0; sample--) {
          await reportSample();
          const distance = travel * sample / samples;
          const box = movingBounds.clone().translate(direction.clone().multiplyScalar(distance));
          if (!box.intersectsBox(obstacleBounds)) continue;
          const pose = shifted(movingInstance.matrix, direction, distance);
          const allowed = connections.get(id)?.has(obstacleId)
            ? nativeMatingRegion(model!, id, pose, obstacleBrick) : undefined;
          if (importedToBrick(movingInstance.reference, pose, brickAt(obstacleBrick, new Vector3(), 0),
            allowed) !== "clear") { clear = false; break; }
        }
      } else if (movingBrick && obstacleInstance && importedToBrick) {
        for (let sample = samples; sample >= 0; sample--) {
          await reportSample();
          const distance = travel * sample / samples;
          const body = brickAt(movingBrick, direction, distance);
          const moving = { ...movingBrick, x: movingBrick.x + direction.x * distance,
            y: movingBrick.y + direction.y * distance, z: movingBrick.z + direction.z * distance };
          const allowed = connections.get(id)?.has(obstacleId)
            ? nativeMatingRegion(model!, obstacleId, obstacleInstance.matrix, moving) : undefined;
          if (importedToBrick(obstacleInstance.reference, obstacleInstance.matrix, body,
            allowed) !== "clear") {
            clear = false; break;
          }
        }
      } else if (movingBrick && obstacleBrick) {
        for (let sample = samples; sample >= 0; sample--) {
          await reportSample();
          if (brickAt(movingBrick, direction, travel * sample / samples).intersectsOBB(brickBody(obstacleBrick))) {
            clear = false; break;
          }
        }
      } else {
        clear = false;
      }
      if (!clear) break;
    }
    if (clear) {
      onProgress?.({ completed: totalSamples, total: totalSamples });
      return true;
    }
  }
  onProgress?.({ completed: totalSamples, total: totalSamples });
  return false;
}
