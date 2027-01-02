// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PreparedPartThumbnail from "./PreparedPartThumbnail";
import type { ImportedModel } from "../formats/types";

const mocks = vi.hoisted(() => ({
  render: vi.fn(), visible: undefined as undefined | ((visible: boolean) => void),
}));
vi.mock("./thumbnails/render", () => ({ renderThumbnail: mocks.render }));
vi.mock("./thumbnails/visibility", () => ({
  observeThumbnail: (_: Element, callback: (visible: boolean) => void) => { mocks.visible = callback; return vi.fn(); },
}));

const IMAGE = "data:image/png;base64,preview";
const resources = {};
const model = (x = 0) => ({
  resources, instances: [{ reference: "3001.dat", matrix: [1, 0, 0, x], part: { ldrawId: "3001", status: "resolved" } }],
}) as unknown as ImportedModel;
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.render.mockReset().mockReturnValue(IMAGE);
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
const show = (shown: ImportedModel, color = "#B40000", colorCode = "4") => act(async () => root.render(
  <PreparedPartThumbnail model={shown} partId="3001" color={color} colorCode={colorCode} />));
const source = () => host.querySelector("img")?.getAttribute("src");
async function waitFor(check: () => void) {
  await vi.waitFor(async () => { await act(async () => { await Promise.resolve(); }); check(); });
}

it("draws the part only while it is on the screen", async () => {
  await show(model());
  expect(host.querySelector("svg")).not.toBeNull();
  expect(mocks.render).not.toHaveBeenCalled();
  await act(async () => mocks.visible!(true));
  await waitFor(() => expect(source()).toBe(IMAGE));
  expect(mocks.render).toHaveBeenCalledWith(expect.anything(), "4", undefined, { width: 112, height: 84 });
});

it("keeps the picture while the part is moved and remembers the colors shown before", async () => {
  await show(model());
  await act(async () => mocks.visible!(true));
  await waitFor(() => expect(source()).toBe(IMAGE));
  mocks.render.mockClear();
  await show(model(40));
  expect(source()).toBe(IMAGE);
  mocks.render.mockReturnValue("data:image/png;base64,blue");
  await show(model(40), "#1E5AA8", "1");
  await waitFor(() => expect(source()).toContain("blue"));
  expect(mocks.render).toHaveBeenCalledOnce();
  await show(model(40));
  expect(source()).toBe(IMAGE);
  expect(mocks.render).toHaveBeenCalledOnce();
});

it("shows that a part has no picture", async () => {
  mocks.render.mockImplementation(() => { throw new Error("Keine Vorschaugeometrie."); });
  await show(model(), "#FFFFFF", "15");
  await act(async () => mocks.visible!(true));
  await waitFor(() => expect(host.querySelector(".lucide-image-off")).not.toBeNull());
});
