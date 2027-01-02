import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { translate } from "@/i18n/messages";
import { CanvasInteractionControls } from "./canvas-interaction-controls";

const render = (id: "canvas.connectionCount" | "canvas.magnetSnapped", count: number, locale: "de" | "en" = "de") => {
  const noop = vi.fn();
  return renderToStaticMarkup(<CanvasInteractionControls showConstructionControls toolMode="select" darkMode={false} edgeMode="off"
    showConnections setShowConnections={noop} showCollisions={false} setShowCollisions={noop}
    showFloating={false} setShowFloating={noop} showRotationHandles={false} autoSelectAfterPlacement={false} setAutoSelectAfterPlacement={noop}
    selectionGestureMode="off" selectionRegionLabel="" cycleSelectionGestureMode={noop}
    selectionOperation="replace" selectionOperationLabel="" cycleSelectionOperation={noop} groupSelectionOpen={false}
    multiSelectOnTap={false} viewPartSelectionEnabled setMultiSelectOnTap={noop}
    connectionStatus={{ id, values: { count } }} autoSelectOnTap={false} setAutoSelectOnTap={noop}
    setToggleToast={noop} t={(key, values) => translate(locale, key, values)} />);
};

it("names a single connection in the singular", () => {
  expect(render("canvas.connectionCount", 1)).toContain(">1 geprüfte Verbindung<");
  expect(render("canvas.connectionCount", 2)).toContain(">2 geprüfte Verbindungen<");
  expect(render("canvas.magnetSnapped", 1)).toContain("· 1 Verbindung ·");
  expect(render("canvas.magnetSnapped", 4)).toContain("· 4 Verbindungen ·");
  expect(render("canvas.magnetSnapped", 1, "en")).toContain("· 1 connection ·");
});

it("keeps the corner of the button that fits the model free", () => {
  expect(render("canvas.connectionCount", 1)).toMatch(/construction-controls" class="[^"]*right-\[62px\]/);
});
