import type { BuilderDocument } from "../editor/model";
import type { ImportedModel } from "../formats/types";
import type { InstructionCallout, InstructionPlan, InstructionStep } from "./types";
import { readStudioInstructions } from "./studio";
import { INSTRUCTION_ROOT } from "../formats/mpd/instruction-partition";
import { studioInstructionDefinitions, studioStepCount } from "./studio-definitions";
import { applyInstructionJointPoses } from "./joint-poses";

const boundary = /^\s*0\s+(?:STEP|ROTSTEP)(?:\s|$)/i;

export function instructionPartIds(document: BuilderDocument): string[] {
  return [...document.bricks.map(part => part.id), ...(document.imported?.instances.map(part => part.id) ?? [])];
}

export function instructionExportNeeded(document: BuilderDocument): boolean {
  if (document.instructions?.edited && !instructionStepsUnchanged(document)) return true;
  if (!document.instructions) return false;
  const assigned = new Set(document.instructions.steps.flatMap(step => step.partIds));
  return instructionPartIds(document).some(id => !assigned.has(id));
}

/** Layout-only changes must not flatten the source model or invalidate native indices. */
export function instructionStepsUnchanged(document: BuilderDocument): boolean {
  const layout = document.instructions?.studioLayout, model = document.imported;
  if (!layout || !model || model.format !== "io") return false;
  const original = readStudioInstructions(layout.sourceXml, sourceInstructionPlan(model));
  return JSON.stringify(original.steps) === JSON.stringify(document.instructions!.steps);
}

/** Resolve by occurrence, never by part number: identical parts may belong to different steps. */
export function sourceInstructionPlan(model: ImportedModel): InstructionPlan {
  const shared = buildSourcePlan(model, false);
  // Studio files differ in whether a repeatedly placed submodel is numbered
  // once or again for each placing step. The archived page layout decides.
  const expected = studioStepCount(model);
  const count = (plan: InstructionPlan) => new Set(plan.steps.map(step => step.sourceIndex)).size;
  if (expected === undefined || count(shared) === expected) return shared;
  const placed = buildSourcePlan(model, true);
  return count(placed) === expected ? placed : shared;
}

