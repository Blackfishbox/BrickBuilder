// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import UnknownColorNotice, { partsOfUnknownColor } from "./UnknownColorNotice";
import type { ImportedModel } from "@/features/formats/types";

const model = (...codes: string[]) => ({
  instances: codes.map((colorCode, index) => ({ id: `p${index}`, colorCode })),
}) as unknown as ImportedModel;

it("collects the parts of one unknown color after the other", () => {
  expect(partsOfUnknownColor(undefined)).toBeNull();
  expect(partsOfUnknownColor(model("4", "0x2FF0000"))).toBeNull();
  expect(partsOfUnknownColor(model("4", "999999", "888888", "999999"))).toEqual({ code: "999999", ids: ["p1", "p3"] });
  expect(partsOfUnknownColor(model("4", "4", "888888", "4"))).toEqual({ code: "888888", ids: ["p2"] });
});

it("leads to the parts, offers to replace their color and can be dismissed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"), root = createRoot(container);
  const onShowPart = vi.fn(), onReplace = vi.fn();
  const click = (id: string) => act(async () => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
  try {
    await act(async () => root.render(<UnknownColorNotice model={model("999999", "4", "999999")} selectedId={null}
      onShowPart={onShowPart} onReplace={onReplace} />));
    expect(container.textContent).toContain("2 Teile mit unbekannter Farbe (999999)");
    await click("button-unknown-color-show");
    expect(onShowPart).toHaveBeenCalledExactlyOnceWith("p0");
    await click("button-replace-unknown-color");
    expect(onReplace).toHaveBeenCalledExactlyOnceWith(["p0", "p2"], expect.any(HTMLElement));
    await click("button-dismiss-unknown-color");
    expect(container.textContent).toBe("");
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});
