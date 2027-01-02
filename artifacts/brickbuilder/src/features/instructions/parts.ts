import { BRICK_DEFINITIONS, type BuilderDocument } from "../editor/model";
import { resolveColor } from "../formats/colors";
import { reuseGeometryCache } from "../engine/ldraw-geometry";
import { instructionPartId, instructionPartPresentation, UNDERSIDE_VARIANT_FAMILIES } from "./part-presentation";

type ImportedPart = NonNullable<BuilderDocument["imported"]>["instances"][number];
type LegacyPart = BuilderDocument["bricks"][number];
function variantId(part: ImportedPart): string {
  const ids = [part.part.brickLinkId, part.part.ldrawId, part.reference]
    .filter((id): id is string => !!id).map(instructionPartId);
  return ids.find(id => UNDERSIDE_VARIANT_FAMILIES.some(family => family.includes(id))) ?? ids[0];
}
function variantColor(part: ImportedPart): string {
  const color = part.color ?? resolveColor(part.colorCode);
  return color ? JSON.stringify([color.hex.toLowerCase(), color.alpha, color.brickLinkId ?? color.ldrawCode])
    : `ldraw:${part.colorCode}`;
}
export type InstructionPart = {
  key: string;
  number: string;
  colorName: string;
  colorHex: string;
  count: number;
  /** Same-color, top-view lookalike exists elsewhere in this document. */
  undersideWarning?: boolean;
} & ({ kind: "imported"; part: ImportedPart } | { kind: "legacy"; part: LegacyPart });

export function instructionColorLabel(name: string): string {
  return name.replaceAll("_", " ");
}

export function instructionStepNumber(number: number): string {
  return `${number}`;
}

export function importedInstructionPart(part: ImportedPart): InstructionPart {
  const color = part.color ?? resolveColor(part.colorCode);
  return {
    kind: "imported", part, count: 1,
    key: JSON.stringify(["imported", part.reference.replaceAll("\\", "/").toLowerCase(), part.colorCode, color?.hex, part.part.brickLinkId, part.part.status]),
    number: part.part.brickLinkId ?? `LDraw ${part.part.ldrawId}`,
    colorName: color?.name ?? `LDraw ${part.colorCode}`, colorHex: color?.hex ?? "#ff00ff",
  };
}

export function legacyInstructionPart(part: LegacyPart): InstructionPart {
  return {
    kind: "legacy", part, count: 1,
    key: JSON.stringify(["legacy", part.type, part.color.toLowerCase()]),
    number: `LDraw ${BRICK_DEFINITIONS[part.type].ldrawId}`,
    colorName: part.color, colorHex: part.color,
  };
}

/** Count occurrences, but only combine identical geometry references and colors. */
export function instructionPartGroups(document: BuilderDocument, ids: string[]): InstructionPart[] {
  const selected = new Set(ids), groups = new Map<string, InstructionPart>();
  const variants = new Map<string, Set<string>>();
  const record = (id: string, color: string) => {
    const family = UNDERSIDE_VARIANT_FAMILIES.findIndex(family => family.includes(id));
    if (family < 0) return;
    const key = `${family}:${color}`;
    if (!variants.has(key)) variants.set(key, new Set());
    variants.get(key)!.add(id);
  };
  for (const part of document.imported?.instances ?? []) {
    record(variantId(part), variantColor(part));
  }
  for (const part of document.bricks) record(instructionPartId(BRICK_DEFINITIONS[part.type].ldrawId), part.color);
  const add = (entry: InstructionPart) => {
    const id = entry.kind === "imported" ? variantId(entry.part) : instructionPartId(entry.number.replace(/^LDraw\s+/, ""));
    const family = UNDERSIDE_VARIANT_FAMILIES.findIndex(family => family.includes(id));
    const color = entry.kind === "imported" ? variantColor(entry.part) : entry.colorHex.toLowerCase();
    if ((variants.get(`${family}:${color}`)?.size ?? 0) > 1) entry.undersideWarning = true;
    const existing = groups.get(entry.key);
    if (existing) existing.count++;
    else groups.set(entry.key, entry);
  };
  for (const part of document.imported?.instances ?? []) {
    if (selected.has(part.id)) add(importedInstructionPart(part));
  }
  for (const part of document.bricks) {
    if (selected.has(part.id)) add(legacyInstructionPart(part));
  }
  return [...groups.values()];
}

/** Canonical orientation and local resources, never the occurrence's build pose. */
export function instructionPartDocument(document: BuilderDocument, entry: InstructionPart): BuilderDocument {
  if (entry.kind === "legacy") return {
    ...document, instructions: undefined, imported: undefined,
    bricks: [{ ...entry.part, x: 0, y: 0, z: 0, rotation: 0, tiltX: 0, tiltZ: 0 }],
  };
  if (!document.imported) throw new Error("Projektgeometrie fehlt.");
  const imported: NonNullable<BuilderDocument["imported"]> = { ...document.imported, instances: [{
    ...entry.part, matrix: instructionPartPresentation(document.imported, entry.part.reference),
  }] };
  reuseGeometryCache(document.imported, imported);
  return { ...document, instructions: undefined, bricks: [], imported };
}
