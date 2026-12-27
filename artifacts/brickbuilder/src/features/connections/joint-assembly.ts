import { candidates } from "@workspace/ldraw-source";
import { storedGroups } from "../editor/groups";
import type { BuilderDocument } from "../editor/model";
import { resolveColor } from "../formats/colors";
import { multiply, referenceLine } from "../formats/ldraw/parser";
import type { ImportedInstance, ImportedModel } from "../formats/types";
import { resolvePartMapping } from "../parts/bricklink-evidence";

const IDENTITY = "1,0,0,0,0,1,0,0,0,0,1,0";

function partPath(model: ImportedModel, reference: string): string | undefined {
  try { return candidates(reference).find(path => Object.hasOwn(model.resources, path)); }
  catch { return undefined; }
}

/** The complete parts an assembled part consists of, or null for a single part. */
function assemblyLines(model: ImportedModel, reference: string) {
  // A few steps to follow "moved to" and alias files.
  for (let step = 0; step < 4; step++) {
    const path = partPath(model, reference);
    if (!path) return null;
    const lines = model.resources[path].content.split(/\r?\n/).map(line => line.trim())
      .filter(line => line && !line.startsWith("0"));
    if (!lines.length || lines.length > 8 || !lines.every(line => line.startsWith("1 "))) return null;
    const refs = lines.map(referenceLine);
    if (!refs.every(ref => /^parts\/[^/]+\.dat$/.test(partPath(model, ref.reference) ?? ""))) return null;
    if (refs.length > 1) return refs;
    if (refs[0].matrix.join() !== IDENTITY) return null;
    reference = refs[0].reference;
  }
  return null;
}

/**
 * Replace an assembled part by its halves. The last one, by convention the
 * moving top or leaf, keeps the id so selection, groups and steps stay valid.
 */
export function splitAssembly<T extends Pick<BuilderDocument, "imported" | "instructions" | "groups">>(
  document: T, id: string,
): { document: T; ids: string[] } | null {
  const model = document.imported;
  const whole = model?.instances.find(instance => instance.id === id);
  const refs = model && whole && !whole.flex ? assemblyLines(model, whole.reference) : null;
  if (!model || !whole || !refs) return null;
  const ids = refs.map((_, index) => index === refs.length - 1 ? id : `${id}:j${index}`);
  const halves = refs.map((ref, index): ImportedInstance => {
    const reference = ref.reference.toLowerCase().replace(/^parts\//, "");
    const mapping = resolvePartMapping(reference);
    const confirmed = mapping.status === "confirmed" ? mapping.candidates[0] : undefined;
    const header = model.resources[partPath(model, reference)!].content.match(/^0 (?![!~]?LDraw)(.+)$/m)?.[1];
    const {
      rotationY: _rotationY, rotationBaseMatrix: _rotationBase, rotationPivot: _rotationPivot,
      tiltBaseMatrix: _tiltBase, tiltX: _tiltX, tiltZ: _tiltZ, controlRotation: _controlRotation,
      allocation, ...rest
    } = whole;
    const inherits = ref.color === "16";
    return {
      ...rest,
      ...(ids[index] === id && allocation ? { allocation } : {}),
      // Only the kept half stands for the source line; the others are new parts.
      ...(ids[index] === id ? {} : { sourceOccurrence: undefined, sourcePath: ["BrickBuilder"] }),
      id: ids[index], reference,
      matrix: multiply(whole.matrix, ref.matrix),
      colorCode: inherits ? whole.colorCode : ref.color,
      color: inherits ? whole.color : resolveColor(ref.color),
      part: {
        ldrawId: reference.replace(/\.dat$/, ""), status: whole.part.status,
        name: confirmed?.name ?? header?.trim(), mapping, brickLinkId: confirmed?.brickLinkId,
      },
    };
  });
  const withHalves = (members: string[]) => members.flatMap(member => member === id ? ids : [member]);
  // New parts stay in the submodel or group of the assembled part.
  const groups = storedGroups(document as unknown as BuilderDocument);
  const grouped = groups.some(group => group.partIds.includes(id));
  return {
    ids,
    document: {
      ...document,
      imported: {
        ...model, edited: true,
        instances: model.instances.flatMap(instance => instance.id === id ? halves : [instance]),
      },
      ...(document.instructions ? { instructions: { ...document.instructions,
        steps: document.instructions.steps.map(step => ({ ...step, partIds: withHalves(step.partIds) })) } } : {}),
      ...(grouped ? {
        groups: groups.map(group => ({ ...group, partIds: withHalves(group.partIds) })),
      } : {}),
    },
  };
}