function buildSourcePlan(model: ImportedModel, numberPerPlacement: boolean): InstructionPlan {
  const steps: InstructionStep[] = [];
  // Generated slices retain assembly nesting, but only the explicit root
  // boundaries define construction steps, including deliberately empty ones.
  const explicitRoot = model.sections[model.root]?.includes(INSTRUCTION_ROOT);
  const instructionDefinitions = studioInstructionDefinitions(model);
  const available = new Map(model.instances.map(part => [part.sourceOccurrence?.join("/"), part.id]));
  const idsByPrefix = new Map<string, string[]>();
  for (const part of model.instances) {
    const path = part.sourceOccurrence;
    if (!path) continue;
    for (let depth = 1; depth <= path.length; depth++) {
      const prefix = path.slice(0, depth).join("/");
      const ids = idsByPrefix.get(prefix) ?? [];
      ids.push(part.id); idsByPrefix.set(prefix, ids);
    }
  }
  let serializedIndex = 0;
  // Children are numbered before the placing step. Occurrences that share a
  // numbering are all placements of a definition, or only those of one step.
  interface Numbering { indices: number[]; children: Map<string, Numbering>[] }
  const numbering = (): Numbering => ({ indices: [], children: [] });
  const definitions = new Map<string, Numbering>();
  function visit(name: string, occurrence: number[], ancestors: string[], numbers: Numbering) {
    if (ancestors.includes(name) || ancestors.length > 48) throw new Error("Zyklische Anleitungshierarchie.");
    let parts: string[] = [];
    let pendingCallouts: InstructionCallout[] = [];
    let title: string | undefined, notes = "";
    let rotation: [number, number, number] | undefined;
    let localStep = 0;
    const finish = (allowEmpty = false) => {
      if (!parts.length && !pendingCallouts.length && !allowEmpty) return;
      const sourceIndex = model.format === "io"
        ? numbers.indices[localStep] ??= serializedIndex++ : serializedIndex++;
      localStep++;
      steps.push({
        id: `imported-step-${steps.length}`, title: title ?? `Schritt ${steps.length + 1}`,
        notes, partIds: parts, sourceIndex, sourceAssembly: [...occurrence],
        ...(pendingCallouts.length ? { callouts: [...pendingCallouts] } : {}),
        ...(rotation ? { rotation } : {}),
      });
      parts = []; pendingCallouts = [];
      title = undefined; notes = "";
      if (explicitRoot) rotation = undefined;
    };
    for (const [index, line] of (model.sections[name] ?? []).entries()) {
      const own = line.match(/^\s*0\s+!BRICKBUILDER\s+(TITLE|NOTE)\s+(\S.*)$/);
      if (own) {
        try {
          const value: unknown = JSON.parse(own[2]);
          if (typeof value === "string") {
            if (own[1] === "TITLE") title = value.slice(0, 160);
            else notes = value.slice(0, 2000);
          }
        } catch { /* Preserve an unknown comment without interpreting it. */ }
        continue;
      }
      if (boundary.test(line) && (!explicitRoot || !occurrence.length)) {
        const match = line.match(/^\s*0\s+ROTSTEP\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/i);
        if (match) {
          const values = match.slice(1).map(Number);
          if (values.every(Number.isFinite)) rotation = values as [number, number, number];
        }
        finish(true);
        continue;
      }
      if (!/^\s*1\s/.test(line)) continue;
      const path = [...occurrence, index], id = available.get(path.join("/"));
      if (id) { parts.push(id); continue; }
      const reference = line.trim().split(/\s+/).slice(14).join(" ").replaceAll("\\", "/");
      const target = reference.toLowerCase();
      if (Object.hasOwn(model.sections, target)) {
        // Build each subassembly before it is used by its parent occurrence.
        // A submodel and direct parts can belong to the same source step.
        // Visiting the child first must not invent an extra parent boundary:
        // Studio's SerializedIndex counts only the original step boundaries.
        if (!explicitRoot && model.format !== "io" && parts.length) finish();
        if (explicitRoot || !instructionDefinitions.has(target)) {
          collect(target, path, [...ancestors, name], parts);
        } else {
          const siblings = numberPerPlacement ? numbers.children[localStep] ??= new Map() : definitions;
          const child = siblings.get(target) ?? numbering();
          siblings.set(target, child);
          visit(target, path, [...ancestors, name], child);
          const descendantIds = idsByPrefix.get(path.join("/"));
          if (descendantIds?.length) {
            const file = reference.split("/").pop()?.replace(/\.ldr$/i, "") ?? target;
            const label = file.split(" - ").at(-1)?.trim() || file;
            pendingCallouts.push({ id: path.join("/"), title: label.slice(0, 160), occurrence: path });
          }
        }
      }
    }
    // Studio also numbers a final step that only places submodels.
    if (model.format === "io") finish();
    if (parts.length || !steps.length) finish(true);
    if (pendingCallouts.length && occurrence.length) {
      const last = steps.at(-1);
      if (last) last.callouts = [...(last.callouts ?? []), ...pendingCallouts];
    }
  }
  function collect(name: string, occurrence: number[], ancestors: string[], parts: string[]) {
    if (ancestors.includes(name) || ancestors.length > 48) throw new Error("Zyklische Anleitungshierarchie.");
    for (const [index, line] of (model.sections[name] ?? []).entries()) {
      if (!/^\s*1\s/.test(line)) continue;
      const path = [...occurrence, index], id = available.get(path.join("/"));
      if (id) { parts.push(id); continue; }
      const target = line.trim().split(/\s+/).slice(14).join(" ").replaceAll("\\", "/").toLowerCase();
      if (Object.hasOwn(model.sections, target)) collect(target, path, [...ancestors, name], parts);
    }
  }
  visit(model.root, [], [], numbering());
  const assigned = new Set(steps.flatMap(step => step.partIds));
  const remaining = model.instances.filter(part => !assigned.has(part.id)).map(part => part.id);
  if (remaining.length) steps[steps.length - 1].partIds.push(...remaining);
  return { version: 1, edited: false, source: "ldraw", steps, warnings: [] };
}

