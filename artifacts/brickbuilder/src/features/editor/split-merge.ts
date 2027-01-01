import { Box3, Matrix4, Vector3 } from "three";
import { localPartBounds, stackingBounds } from "../engine/stacking";
import { resolveColor } from "../formats/colors";
import type { Affine, ImportedInstance, ImportedModel } from "../formats/types";
import { effectiveInstructions, updateInstructions } from "../instructions/model";
import type { InstructionStep } from "../instructions/types";
import type { LibraryPart } from "../parts/types";
import { brickLDrawMatrix } from "./brick-transform";
import { deleteSelectionDocument } from "./builder-document";
import { storedGroups } from "./groups";
import type { JointSetting } from "./joint-types";
import { addPreparedResources, appearanceCode, type PreparedPart } from "./ldraw-editing";
import { BRICK_DEFINITIONS, type BuilderDocument } from "./model";
import { LAYER, STUD, rectangularPart, rectangularPartById, type PartFamily, type RectangularPart } from "./rectangular-parts";

/** Largest selection that is examined; no part is made of more studs. */
const MAX_MERGED_PARTS = 256;
const MAX_SPLIT_RESULTS = 1000;
/** Deviation in LDU that rounded model files may have. */
const TOLERANCE = 0.5;
const ROTATION_TOLERANCE = 0.002;

export type SplitDirection = "length" | "width" | "height";
export type PartChange = { type: "merge" } | { type: "split"; direction: SplitDirection };
export interface PartCount { part: RectangularPart; count: number }
export interface SplitMergeOptions {
  /** Why nothing can be merged, or the part that replaces the selection. */
  merge: { part: RectangularPart } | { reason: "single" | "colors" | "shape" };
  splits: { direction: SplitDirection; results: PartCount[] }[];
}

/** A box on the stud grid of a frame: x and z in studs, y in plates, downwards as in LDraw. */
interface GridBox { x: number; y: number; z: number; width: number; height: number; depth: number }
interface Appearance { colorCode: string; color: ImportedInstance["color"] }
interface PlacedPart extends Appearance {
  id: string;
  part: RectangularPart;
  /** Rotation of the part with the origin at the top corner of its body. */
  frame: Matrix4;
  /** Footprint along the x and z axis of the frame, in studs. */
  sizeX: number;
  sizeZ: number;
}
interface PlannedPart extends Appearance { part: RectangularPart; frame: Matrix4; box: GridBox }
interface Replacement { removed: string[]; added: PlannedPart[] }

const close = (a: number, b: number, tolerance = TOLERANCE) => Math.abs(a - b) <= tolerance;
const affineMatrix = (m: Affine) => new Matrix4().set(...m, 0, 0, 0, 1);

/** True for an undistorted matrix; scaled or skewed parts no longer match their catalog size. */
function isRigid(matrix: Matrix4): boolean {
  const columns = [0, 1, 2].map(index => new Vector3().setFromMatrixColumn(matrix, index));
  return columns.every((column, index) => close(column.length(), 1, ROTATION_TOLERANCE) &&
    close(column.dot(columns[(index + 1) % 3]), 0, ROTATION_TOLERANCE));
}

/** Where the body of a part lies in its own frame, if the real geometry has the expected size. */
function bodyOf(bounds: Box3, part: RectangularPart): { corner: Vector3; sizeX: number; sizeZ: number } | null {
  if (bounds.isEmpty()) return null;
  const size = bounds.getSize(new Vector3());
  const bodyHeight = part.layers * LAYER, studs = part.family === "studded" ? 4 : 0;
  const sizeX = Math.round(size.x / STUD), sizeZ = Math.round(size.z / STUD);
  if (!close(size.x, sizeX * STUD) || !close(size.z, sizeZ * STUD) || !close(size.y, bodyHeight + studs) ||
    Math.min(sizeX, sizeZ) !== part.width || Math.max(sizeX, sizeZ) !== part.length) return null;
  return { corner: new Vector3(bounds.min.x, bounds.max.y - bodyHeight, bounds.min.z), sizeX, sizeZ };
}

