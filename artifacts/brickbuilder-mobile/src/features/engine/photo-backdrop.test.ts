import { describe, expect, it, vi } from "vitest";
import { paintPhotoBackdrop } from "./photo-backdrop";

describe("photographic retro backdrop", () => {
  it("paints opaque scenery and soft edge lights at resolution-independent coordinates", () => {
    const gradients: { addColorStop: ReturnType<typeof vi.fn> }[] = [];
    const gradient = () => {
      const value = { addColorStop: vi.fn() };
      gradients.push(value);
      return value;
    };
    const context = {
      save: vi.fn(), restore: vi.fn(), scale: vi.fn(), fillRect: vi.fn(),
      createLinearGradient: vi.fn(gradient), createRadialGradient: vi.fn(gradient),
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      bezierCurveTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
      filter: "none", fillStyle: "",
    };
    paintPhotoBackdrop(context as unknown as CanvasRenderingContext2D, 1600, 800);
    expect(context.scale).toHaveBeenCalledWith(2, 1);
    expect(context.fillRect).toHaveBeenNthCalledWith(1, 0, 0, 800, 800);
    expect(gradients[0].addColorStop).toHaveBeenCalledWith(0, "#223956");
    expect(gradients[0].addColorStop).toHaveBeenCalledWith(1, "#9eabb6");
    expect(context.bezierCurveTo).toHaveBeenCalledTimes(3);
    expect(context.createRadialGradient).toHaveBeenCalledTimes(6);
    expect(context.createRadialGradient.mock.calls.every(call => call[0] < 300 || call[0] > 600)).toBe(true);
    expect(context.filter).toBe("none");
    expect(context.restore).toHaveBeenCalledOnce();
  });
});
