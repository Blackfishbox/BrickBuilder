import { z } from "zod";
import type { BuilderDocument } from "./model";
import { modelSubmodels, type SubmodelOccurrence } from "./submodels";

export const MAX_GROUP_DEPTH = 48;

/** Stored per project. Only direct members are listed; descendants follow from parentId. */
export const assemblyGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(256),
  parentId: z.string().nullable(),
  partIds: z.array(z.string()),
  locked: z.boolean().optional(),
  /** Source definition of an imported submodel; absent for groups created in the editor. */
  section: z.string().optional(),
});
export type AssemblyGroup = z.infer<typeof assemblyGroupSchema>;

/** A group with its effective members, listed directly after its parent. */
export interface GroupView extends SubmodelOccurrence {
  parentId: string | null;
  locked: boolean;
  /** Locked itself or through an ancestor. */
  protected: boolean;
}

/** Imported submodels seed the groups until the user changes the structure. */
function seedGroups(document: BuilderDocument): AssemblyGroup[] {
  const occurrences = modelSubmodels(document.imported);
  return occurrences.map(group => {
    const parent = occurrences.find(other => other.depth === group.depth - 1 &&
      group.partIds.every(id => other.partIds.includes(id)));
    const nested = new Set(occurrences.filter(other => other.depth > group.depth &&
      other.partIds.every(id => group.partIds.includes(id))).flatMap(other => other.partIds));
    return {
      id: group.id, name: group.name || group.section, parentId: parent?.id ?? null,
      partIds: group.partIds.filter(id => !nested.has(id)), section: group.section,
    };
  });
}

/** True when names, nesting or members differ from the imported source. Locks do not count. */
export function groupsChanged(document: BuilderDocument): boolean {
  if (!document.groups) return false;
  const existing = new Set(documentPartIds(document));
  const signature = (groups: readonly AssemblyGroup[]) => JSON.stringify(groups
    .map(group => ({ ...group, locked: undefined, partIds: group.partIds.filter(id => existing.has(id)).sort() }))
    // Empty groups cannot be written to a model file.
    .filter(group => group.partIds.length || groups.some(child => child.parentId === group.id))
    .map(group => [group.id, group.name, group.parentId, group.partIds])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  return signature(document.groups) !== signature(seedGroups(document));
}

export const storedGroups = (document: BuilderDocument): AssemblyGroup[] =>
  document.groups ?? seedGroups(document);

const documentPartIds = (document: BuilderDocument) => [
  ...document.bricks.map(brick => brick.id), ...(document.imported?.instances.map(part => part.id) ?? []),
];

export function groupViews(document: BuilderDocument): GroupView[] {
  const groups = storedGroups(document);
  const existing = new Set(documentPartIds(document));
  const ids = new Set(groups.map(group => group.id));
  const children = new Map<string | null, AssemblyGroup[]>();
  for (const group of groups) {
    const parent = group.parentId && ids.has(group.parentId) ? group.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), group]);
  }
  const views: GroupView[] = [];
  const visit = (group: AssemblyGroup, parentId: string | null, depth: number, inherited: boolean): string[] => {
    const view: GroupView = {
      id: group.id, name: group.name, section: group.section ?? `group:${group.id}`, occurrence: [],
      partIds: [], depth, parentId, locked: !!group.locked, protected: inherited || !!group.locked,
    };
    views.push(view);
    const members = group.partIds.filter(id => existing.has(id));
    for (const child of children.get(group.id) ?? []) members.push(...visit(child, group.id, depth + 1, view.protected));
    view.partIds = [...new Set(members)];
    return view.partIds;
  };
  for (const root of children.get(null) ?? []) visit(root, null, 0, false);
  return views;
}

// Only stored groups can be locked, so unchanged imports need no hierarchy.
export const lockedPartIds = (document: BuilderDocument): Set<string> =>
  new Set(document.groups?.some(group => group.locked)
    ? groupViews(document).filter(group => group.locked).flatMap(group => group.partIds) : []);

/** False when a part locked in `before` was removed or visibly changed. */
export function keepsLockedParts(before: BuilderDocument, after: BuilderDocument): boolean {
  if (before === after || before.id !== after.id) return true;
  if (before.bricks === after.bricks && before.imported?.instances === after.imported?.instances) return true;
  const locked = lockedPartIds(before);
  if (!locked.size) return true;
  const bricks = new Map(after.bricks.map(brick => [brick.id, brick]));
  const instances = new Map(after.imported?.instances.map(part => [part.id, part]));
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
  return before.bricks.every(brick => !locked.has(brick.id) || same(brick, bricks.get(brick.id))) &&
    (before.imported?.instances.every(part => {
      if (!locked.has(part.id)) return true;
      const next = instances.get(part.id);
      return !!next && same(part.matrix, next.matrix) && part.colorCode === next.colorCode &&
        part.reference === next.reference && same(part.flex, next.flex);
    }) ?? true);
}

function withGroups(document: BuilderDocument, groups: AssemblyGroup[]): BuilderDocument {
  return { ...document, groups, updatedAt: new Date().toISOString() };
}

const update = (document: BuilderDocument, id: string, change: Partial<AssemblyGroup>) =>
  withGroups(document, storedGroups(document).map(group => group.id === id ? { ...group, ...change } : group));

/** Height of the subtree including the group itself. */
function height(views: readonly GroupView[], id: string): number {
  return 1 + Math.max(0, ...views.filter(view => view.parentId === id).map(view => height(views, view.id)));
}

export function renameGroup(document: BuilderDocument, id: string, name: string): BuilderDocument {
  const view = groupViews(document).find(group => group.id === id);
  const trimmed = name.trim().slice(0, 256);
  if (!view || view.protected || !trimmed || trimmed === view.name) return document;
  return update(document, id, { name: trimmed });
}