const nativeBounds = (part: RectangularPart) => new Box3(
  new Vector3(-part.length * STUD / 2, -4, -part.width * STUD / 2),
  new Vector3(part.length * STUD / 2, part.layers * LAYER, part.width * STUD / 2));

/** Imported parts are raised until they stand on the floor; separate bricks are not. */
function importedOffset(model: ImportedModel | undefined): number {
  let lowest = 0;
  if (model) for (const box of stackingBounds(model).values()) lowest = Math.min(lowest, box.min.y);
  return -lowest;
}

/** The selected parts, or null if any of them is not a plain rectangular part. */
function placedParts(document: BuilderDocument, ids: readonly string[]): PlacedPart[] | null {
  const wanted = new Set(ids), found = new Map<string, PlacedPart>();
  const add = (id: string, ldrawId: string, matrix: Affine, bounds: (part: RectangularPart) => Box3, appearance: Appearance) => {
    const part = rectangularPartById(ldrawId), world = affineMatrix(matrix);
    if (!part || !isRigid(world)) return false;
    let body: ReturnType<typeof bodyOf>;
    try { body = bodyOf(bounds(part), part); } catch { return false; }
    if (!body) return false;
    let { corner } = body;
    if (world.determinant() < 0) {
      // These parts are symmetrical, so a mirrored one equals an unmirrored one.
      corner = corner.clone().setX(corner.x + body.sizeX * STUD);
      world.multiply(new Matrix4().makeTranslation(corner)).multiply(new Matrix4().makeScale(-1, 1, 1));
    } else world.multiply(new Matrix4().makeTranslation(corner));
    found.set(id, { id, part, frame: world, sizeX: body.sizeX, sizeZ: body.sizeZ, ...appearance });
    return true;
  };
  const model = document.imported;
  for (const instance of model?.instances ?? []) {
    if (!wanted.has(instance.id)) continue;
    if (instance.flex || instance.part.status !== "resolved" ||
      !add(instance.id, instance.part.ldrawId, instance.matrix, () => localPartBounds(model!, instance.reference),
        { colorCode: instance.colorCode, color: instance.color })) return null;
  }
  const bricks = document.bricks.filter(brick => wanted.has(brick.id));
  const offset = bricks.length ? importedOffset(model) * STUD : 0;
  for (const brick of bricks) {
    const matrix = [...brickLDrawMatrix(brick)] as Affine, colorCode = appearanceCode(brick.color);
    matrix[7] += offset;
    if (!add(brick.id, BRICK_DEFINITIONS[brick.type].ldrawId, matrix, nativeBounds,
      { colorCode, color: resolveColor(colorCode) })) return null;
  }
  const parts = [...wanted].map(id => found.get(id));
  return parts.length && parts.every(part => !!part) ? parts as PlacedPart[] : null;
}

/** Position of a part on the grid of `base`, or null if it is turned, tilted or between two studs. */
function gridBox(part: PlacedPart, base: Matrix4): GridBox | null {
  const local = base.clone().invert().multiply(part.frame), e = local.elements;
  // Both parts need the same upward direction and edges along the grid.
  if (!close(e[5], 1, ROTATION_TOLERANCE)) return null;
  for (const index of [0, 1, 2, 4, 6, 8, 9, 10]) {
    if (!close(e[index], Math.round(e[index]), ROTATION_TOLERANCE)) return null;
  }
  const box = new Box3().setFromPoints([new Vector3().applyMatrix4(local),
    new Vector3(part.sizeX * STUD, part.part.layers * LAYER, part.sizeZ * STUD).applyMatrix4(local)]);
  const size = box.getSize(new Vector3());
  const result = {
    x: Math.round(box.min.x / STUD), y: Math.round(box.min.y / LAYER), z: Math.round(box.min.z / STUD),
    width: Math.round(size.x / STUD), height: part.part.layers, depth: Math.round(size.z / STUD),
  };
  return close(box.min.x, result.x * STUD) && close(box.min.y, result.y * LAYER) && close(box.min.z, result.z * STUD)
    ? result : null;
}

