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

const PATH_PROGRESS_EVERY = 64;
const PATH_STEP_STUDS = 0.25;
const PATH_YIELD_EVERY = 16;
const importedConnectorCache = new WeakMap<ImportedModel, Map<string, Connector[]>>();
const nativeConnectorCache = new WeakMap<ImportedModel, Map<string, Connector[]>>();
const instanceMapCache = new WeakMap<ImportedModel, Map<string, ImportedModel["instances"][number]>>();
const nativeBrickConnectorCache = new WeakMap<ImportedModel, WeakMap<Brick, Connector[]>>();
const brickBodyCache = new WeakMap<Brick, OBB>();
const brickBoundsCache = new WeakMap<Brick, Box3>();
const collisionQueryCache = new WeakMap<ImportedModel, {
  imported: ReturnType<typeof importedWarningQuery>;
  importedToBrick: ReturnType<typeof importedBrickWarningQuery>;
  mating: ReturnType<typeof diagnosticMatingRegions>;
}>();

function instancesById(model: ImportedModel) {
  let result = instanceMapCache.get(model);
  if (!result) {
    result = new Map(model.instances.map(instance => [instance.id, instance]));
    instanceMapCache.set(model, result);
  }
  return result;
}

function collisionQueries(model: ImportedModel) {
  let result = collisionQueryCache.get(model);
  if (!result) {
    result = {
      imported: importedWarningQuery(model),
      importedToBrick: importedBrickWarningQuery(model),
      mating: diagnosticMatingRegions(model),
    };
    collisionQueryCache.set(model, result);
  }
  return result;
}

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
  const cached = brickBodyCache.get(brick);
  if (cached) return cached;
  const { studsX, studsZ } = BRICK_DEFINITIONS[brick.type];
  const rotation = brickRotationMatrix(brick);
  const center = new Vector3(0, BRICK_HEIGHT / 2, 0).applyMatrix4(brickTransformMatrix(brick));
  const result = new OBB(center, new Vector3(studsX / 2 - 1e-5, BRICK_HEIGHT / 2 - 1e-5, studsZ / 2 - 1e-5),
    new Matrix3().setFromMatrix4(rotation));
  brickBodyCache.set(brick, result);
  return result;
}

function shifted(matrix: Affine, direction: Vector3, distance: number): Affine {
  const result = [...matrix] as Affine;
  result[3] += direction.x * distance * 20;
  result[7] -= direction.y * distance * 20;
  result[11] += direction.z * distance * 20;
  return result;
}

function brickAt(base: OBB, direction: Vector3, distance: number): OBB {
  return new OBB(base.center.clone().addScaledVector(direction, distance), base.halfSize.clone(), base.rotation.clone());
}

function brickBounds(brick: Brick) {
  let result = brickBoundsCache.get(brick);
  if (!result) { result = brickConstructionBounds(brick); brickBoundsCache.set(brick, result); }
  return result;
}