export function setGroupLocked(document: BuilderDocument, id: string, locked: boolean): BuilderDocument {
  const view = groupViews(document).find(group => group.id === id);
  return !view || view.locked === locked ? document : update(document, id, { locked });
}

/** Groups that may receive `id`: no cycles, locked targets or excessive depth. */
export function groupParentOptions(views: readonly GroupView[], id: string): GroupView[] {
  const subtree = new Set([id]);
  for (const view of views) if (view.parentId && subtree.has(view.parentId)) subtree.add(view.id);
  const size = height(views, id);
  return views.filter(view => !subtree.has(view.id) && !view.protected && view.depth + 1 + size <= MAX_GROUP_DEPTH);
}

export function moveGroupTo(document: BuilderDocument, id: string, parentId: string | null): BuilderDocument {
  const views = groupViews(document);
  const view = views.find(group => group.id === id);
  if (!view || view.protected || view.parentId === parentId) return document;
  if (parentId !== null && !groupParentOptions(views, id).some(option => option.id === parentId)) return document;
  return update(document, id, { parentId });
}

/** Parts in locked groups cannot change their membership. */
function movableParts(document: BuilderDocument, partIds: readonly string[]) {
  const existing = new Set(documentPartIds(document)), locked = lockedPartIds(document);
  return [...new Set(partIds)].filter(id => existing.has(id) && !locked.has(id));
}

export function addPartsToGroup(document: BuilderDocument, id: string, partIds: readonly string[]): BuilderDocument {
  const view = groupViews(document).find(group => group.id === id);
  const members = new Set(view?.partIds);
  // Parts already inside a subgroup stay there.
  const added = movableParts(document, partIds).filter(part => !members.has(part));
  if (!view || view.protected || !added.length) return document;
  const moving = new Set(added);
  return withGroups(document, storedGroups(document).map(group => ({
    ...group,
    partIds: group.id === id
      ? [...group.partIds, ...added]
      : group.partIds.filter(part => !moving.has(part)),
  })));
}

export function removePartsFromGroup(document: BuilderDocument, id: string, partIds: readonly string[]): BuilderDocument {
  const views = groupViews(document);
  const view = views.find(group => group.id === id);
  if (!view || view.protected) return document;
  const members = new Set(view.partIds);
  const removed = new Set(movableParts(document, partIds).filter(part => members.has(part)));
  if (!removed.size) return document;
  const subtree = new Set([id]);
  for (const item of views) if (item.parentId && subtree.has(item.parentId)) subtree.add(item.id);
  // Removed parts move up to the parent group, if there is one.
  return withGroups(document, storedGroups(document).map(group => ({
    ...group,
    partIds: group.id === view.parentId ? [...group.partIds, ...removed]
      : subtree.has(group.id) ? group.partIds.filter(part => !removed.has(part)) : group.partIds,
  })));
}

/** Removes only the group; its parts and subgroups move to the parent. */
export function ungroup(document: BuilderDocument, id: string): BuilderDocument {
  const view = groupViews(document).find(group => group.id === id);
  if (!view || view.protected) return document;
  const groups = storedGroups(document);
  const removed = groups.find(group => group.id === id)!;
  return withGroups(document, groups.filter(group => group.id !== id).map(group => ({
    ...group,
    ...(group.parentId === id ? { parentId: view.parentId } : {}),
    ...(group.id === view.parentId ? { partIds: [...group.partIds, ...removed.partIds] } : {}),
  })));
}

/**
 * Creates a group from the parts below their closest common group. Groups that are
 * completely contained in the selection become subgroups and keep their structure.
 */
export function createGroup(
  document: BuilderDocument, name: string, partIds: readonly string[], id: string = crypto.randomUUID(),
): BuilderDocument {
  const trimmed = name.trim().slice(0, 256);
  if (!trimmed) return document;
  const views = groupViews(document);
  const selected = new Set(movableParts(document, partIds));
  const ancestors = (groupId: string | null): string[] => {
    const view = views.find(item => item.id === groupId);
    return view ? [...ancestors(view.parentId), view.id] : [];
  };
  const chains = [...selected].map(part => ancestors(
    [...views].reverse().find(view => view.partIds.includes(part))?.id ?? null));
  let common = chains[0] ?? [];
  for (const chain of chains) {
    let length = 0;
    while (length < common.length && common[length] === chain[length]) length++;
    common = common.slice(0, length);
  }
  // A group that equals the whole selection is nested inside the new one.
  while (common.length && views.find(view => view.id === common.at(-1))!.partIds.every(part => selected.has(part))) {
    common = common.slice(0, -1);
  }
  const parentId = common.at(-1) ?? null;
  const covered = new Set<string>(), nested = new Set<string>();
  for (const view of views) {
    if (view.id === parentId || common.includes(view.id) || view.protected || !view.partIds.length) continue;
    if (view.partIds.every(part => selected.has(part)) && !covered.has(view.partIds[0]) &&
        common.length + 1 + height(views, view.id) <= MAX_GROUP_DEPTH) {
      nested.add(view.id);
      view.partIds.forEach(part => covered.add(part));
    }
  }
  if (common.length + 1 > MAX_GROUP_DEPTH) return document;
  const groups = storedGroups(document).map(group => ({
    ...group,
    ...(nested.has(group.id) ? { parentId: id } : {}),
    partIds: group.partIds.filter(part => !selected.has(part) || covered.has(part)),
  }));
  return withGroups(document, [...groups, {
    id, name: trimmed, parentId, partIds: [...selected].filter(part => !covered.has(part)),
  }]);
}
