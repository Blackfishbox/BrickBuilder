import { Box3, Euler, Matrix4, Quaternion, Vector3 } from "three";
import type { Brick, BuilderDocument, Position3 } from "./model";
import { normalizeTiltAngle } from "./brick-transform";
import { clampRotationAngle } from "./model";
import type { ImportedInstance, ImportedModel, Affine } from "../formats/types";
import type { LibraryPart } from "../parts/types";
import { candidates } from "@workspace/ldraw-source";
import { MAX_PART_BATCH_PLACEMENT_UNITS } from "../parts/placement-limits";
import { COLORS, resolveColor } from "../formats/colors";
import { importLDraw } from "../formats/ldraw/import";
import { referenceLine } from "../formats/ldraw/parser";
import { compilePart, reuseGeometryCache, worldMatrix } from "../engine/ldraw-geometry";
import { localPartBounds, stackingBounds } from "../engine/stacking";
import { groundedTransform } from "./positioning";
import type { InventoryChoice } from "../inventory/types";
import { allocatedCounts, MAX_INVENTORY_SPREAD_UNITS, type InventorySpreadRequest, requireAvailable } from "../inventory/accounting";
import { getImportPartFailures } from "../formats/import-failures";
import { brickBounds, brickTransformMatrix, clampBrickToGround } from "./brick-transform";
import { affineRotationQuaternion, importedControlAngles } from "./imported-control-angles";
import { carryPreviousConnections, rememberExistingConnection } from "../connections/engine";
import { buildFlexLDrawContent, isPerpendicularCap } from "../flex/geometry";
import { createDefaultFlexSpec, FLEX_PRESETS } from "../flex/presets";
import { resolveFlexSpecForInstance } from "../flex/detect";
import type { FlexEndCap, FlexProfileId, FlexSpec } from "../flex/types";

export interface PreparedPart {
  part: LibraryPart;
  model: ImportedModel;
  bottom: number;
}

interface PreparedResourceMerge {
  resources: ImportedModel["resources"];
  referenceFor(model: ImportedModel, reference: string): string;
}

