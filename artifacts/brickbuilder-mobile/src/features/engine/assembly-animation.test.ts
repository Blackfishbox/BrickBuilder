import { expect, it, vi } from "vitest";
import type { Affine } from "../formats/types";
import { startAssemblyAnimation } from "./assembly-animation";

function matrix(y = 0): Affine {
  return [1, 0, 0, 0, 0, 1, 0, y, 0, 0, 1, 0];
}

function animationFrames() {
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextId;
    callbacks.set(id, callback);
    return id;
  });
  const cancelFrame = vi.fn((id: number) => callbacks.delete(id));
  const tick = (timestamp: number) => {
    const current = [...callbacks.values()];
    callbacks.clear();
    current.forEach(callback => callback(timestamp));
  };
  return { requestFrame, cancelFrame, tick, callbacks };
}

it("drops lower layers before upper layers and restores their exact transforms", () => {
  const frames = animationFrames();
  const update = vi.fn();
  const started = vi.fn();
  const complete = vi.fn();
  const parts = [
    { id: "bottom", bottom: 0, matrix: matrix(4) },
    { id: "top", bottom: 10, matrix: matrix(24) },
  ];

  startAssemblyAnimation(parts, {
    onTransform: update,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
    onStart: started,
    onComplete: complete,
    dropDistance: 4,
    totalDurationMs: 200,
    maxWaves: 2,
  });

  expect(update.mock.calls.slice(0, 2).map(([, transform]) => transform[7])).toEqual([-199996, -199976]);
  frames.tick(0);
  expect(started).toHaveBeenCalledOnce();
  expect(update.mock.calls.find(([id]) => id === "bottom")![1][7]).toBe(-76);
  expect(update.mock.calls.find(([id]) => id === "top")![1][7]).toBe(-199976);
  update.mockClear();
  frames.tick(100);
  const bottomAt100 = update.mock.calls.find(([id]) => id === "bottom")![1][7];
  const topAt100 = update.mock.calls.find(([id]) => id === "top")![1][7];
  expect(bottomAt100).toBe(4);
  expect(topAt100).toBe(-56);
  update.mockClear();
  frames.tick(200);
  expect(complete).toHaveBeenCalledOnce();
  expect(update.mock.calls.slice(-1).map(([, transform]) => transform[7])).toEqual([24]);
  expect(frames.callbacks.size).toBe(0);
});

it("keeps short and large models on the same three-second timeline", () => {
  for (const count of [1, 1000, 10_000]) {
    const frames = animationFrames();
    const complete = vi.fn();
    const parts = Array.from({ length: count }, (_, index) => ({
      id: `part-${index}`,
      bottom: index % 100,
      matrix: matrix(index),
    }));
    startAssemblyAnimation(parts, {
      onTransform: () => {},
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      onComplete: complete,
    });
    frames.tick(0);
    frames.tick(2999);
    expect(complete).not.toHaveBeenCalled();
    frames.tick(3000);
    expect(complete).toHaveBeenCalledOnce();
    expect(frames.callbacks.size).toBe(0);
  }
});

it("moves only one bounded wave per frame for a large scene", () => {
  const frames = animationFrames();
  const update = vi.fn();
  const count = 10_000;
  const parts = Array.from({ length: count }, (_, index) => ({
    id: `part-${index}`,
    bottom: index,
    matrix: matrix(index),
  }));
  startAssemblyAnimation(parts, {
    onTransform: update,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  });
  const hiddenTransformCount = update.mock.calls.length;
  frames.tick(0);
  const firstWaveUpdates = update.mock.calls.length - hiddenTransformCount;
  expect(firstWaveUpdates).toBeGreaterThan(0);
  expect(firstWaveUpdates).toBeLessThanOrEqual(512);
  frames.tick(17);
  const secondFrameUpdates = update.mock.calls.length - hiddenTransformCount - firstWaveUpdates;
  expect(secondFrameUpdates).toBeLessThanOrEqual(512);
});

it("restores all parts immediately when the animation is cancelled", () => {
  const frames = animationFrames();
  const update = vi.fn();
  const cancel = startAssemblyAnimation([
    { id: "bottom", bottom: 0, matrix: matrix(2) },
    { id: "top", bottom: 3, matrix: matrix(6) },
  ], {
    onTransform: update,
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  });

  cancel();
  expect(frames.cancelFrame).toHaveBeenCalledOnce();
  expect(update.mock.calls.slice(-2).map(([, transform]) => transform[7])).toEqual([2, 6]);
  expect(frames.callbacks.size).toBe(0);
});
