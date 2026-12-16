import { activeConnections } from "@/features/connections/engine";
import type { ImportedModel } from "@/features/formats/types";

export const GETTING_STARTED_STORAGE_KEY = "brickbuilder-getting-started";
export const GETTING_STARTED_STEPS = 10;
const STORAGE_VERSION = 5;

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
    const savedStepIsValid = Number.isInteger(savedStep)
      && (savedStep as number) >= 0
      // Version 4 had one additional step. Treat its final paused step as valid
      // so version migration restarts that tour instead of dismissing it.
      && (savedStep as number) < GETTING_STARTED_STEPS + 1;
    // The guided flow has materially changed. Restart only paused tours from
    // older versions; completed/dismissed tours remain completed.
    const step = record.version === STORAGE_VERSION
      ? savedStep
      : savedStepIsValid ? 0 : null;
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

export function hasConnectedTutorialBricks(model?: ImportedModel): boolean {
  if (!model) return false;
  const bricks = model.instances.filter(instance =>
    instance.reference.replace(/\\/g, "/").split("/").pop()?.replace(/\.dat$/i, "").toLowerCase() === "3003");
  if (bricks.length < 2) return false;

  const brickIds = new Set(bricks.map(brick => brick.id));
  return bricks.some(brick =>
    activeConnections(model, brick.id).some(connection => brickIds.has(connection.targetId)));
}

export function writeGettingStartedState(state: GettingStartedState, storage?: Storage): void {
  try {
    const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    target?.setItem(GETTING_STARTED_STORAGE_KEY, JSON.stringify({ ...state, version: STORAGE_VERSION }));
  } catch {
    // The tour remains usable for this session when local storage is unavailable.
  }
}
