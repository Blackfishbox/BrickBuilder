import type { InstructionStep } from "./types";

/**
 * The step to show after undo or redo: one that came back, otherwise the open
 * one, unless only other steps changed. Then the first of those, so that the
 * change is not out of sight.
 */
export function stepAfterHistoryChange(before: readonly InstructionStep[], after: readonly InstructionStep[], current: number): number {
  const previous = new Map(before.map(step => [step.id, step]));
  const added = after.flatMap((step, index) => previous.has(step.id) ? [] : [index]);
  if (added.length === 1) return added[0];
  const open = after.findIndex(step => step.id === before[current]?.id);
  const differs = (index: number) => JSON.stringify(after[index]) !== JSON.stringify(previous.get(after[index].id));
  if (open >= 0 && (open !== current || before.length !== after.length || differs(open))) return open;
  const changed = open < 0 ? -1 : after.findIndex((_, index) => differs(index));
  return changed >= 0 ? changed : Math.max(0, Math.min(after.length - 1, open >= 0 ? open : current));
}
