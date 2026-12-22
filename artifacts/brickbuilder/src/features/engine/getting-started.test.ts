import { describe, expect, it } from "vitest";
import {
  GETTING_STARTED_STORAGE_KEY,
  hasConnectedTutorialBricks,
  readGettingStartedState,
  writeGettingStartedState,
} from "./getting-started";
import { connectionFixture, partLine } from "@/features/connections/fixtures";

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
    writeGettingStartedState({ seen: true, step: 8 }, storage);
    expect(readGettingStartedState(storage)).toEqual({ seen: true, step: 8 });
    expect(readGettingStartedState(createStorage("{broken"))).toEqual({ seen: false, step: null });
    expect(readGettingStartedState(createStorage('{"seen":true,"step":99,"version":3}'))).toEqual({ seen: true, step: null });
  });

  it("restarts older paused tours after their steps change but keeps dismissed tours dismissed", () => {
    expect(readGettingStartedState(createStorage('{"seen":true,"step":3,"version":2}')))
      .toEqual({ seen: true, step: 0 });
    expect(readGettingStartedState(createStorage('{"seen":true,"step":8,"version":3}')))
      .toEqual({ seen: true, step: 0 });
    expect(readGettingStartedState(createStorage('{"seen":true,"step":10,"version":4}')))
      .toEqual({ seen: true, step: 0 });
    expect(readGettingStartedState(createStorage('{"seen":true,"step":null,"version":2}')))
      .toEqual({ seen: true, step: null });
  });

  it("requires two connected 3003 bricks before the connection step is complete", () => {
    const separated = connectionFixture(`${partLine("3003", 0, -24)}\n${partLine("3003", 160, -24)}`);
    const connected = connectionFixture(`${partLine("3003", 0, -24)}\n${partLine("3003", 0, -48)}`);
    expect(hasConnectedTutorialBricks(separated)).toBe(false);
    expect(hasConnectedTutorialBricks(connected)).toBe(true);
    expect(hasConnectedTutorialBricks(connectionFixture(partLine("3003", 0, -24)))).toBe(false);
  });
});