function resourceAlias(path: string, content: string, resources: ImportedModel["resources"], reserved: ImportedModel["resources"]): string {
  let hash = 2166136261;
  for (const char of `${path}\n${content}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const digest = (hash >>> 0).toString(16).padStart(8, "0");
  const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.dat$/i, "").slice(0, 40) || "part";
  for (let suffix = 0; ; suffix++) {
    const alias = `p/bb-${digest}-${basename}${suffix ? `-${suffix}` : ""}.dat`;
    if (Object.hasOwn(reserved, alias)) continue;
    if (!resources[alias] || resources[alias].content === content) return alias;
  }
}

function rewrittenResourceContent(
  content: string,
  modelResources: ImportedModel["resources"],
  aliases: ReadonlyMap<string, string>,
): string {
  const lines = content.split(/(\r?\n)/);
  let changed = false;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index];
    if (!/^\s*1\s/.test(line)) continue;
    const reference = referenceLine(line).reference;
    const resolved = candidates(reference).find(path => Object.hasOwn(modelResources, path));
    const alias = resolved ? aliases.get(resolved) : undefined;
    if (!alias) continue;
    const tokens = line.trim().split(/\s+/);
    lines[index] = `${tokens.slice(0, 14).join(" ")} ${alias}`;
    changed = true;
  }
  return changed ? lines.join("") : content;
}

/**
 * Merge library geometry without replacing project-local files that happen to
 * use the same LDraw path. Rewrite parent references so each inserted part
 * keeps its own source closure.
 */
function mergePreparedResources(
  existing: ImportedModel["resources"],
  models: readonly ImportedModel[],
): PreparedResourceMerge {
  const resources = { ...existing };
  const aliasesByModel = new Map<ImportedModel, Map<string, string>>();

  for (const model of new Set(models)) {
    const sourceResources = model.resources;
    const aliases = new Map<string, string>();
    aliasesByModel.set(model, aliases);
    for (const [path, file] of Object.entries(sourceResources)) {
      if (resources[path] && resources[path].content !== file.content) {
        aliases.set(path, resourceAlias(path, file.content, resources, sourceResources));
      }
    }

    let addedAlias = true;
    while (addedAlias) {
      addedAlias = false;
      for (const [path, file] of Object.entries(sourceResources)) {
        if (aliases.has(path)) continue;
        const rewritten = rewrittenResourceContent(file.content, sourceResources, aliases);
        if (rewritten !== file.content) {
          aliases.set(path, resourceAlias(path, file.content, resources, sourceResources));
          addedAlias = true;
        }
      }
    }

    for (const [path, file] of Object.entries(sourceResources)) {
      const storedPath = aliases.get(path) ?? path;
      const content = rewrittenResourceContent(file.content, sourceResources, aliases);
      const existingFile = resources[storedPath];
      if (existingFile && existingFile.content !== content) {
        throw new Error(`LDraw-Quellkonflikt konnte nicht sicher getrennt werden: ${path}.`);
      }
      if (!existingFile) {
        resources[storedPath] = storedPath === path && content === file.content
          ? file : { ...file, path: storedPath, content };
      }
    }
  }

  return {
    resources,
    referenceFor(model, reference) {
      const aliases = aliasesByModel.get(model);
      if (!aliases) return reference;
      const resolved = candidates(reference).find(path => Object.hasOwn(model.resources, path));
      return resolved ? aliases.get(resolved) ?? reference : reference;
    },
  };
}

export function appearanceCode(hex: string, code?: string): string {
  if (code && resolveColor(code)) return code;
  return COLORS.find(color => color.hex.toLowerCase() === hex.toLowerCase())?.ldrawCode ??
    `0x2${hex.replace("#", "").toUpperCase()}`;
}
export async function prepareLibraryPart(part: LibraryPart, signal?: AbortSignal): Promise<PreparedPart> {
  const reference = `${part.ldrawId.replace(/\.dat$/i, "")}.dat`;
  const bytes = new TextEncoder().encode(`0 LDraw placement\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 ${reference}\n`);
  const document = await importLDraw(bytes, "placement.ldr", "ldr", bytes, { signal, online: true, retry: true });
  signal?.throwIfAborted();
  const model = document.imported!, instance = model.instances[0];
  if (!instance || instance.part.status !== "resolved") {
    const reasons = getImportPartFailures(model).flatMap(failure => failure.reasons);
    throw new Error(`LDraw ${part.ldrawId}: Geometrie konnte nicht geladen werden. ${
      reasons.join(" ") || "Keine vollständige Geometrie verfügbar."
    }`);
  }
  const bounds = new Box3(), point = new Vector3(), matrix = worldMatrix(instance.matrix);
  for (const surface of compilePart(model, reference, "16")) {
    for (let i = 0; i < surface.positions.length; i += 3) bounds.expandByPoint(point.fromArray(surface.positions, i).applyMatrix4(matrix));
  }
  if (bounds.isEmpty()) throw new Error(`LDraw ${part.ldrawId}: keine darstellbaren Flächen.`);
  return { part, model, bottom: bounds.min.y };
}

export function editImported(
  document: BuilderDocument, id: string | readonly string[],
  transform: (instance: ImportedInstance) => ImportedInstance | null,
): BuilderDocument {
  const ids = typeof id === "string" ? new Set([id]) : new Set(id);
  if (!ids.size || !document.imported?.instances.some(instance => ids.has(instance.id))) return document;
  const instances = document.imported.instances.flatMap(instance => {
    if (!ids.has(instance.id)) return [instance];
    const next = transform(instance);
    return next ? [next] : [];
  });
  return { ...document, updatedAt: new Date().toISOString(), imported: { ...document.imported, edited: true, instances } };
}

/** Set one imported part's absolute XYZ Euler component while preserving its center and affine shape. */
export function setImportedControlAngle(
  document: BuilderDocument,
  id: string,
  axis: "x" | "y" | "z",
  degrees: number,
  rotationPivot?: [number, number, number] | null,
  importedFloor = 0,
): BuilderDocument {
  if (!Number.isFinite(degrees) || !Number.isFinite(importedFloor) || !document.imported) return document;
  const model = document.imported;
  const instance = model.instances.find(value => value.id === id);
  if (!instance) return document;

  const current = importedControlAngles(instance);
  const target = {
    x: current.tiltX,
    y: current.rotationY,
    z: current.tiltZ,
  };
  target[axis] = axis === "y"
    ? ((Math.round(degrees) % 360) + 360) % 360
    : normalizeTiltAngle(Math.round(degrees));
  const currentOrientation = affineRotationQuaternion(instance.matrix);
  const targetOrientation = new Quaternion().setFromEuler(new Euler(
    target.x * Math.PI / 180,
    normalizeTiltAngle(target.y) * Math.PI / 180,
    target.z * Math.PI / 180,
    "XYZ",
  ));
  const delta = targetOrientation.multiply(currentOrientation.invert()).normalize();
  const unchangedControl = instance.controlRotation?.every((value, index) =>
    Math.abs(value - [target.x, target.y, target.z][index]) < 1e-9,
  );
  if (delta.angleTo(new Quaternion()) < 1e-10 && unchangedControl) return document;

  const sourceWorld = worldMatrix(instance.matrix);
  let pivot: Vector3;
  if (rotationPivot) {
    pivot = new Vector3(...rotationPivot).applyMatrix4(sourceWorld);
  } else {
    try {
      pivot = localPartBounds(model, instance.reference).getCenter(new Vector3()).applyMatrix4(sourceWorld);
    } catch {
      pivot = new Vector3().setFromMatrixPosition(sourceWorld);
    }
  }
  let changedMatrix = [...instance.matrix] as Affine;
  if (delta.angleTo(new Quaternion()) >= 1e-10) {
    const aroundPivot = new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new Matrix4().makeRotationFromQuaternion(delta))
      .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    const changedWorld = aroundPivot.multiply(sourceWorld);
    changedMatrix = affineFromWorldMatrix(changedWorld);
    try {
      changedMatrix = groundedTransform(model, id, {
        x: changedMatrix[3] / 20,
        y: -changedMatrix[7] / 20,
        z: changedMatrix[11] / 20,
      }, importedFloor, changedMatrix);
    } catch {
      // Preserve the rotation if the imported part has no measurable geometry.
    }
  }

  return editImported(document, id, currentInstance => {
    const {
      rotationY: _rotationY,
      tiltX: _tiltX,
      tiltZ: _tiltZ,
      rotationBaseMatrix: _rotationBaseMatrix,
      tiltBaseMatrix: _tiltBaseMatrix,
      rotationPivot: _rotationPivot,
      ...rest
    } = currentInstance;
    return { ...rest, matrix: changedMatrix, controlRotation: [target.x, target.y, target.z] };
  });
}

export function recolorImported(document: BuilderDocument, id: string, hex: string, code?: string): BuilderDocument {
  const colorCode = appearanceCode(hex, code);
  return editImported(document, id, instance => ({ ...instance, colorCode, color: resolveColor(colorCode) }));
}
function affineFromWorldMatrix(matrix: Matrix4): Affine {
  const e = matrix.elements, scale = 20;
  const clean = (value: number) => Object.is(value, -0) ? 0 : value;
  return [
    clean(e[0] * scale), clean(e[4] * scale), clean(e[8] * scale), clean(e[12] * scale),
    clean(-e[1] * scale), clean(-e[5] * scale), clean(-e[9] * scale), clean(-e[13] * scale),
    clean(e[2] * scale), clean(e[6] * scale), clean(e[10] * scale), clean(e[14] * scale),
  ];
}
function withMatrixControlAngles(instance: ImportedInstance): ImportedInstance {
  const { controlRotation: _controlRotation, ...withoutControl } = instance;
  const angles = importedControlAngles(withoutControl);
  return {
    ...withoutControl,
    controlRotation: [angles.tiltX, angles.rotationY, angles.tiltZ],
  };
}
function importedYawMatrix(angle: number): Matrix4 {
  const radians = ((angle % 360) + 360) % 360 * Math.PI / 180;
  const clean = (value: number) => Math.abs(value) < 1e-12 ? 0 : Math.abs(value - 1) < 1e-12 ? 1 : Math.abs(value + 1) < 1e-12 ? -1 : value;
  const cosine = clean(Math.cos(radians)), sine = clean(Math.sin(radians));
  return new Matrix4().set(cosine, 0, sine, 0, 0, 1, 0, 0, -sine, 0, cosine, 0, 0, 0, 0, 1);
}
function applyImportedTransform(
  model: ImportedModel, reference: string, base: Affine, rotationY: number,
  tiltX: number, tiltZ: number, rotationPivot?: [number, number, number],
): Affine {
  if (rotationY === 0 && tiltX === 0 && tiltZ === 0) return [...base];
  const world = worldMatrix(base);
  if (rotationY !== 0) {
    const pivot = rotationPivot
      ? new Vector3(...rotationPivot).applyMatrix4(worldMatrix(base))
      : new Vector3().setFromMatrixPosition(world);
    world.premultiply(new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(importedYawMatrix(rotationY))
      .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z)));
  }
  if (tiltX !== 0 || tiltZ !== 0) {
    const center = localPartBounds(model, reference).getCenter(new Vector3()).applyMatrix4(world);
    const tilt = new Matrix4().makeRotationFromEuler(new Euler(tiltX * Math.PI / 180, 0, tiltZ * Math.PI / 180, "XYZ"));
    world.premultiply(new Matrix4().makeTranslation(center.x, center.y, center.z)
      .multiply(tilt)
      .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z)));
  }
  return affineFromWorldMatrix(world);
}
function applyImportedYaw(
  model: ImportedModel, reference: string, base: Affine, rotationY: number,
  rotationPivot?: [number, number, number],
): Affine {
  return applyImportedTransform(model, reference, base, rotationY, 0, 0, rotationPivot);
}
export function tiltImported(document: BuilderDocument, id: string, tiltX: number, tiltZ: number): BuilderDocument {
  if (![tiltX, tiltZ].every(Number.isFinite)) return document;
  const model = document.imported;
  if (!model) return document;
  const x = normalizeTiltAngle(tiltX), z = normalizeTiltAngle(tiltZ);
  return editImported(document, id, instance => {
    const base = instance.rotationBaseMatrix ?? instance.tiltBaseMatrix ?? instance.matrix;
    const rotationY = instance.rotationY ?? 0;
    if (x === 0 && z === 0 && rotationY === 0) {
      const { tiltBaseMatrix: _tiltBase, rotationBaseMatrix: _rotationBase, rotationY: _rotation,
        tiltX: _x, tiltZ: _z, controlRotation: _controlRotation, ...rest } = instance;
      return { ...rest, matrix: [...base] as Affine };
    }
    let matrix: Affine;
    try { matrix = applyImportedTransform(model, instance.reference, base, rotationY, x, z, instance.rotationPivot); }
    catch {
      // A missing part can still be transformed around its declared LDraw origin.
      const world = worldMatrix(base);
      const origin = new Vector3().setFromMatrixPosition(world);
      if (rotationY) world.premultiply(importedYawMatrix(rotationY));
      if (x || z) world.premultiply(new Matrix4().makeRotationFromEuler(new Euler(x * Math.PI / 180, 0, z * Math.PI / 180, "XYZ")));
      world.setPosition(origin);
      matrix = affineFromWorldMatrix(world);
    }
    let tiltBaseMatrix = [...base] as Affine;
    if (rotationY !== 0) {
      try { tiltBaseMatrix = applyImportedYaw(model, instance.reference, base, rotationY, instance.rotationPivot); }
      catch {
        const world = worldMatrix(base);
        const origin = new Vector3().setFromMatrixPosition(world);
        world.premultiply(importedYawMatrix(rotationY));
        world.setPosition(origin);
        tiltBaseMatrix = affineFromWorldMatrix(world);
      }
    }
    const { controlRotation: _controlRotation, ...rest } = instance;
    return withMatrixControlAngles({
      ...rest, tiltX: x, tiltZ: z,
      ...(rotationY ? { rotationY, rotationBaseMatrix: [...base] as Affine } : {}),
      tiltBaseMatrix, matrix,
    });
  });
}

/** Apply a relative tilt adjustment to selected local and imported parts. */
export function setSelectionTilt(
  document: BuilderDocument,
  primaryId: string,
  axis: "x" | "z",
  angle: number,
  ids: Iterable<string>,
  importedFloor = 0,
): BuilderDocument {
  if (!Number.isFinite(angle) || !Number.isFinite(importedFloor)) return document;
  const normalized = normalizeTiltAngle(angle);
  const primary = document.imported?.instances.find(instance => instance.id === primaryId)
    ?? document.bricks.find(brick => brick.id === primaryId);
  if (!primary) return document;
  const delta = normalized - (axis === "x" ? primary.tiltX ?? 0 : primary.tiltZ ?? 0);
  if (Math.abs(delta) < 1e-9) return document;
  let next = document;
  for (const id of new Set(ids)) {
    const imported = next.imported?.instances.find(instance => instance.id === id);
    if (imported && next.imported) {
      const tiltX = axis === "x" ? normalizeTiltAngle((imported.tiltX ?? 0) + delta) : imported.tiltX ?? 0;
      const tiltZ = axis === "z" ? normalizeTiltAngle((imported.tiltZ ?? 0) + delta) : imported.tiltZ ?? 0;
      if (tiltX === (imported.tiltX ?? 0) && tiltZ === (imported.tiltZ ?? 0)) continue;
      const tilted = tiltImported(next, id, tiltX, tiltZ);
      const changed = tilted.imported!.instances.find(instance => instance.id === id)!;
      try {
        const grounded = groundedTransform(tilted.imported!, id,
          { x: changed.matrix[3] / 20, y: -changed.matrix[7] / 20, z: changed.matrix[11] / 20 },
          importedFloor, changed.matrix);
        next = moveImported(tilted, id,
          { x: grounded[3] / 20, y: -grounded[7] / 20, z: grounded[11] / 20 }, false, grounded);
      } catch {
        next = tilted;
      }
      continue;
    }
    const brick = next.bricks.find(value => value.id === id);
    if (!brick) continue;
    const tiltX = axis === "x" ? normalizeTiltAngle((brick.tiltX ?? 0) + delta) : brick.tiltX ?? 0;
    const tiltZ = axis === "z" ? normalizeTiltAngle((brick.tiltZ ?? 0) + delta) : brick.tiltZ ?? 0;
    if (tiltX === (brick.tiltX ?? 0) && tiltZ === (brick.tiltZ ?? 0)) continue;
    const changed = clampBrickToGround({ ...brick, tiltX: tiltX || undefined, tiltZ: tiltZ || undefined });
    next = { ...next, updatedAt: new Date().toISOString(),
      bricks: next.bricks.map(value => value.id === id ? changed : value) };
  }
  return next;
}
export function setImportedRotation(
  document: BuilderDocument, id: string, rotationY: number,
  requestedPivot?: [number, number, number] | null,
): BuilderDocument {
  if (!Number.isFinite(rotationY)) return document;
  const model = document.imported;
  if (!model) return document;
  const angle = clampRotationAngle(rotationY);
  return editImported(document, id, instance => {
    const base = instance.rotationBaseMatrix ?? instance.tiltBaseMatrix ?? instance.matrix;
    const pivot = requestedPivot === undefined ? instance.rotationPivot : requestedPivot ?? undefined;
    const tiltX = instance.tiltX ?? 0, tiltZ = instance.tiltZ ?? 0;
    if (!angle && !tiltX && !tiltZ) {
      const { rotationY: _rotation, rotationBaseMatrix: _rotationBase, rotationPivot: _pivot,
        tiltBaseMatrix: _tiltBase, tiltX: _x, tiltZ: _z, controlRotation: _controlRotation, ...rest } = instance;
      return { ...rest, matrix: [...base] as Affine };
    }
    let matrix: Affine, tiltBaseMatrix = [...base] as Affine;
    try {
      matrix = applyImportedTransform(model, instance.reference, base, angle, tiltX, tiltZ, pivot);
      if (angle) tiltBaseMatrix = applyImportedYaw(model, instance.reference, base, angle, pivot);
    } catch {
      const world = worldMatrix(base);
      const origin = new Vector3().setFromMatrixPosition(world);
      const yawPivot = pivot ? new Vector3(...pivot).applyMatrix4(worldMatrix(base)) : origin;
      if (angle) world.premultiply(new Matrix4().makeTranslation(yawPivot.x, yawPivot.y, yawPivot.z)
        .multiply(importedYawMatrix(angle))
        .multiply(new Matrix4().makeTranslation(-yawPivot.x, -yawPivot.y, -yawPivot.z)));
      if (tiltX || tiltZ) world.premultiply(new Matrix4().makeRotationFromEuler(new Euler(tiltX * Math.PI / 180, 0, tiltZ * Math.PI / 180, "XYZ")));
      matrix = affineFromWorldMatrix(world);
      if (angle) {
        const yawWorld = worldMatrix(base);
        const yawPivot = pivot ? new Vector3(...pivot).applyMatrix4(yawWorld) : new Vector3().setFromMatrixPosition(yawWorld);
        yawWorld.premultiply(new Matrix4().makeTranslation(yawPivot.x, yawPivot.y, yawPivot.z)
          .multiply(importedYawMatrix(angle))
          .multiply(new Matrix4().makeTranslation(-yawPivot.x, -yawPivot.y, -yawPivot.z)));
        tiltBaseMatrix = affineFromWorldMatrix(yawWorld);
      }
    }
    const { rotationPivot: _previousPivot, controlRotation: _controlRotation, ...withoutPreviousPivot } = instance;
    return withMatrixControlAngles({
      ...withoutPreviousPivot, matrix, rotationY: angle || undefined,
      ...(angle ? { rotationBaseMatrix: [...base] as Affine } : {}),
      ...(angle && pivot ? { rotationPivot: [...pivot] as [number, number, number] } : {}),
      ...(angle || tiltX || tiltZ ? { tiltBaseMatrix } : {}),
    });
  });
}
export function rotateImported(document: BuilderDocument, id: string): BuilderDocument {
  const current = document.imported?.instances.find(instance => instance.id === id);
  return current ? setImportedRotation(document, id, ((current.rotationY ?? 0) + 90) % 360) : document;
}
export function rotateSelection(
  document: BuilderDocument,
  ids: Iterable<string>,
  primaryId: string,
  targetAngle: number,
  importedFloor = 0,
  rotationPivot?: [number, number, number] | null,
): BuilderDocument {
  if (!Number.isFinite(targetAngle) || !Number.isFinite(importedFloor)) return document;
  const requested = new Set(ids);
  requested.add(primaryId);
  const members = [
    ...document.bricks.filter(brick => requested.has(brick.id)).map(brick => ({
      id: brick.id, x: brick.x, z: brick.z, angle: brick.rotation, kind: "brick" as const,
    })),
    ...(document.imported?.instances ?? []).filter(instance => requested.has(instance.id)).map(instance => ({
      id: instance.id, x: instance.matrix[3] / 20, z: instance.matrix[11] / 20,
      angle: instance.rotationY ?? 0, kind: "imported" as const,
    })),
  ];
  const primary = members.find(member => member.id === primaryId);
  if (!primary || members.length === 0) return document;

  const angle = clampRotationAngle(Math.round(targetAngle));
  const delta = angle - primary.angle;
  if (Math.abs(delta) < 1e-9) return document;
  const pivot = {
    x: members.reduce((sum, member) => sum + member.x, 0) / members.length,
    z: members.reduce((sum, member) => sum + member.z, 0) / members.length,
  };
  const radians = delta * Math.PI / 180, cosine = Math.cos(radians), sine = Math.sin(radians);
  const wrapAngle = (value: number) => ((value % 360) + 360) % 360;
  const rotatedPosition = (x: number, z: number) => ({
    x: pivot.x + cosine * (x - pivot.x) + sine * (z - pivot.z),
    z: pivot.z - sine * (x - pivot.x) + cosine * (z - pivot.z),
  });
  const nextAngles = new Map(members.map(member => [
    member.id, member.id === primaryId ? angle : wrapAngle(member.angle + delta),
  ]));

  let next: BuilderDocument = document;
  for (const member of members) {
    const position = rotatedPosition(member.x, member.z);
    if (member.kind === "brick") {
      const selectedAngle = nextAngles.get(member.id)!;
      next = {
        ...next,
        bricks: next.bricks.map(brick => brick.id === member.id
          ? { ...brick, x: position.x, z: position.z, rotation: selectedAngle }
          : brick),
      };
    } else {
      const selectedAngle = nextAngles.get(member.id)!;
      next = setImportedRotation(next, member.id, selectedAngle,
        members.length === 1 && member.id === primaryId ? rotationPivot : undefined);
      const instance = next.imported?.instances.find(value => value.id === member.id);
      if (instance && !(members.length === 1 && member.id === primaryId && instance.rotationPivot)) next = moveImported(next, member.id, {
        x: position.x, y: -instance.matrix[7] / 20, z: position.z,
      });
    }
  }

  // Lift the group by one shared amount so grounding cannot change its internal spacing.
  let lift = 0;
  for (const member of members) {
    const brick = next.bricks.find(value => value.id === member.id);
    if (brick) {
      lift = Math.max(lift, -brickBounds(brick).min.y);
      continue;
    }
    const instance = next.imported?.instances.find(value => value.id === member.id);
    if (!instance || !next.imported) continue;
    try {
      const bounds = localPartBounds(next.imported, instance.reference)
        .clone().applyMatrix4(worldMatrix(instance.matrix));
      if (!bounds.isEmpty()) lift = Math.max(lift, importedFloor - bounds.min.y);
    } catch {
      // Unresolved imported geometry has no measurable bounds; its transform is still preserved.
    }
  }
  lift = Math.max(0, lift);
  if (lift > 1e-9) {
    for (const member of members) {
      const brick = next.bricks.find(value => value.id === member.id);
      if (brick) {
        next = { ...next, bricks: next.bricks.map(value => value.id === member.id
          ? { ...value, y: value.y + lift } : value) };
      } else {
        const instance = next.imported?.instances.find(value => value.id === member.id);
        if (instance) next = moveImported(next, member.id, {
          x: instance.matrix[3] / 20, y: -instance.matrix[7] / 20 + lift, z: instance.matrix[11] / 20,
        });
      }
    }
  }
  return next === document ? document : { ...next, updatedAt: new Date().toISOString() };
}

/** Return transformed selection members only, suitable for high-frequency 3D previews. */
export function rotateSelectionMembersAroundAxis(
  sourceBricks: readonly Brick[],
  sourceImported: ImportedModel | undefined,
  ids: Iterable<string>,
  axis: "x" | "y" | "z",
  deltaDegrees: number,
  pivot: [number, number, number],
  importedOffset = 0,
  importedFloor = 0,
): { bricks: Brick[]; imported?: ImportedModel } {
  if (!Number.isFinite(deltaDegrees) || Math.abs(deltaDegrees) < 1e-9 ||
    !pivot.every(Number.isFinite) || !Number.isFinite(importedOffset) || !Number.isFinite(importedFloor)) {
    return { bricks: sourceBricks.map(brick => brick), ...(sourceImported ? { imported: sourceImported } : {}) };
  }
  const selected = new Set(ids);
  if (!selected.size) return { bricks: sourceBricks.map(brick => brick), ...(sourceImported ? { imported: sourceImported } : {}) };

  const direction = axis === "x" ? new Vector3(1, 0, 0) :
    axis === "y" ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
  const center = new Vector3(...pivot);
  const aroundPivot = new Matrix4().makeTranslation(center.x, center.y, center.z)
    .multiply(new Matrix4().makeRotationAxis(direction, deltaDegrees * Math.PI / 180))
    .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
  const localTransforms = new Map<string, Brick>();
  const importedTransforms = new Map<string, Matrix4>();
  let lift = 0;

  for (const brick of sourceBricks) {
    if (!selected.has(brick.id)) continue;
    const matrix = aroundPivot.clone().multiply(brickTransformMatrix(brick));
    const position = new Vector3(), quaternion = new Quaternion(), scale = new Vector3();
    matrix.decompose(position, quaternion, scale);
    const euler = new Euler().setFromQuaternion(quaternion, "XYZ");
    const transformed = {
      ...brick,
      x: position.x,
      y: position.y,
      z: position.z,
      rotation: ((euler.y * 180 / Math.PI) % 360 + 360) % 360,
      tiltX: normalizeTiltAngle(euler.x * 180 / Math.PI) || undefined,
      tiltZ: normalizeTiltAngle(euler.z * 180 / Math.PI) || undefined,
    };
    lift = Math.max(lift, -brickBounds(transformed).min.y);
    localTransforms.set(brick.id, transformed);
  }

  if (sourceImported) {
    for (const instance of sourceImported.instances) {
      if (!selected.has(instance.id)) continue;
      const displayMatrix = worldMatrix(instance.matrix);
      displayMatrix.elements[13] += importedOffset;
      displayMatrix.premultiply(aroundPivot);
      try {
        const bounds = localPartBounds(sourceImported, instance.reference).clone().applyMatrix4(displayMatrix);
        if (!bounds.isEmpty()) lift = Math.max(lift, importedFloor + importedOffset - bounds.min.y);
      } catch {
        // A missing part may still be rotated from its stored transform.
      }
      importedTransforms.set(instance.id, displayMatrix);
    }
  }
  if (!localTransforms.size && !importedTransforms.size) {
    return { bricks: sourceBricks.map(brick => brick), ...(sourceImported ? { imported: sourceImported } : {}) };
  }
  lift = Math.max(0, lift);

  const bricks = sourceBricks.map(brick => {
    const transformed = localTransforms.get(brick.id);
    return transformed ? { ...transformed, y: transformed.y + lift } : brick;
  });
  let imported = sourceImported;
  if (imported && importedTransforms.size) {
    imported = {
      ...imported,
      edited: true,
      instances: imported.instances.map(instance => {
        const transformedMatrix = importedTransforms.get(instance.id);
        if (!transformedMatrix) return instance;
        const displayMatrix = transformedMatrix.clone();
        displayMatrix.elements[13] += lift - importedOffset;
        const {
          rotationY: _rotationY,
          rotationBaseMatrix: _rotationBase,
          rotationPivot: _rotationPivot,
          tiltBaseMatrix: _tiltBase,
          tiltX: _tiltX,
          tiltZ: _tiltZ,
          controlRotation: _controlRotation,
          ...rest
        } = instance;
        return withMatrixControlAngles({ ...rest, matrix: affineFromWorldMatrix(displayMatrix) });
      }),
    };
  }
  return { bricks, ...(imported ? { imported } : {}) };
}

/** Turn parts around any line (world studs). Nothing is lifted: a joint must stay joined. */
export function rotateMembersAroundLine(
  document: BuilderDocument,
  ids: Iterable<string>,
  point: Vector3,
  axis: Vector3,
  degrees: number,
): BuilderDocument {
  const selected = new Set(ids);
  if (!selected.size || !Number.isFinite(degrees) || Math.abs(degrees) < 1e-9) return document;
  const turn = new Matrix4().makeTranslation(point.x, point.y, point.z)
    .multiply(new Matrix4().makeRotationAxis(axis.clone().normalize(), degrees * Math.PI / 180))
    .multiply(new Matrix4().makeTranslation(-point.x, -point.y, -point.z));
  // Keep repeated turns from drifting off the stud grid by floating-point noise.
  const tidy = (value: number) => Math.round(value * 1e7) / 1e7 || 0;
  let changed = false;
  const bricks = document.bricks.map(brick => {
    if (!selected.has(brick.id)) return brick;
    changed = true;
    const position = new Vector3(), quaternion = new Quaternion(), scale = new Vector3();
    turn.clone().multiply(brickTransformMatrix(brick)).decompose(position, quaternion, scale);
    const euler = new Euler().setFromQuaternion(quaternion, "XYZ");
    return {
      ...brick,
      x: tidy(position.x), y: tidy(position.y), z: tidy(position.z),
      rotation: ((tidy(euler.y * 180 / Math.PI) % 360) + 360) % 360,
      tiltX: normalizeTiltAngle(tidy(euler.x * 180 / Math.PI)) || undefined,
      tiltZ: normalizeTiltAngle(tidy(euler.z * 180 / Math.PI)) || undefined,
    };
  });
  const instances = document.imported?.instances.map(instance => {
    if (!selected.has(instance.id)) return instance;
    changed = true;
    const {
      rotationY: _rotationY, rotationBaseMatrix: _rotationBase, rotationPivot: _rotationPivot,
      tiltBaseMatrix: _tiltBase, tiltX: _tiltX, tiltZ: _tiltZ, controlRotation: _controlRotation, ...rest
    } = instance;
    const matrix = affineFromWorldMatrix(turn.clone().multiply(worldMatrix(instance.matrix))).map(tidy) as Affine;
    return withMatrixControlAngles({ ...rest, matrix });
  });
  if (!changed) return document;
  return {
    ...document,
    updatedAt: new Date().toISOString(),
    bricks,
    ...(document.imported && instances
      ? { imported: { ...document.imported, edited: true, instances } } : {}),
  };
}

/** Apply a live, absolute axis drag to a rigid selection around the shown pivot. */
export function rotateSelectionAroundAxis(
  document: BuilderDocument,
  ids: Iterable<string>,
  axis: "x" | "y" | "z",
  deltaDegrees: number,
  pivot: [number, number, number],
  importedOffset = 0,
  importedFloor = 0,
): BuilderDocument {
  const rotated = rotateSelectionMembersAroundAxis(
    document.bricks, document.imported, ids, axis, deltaDegrees, pivot, importedOffset, importedFloor,
  );
  if (rotated.bricks === document.bricks && rotated.imported === document.imported) return document;
  const sameBricks = rotated.bricks.every((brick, index) => brick === document.bricks[index]);
  const sameImported = rotated.imported === document.imported ||
    (rotated.imported?.instances.every((instance, index) => instance === document.imported?.instances[index]) &&
      rotated.imported?.edited === document.imported?.edited);
  if (sameBricks && sameImported) return document;
  return {
    ...document,
    updatedAt: new Date().toISOString(),
    bricks: rotated.bricks,
    ...(rotated.imported ? { imported: rotated.imported } : {}),
  };
}

export function moveImported(document: BuilderDocument, id: string, position: Position3, snapXZ = true, transform?: Affine): BuilderDocument {
  const source = document.imported;
  if (!source) return document;
  rememberExistingConnection(source, id);
  const next = editImported(document, id, instance => {
    if (transform && (transform.length !== 12 || !transform.every(Number.isFinite))) throw new Error("Ungültige Verbindungstransformation.");
    const matrix = [...(transform ?? instance.matrix)] as Affine;
    // Do not divide and multiply the source LDU translation through UI units:
    // that changes exact off-grid coefficients by floating-point roundoff.
    if (!transform) {
      matrix[3] = (snapXZ ? Math.round(position.x * 2) / 2 : position.x) * 20;
      matrix[7] = -position.y * 20;
      matrix[11] = (snapXZ ? Math.round(position.z * 2) / 2 : position.z) * 20;
    }
    const delta = [matrix[3] - instance.matrix[3], matrix[7] - instance.matrix[7], matrix[11] - instance.matrix[11]];
    const translateBase = (source: Affine) => {
      const updated = [...source] as Affine;
      updated[3] += delta[0]; updated[7] += delta[1]; updated[11] += delta[2];
      return updated;
    };
    return {
      ...instance, matrix,
      ...(instance.tiltBaseMatrix ? { tiltBaseMatrix: translateBase(instance.tiltBaseMatrix) } : {}),
      ...(instance.rotationBaseMatrix ? { rotationBaseMatrix: translateBase(instance.rotationBaseMatrix) } : {}),
    };
  });
  if (next.imported && next.imported !== source) carryPreviousConnections(source, next.imported);
  return next;
}
/** The model with the geometry of library parts, but without placing them. */
export function addPreparedResources(original: ImportedModel | undefined, prepared: readonly PreparedPart[]): {
  model: ImportedModel; referenceFor(part: PreparedPart): string;
} {
  const merged = mergePreparedResources(original?.resources ?? {}, prepared.map(item => item.model));
  const legalDocuments = [...(original?.legalDocuments ?? [])];
  const known = new Set(legalDocuments.map(legal => JSON.stringify(legal)));
  for (const legal of prepared.flatMap(item => item.model.legalDocuments)) {
    const key = JSON.stringify(legal);
    if (!known.has(key)) { known.add(key); legalDocuments.push(legal); }
  }
  return {
    model: { ...(original ?? { ...prepared[0].model, instances: [] }), resources: merged.resources, legalDocuments },
    referenceFor: part => merged.referenceFor(part.model, part.model.instances[0].reference),
  };
}

/** The part turned clockwise, as seen from above, by quarter turns; its geometry stays shared. */
export function turnedPart(prepared: PreparedPart, quarterTurns: number): PreparedPart {
  const turns = ((quarterTurns % 4) + 4) % 4;
  if (!turns) return prepared;
  const cos = [1, 0, -1, 0][turns], sin = [0, 1, 0, -1][turns];
  const [source, ...rest] = prepared.model.instances;
  const m = source.matrix;
  const row = (a: number, b: number) => [0, 1, 2].map(i => a * m[i] + b * m[8 + i] + 0);
  const [xx, xy, xz] = row(cos, -sin), [zx, zy, zz] = row(sin, cos);
  const model: ImportedModel = { ...prepared.model, instances: [
    { ...source, matrix: [xx, xy, xz, m[3], m[4], m[5], m[6], m[7], zx, zy, zz, m[11]] }, ...rest] };
  reuseGeometryCache(prepared.model, model);
  return { ...prepared, model };
}

export function placePreparedPart(document: BuilderDocument, prepared: PreparedPart, position: Position3, hex: string, code?: string): BuilderDocument {
  if (![position.x, position.y, position.z].every(Number.isFinite)) throw new Error("Ungültige Platzierungsposition.");
  const { model, referenceFor } = addPreparedResources(document.imported, [prepared]);
  const colorCode = appearanceCode(hex, code);
  const matrix = [...prepared.model.instances[0].matrix] as Affine;
  matrix[3] = Math.round(position.x * 2) / 2 * 20;
  matrix[7] = -(position.y - prepared.bottom) * 20;
  matrix[11] = Math.round(position.z * 2) / 2 * 20;
  const instance: ImportedInstance = {
    ...prepared.model.instances[0],
    reference: referenceFor(prepared),
    id: `ldraw:${crypto.randomUUID()}`, colorCode, color: resolveColor(colorCode),
    matrix,
    sourcePath: ["BrickBuilder"],
    sourceOccurrence: undefined,
  };
  return {
    ...document, updatedAt: new Date().toISOString(),
    imported: { ...model, edited: true, instances: [...model.instances, instance] },
  };
}

/** Add one part in a compact, non-overlapping floor grid as a single history change. */
export function placePreparedPartBatch(
  document: BuilderDocument,
  prepared: PreparedPart,
  quantity: number,
  hex: string,
  code?: string,
): BuilderDocument {
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_PART_BATCH_PLACEMENT_UNITS) {
    throw new Error(`Choose a quantity from 1 to ${MAX_PART_BATCH_PLACEMENT_UNITS}.`);
  }
  const source = prepared.model.instances[0];
  if (!source || source.part.status !== "resolved") {
    throw new Error(`LDraw ${prepared.part.ldrawId}: complete geometry is not available.`);
  }
  const localBounds = localPartBounds(prepared.model, source.reference);
  if (localBounds.isEmpty()) throw new Error(`LDraw ${prepared.part.ldrawId}: no renderable geometry is available.`);

  const sceneBounds = new Box3();
  if (document.imported) {
    for (const bounds of stackingBounds(document.imported).values()) sceneBounds.union(bounds);
  }
  for (const brick of document.bricks) sceneBounds.union(brickBounds(brick));

  const size = localBounds.getSize(new Vector3());
  const localMinX = localBounds.min.x / 20;
  const localMinZ = localBounds.min.z / 20;
  const cellWidth = Math.max(1, Math.ceil(size.x / 20) + 1);
  const cellDepth = Math.max(1, Math.ceil(size.z / 20) + 1);
  const columns = Math.max(1, Math.ceil(Math.sqrt(quantity)));
  const originX = sceneBounds.isEmpty() ? 0 : Math.ceil(sceneBounds.max.x + 1 - localMinX);
  const originZ = sceneBounds.isEmpty() ? 0 : Math.floor(sceneBounds.min.z - localMinZ);
  const positions = Array.from({ length: quantity }, (_, index) => ({
    x: originX + (index % columns) * cellWidth,
    y: 0,
    z: originZ + Math.floor(index / columns) * cellDepth,
  }));

  const original = document.imported;
  const merged = mergePreparedResources(original?.resources ?? {}, [prepared.model]);
  const colorCode = appearanceCode(hex, code);
  const instances: ImportedInstance[] = positions.map(position => ({
    ...source,
    reference: merged.referenceFor(prepared.model, source.reference),
    id: `ldraw:${crypto.randomUUID()}`,
    colorCode,
    color: resolveColor(colorCode),
    matrix: [
      1, 0, 0, position.x * 20,
      0, 1, 0, -(position.y - prepared.bottom) * 20,
      0, 0, 1, position.z * 20,
    ],
    sourcePath: ["BrickBuilder"],
    sourceOccurrence: undefined,
  }));
  const legalDocuments = [...(original?.legalDocuments ?? [])];
  for (const legal of prepared.model.legalDocuments) {
    if (!legalDocuments.some(existing => JSON.stringify(existing) === JSON.stringify(legal))) legalDocuments.push(legal);
  }
  return {
    ...document,
    updatedAt: new Date().toISOString(),
    imported: {
      ...(original ?? prepared.model),
      edited: true,
      resources: merged.resources,
      legalDocuments,
      instances: [...(original?.instances ?? []), ...instances],
    },
  };
}

/** Availability and allocation are committed together against the latest document. */
export function placeInventoryPart(document: BuilderDocument, prepared: PreparedPart, position: Position3, choice: InventoryChoice, appearance?: { hex: string; code?: string }): BuilderDocument {
  requireAvailable(document, choice);
  if (prepared.part.ldrawId !== choice.ldrawId) throw new Error("Teilelisten-Geometrie stimmt nicht mit der Auswahl überein.");
  const color = resolveColor(choice.colorCode);
  if (!color) throw new Error(`LDraw-Farbe ${choice.colorCode} nicht verfügbar. Teileliste erneut auswählen.`);
  // Appearance may change without returning the original physical unit to stock.
  const next = placePreparedPart(document, prepared, position, appearance?.hex ?? color.hex, appearance ? appearance.code : choice.colorCode);
  const instances = next.imported!.instances;
  return { ...next, imported: { ...next.imported!, instances: instances.map((instance, index) =>
    index === instances.length - 1 ? { ...instance, allocation: { listId: choice.listId, rowId: choice.rowId } } : instance) } };
}

/** Prepare and append a complete, preflighted inventory batch as one document change. */
export function placeInventoryBatch(
  document: BuilderDocument,
  requests: InventorySpreadRequest[],
  preparedByPart: ReadonlyMap<string, PreparedPart>,
): BuilderDocument {
  if (!requests.length) return document;
  const requestedUnits = requests.reduce((sum, request) => sum + request.quantity, 0);
  if (requestedUnits > MAX_INVENTORY_SPREAD_UNITS) {
    throw new Error(`Pro Durchgang können höchstens ${MAX_INVENTORY_SPREAD_UNITS} Teile verteilt werden.`);
  }
  const inventory = document.inventory;
  if (!inventory) throw new Error("Keine Teileliste mehr vorhanden.");
  const rows = new Map(inventory.rows.map(row => [row.id, row]));
  const counts = allocatedCounts(document);
  for (const { choice, quantity } of requests) {
    const row = rows.get(choice.rowId);
    if (choice.listId !== inventory.id || !row || row.itemType !== "P") throw new Error("Diese Teilelisten-Auswahl ist nicht mehr gültig.");
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error("Ungültige Stückzahl für die Sammelplatzierung.");
    const count = counts.get(row.id) ?? 0;
    if (count + quantity > row.quantity) throw new Error(`BrickLink ${row.partId}, Farbe ${row.colorId}: Bestand reicht für die Sammelplatzierung nicht mehr aus.`);
    counts.set(row.id, count + quantity);
    const prepared = preparedByPart.get(choice.ldrawId);
    if (!prepared || prepared.part.ldrawId !== choice.ldrawId || prepared.model.instances[0]?.part.status !== "resolved") {
      throw new Error(`LDraw ${choice.ldrawId}: Geometrie konnte nicht vollständig geladen werden.`);
    }
    if (!resolveColor(choice.colorCode)) throw new Error(`LDraw-Farbe ${choice.colorCode} nicht verfügbar.`);
  }

  const units = requests.flatMap(request => Array.from({ length: request.quantity }, () => request));
  const localBounds = units.map(({ choice }) => {
    const prepared = preparedByPart.get(choice.ldrawId)!;
    return localPartBounds(prepared.model, prepared.model.instances[0].reference)
      .clone().applyMatrix4(worldMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]));
  });
  const sceneBounds = new Box3();
  if (document.imported) {
    const importedBounds = stackingBounds(document.imported);
    if (document.imported.instances.some(instance => !importedBounds.has(instance.id))) {
      throw new Error("Die vorhandene Modellgeometrie ist nicht vollständig verfügbar. Bitte lade die fehlenden Teile, bevor du die Liste verteilst.");
    }
    for (const bounds of importedBounds.values()) sceneBounds.union(bounds);
  }
  for (const brick of document.bricks) sceneBounds.union(brickBounds(brick));
  const originX = sceneBounds.isEmpty() ? 1 : sceneBounds.max.x + 1;
  const originZ = sceneBounds.isEmpty() ? 0 : sceneBounds.min.z;
  const cellWidth = Math.max(0.25, ...localBounds.map(bounds => bounds.max.x - bounds.min.x)) + 0.75;
  const cellDepth = Math.max(0.25, ...localBounds.map(bounds => bounds.max.z - bounds.min.z)) + 0.75;
  const columns = Math.max(1, Math.ceil(Math.sqrt(units.length)));
  const placements = localBounds.map((bounds, index) => ({
    x: originX + (index % columns) * cellWidth - bounds.min.x,
    z: originZ + Math.floor(index / columns) * cellDepth - bounds.min.z,
  }));

  const original = document.imported;
  const preparedParts = [...new Set([...preparedByPart.values()])];
  const merged = mergePreparedResources(original?.resources ?? {}, preparedParts.map(prepared => prepared.model));
  const legalDocuments = [...(original?.legalDocuments ?? [])];
  const instances = [...(original?.instances ?? [])];
  for (const prepared of preparedParts) {
    for (const legal of prepared.model.legalDocuments) {
      if (!legalDocuments.some(existing => JSON.stringify(existing) === JSON.stringify(legal))) legalDocuments.push(legal);
    }
  }
  units.forEach(({ choice }, index) => {
    const prepared = preparedByPart.get(choice.ldrawId)!;
    const source = prepared.model.instances[0];
    const colorCode = choice.colorCode;
    instances.push({
      ...source,
      reference: merged.referenceFor(prepared.model, source.reference),
      id: `ldraw:${crypto.randomUUID()}`,
      colorCode,
      color: resolveColor(colorCode),
      matrix: [1, 0, 0, Math.round(placements[index].x * 2) / 2 * 20,
        0, 1, 0, prepared.bottom * 20, 0, 0, 1, Math.round(placements[index].z * 2) / 2 * 20],
      sourcePath: ["BrickBuilder"],
      sourceOccurrence: undefined,
      allocation: { listId: choice.listId, rowId: choice.rowId },
    });
  });
  return {
    ...document,
    updatedAt: new Date().toISOString(),
    imported: {
      ...(original ?? preparedByPart.values().next().value!.model),
      edited: true, resources: merged.resources, legalDocuments, instances,
    },
  };
}

/** Geometry acquisition must never replace edits or resurrect deleted instances. */
export function enrichImportedGeometry(current: ImportedModel, resolved: ImportedModel): ImportedModel {
  const known = new Map(resolved.instances.map(instance => [instance.id, instance]));
  const legalDocuments = [...current.legalDocuments];
  for (const legal of resolved.legalDocuments) {
    if (!legalDocuments.some(existing => JSON.stringify(existing) === JSON.stringify(legal))) legalDocuments.push(legal);
  }
  const snapshots = new Map([...(current.retrievalSnapshots ?? []), ...(resolved.retrievalSnapshots ?? [])].map(snapshot => [snapshot.id, snapshot]));
  return {
    ...current, resources: { ...resolved.resources, ...current.resources }, legalDocuments,
    retrievalSnapshots: [...snapshots.values()],
    issues: [...current.issues.filter(issue => !issue.code.startsWith("geometry-")), ...resolved.issues.filter(issue => issue.code.startsWith("geometry-"))],
    instances: current.instances.map(instance => {
      const source = known.get(instance.id);
      return source?.reference === instance.reference
        ? { ...instance, part: { ...instance.part, ...source.part } } : instance;
    }),
  };
}

function flexResourcePath(reference: string): string {
  const normalized = reference.toLowerCase().replace(/^parts\//, "");
  return `parts/${normalized}`;
}

function flexGeometryFile(spec: FlexSpec, reference: string) {
  const path = flexResourcePath(reference);
  const archivePath = `CustomParts/${reference.toLowerCase().replace(/^parts\//, "")}`;
  const content = buildFlexLDrawContent(spec, reference);
  return {
    path,
    sourceUrl: `urn:brickbuilder:io:${encodeURIComponent(archivePath)}`,
    author: "BrickBuilder Flex-Tool",
    license: "Project-source" as const,
    sourceArchivePath: archivePath,
    content,
  };
}

function resolveFlexColorCode(color: string, preferredCode?: string): string {
  if (preferredCode && resolveColor(preferredCode)) return preferredCode;
  const normalized = color.trim().toLowerCase();
  const matched = COLORS.find(entry => entry.hex.toLowerCase() === normalized);
  if (matched) return matched.ldrawCode;
  if (/^#[0-9a-f]{6}$/i.test(normalized)) return `0x2${normalized.slice(1).toUpperCase()}`;
  return "4";
}

/** Create a new bendable hose, rope, or flex axle as a project-local LDraw part. */
export function createFlexPart(
  document: BuilderDocument,
  profile: FlexProfileId,
  color: string,
  colorCode?: string,
  origin?: Position3,
): { document: BuilderDocument; id: string } {
  const spec = createDefaultFlexSpec(profile);
  const preset = FLEX_PRESETS[profile];
  const shortId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const reference = `flex-${shortId}.dat`;
  const id = `ldraw:${crypto.randomUUID()}`;
  const code = resolveFlexColorCode(color, colorCode);
  const resource = flexGeometryFile(spec, reference);
  const baseModel: ImportedModel = document.imported ?? {
    version: 1,
    edited: true,
    format: "ldr",
    sourceName: `${document.name || "model"}.ldr`,
    originalBytes: [],
    sourceText: "",
    root: "model.ldr",
    sections: { "model.ldr": [] },
    instances: [],
    issues: [],
    resources: {},
    legalDocuments: [],
  };
  const resources = { ...baseModel.resources, [resource.path]: resource };
  const probeModel: ImportedModel = { ...baseModel, resources };
  const localBox = localPartBounds(probeModel, reference);
  const x = origin?.x ?? 0;
  const z = origin?.z ?? 0;
  const y = origin?.y ?? Math.max(0, localBox.max.y / 20);
  const matrix: Affine = [1, 0, 0, x * 20, 0, 1, 0, -y * 20, 0, 0, 1, z * 20];
  const instance: ImportedInstance = {
    id,
    reference,
    colorCode: code,
    color: resolveColor(code),
    matrix,
    sourcePath: ["BrickBuilder"],
    flex: spec,
    part: {
      ldrawId: preset.ldrawFallbackId,
      ...(preset.brickLinkId ? { brickLinkId: preset.brickLinkId } : {}),
      name: preset.ldrawPartName,
      status: "resolved",
    },
  };
  return {
    id,
    document: {
      ...document,
      updatedAt: new Date().toISOString(),
      imported: {
        ...baseModel,
        edited: true,
        resources,
        instances: [...baseModel.instances, instance],
      },
    },
  };
}

function normalizeLegacyPerpendicularCaps(
  model: ImportedModel,
  caps: FlexEndCap[] | undefined,
  profile: FlexSpec["profile"],
): FlexEndCap[] | undefined {
  if (!caps?.length) return caps;
  let changed = false;
  const next = caps.map(cap => {
    if (cap.perpendicular !== undefined || !isPerpendicularCap(cap, profile)) return cap;
    changed = true;
    let bottomY = 8;
    let halfSpan = 8;
    try {
      const box = localPartBounds(model, cap.reference);
      if (!box.isEmpty()) {
        bottomY = box.max.y;
        halfSpan = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 0.5;
      }
    } catch {
      // Keep default 1x1 plate stud dimensions if bounds are unavailable.
    }
    const m = [...cap.localMatrix] as FlexEndCap["localMatrix"];
    m[3] = 0;
    m[7] = -Math.round(bottomY * 100) / 100;
    m[11] = 0;
    return {
      ...cap,
      localMatrix: m,
      insetLdu: Math.max(0, Math.round((halfSpan - 2) * 100) / 100),
      perpendicular: true,
      mouthOffsetY: Math.round((1.5 - bottomY) * 100) / 100,
    };
  });
  return changed ? next : caps as FlexEndCap[];
}

/** Update a flexible part's parametric curve (converting recognized library flex parts on first edit). */
export function updateFlexPart(
  document: BuilderDocument,
  id: string,
  updater: (spec: FlexSpec) => FlexSpec,
): BuilderDocument {
  const model = document.imported;
  if (!model) return document;
  const target = model.instances.find(instance => instance.id === id);
  if (!target) return document;
  const rawBaseSpec = target.flex ?? resolveFlexSpecForInstance(model, target);
  if (!rawBaseSpec) return document;
  const normalizedStartCaps = normalizeLegacyPerpendicularCaps(model, rawBaseSpec.startCaps, rawBaseSpec.profile);
  const normalizedEndCaps = normalizeLegacyPerpendicularCaps(model, rawBaseSpec.endCaps, rawBaseSpec.profile);
  const baseSpec: FlexSpec = normalizedStartCaps !== rawBaseSpec.startCaps || normalizedEndCaps !== rawBaseSpec.endCaps
    ? { ...rawBaseSpec, startCaps: normalizedStartCaps, endCaps: normalizedEndCaps }
    : rawBaseSpec;
  const nextSpec = updater(baseSpec);
  if (target.flex && nextSpec === target.flex) return document;
  const reference = target.flex
    ? target.reference
    : `flex-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}.dat`;
  const resource = flexGeometryFile(nextSpec, reference);
  const resources = { ...model.resources, [resource.path]: resource };
  const instances = model.instances.map(instance =>
    instance.id === id
      ? {
        ...instance,
        reference,
        flex: nextSpec,
        part: { ...instance.part, status: "resolved" as const },
      }
      : instance,
  );
  return {
    ...document,
    updatedAt: new Date().toISOString(),
    imported: {
      ...model,
      edited: true,
      resources,
      instances,
    },
  };
}
