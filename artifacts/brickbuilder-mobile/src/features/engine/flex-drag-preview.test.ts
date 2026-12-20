import { describe, expect, it } from "vitest";
import { Scene } from "three";
import { FlexDragPreview } from "./flex-drag-preview";
import { createDefaultFlexSpec } from "../flex/presets";
import { moveFlexAnchor } from "../flex/operations";
import type { Affine } from "../formats/types";

describe("FlexDragPreview", () => {
  it("adds, updates in place, and clears a lightweight tube mesh without touching other scene objects", () => {
    const scene = new Scene();
    const preview = new FlexDragPreview(scene);
    const matrix: Affine = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const spec = createDefaultFlexSpec("hose-smooth");

    expect(preview.update(spec, matrix, "#cc0000", 0)).toBe(true);
    expect(scene.children).toHaveLength(1);
    const firstMesh = scene.children[0];
    expect(firstMesh.name).toBe("flex-drag-preview");

    const moved = moveFlexAnchor(spec, 1, [0, -60, 20]);
    expect(preview.update(moved, matrix, "#cc0000", 0)).toBe(true);
    expect(scene.children).toHaveLength(1);
    expect(scene.children[0]).toBe(firstMesh);

    preview.clear();
    expect(scene.children).toHaveLength(0);
    preview.dispose();
  });
});
