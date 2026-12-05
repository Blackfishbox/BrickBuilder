import { describe, expect, it } from "vitest";
import {
  GETTING_STARTED_STORAGE_KEY,
  readGettingStartedState,
  writeGettingStartedState,
} from "./getting-started";

function createStorage(initial?: string): Storage {
  let value = initial ?? null;
  return {
    getItem: key => key === GETTING_STARTED_STORAGE_KEY ? value : null,
    setItem: (key, next) => { if (key === GETTING_STARTED_STORAGE_KEY) value = next; },
    removeItem: key => { if (key === GETTING_STARTED_STORAGE_KEY) value = null; },
    clear: () => { value = null; },
    key: () => null,
    get length() { return value === null ? 0 : 1; },
  };
}

describe("getting-started tour state", () => {
  it("offers the tour when there is no saved choice", () => {
    expect(readGettingStartedState(createStorage())).toEqual({ seen: false, step: null });
  });

  it("restores a paused step and safely ignores invalid saved data", () => {
    const storage = createStorage();
    writeGettingStartedState({ seen: true, step: 3 }, storage);
    expect(readGettingStartedState(storage)).toEqual({ seen: true, step: 3 });
    expect(readGettingStartedState(createStorage("{broken"))).toEqual({ seen: false, step: null });
    expect(readGettingStartedState(createStorage('{"seen":true,"step":99}'))).toEqual({ seen: true, step: null });
  });

  it("moves saved pre-selection tour steps forward when restoring older progress", () => {
    expect(readGettingStartedState(createStorage('{"seen":true,"step":3}'))).toEqual({ seen: true, step: 4 });
  });
});
