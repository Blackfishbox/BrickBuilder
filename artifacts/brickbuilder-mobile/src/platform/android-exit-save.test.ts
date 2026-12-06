// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ANDROID_EXIT_SAVE_EVENT, installAndroidExitSave } from "./android-exit-save";

afterEach(() => vi.restoreAllMocks());

function requestExitSave() {
  const saved = vi.fn();
  const failed = vi.fn();
  window.dispatchEvent(new CustomEvent(ANDROID_EXIT_SAVE_EVENT, { detail: { saved, failed } }));
  return { saved, failed };
}

it("waits for the project save to finish before signaling native exit", async () => {
  let finishSave: (() => void) | undefined;
  const save = vi.fn(() => new Promise<void>(resolve => { finishSave = resolve; }));
  const uninstall = installAndroidExitSave(save, true);
  try {
    const result = requestExitSave();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(result.saved).not.toHaveBeenCalled();
    expect(result.failed).not.toHaveBeenCalled();

    finishSave?.();
    await vi.waitFor(() => expect(result.saved).toHaveBeenCalledOnce());
    expect(result.failed).not.toHaveBeenCalled();
  } finally {
    uninstall();
  }
});

it("does not allow exit if saving fails or the project is not ready", async () => {
  const failedSave = installAndroidExitSave(() => Promise.reject(new Error("storage error")), true);
  try {
    const result = requestExitSave();
    await vi.waitFor(() => expect(result.failed).toHaveBeenCalledOnce());
    expect(result.saved).not.toHaveBeenCalled();
  } finally {
    failedSave();
  }

  const save = vi.fn().mockResolvedValue(undefined);
  const notReady = installAndroidExitSave(save, false);
  try {
    const result = requestExitSave();
    expect(result.failed).toHaveBeenCalledOnce();
    expect(result.saved).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  } finally {
    notReady();
  }
});

it("removes the native-exit save listener when unmounted", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const uninstall = installAndroidExitSave(save, true);
  uninstall();

  const result = requestExitSave();
  expect(save).not.toHaveBeenCalled();
  expect(result.saved).not.toHaveBeenCalled();
  expect(result.failed).not.toHaveBeenCalled();
});
