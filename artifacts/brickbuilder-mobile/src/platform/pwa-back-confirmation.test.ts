// @vitest-environment jsdom
import { Capacitor } from "@capacitor/core";
import { afterEach, expect, it, vi } from "vitest";
import { installPwaBackConfirmation } from "./pwa-back-confirmation";

afterEach(() => {
  vi.restoreAllMocks();
});

it("asks before the browser back action leaves the PWA and restores the guarded page on cancel", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const pushState = vi.spyOn(window.history, "pushState");
  const remove = installPwaBackConfirmation("Do you really want to leave BrickBuilder?");

  expect(pushState).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new PopStateEvent("popstate"));

  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledWith("Do you really want to leave BrickBuilder?");
  expect(pushState).toHaveBeenCalledTimes(2);
  expect(pushState).toHaveBeenLastCalledWith(
    expect.objectContaining({ __brickbuilderPwaExitGuard: true }),
    "",
    window.location.href,
  );
  remove();
});

it("continues through duplicate same-URL entries after confirming without prompting again", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const pushState = vi.spyOn(window.history, "pushState");
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const remove = installPwaBackConfirmation("Leave?");

  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(pushState).toHaveBeenCalledTimes(1);
  expect(back).toHaveBeenCalledOnce();

  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(back).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledOnce();

  window.history.replaceState({}, "", "/previous-page");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(back).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenCalledOnce();
  window.history.replaceState({}, "", "/");
  remove();
});

it("prompts before the browser closes the PWA and skips the second prompt after confirming back", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.spyOn(window.history, "back").mockImplementation(() => {});
  const remove = installPwaBackConfirmation("Leave?");

  const closeEvent = () => new Event("beforeunload", { cancelable: true });
  const directClose = closeEvent();
  window.dispatchEvent(directClose);
  expect(directClose.defaultPrevented).toBe(true);

  window.dispatchEvent(new PopStateEvent("popstate"));
  const confirmedBackClose = closeEvent();
  window.dispatchEvent(confirmedBackClose);
  expect(confirmedBackClose.defaultPrevented).toBe(false);
  remove();
});

it("does not skip another history entry when browser back already changed the URL", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const remove = installPwaBackConfirmation("Leave?");
  const guardedUrl = window.location.href;

  try {
    window.history.replaceState({}, "", "/previous-page");
    window.dispatchEvent(new PopStateEvent("popstate"));

    expect(window.location.href).not.toBe(guardedUrl);
    expect(back).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState({}, "", guardedUrl);
    remove();
  }
});

it("uses the current localized prompt without adding another history entry", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const pushState = vi.spyOn(window.history, "pushState");
  let message = "Leave?";
  const remove = installPwaBackConfirmation(() => message);
  message = "Verlassen?";

  window.dispatchEvent(new PopStateEvent("popstate"));

  expect(confirm).toHaveBeenCalledWith("Verlassen?");
  expect(pushState).toHaveBeenCalledTimes(2);
  remove();
});

it("does not change native Android back behavior", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const confirm = vi.spyOn(window, "confirm");
  const pushState = vi.spyOn(window.history, "pushState");
  const addEventListener = vi.spyOn(window, "addEventListener");

  installPwaBackConfirmation("Leave?");
  window.dispatchEvent(new PopStateEvent("popstate"));

  expect(pushState).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(addEventListener).not.toHaveBeenCalledWith("popstate", expect.any(Function));
  expect(addEventListener).not.toHaveBeenCalledWith("beforeunload", expect.any(Function));
});
