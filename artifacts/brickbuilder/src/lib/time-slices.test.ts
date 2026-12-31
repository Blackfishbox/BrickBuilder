import { expect, it, vi } from "vitest";
import { runSteps, runStepsInSlices, type Steps } from "./time-slices";

function* count(to: number, visit: (value: number) => void): Steps<number> {
  for (let value = 1; value <= to; value++) { yield; visit(value); }
  return to;
}

it("returns the same result with and without pauses", async () => {
  expect(runSteps(count(5, () => {}))).toBe(5);
  expect(await runStepsInSlices(count(5, () => {}), new AbortController().signal, 0)).toBe(5);
});

it("does nothing before the current task has finished and stops when aborted", async () => {
  const visit = vi.fn(), controller = new AbortController();
  const result = runStepsInSlices(count(5, value => {
    visit(value);
    if (value === 2) controller.abort();
  }), controller.signal, 0);
  expect(visit).not.toHaveBeenCalled();
  expect(await result).toBeNull();
  expect(visit).toHaveBeenCalledTimes(2);
});
