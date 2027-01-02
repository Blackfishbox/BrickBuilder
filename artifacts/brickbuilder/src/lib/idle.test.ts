// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runWhenIdle } from "./idle";

let stop = () => {};
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { stop(); vi.useRealTimers(); vi.restoreAllMocks(); });
const input = () => window.dispatchEvent(new Event("pointerdown"));

it("waits for a quiet moment and repeats the step until nothing is left", async () => {
  const step = vi.fn().mockResolvedValueOnce(50).mockResolvedValueOnce(50).mockResolvedValue(null);
  stop = runWhenIdle(step, 1000);
  await vi.advanceTimersByTimeAsync(900);
  input();
  await vi.advanceTimersByTimeAsync(900);
  expect(step).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(110);
  expect(step).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(step).toHaveBeenCalledTimes(3);
});

it("aborts the running step on input and repeats it later", async () => {
  const signals: AbortSignal[] = [];
  stop = runWhenIdle(signal => {
    signals.push(signal);
    return signals.length > 1 ? Promise.resolve(null)
      : new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  }, 1000);
  await vi.advanceTimersByTimeAsync(1000);
  input();
  await vi.advanceTimersByTimeAsync(900);
  expect(signals.map(signal => signal.aborted)).toEqual([true]);
  await vi.advanceTimersByTimeAsync(200);
  expect(signals).toHaveLength(2);
});

it("rests while the app is in the background, ends after a failure and when stopped", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const step = vi.fn().mockRejectedValue(new Error("kaputt"));
  stop = runWhenIdle(step, 1000);
  await vi.advanceTimersByTimeAsync(5000);
  expect(step).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(step).toHaveBeenCalledTimes(1);
  const never = vi.fn().mockResolvedValue(10);
  runWhenIdle(never, 1000)();
  await vi.advanceTimersByTimeAsync(5000);
  expect(never).not.toHaveBeenCalled();
});
