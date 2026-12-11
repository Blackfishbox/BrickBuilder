import { Capacitor } from "@capacitor/core";

const EXIT_GUARD_STATE_KEY = "__brickbuilderPwaExitGuard";

function addExitGuardEntry(url: string): void {
  const currentState = window.history.state;
  const state = currentState && typeof currentState === "object" ? currentState : {};
  window.history.pushState({ ...state, [EXIT_GUARD_STATE_KEY]: true }, "", url);
}

/** Ask before browser back leaves the PWA; native Android navigation stays unchanged. */
export function installPwaBackConfirmation(message: string | (() => string)): () => void {
  if (Capacitor.isNativePlatform()) return () => {};

  const guardedUrl = window.location.href;
  addExitGuardEntry(guardedUrl);

  let skipNextPopState = false;
  const handlePopState = () => {
    if (skipNextPopState) {
      skipNextPopState = false;
      return;
    }

    const prompt = typeof message === "function" ? message() : message;
    if (!window.confirm(prompt)) {
      addExitGuardEntry(guardedUrl);
      return;
    }

    // Some launch contexts leave a duplicate entry for this same URL underneath
    // the guard. Continue back once so confirming actually leaves the PWA.
    if (window.location.href === guardedUrl) {
      skipNextPopState = true;
      window.history.back();
    }
  };
  window.addEventListener("popstate", handlePopState);
  return () => {
    window.removeEventListener("popstate", handlePopState);
    skipNextPopState = false;
  };
}
