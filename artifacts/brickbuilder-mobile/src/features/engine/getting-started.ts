export const GETTING_STARTED_STORAGE_KEY = "brickbuilder-getting-started";
export const GETTING_STARTED_STEPS = 7;
const STORAGE_VERSION = 2;

export interface GettingStartedState {
  seen: boolean;
  step: number | null;
}

const initialState: GettingStartedState = { seen: false, step: null };

export function readGettingStartedState(storage?: Storage): GettingStartedState {
  try {
    const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    if (!target) return initialState;
    const raw = target.getItem(GETTING_STARTED_STORAGE_KEY);
    if (!raw) return initialState;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return initialState;
    const record = value as Record<string, unknown>;
    const savedStep = record.step;
    const legacyStep = record.version === undefined && Number.isInteger(savedStep) && (savedStep as number) >= 3
      ? (savedStep as number) + 1
      : savedStep;
    const step = legacyStep;
    return {
      seen: record.seen === true,
      step: Number.isInteger(step) && (step as number) >= 0 && (step as number) < GETTING_STARTED_STEPS
        ? step as number
        : null,
    };
  } catch {
    return initialState;
  }
}

export function writeGettingStartedState(state: GettingStartedState, storage?: Storage): void {
  try {
    const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    target?.setItem(GETTING_STARTED_STORAGE_KEY, JSON.stringify({ ...state, version: STORAGE_VERSION }));
  } catch {
    // The tour remains usable for this session when local storage is unavailable.
  }
}
