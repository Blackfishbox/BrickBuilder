// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import FlexControls from "./FlexControls";
import { createDefaultFlexSpec } from "./presets";
import type { FlexSpec } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

afterEach(() => {
  if (mountedRoot) {
    act(() => { mountedRoot!.unmount(); });
    mountedRoot = null;
  }
  mountedHost?.remove();
  mountedHost = null;
  document.body.innerHTML = "";
});

function renderControls(props: Partial<Parameters<typeof FlexControls>[0]> = {}) {
  let current: FlexSpec | null = props.selectedFlex === undefined ? createDefaultFlexSpec("hose-smooth") : props.selectedFlex;
  const onCreateFlex = vi.fn();
  const onUpdateFlex = vi.fn((_id: string, updater: (spec: FlexSpec) => FlexSpec) => {
    if (current) current = updater(current);
  });
  const onSelectAnchor = vi.fn();
  const onClose = vi.fn();
  mountedHost = document.createElement("div");
  document.body.appendChild(mountedHost);
  mountedRoot = createRoot(mountedHost);
  act(() => {
    mountedRoot!.render(
      <I18nProvider>
        <FlexControls
          open={props.open ?? true}
          darkMode={props.darkMode ?? false}
          onClose={props.onClose ?? onClose}
          selectedFlexId={props.selectedFlexId === undefined ? "ldraw:flex-1" : props.selectedFlexId}
          selectedFlex={current}
          selectedAnchorIndex={props.selectedAnchorIndex ?? 1}
          onSelectAnchor={props.onSelectAnchor ?? onSelectAnchor}
          onCreateFlex={props.onCreateFlex ?? onCreateFlex}
          onUpdateFlex={props.onUpdateFlex ?? onUpdateFlex}
          onBeginEdit={props.onBeginEdit ?? vi.fn()}
          onEndEdit={props.onEndEdit ?? vi.fn()}
        />
      </I18nProvider>,
    );
  });
  return { onCreateFlex, onUpdateFlex, onSelectAnchor, onClose, getSpec: () => current };
}

describe("FlexControls UI", () => {
  it("creates a new flexible part with the chosen profile", () => {
    const { onCreateFlex } = renderControls({ selectedFlexId: null, selectedFlex: null });
    expect(document.querySelector("[data-testid='flex-empty-hint']")).not.toBeNull();

    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid='flex-create-profile-rope']")!.click();
    });
    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid='button-create-flex-part']")!.click();
    });
    expect(onCreateFlex).toHaveBeenCalledWith("rope");
  });

  it("edits anchors, length mode, and path presets on the selected flexible part", () => {
    const { onUpdateFlex, onSelectAnchor, getSpec } = renderControls();
    expect(document.querySelector("[data-testid='flex-length-readout']")?.textContent).toMatch(/mm/);

    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid='button-flex-add-anchor']")!.click();
    });
    expect(onUpdateFlex).toHaveBeenCalled();
    expect(getSpec()?.anchors).toHaveLength(4);
    expect(onSelectAnchor).toHaveBeenCalled();

    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid='button-flex-length-fixed']")!.click();
    });
    expect(getSpec()?.targetLengthLdu).toBeGreaterThan(0);

    act(() => {
      document.querySelector<HTMLButtonElement>("[data-testid='flex-preset-scurve']")!.click();
    });
    expect(getSpec()?.anchors).toHaveLength(4);
  });

  it("applies the shared dark-mode floating palette when portaled in dark mode", () => {
    renderControls({ darkMode: true });
    const panel = document.querySelector("[data-testid='flex-panel']");
    expect(panel).not.toBeNull();
    expect(panel?.classList.contains("fine-position-panel")).toBe(true);
    expect(panel?.classList.contains("flex-panel")).toBe(true);
    expect(panel?.classList.contains("is-dark")).toBe(true);

    const css = readFileSync(resolve(process.cwd(), "src/features/flex/flex-controls.css"), "utf8");
    const themeCss = readFileSync(resolve(process.cwd(), "src/floating-menu-theme.css"), "utf8");
    expect(css).not.toContain("--floating-control-bg");
    expect(css).toContain("var(--floating-panel-bg)");
    expect(css).toContain("var(--floating-panel-color)");
    expect(css).toContain("var(--floating-action-bg)");
    expect(themeCss).toContain(".flex-panel.is-dark");
  });
});
