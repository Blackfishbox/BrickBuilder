import { afterEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "../editor/model";
import { instructionPartGroups } from "./parts";
import { studioPartImage } from "./studio-parts-image";

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("./part-images", () => ({ instructionPartImage: render }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("re-renders cropped print parts instead of enlarging a low-resolution thumbnail", async () => {
  const doc = createEmptyDocument("Synthetic print resolution");
  doc.bricks = [{ id: "one", type: "brick-1x2", color: "#00451a", x: 0, y: 0, z: 0, rotation: 0 }];
  const entry = instructionPartGroups(doc, ["one"])[0];
  const sizes: { width: number; height: number }[] = [];
  render.mockImplementation(async (_doc, _entry, _signal, _studio, size) => {
    sizes.push(size);
    return `${size.width}x${size.height}`;
  });
  vi.stubGlobal("Image", class {
    naturalWidth = 0; naturalHeight = 0; onload?: () => void;
    set src(value: string) {
      [this.naturalWidth, this.naturalHeight] = value.split("x").map(Number);
      queueMicrotask(() => this.onload?.());
    }
  });
  let outputWidth = 0, outputHeight = 0;
  vi.stubGlobal("document", { createElement: () => {
    const canvas = {
      width: 0, height: 0,
      toDataURL: () => { outputWidth = canvas.width; outputHeight = canvas.height; return "data:image/png;base64,print"; },
      getContext: () => ({
        drawImage() {}, clearRect() {}, putImageData() {},
        getImageData: (_x: number, _y: number, width: number, height: number) => {
          const data = new Uint8ClampedArray(width * height * 4);
          for (let y = Math.floor(height / 4); y < height * 3 / 4; y++) {
            for (let x = Math.floor(width / 4); x < width * 3 / 4; x++) data[(y * width + x) * 4 + 3] = 255;
          }
          return { data };
        },
      }),
    };
    return canvas;
  } });
  await studioPartImage(doc, entry, new AbortController().signal, { width: 300, height: 200 });
  expect(sizes.length).toBeGreaterThan(1);
  expect(sizes[1].width).toBeGreaterThan(sizes[0].width);
  expect(outputWidth).toBeGreaterThanOrEqual(300);
  expect(outputHeight).toBeGreaterThanOrEqual(200);
  expect(sizes.every(size => Math.max(size.width, size.height) <= 1536 && size.width * size.height <= 2_000_000)).toBe(true);
});