/** The box that the parts fill completely and without overlap. */
function filledBox(boxes: readonly GridBox[]): GridBox | null {
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y)), z = Math.min(...boxes.map(box => box.z));
  const width = Math.max(...boxes.map(box => box.x + box.width)) - x;
  const height = Math.max(...boxes.map(box => box.y + box.height)) - y;
  const depth = Math.max(...boxes.map(box => box.z + box.depth)) - z;
  const volume = boxes.reduce((sum, box) => sum + box.width * box.height * box.depth, 0);
  if (volume !== width * height * depth) return null;
  const overlap = boxes.some((a, index) => boxes.slice(index + 1).some(b =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height &&
    a.z < b.z + b.depth && b.z < a.z + a.depth));
  return overlap ? null : { x, y, z, width, height, depth };
}

function mergePlan(parts: PlacedPart[] | null): { replacement: Replacement } | { reason: "colors" | "shape" } {
  if (!parts || parts.length > MAX_MERGED_PARTS) return { reason: "shape" };
  const [first] = parts;
  if (parts.some(part => part.part.family !== first.part.family)) return { reason: "shape" };
  const boxes = parts.map(part => gridBox(part, first.frame));
  const box = boxes.every(item => !!item) ? filledBox(boxes as GridBox[]) : null;
  const part = box && rectangularPart(first.part.family, box.width, box.depth, box.height);
  if (!part) return { reason: "shape" };
  if (parts.some(item => item.colorCode !== first.colorCode)) return { reason: "colors" };
  return { replacement: {
    removed: parts.map(item => item.id),
    added: [{ part, frame: first.frame, box, colorCode: first.colorCode, color: first.color }],
  } };
}

/** Two existing sizes that are as equal as possible, the longer one first. */
function halves(size: number, exists: (size: number) => boolean): [number, number] | null {
  for (let second = Math.floor(size / 2); second > 0; second--) {
    if (exists(size - second) && exists(second)) return [size - second, second];
  }
  return null;
}

/** The smaller parts that fill the same space, or null if there are none in this direction. */
function splitBoxes(part: RectangularPart, direction: SplitDirection): GridBox[] | null {
  const { family, width, length, layers } = part;
  const whole: GridBox = { x: 0, y: 0, z: 0, width: length, height: layers, depth: width };
  if (direction === "height") {
    // A tall brick becomes single bricks, a brick becomes plates.
    const height = layers > 3 ? 3 : 1;
    if (layers === 1 || !rectangularPart(family, width, length, height)) return null;
    return Array.from({ length: layers / height }, (_, index) => ({ ...whole, y: index * height, height }));
  }
  if (direction === "length") {
    const sizes = halves(length, size => !!rectangularPart(family, width, size, layers));
    return sizes && [{ ...whole, width: sizes[0] }, { ...whole, x: sizes[0], width: sizes[1] }];
  }
  // Halving a square along either side gives the same parts.
  if (width === length) return null;
  const sizes = halves(width, size => !!rectangularPart(family, size, length, layers));
  return sizes && [{ ...whole, depth: sizes[0] }, { ...whole, z: sizes[0], depth: sizes[1] }];
}

function splitPlan(parts: PlacedPart[] | null, direction: SplitDirection): Replacement[] | null {
  if (!parts || parts.some(part => part.part !== parts[0].part)) return null;
  const { part } = parts[0], boxes = splitBoxes(part, direction);
  if (!boxes || boxes.length * parts.length > MAX_SPLIT_RESULTS) return null;
  return parts.map(source => ({
    removed: [source.id],
    added: boxes.map(box => ({
      part: rectangularPart(part.family, box.width, box.depth, box.height)!,
      frame: source.frame, colorCode: source.colorCode, color: source.color,
      box: source.sizeX === part.length ? box
        : { ...box, x: box.z, z: box.x, width: box.depth, depth: box.width },
    })),
  }));
}

