// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/i18n/I18nProvider";
import FlexControls from "./FlexControls";
import type { FlexSpec } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderPanel(selectedFlexId: string | null, selectedFlex: FlexSpec | null) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <I18nProvider>
        <FlexControls
          open
          onClose={vi.fn()}
          selectedFlexId={selectedFlexId}
          selectedFlex={selectedFlex}
          selectedAnchorIndex={1}
          onSelectAnchor={vi.fn()}
          onCreateFlex={vi.fn()}
          onUpdateFlex={vi.fn()}
          onBeginEdit={vi.fn()}
          onEndEdit={vi.fn()}
        />
      </I18nProvider>,
    );
  });
  return {
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("FlexControls", () => {
  it("shows the creation section when no flexible part is selected", () => {
    const view = renderPanel(null, null);
    expect(document.body.querySelector("[data-testid='flex-create-section']")).not.toBeNull();
    expect(document.body.querySelector("[data-testid='button-create-flex-part']")).not.toBeNull();
    expect(document.body.querySelector("[data-testid='flex-empty-hint']")).not.toBeNull();
    view.cleanup();
  });

  it("hides the creation section and populates all settings when a flexible part is selected", () => {
    const spec: FlexSpec = {
      profile: "rope",
      anchors: [[-80, 0, 0], [0, 30, 0], [80, 0, 0]],
      targetLengthLdu: 240,
      tension: 0.65,
      sagLdu: 40,
    };
    const view = renderPanel("ldraw:rope-1", spec);
    expect(document.body.querySelector("[data-testid='flex-create-section']")).toBeNull();
    expect(document.body.querySelector("[data-testid='button-create-flex-part']")).toBeNull();

    const ropeButton = document.body.querySelector<HTMLButtonElement>("[data-testid='flex-edit-profile-rope']");
    expect(ropeButton?.getAttribute("aria-pressed")).toBe("true");

    const fixedBtn = document.body.querySelector<HTMLButtonElement>("[data-testid='button-flex-length-fixed']");
    expect(fixedBtn?.getAttribute("aria-pressed")).toBe("true");

    const lengthSlider = document.body.querySelector<HTMLInputElement>("[data-testid='slider-flex-length']");
    expect(lengthSlider?.value).toBe("12");

    const tensionSlider = document.body.querySelector<HTMLInputElement>("[data-testid='slider-flex-tension']");
    expect(tensionSlider?.value).toBe("65");

    const sagSlider = document.body.querySelector<HTMLInputElement>("[data-testid='slider-flex-sag']");
    expect(sagSlider?.value).toBe("2");

    const anchorCount = document.body.querySelector("[data-testid='flex-anchor-count']");
    expect(anchorCount?.textContent?.trim()).toBe("3");

    const activeAnchor = document.body.querySelector<HTMLButtonElement>("[data-testid='flex-select-anchor-1']");
    expect(activeAnchor?.getAttribute("aria-pressed")).toBe("true");
    expect(activeAnchor?.textContent?.trim()).toBe("#2");
    expect(document.body.querySelector(".flex-nudge-grid")).toBeNull();
    view.cleanup();
  });
});
