import type { BuilderDocument } from "./model";

export interface HistoryState {
  document: BuilderDocument;
  past: BuilderDocument[];
  future: BuilderDocument[];
}

const HISTORY_LIMIT = 100;

export function createHistory(document: BuilderDocument): HistoryState {
  return { document, past: [], future: [] };
}

export function commit(
  state: HistoryState,
  document: BuilderDocument,
): HistoryState {
  if (document === state.document) return state;
  const past = [...state.past, state.document].slice(-HISTORY_LIMIT);
  return { document, past, future: [] };
}

/** Replaces the current document without a further undo step. */
export function amend(state: HistoryState, document: BuilderDocument): HistoryState {
  return { document, past: state.past, future: [] };
}

/** Whether two documents hold the same model, so that only its instructions can differ. */
export function sameModel(a: BuilderDocument | undefined, b: BuilderDocument | undefined): boolean {
  return !!a && !!b && a.id === b.id && a.instructions !== b.instructions && a.bricks === b.bricks &&
    a.imported === b.imported && a.inventory === b.inventory && a.groups === b.groups && a.joints === b.joints;
}

export function undo(state: HistoryState): HistoryState {
  const previous = state.past.at(-1);
  if (!previous) return state;
  return {
    document: previous,
    past: state.past.slice(0, -1),
    future: [state.document, ...state.future],
  };
}

export function redo(state: HistoryState): HistoryState {
  const next = state.future[0];
  if (!next) return state;
  return {
    document: next,
    past: [...state.past, state.document].slice(-HISTORY_LIMIT),
    future: state.future.slice(1),
  };
}