const plannedParts = (replacements: readonly Replacement[]): PartCount[] => {
  const counts = new Map<RectangularPart, number>();
  for (const { part } of replacements.flatMap(item => item.added)) counts.set(part, (counts.get(part) ?? 0) + 1);
  return [...counts].map(([part, count]) => ({ part, count }));
};

/** What the selection can be merged into and how it can be split. */
export function splitMergeOptions(document: BuilderDocument, ids: readonly string[]): SplitMergeOptions {
  const parts = ids.length <= MAX_SPLIT_RESULTS ? placedParts(document, ids) : null;
  const merged = mergePlan(parts);
  return {
    merge: ids.length < 2 ? { reason: "single" }
      : "reason" in merged ? merged : { part: merged.replacement.added[0].part },
    splits: (["length", "width", "height"] as const).flatMap(direction => {
      const replacements = splitPlan(parts, direction);
      return replacements ? [{ direction, results: plannedParts(replacements) }] : [];
    }),
  };
}

function plan(document: BuilderDocument, ids: readonly string[], change: PartChange): Replacement[] | null {
  const parts = placedParts(document, ids);
  if (change.type === "split") return splitPlan(parts, change.direction);
  const merged = ids.length < 2 ? null : mergePlan(parts);
  return merged && "replacement" in merged ? [merged.replacement] : null;
}

/** The parts whose geometry has to be loaded before `changeParts`. */
export function requiredParts(document: BuilderDocument, ids: readonly string[], change: PartChange): LibraryPart[] {
  return plannedParts(plan(document, ids, change) ?? []).map(({ part }) => ({
    id: `split-merge:${part.ldrawId}`, packageId: "catalog", ldrawId: part.ldrawId, name: part.name,
    category: "", keywords: [], file: `parts/${part.ldrawId}.dat`,
  }));
}

/** Places the loaded part exactly in the planned box; its origin may differ between libraries. */
function matrixFor(model: ImportedModel, reference: string, planned: PlannedPart): Affine {
  const body = bodyOf(localPartBounds(model, reference), planned.part), { box } = planned;
  if (!body) throw new Error(`LDraw ${planned.part.ldrawId}: unexpected part size.`);
  const matrix = planned.frame.clone().multiply(new Matrix4().makeTranslation(box.x * STUD, box.y * LAYER, box.z * STUD));
  // A quarter turn keeps the corner of the turned body at the corner of the box.
  if (body.sizeX !== box.width) {
    matrix.multiply(new Matrix4().makeTranslation(0, 0, box.depth * STUD))
      .multiply(new Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1));
  }
  const e = matrix.multiply(new Matrix4().makeTranslation(body.corner.negate())).elements;
  const clean = (value: number) => Math.round(value * 1e6) / 1e6 || 0;
  return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]].map(clean) as Affine;
}

/** IDs of the new parts by the ID of each part they replace. */
type NewIds = ReadonlyMap<string, readonly string[]>;
/** Puts new parts in place of the first replaced one, so that none is listed twice. */
function replaceIds(ids: readonly string[], newIds: NewIds): string[] {
  return [...new Set(ids.flatMap(id => newIds.get(id) ?? [id]))];
}

function replaceInGroups(document: BuilderDocument, source: BuilderDocument, newIds: NewIds): BuilderDocument {
  const groups = storedGroups(source);
  if (!groups.some(group => group.partIds.some(id => newIds.has(id)))) return document;
  const placed = new Set<string>();
  // Merged parts may come from several groups; the new one belongs to the first.
  return { ...document, groups: groups.map(group => ({ ...group, partIds: replaceIds(group.partIds, newIds).filter(id => {
    if (placed.has(id)) return false;
    placed.add(id); return true;
  }) })) };
}

