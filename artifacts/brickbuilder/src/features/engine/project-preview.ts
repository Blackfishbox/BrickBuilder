import { Box3, Group, Mesh, ShaderMaterial } from "three";
import type { BuilderDocument } from "../editor/model";
import { disposeSceneObjects } from "./builder-canvas-renderer";
import { createBrickGroup } from "./canvas-brick-root";
import { createImportedGroupAsync } from "./imported-scene";
import type { ModelPreviewer } from "./model-preview";
import { prepareGeometry } from "./prepare-geometry";
import { NORMAL_EDGE_WIDTH_PX, setWideLineResolution } from "./wide-lines";

/** A third of what the workspace may use: both are in memory at the same time. */
const MAX_GEOMETRY_BYTES = 32 * 1024 * 1024;
/** Edges are as thin in relation to the picture as they are in the workspace. */
const REFERENCE_SIZE = 800;

/** Builds the model of a project that is not open, draws it once and releases it again. */
export async function drawProjectPreview(
  previewer: ModelPreviewer, { bricks, imported }: BuilderDocument, signal: AbortSignal,
): Promise<string | null> {
  const root = new Group();
  try {
    if (imported?.instances.length) {
      await prepareGeometry(imported, { signal });
      const model = await createImportedGroupAsync(imported, {
        signal, viewport: "standard", maxGeometryBytes: MAX_GEOMETRY_BYTES, missingParts: true,
      });
      root.add(model);
      // The workspace lifts imported models onto the floor as well.
      if (bricks.length) model.position.y = Math.max(0, -new Box3().setFromObject(model).min.y);
    }
    if (bricks.length) root.add(createBrickGroup(bricks, "standard"));
    root.traverse(object => {
      if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh || !(object.material instanceof ShaderMaterial)) return;
      object.material.uniforms.lineWidth.value = NORMAL_EDGE_WIDTH_PX;
      setWideLineResolution(object.material, REFERENCE_SIZE, REFERENCE_SIZE * 0.75);
    });
    signal.throwIfAborted();
    return previewer.draw(root);
  } finally { disposeSceneObjects(root); }
}
