import { useLayoutEffect, useRef } from "react";

export const ANDROID_BACK_EVENT = "brickbuilder:android-back";
type BackLayer = { close: () => void; priority: number };
const layers: BackLayer[] = [];

/** Register transient UI without coupling native navigation to component internals. */
export function useAndroidBackLayer(open: boolean, close: () => void, priority = 0): void {
  const current = useRef(close);
  useLayoutEffect(() => { current.current = close; });
  useLayoutEffect(() => {
    if (!open) return;
    const layer = { close: () => current.current(), priority };
    layers.push(layer);
    return () => { const index = layers.indexOf(layer); if (index >= 0) layers.splice(index, 1); };
  }, [open, priority]);
}

/** Consume exactly one layer. Radix owns its own nested dismissal/busy guards. */
export function dismissAndroidBackLayer(): boolean {
  const radixLayer = document.querySelector(
    '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"], ' +
    '[data-state="open"][role="menu"], [data-state="open"][role="listbox"]',
  );
  if (radixLayer) {
    // Dispatch only on document: bubbling to window could close custom drawers underneath.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", cancelable: true }));
    return true;
  }
  const top = layers.reduce<BackLayer | undefined>((previous, layer) =>
    !previous || layer.priority >= previous.priority ? layer : previous, undefined);
  if (!top) return false;
  top.close();
  return true;
}

export function installAndroidBackNavigation(): () => void {
  const handle = (event: Event) => {
    if (dismissAndroidBackLayer()) event.preventDefault();
  };
  window.addEventListener(ANDROID_BACK_EVENT, handle);
  return () => window.removeEventListener(ANDROID_BACK_EVENT, handle);
}