/** Keep old projects usable, discard deleted parts, and include newly added parts. */
export function effectiveInstructions(document: BuilderDocument): InstructionPlan {
  let base = document.instructions ?? (document.imported ? sourceInstructionPlan(document.imported) : {
    version: 1 as const, edited: false, source: "manual" as const,
    steps: [{ id: "first-step", title: "Schritt 1", notes: "", partIds: [] }], warnings: [],
  });
  // Rebuild untouched imported plans after importer corrections, including saved
  // projects. Never reinterpret user-edited step membership.
  if (document.imported && base.source === "studio" && !base.edited && base.studioLayout) {
    const layout = base.studioLayout;
    base = { ...readStudioInstructions(layout.sourceXml, sourceInstructionPlan(document.imported)), studioLayout: layout };
  }
  const ids = instructionPartIds(document), live = new Set(ids), assigned = new Set<string>();
  const steps = base.steps.map(step => ({
    ...step, partIds: step.partIds.filter(id => {
      if (!live.has(id) || assigned.has(id)) return false;
      assigned.add(id); return true;
    }),
  }));
  if (!steps.length) steps.push({ id: crypto.randomUUID(), title: "Schritt 1", notes: "", partIds: [] });
  steps[steps.length - 1].partIds.push(...ids.filter(id => !assigned.has(id)));
  return { ...base, steps };
}

export function updateInstructions(document: BuilderDocument, plan: InstructionPlan): BuilderDocument {
  const ids = new Set<string>(), steps = new Set<string>();
  for (const step of plan.steps) {
    if (steps.has(step.id)) throw new Error("Doppelte Anleitungsschritte.");
    steps.add(step.id);
    for (const id of step.partIds) {
      if (ids.has(id)) throw new Error("Ein Teil darf nur einem Anleitungsschritt zugeordnet sein.");
      ids.add(id);
    }
  }
  return { ...document, instructions: { ...plan, edited: true }, updatedAt: new Date().toISOString() };
}

export function instructionView(document: BuilderDocument, plan: InstructionPlan, index: number): BuilderDocument {
  const visible = instructionVisiblePartIds(document, plan, index);
  const posed = applyInstructionJointPoses(document, plan.steps[index]?.jointPoses);
  return {
    ...posed, bricks: posed.bricks.filter(part => visible.has(part.id)),
    ...(posed.imported ? { imported: {
      ...posed.imported, instances: posed.imported.instances.filter(part => visible.has(part.id)),
    } } : {}),
  };
}

/** Native subassembly scoping is valid only while source step structure is intact. */
export function instructionPlanHasNativeStudioStructure(document: BuilderDocument, plan: InstructionPlan): boolean {
  if (plan.source !== "studio" || !document.imported || document.imported.format !== "io") return false;
  const source = sourceInstructionPlan(document.imported);
  if (source.steps.length !== plan.steps.length) return false;
  return plan.steps.every((step, index) => {
    const original = source.steps[index];
    const sameAssembly = (step.sourceAssembly ?? []).join("/") === (original.sourceAssembly ?? []).join("/");
    const sameParts = step.partIds.length === original.partIds.length &&
      step.partIds.every((id, partIndex) => id === original.partIds[partIndex]);
    return sameAssembly && sameParts &&
      (step.sourceIndex ?? index) === (original.sourceIndex ?? index);
  });
}

/** Previously built parts stay visible, but only within the active subassembly. */
export function instructionVisiblePartIds(
  document: BuilderDocument, plan: InstructionPlan, index: number,
  nativeStructureMatches = instructionPlanHasNativeStudioStructure(document, plan),
): Set<string> {
  const built = new Set(plan.steps.slice(0, index + 1).flatMap(step => step.partIds));
  const separate = plan.steps[index]?.assemblyPartIds;
  if (separate) {
    // Built apart from the model: show only this subassembly's progress.
    const scoped = new Set([...separate, ...plan.steps[index].partIds]);
    return new Set([...built].filter(id => scoped.has(id)));
  }
  const scope = plan.steps[index]?.sourceAssembly;
  if (!nativeStructureMatches || !scope?.length || !document.imported) return built;
  const scoped = new Set(document.imported.instances
    .filter(part => scope.every((value, depth) => part.sourceOccurrence?.[depth] === value))
    .map(part => part.id));
  // If a source occurrence was removed or remapped, keep the regular model view
  // instead of making the instruction preview appear blank.
  return scoped.size ? new Set([...built].filter(id => scoped.has(id))) : built;
}
