// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import PreparedPartThumbnail from "./PreparedPartThumbnail";
import type { ImportedModel } from "../formats/types";

const mocks = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("./thumbnails/render", () => ({ renderThumbnail: mocks.render }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("renders the already-prepared part as a thumbnail in compact landscape only", async () => {
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: true,
    addEventListener,
    removeEventListener,
  })));
  mocks.render.mockReturnValue("data:image/png;base64,preview");
  const model = { instances: [] } as unknown as ImportedModel;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <PreparedPartThumbnail model={model} partId="3001" color="#B40000" colorCode="4" />,
    ));
    await vi.waitFor(() => expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,preview"));
    expect(mocks.render).toHaveBeenCalledWith(model, "4", undefined, { width: 112, height: 84 });
    expect(window.matchMedia).toHaveBeenCalledWith("(orientation: landscape) and (max-height: 560px)");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
  expect(removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  expect(addEventListener).toHaveBeenCalledWith("change", expect.any(Function));
});

it("keeps the simple brick icon and avoids a WebGL thumbnail outside compact landscape", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <PreparedPartThumbnail model={{ instances: [] } as unknown as ImportedModel} partId="3001" color="#B40000" />,
    ));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".prepared-part-thumbnail svg")).not.toBeNull();
    expect(mocks.render).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
