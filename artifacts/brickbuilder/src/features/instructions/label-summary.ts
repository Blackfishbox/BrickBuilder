/** Leaves room for the surrounding sentence within a stored review notice. */
const MAX_LIST_LENGTH = 700, MAX_LABEL_LENGTH = 160;

/**
 * A readable part list of bounded length. Equal names are counted instead of
 * repeated, and names that no longer fit are summed up as "… more" parts.
 */
export function summarizeLabels(labels: string[], more: (count: number) => string, limit = MAX_LIST_LENGTH): string {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const entries: string[] = [];
  let length = 0, remaining = labels.length;
  for (const [label, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    const name = label.length > MAX_LABEL_LENGTH ? `${label.slice(0, MAX_LABEL_LENGTH - 1)}…` : label;
    const entry = count > 1 ? `${count} × ${name}` : name;
    if (length + entry.length > limit) break;
    entries.push(entry);
    length += entry.length + 2;
    remaining -= count;
  }
  if (remaining) entries.push(more(remaining));
  return entries.join("; ");
}
