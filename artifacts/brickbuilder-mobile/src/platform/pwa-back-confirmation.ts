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

  let confirmedExit = false;
  const handlePopState = () => {
    if (confirmedExit) {
      if (window.location.href === guardedUrl) {
        // Some installed-PWA launch contexts contain several copies of the
        // same URL. Continue through those entries until back actually leaves.
        window.history.back();
      } else {
        confirmedExit = false;
      }
      return;
    }

    const prompt = typeof message === "function" ? message() : message;
    if (!window.confirm(prompt)) {
      addExitGuardEntry(guardedUrl);
      return;
    }

    confirmedExit = true;
    // The first back may already have moved to another URL. Only continue
    // through duplicate entries when the browser is still on this exact URL.
    if (window.location.href === guardedUrl) {
      window.history.back();
    } else {
      confirmedExit = false;
    }
  };
  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (confirmedExit) return;
    event.preventDefault();
    event.returnValue = typeof message === "function" ? message() : message;
  };
  window.addEventListener("popstate", handlePopState);
  window.addEventListener("beforeunload", handleBeforeUnload);
  return () => {
    window.removeEventListener("popstate", handlePopState);
    window.removeEventListener("beforeunload", handleBeforeUnload);
    confirmedExit = false;
  };
}
