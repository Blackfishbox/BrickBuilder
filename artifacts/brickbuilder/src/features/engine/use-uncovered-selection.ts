import { useEffect, useRef } from "react";

/** Keeps the selected part in sight while a panel lies at the bottom edge of a phone screen. */
export function useUncoveredSelection(
  panelOpen: boolean, selectedId: string | null, keepSelectionAbove: (panelTop: number) => void,
) {
  const keep = useRef(keepSelectionAbove);
  keep.current = keepSelectionAbove;
  useEffect(() => {
    if (!panelOpen || !selectedId || typeof ResizeObserver === "undefined") return;
    const panel = document.querySelector(".panel-docked:not([hidden]):not(.is-positioned)");
    if (!panel) return;
    // Also runs once at the start, and again when the content of the panel grows.
    const observer = new ResizeObserver(() => {
      if (!panel.isConnected || panel.matches("[hidden], .is-positioned")) return;
      keep.current(panel.getBoundingClientRect().top);
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [panelOpen, selectedId]);
}