function overlapSamples(moving: Box3, obstacle: Box3, direction: Vector3, travel: number): number[] | undefined {
  let enter = 0;
  let exit = travel;
  for (const axis of ["x", "y", "z"] as const) {
    const velocity = direction[axis];
    if (Math.abs(velocity) < 1e-8) {
      if (moving.max[axis] <= obstacle.min[axis] || obstacle.max[axis] <= moving.min[axis]) return;
      continue;
    }
    const first = (obstacle.min[axis] - moving.max[axis]) / velocity;
    const second = (obstacle.max[axis] - moving.min[axis]) / velocity;
    enter = Math.max(enter, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (exit < enter) return;
  }
  enter = Math.max(0, enter);
  exit = Math.min(travel, exit);
  if (exit < enter) return;
  const width = exit - enter;
  if (width < 1e-6) return [enter];
  if (width <= PATH_STEP_STUDS) return [exit, (enter + exit) / 2, enter];
  const count = Math.ceil(width / PATH_STEP_STUDS);
  return Array.from({ length: count + 1 }, (_, index) => enter + width * index / count).reverse();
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
  const instance = instancesById(model).get(instanceId);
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
  let byBrick = nativeBrickConnectorCache.get(model);
  if (!byBrick) { byBrick = new WeakMap(); nativeBrickConnectorCache.set(model, byBrick); }
  const cached = byBrick.get(brick);
  if (cached) return cached;
  const reference = `${BRICK_DEFINITIONS[brick.type].ldrawId}.dat`;
  const result = cachedConnectors(nativeConnectorCache, model, reference,
    () => describeConnections(reference, model).connectors)
    .map(connector => transformConnector(connector, brickLDrawMatrix(brick)))
    .filter((connector): connector is NonNullable<typeof connector> => !!connector);
  byBrick.set(brick, result);
  return result;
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
    const instance = instancesById(model).get(id);
    const importedMoving = instance ? index.entries.get(id)?.connectors ?? [] : [];
    const nativeMoving = bricks.get(id) ? nativeConnectors(bricks.get(id)!, model) : [];
    for (const obstacleId of placed) {
      if (!connections.get(id)?.has(obstacleId)) continue;
      const obstacleBrick = bricks.get(obstacleId);
      const obstacleInstance = instancesById(model).get(obstacleId);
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
  const movingInstance = model && instancesById(model).get(id);
  const movingBrick = bricks.get(id);
  const movingBody = movingBrick ? brickBody(movingBrick) : undefined;
  if (!movingInstance && !movingBrick) return false;
  const movingBounds = movingInstance ? importedBounds.get(id) : brickConstructionBounds(movingBrick!);
  if (!movingBounds) return false;
  const dirs = directionsFor(id, placed, model, bricks, connections);
  if (!dirs.length) return false;

  const allBounds = new Box3();
  for (const obstacleId of placed) {
    const box = importedBounds.get(obstacleId) ?? (bricks.has(obstacleId)
      ? brickBounds(bricks.get(obstacleId)!) : undefined);
    if (box) allBounds.union(box);
  }
  allBounds.union(movingBounds);
  const travel = Math.max(2, allBounds.isEmpty() ? 2 : allBounds.getSize(new Vector3()).length() + 2);
  const obstacles = [...placed].map(obstacleId => ({
    id: obstacleId,
    bounds: importedBounds.get(obstacleId) ?? (bricks.has(obstacleId)
      ? brickBounds(bricks.get(obstacleId)!) : undefined),
    instance: model && instancesById(model).get(obstacleId),
    brick: bricks.get(obstacleId),
    body: bricks.has(obstacleId) ? brickBody(bricks.get(obstacleId)!) : undefined,
  })).filter((entry): entry is {
    id: string;
    bounds: Box3;
    instance: ImportedModel["instances"][number] | undefined;
    brick: Brick | undefined;
    body: OBB | undefined;
  } => !!entry.bounds);
  const directionalTasks = dirs.map(direction => {
    const swept = movingBounds.clone().union(movingBounds.clone().translate(direction.clone().multiplyScalar(travel)));
    const tasks = obstacles.flatMap(obstacle => {
      if (!swept.intersectsBox(obstacle.bounds)) return [];
      const distances = overlapSamples(movingBounds, obstacle.bounds, direction, travel);
      return distances?.length ? [{ obstacle, distances }] : [];
    });
    return { direction, tasks };
  });
  const totalSamples = directionalTasks.reduce((total, direction) =>
    total + direction.tasks.reduce((sum, task) => sum + task.distances.length, 0), 0);
  let completedSamples = 0;
  onProgress?.({ completed: 0, total: totalSamples });
  const reportSample = async () => {
    completedSamples++;
    checkAbort();
    if (completedSamples % PATH_YIELD_EVERY === 0) {
      if (completedSamples % PATH_PROGRESS_EVERY === 0) {
        onProgress?.({ completed: completedSamples, total: totalSamples });
      }
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkAbort();
    }
  };

  if (model && totalSamples) {
    const MAX_PATH_COLLISION_TESTS = 24_000;
    if (totalSamples > MAX_PATH_COLLISION_TESTS) return false;
  }
  const query = model && collisionQueries(model);
  const contacts = model && activeConnections(model, id);

  for (const { direction, tasks } of directionalTasks) {
    checkAbort();
    let clear = true;
    for (const { obstacle, distances } of tasks) {
      const { id: obstacleId, instance: obstacleInstance, brick: obstacleBrick, body: obstacleBody } = obstacle;
      // The model contains only resolved occurrences in this broad phase.
      if (movingInstance && obstacleInstance && query) {
        const permitted = contacts!.some(contact => contact.targetId === obstacleId);
        for (const distance of distances) {
          await reportSample();
          const pose = shifted(movingInstance.matrix, direction, distance);
          const allowed = permitted ? query.mating(movingInstance.reference, pose,
            obstacleInstance.reference, obstacleInstance.matrix) : undefined;
          if (query.imported(movingInstance.reference, pose, obstacleInstance.reference,
            obstacleInstance.matrix, allowed) !== "clear") { clear = false; break; }
        }
      } else if (movingInstance && obstacleBrick && query) {
        for (const distance of distances) {
          await reportSample();
          const pose = shifted(movingInstance.matrix, direction, distance);
          const allowed = connections.get(id)?.has(obstacleId)
            ? nativeMatingRegion(model!, id, pose, obstacleBrick) : undefined;
          if (query.importedToBrick(movingInstance.reference, pose, obstacleBody!,
            allowed) !== "clear") { clear = false; break; }
        }
      } else if (movingBrick && obstacleInstance && query) {
        for (const distance of distances) {
          await reportSample();
          const body = brickAt(movingBody!, direction, distance);
          const moving = { ...movingBrick, x: movingBrick.x + direction.x * distance,
            y: movingBrick.y + direction.y * distance, z: movingBrick.z + direction.z * distance };
          const allowed = connections.get(id)?.has(obstacleId)
            ? nativeMatingRegion(model!, obstacleId, obstacleInstance.matrix, moving) : undefined;
          if (query.importedToBrick(obstacleInstance.reference, obstacleInstance.matrix, body,
            allowed) !== "clear") {
            clear = false; break;
          }
        }
      } else if (movingBrick && obstacleBrick) {
        for (const distance of distances) {
          await reportSample();
          if (brickAt(movingBody!, direction, distance).intersectsOBB(obstacleBody!)) {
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
