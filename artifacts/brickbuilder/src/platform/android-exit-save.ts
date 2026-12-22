export const ANDROID_EXIT_SAVE_EVENT = "brickbuilder:android-before-exit";

type AndroidExitSaveSignal = {
  saved?: () => void;
  failed?: () => void;
};

export function installAndroidExitSave(
  save: () => Promise<unknown>,
  isReady: boolean,
): () => void {
  const handle = (event: Event) => {
    const signal = (event as CustomEvent<AndroidExitSaveSignal>).detail;
    if (!signal || typeof signal.saved !== "function" || typeof signal.failed !== "function") return;
    if (!isReady) {
      signal.failed();
      return;
    }

    void Promise.resolve()
      .then(save)
      .then(() => signal.saved?.(), () => signal.failed?.());
  };

  window.addEventListener(ANDROID_EXIT_SAVE_EVENT, handle);
  return () => window.removeEventListener(ANDROID_EXIT_SAVE_EVENT, handle);
}
