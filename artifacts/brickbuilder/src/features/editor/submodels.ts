import type { ImportedModel } from "../formats/types";

/** A placed submodel, not a catalog geometry file or an unused definition. */
export interface SubmodelOccurrence {
  id: string;
  name: string;
  section: string;
  occurrence: number[];
  partIds: string[];
  /** Zero for a submodel directly below the root. */
  depth: number;
}

const normalize = (name: string) => name.toLowerCase().replaceAll("\\", "/");

export function modelSubmodels(model: ImportedModel | undefined): SubmodelOccurrence[] {
  if (!model) return [];
  const names = new Map<string, string>();
  for (const match of model.sourceText.matchAll(/^0\s+FILE\s+(.+)\r?$/gim)) {
    const name = match[1].trim();
    names.set(normalize(name), name.replace(/\.(?:ldr|mpd|io)$/i, ""));
  }
  const groups = new Map<string, SubmodelOccurrence>();
  for (const part of model.instances) {
    // Last sourcePath entry is the leaf reference's one-based line number.
    const path = part.sourcePath.slice(0, -1);
    for (let depth = 1; depth < path.length; depth++) {
      const section = normalize(path[depth]);
      // Custom part geometry and primitives are not user submodels.
      if (/\.dat$/i.test(section) || !Object.hasOwn(model.sections, section)) continue;
      const occurrence = part.sourceOccurrence?.slice(0, depth) ?? [];
      // Old imports without occurrence metadata can still expose their named
      // assembly, but must not invent separate placements they cannot identify.
      const id = occurrence.length === depth
        ? `occurrence:${JSON.stringify(occurrence)}`
        : `section:${JSON.stringify(path.slice(0, depth + 1).map(normalize))}`;
      let group = groups.get(id);
      if (!group) {
        group = {
          id, name: names.get(section) ?? path[depth].replace(/\.(?:ldr|mpd|io)$/i, ""),
          section, occurrence, partIds: [], depth: depth - 1,
        };
        groups.set(id, group);
      }
      group.partIds.push(part.id);
    }
  }
  return [...groups.values()];
}

/** Union makes overlapping parent/child visibility deterministic. */
export function submodelHiddenPartIds(
  groups: readonly SubmodelOccurrence[], hidden: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const group of groups) {
    if (hidden.has(group.id)) for (const id of group.partIds) ids.add(id);
  }
  return ids;
}