const replaceInJoint = (joint: JointSetting, newIds: NewIds): JointSetting | null =>
  newIds.has(joint.first) || newIds.has(joint.second) ? null : { ...joint, side: replaceIds(joint.side, newIds) };

/** New parts belong to the earliest step of the parts they replace, because others may be built on them. */
function replaceInInstructions(document: BuilderDocument, source: BuilderDocument, newIds: NewIds): BuilderDocument {
  const previous = effectiveInstructions(source), placed = new Set<string>();
  const list = (ids: string[] | undefined) => ids && replaceIds(ids, newIds);
  const steps = previous.steps.map((step): InstructionStep => ({
    ...step,
    partIds: replaceIds(step.partIds, newIds).filter(id => {
      if (placed.has(id)) return false;
      placed.add(id); return true;
    }),
    ...(step.assemblyPartIds ? { assemblyPartIds: list(step.assemblyPartIds) } : {}),
    ...(step.mountPartIds ? { mountPartIds: list(step.mountPartIds) } : {}),
    ...(step.insertionWarningPartIds
      ? { insertionWarningPartIds: step.insertionWarningPartIds.filter(id => !newIds.has(id)) } : {}),
    ...(step.jointPoses ? { jointPoses: step.jointPoses.flatMap(pose => {
      const joint = replaceInJoint(pose.joint, newIds);
      return joint ? [{ ...pose, joint }] : [];
    }) } : {}),
  }));
  // New parts already end up in the only step.
  if (!source.instructions?.edited && steps.length === 1) return document;
  return updateInstructions(document, { ...previous, steps });
}

/**
 * Replaces the selected parts. Returns null if they no longer fit, for example
 * because the model changed while the geometry was loaded.
 */
export function changeParts(
  document: BuilderDocument, ids: readonly string[], change: PartChange, prepared: readonly PreparedPart[],
): { document: BuilderDocument; ids: string[] } | null {
  const replacements = plan(document, ids, change);
  if (!replacements) return null;
  const sources = new Map(prepared.map(item => [item.part.ldrawId, item]));
  if (replacements.some(item => item.added.some(({ part }) => !sources.has(part.ldrawId)))) return null;
  const removed = replacements.flatMap(item => item.removed);
  const { model, referenceFor } = addPreparedResources(document.imported, prepared);
  const newIds = new Map<string, string[]>(), instances: ImportedInstance[] = [];
  for (const replacement of replacements) {
    const added = replacement.added.map((planned): ImportedInstance => {
      const source = sources.get(planned.part.ldrawId)!, [template] = source.model.instances;
      const reference = referenceFor(source);
      return {
        ...template, id: `ldraw:${crypto.randomUUID()}`, reference, matrix: matrixFor(model, reference, planned),
        colorCode: planned.colorCode, color: planned.color, sourcePath: ["BrickBuilder"], sourceOccurrence: undefined,
        part: { ...template.part, name: template.part.name ?? planned.part.name },
      };
    });
    instances.push(...added);
    for (const id of replacement.removed) newIds.set(id, added.map(instance => instance.id));
  }
  const remaining = deleteSelectionDocument({ ...document, imported: model }, removed);
  let next: BuilderDocument = {
    ...remaining, updatedAt: new Date().toISOString(),
    imported: { ...remaining.imported!, edited: true, instances: [...remaining.imported!.instances, ...instances] },
    ...(document.joints ? { joints: document.joints.flatMap(joint => replaceInJoint(joint, newIds) ?? []) } : {}),
  };
  next = replaceInGroups(next, document, newIds);
  next = replaceInInstructions(next, document, newIds);
  return { document: next, ids: instances.map(instance => instance.id) };
}
