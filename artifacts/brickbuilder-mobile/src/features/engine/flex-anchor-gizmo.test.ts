// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { PerspectiveCamera } from "three";
import { FlexAnchorGizmo } from "./flex-anchor-gizmo";
import type { Affine } from "../formats/types";
import type { FlexAnchor } from "../flex/types";

describe("FlexAnchorGizmo", () => {
  it("projects anchor handles into the 3D overlay and hides cleanly when cleared", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const callbacks = {
      onSelectAnchor: vi.fn(),
      onStart: vi.fn(),
      onMoveAnchor: vi.fn(),
      onEnd: vi.fn(),
    };
    const gizmo = new FlexAnchorGizmo(host, callbacks);
    const camera = new PerspectiveCamera(42, 400 / 300, 0.1, 1000);
    camera.position.set(0, 6, 18);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const matrix: Affine = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const anchors: FlexAnchor[] = [[-80, 0, 0], [0, -24, 0], [80, 0, 0]];
    gizmo.update(camera, 400, 300, matrix, anchors, 1, 0, "Anchor points", "Anchor point");

    expect(gizmo.root.style.display).toBe("block");
    const h0 = host.querySelector<HTMLButtonElement>("[data-testid='flex-anchor-handle-0']")!;
    const h1 = host.querySelector<HTMLButtonElement>("[data-testid='flex-anchor-handle-1']")!;
    const h2 = host.querySelector<HTMLButtonElement>("[data-testid='flex-anchor-handle-2']")!;
    expect(h0.style.display).toBe("flex");
    expect(h1.style.display).toBe("flex");
    expect(h2.style.display).toBe("flex");
    expect(h1.classList.contains("selected")).toBe(true);
    expect(h0.classList.contains("endpoint")).toBe(true);
    expect(h2.classList.contains("endpoint")).toBe(true);
    // Left anchor projects to left half, right anchor to right half.
    expect(parseFloat(h0.style.left)).toBeLessThan(200);
    expect(parseFloat(h2.style.left)).toBeGreaterThan(200);

    gizmo.update(camera, 400, 300, null, null, 0, 0, "Anchor points", "Anchor point");
    expect(gizmo.root.style.display).toBe("none");

    gizmo.dispose();
    host.remove();
  });
});
