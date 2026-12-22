export type SelectionOperation = "replace" | "add" | "subtract";

export interface SelectionMatchTarget {
  id: string;
  number: string;
  colorHex: string;
}

export function applySelectionOperation(
  currentIds: readonly string[],
  requestedIds: readonly string[],
  operation: SelectionOperation,
): string[] {
  const requested = new Set(requestedIds);
  if (operation === "replace") return [...new Set(requestedIds)];
  if (operation === "subtract") return [...new Set(currentIds)].filter(id => !requested.has(id));
  return [...new Set([...currentIds, ...requestedIds])];
}

export function matchingPartIds(
  targets: readonly SelectionMatchTarget[],
  selected: SelectionMatchTarget | undefined,
  includeColor: boolean,
): string[] {
  if (!selected) return [];
  return targets.filter(target =>
    target.number.toLowerCase() === selected.number.toLowerCase() &&
    (!includeColor || target.colorHex.toLowerCase() === selected.colorHex.toLowerCase()),
  ).map(target => target.id);
}

export function invertedSelectionIds(
  allIds: readonly string[],
  selectedIds: ReadonlySet<string>,
): string[] {
  return [...new Set(allIds)].filter(id => !selectedIds.has(id));
}
