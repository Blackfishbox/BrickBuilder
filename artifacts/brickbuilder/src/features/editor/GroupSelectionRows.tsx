import { useLayoutEffect, useRef, useState } from "react";
import GroupSelectionItem, { type GroupSelectionTarget } from "./GroupSelectionItem";
import type { BuilderDocument } from "./model";

/** Short lists are simply complete. */
const ALL_ROWS = 60;
const DEFAULT_ROW_HEIGHT = 48;
/** Rows kept above and below, so that quick scrolling and Tab find the next one. */
const MARGIN = 10;

interface Props {
  targets: readonly GroupSelectionTarget[];
  document: BuilderDocument;
  selectedIds: ReadonlySet<string>;
  /** Must stay the same function between renders. */
  onChange: (checked: boolean, id: string) => void;
}

/** The scrolling part list. A large model has thousands of rows, but only those in view are drawn. */
export default function GroupSelectionRows({ targets, document, selectedIds, onChange }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT);
  const [range, setRange] = useState({ start: 0, end: ALL_ROWS });
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const complete = targets.length <= ALL_ROWS;

  const update = () => {
    const element = list.current;
    if (!element || complete) return;
    // The text size of the device can make rows taller; all have the same height.
    const height = element.querySelector<HTMLElement>(".rotation-selection-item")?.offsetHeight || rowHeight;
    if (height !== rowHeight) setRowHeight(height);
    const first = Math.min(Math.floor(element.scrollTop / height), targets.length - 1);
    const start = Math.max(0, first - MARGIN);
    const end = Math.min(targets.length, first + Math.ceil(element.clientHeight / height) + MARGIN + 1);
    setRange(previous => previous.start === start && previous.end === end ? previous : { start, end });
  };
  useLayoutEffect(update, [targets, complete, rowHeight]);
  const latestUpdate = useRef(update);
  latestUpdate.current = update;
  useLayoutEffect(() => {
    if (!list.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => latestUpdate.current());
    observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  const row = (target: GroupSelectionTarget, top?: number) => (
    <GroupSelectionItem key={target.id} target={target} document={document}
      checked={selectedIds.has(target.id)} onChange={onChange} top={top} />
  );
  const rows = () => {
    const shown = targets.slice(range.start, range.end)
      .map((target, index) => row(target, (range.start + index) * rowHeight));
    // Scrolling on must not take the keyboard focus away.
    const focused = focusedId === null ? -1 : targets.findIndex(target => target.id === focusedId);
    if (focused >= 0 && focused < range.start) shown.unshift(row(targets[focused], focused * rowHeight));
    if (focused >= range.end) shown.push(row(targets[focused], focused * rowHeight));
    return <div className="rotation-selection-rows" style={{ height: targets.length * rowHeight }}
      onFocus={event => {
        const item = (event.target as HTMLElement).closest<HTMLElement>("[data-target-id]");
        setFocusedId(item?.dataset.targetId ?? null);
      }}
      onBlur={() => setFocusedId(null)}>{shown}</div>;
  };
  return (
    <div className="rotation-selection-list" ref={list} onScroll={update}>
      {complete ? targets.map(target => row(target)) : rows()}
    </div>
  );
}
