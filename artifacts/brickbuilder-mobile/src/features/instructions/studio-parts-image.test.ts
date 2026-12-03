import { afterEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "../editor/model";
import { instructionPartGroups } from "./parts";
import { studioPartImage } from "./studio-parts-image";

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("./part-images", () => ({ instructionPartImage: render }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("preserves shared print framing instead of cropping each part to fill its box", async () => {
  const doc = createEmptyDocument("Synthetic print resolution");
  doc.bricks = [{ id: "one", type: "brick-1x2", color: "#00451a", x: 0, y: 0, z: 0, rotation: 0 }];
  const entry = instructionPartGroups(doc, ["one"])[0];
  const signal = new AbortController().signal;
  const size = { width: 300, height: 200 };
  const source = "data:image/png;base64,full-frame";
  render.mockResolvedValue(source);

  await expect(studioPartImage(doc, entry, signal, size)).resolves.toBe(source);
  expect(render).toHaveBeenCalledWith(doc, entry, signal, true, size);
});
