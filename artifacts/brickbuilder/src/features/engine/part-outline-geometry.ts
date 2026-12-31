import { Box3, Group, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh, Vector3 } from "three";
import { worldMatrix } from "./ldraw-geometry";
import { visibleSurfaces } from "./missing-part-box";
import { instanceIndex } from "./instance-index";
import type { SoftwareScene } from "./software-scene";
import type { OutlineGeometry, OutlinePart } from "./part-outlines";

/** Read live render slots so drag/tilt previews, reflections and IO origins
 * match the visible part. No new meshes or cloned geometry buffers are needed.
 */
export function partOutlineGeometry(
  id: string, importedRoot: Group | null, brickRoot: Group | null,
  software: SoftwareScene | undefined, importedOffset: number, boundsOnly = false,
): OutlinePart | null {
  const geometry: OutlineGeometry[] = [], bounds = new Box3();
  const append = (draw: Mesh, index: number) => {
    if (draw.userData.isWideEdgeMesh || draw.userData.legacyEdges) return;
    const positions = draw.geometry.getAttribute("position");
    if (!positions) return;
    draw.updateWorldMatrix(true, false);
    const local = new Matrix4();
    if (draw instanceof InstancedMesh) {
      draw.getMatrixAt(index, local);
    } else {
      const row0 = draw.geometry.getAttribute("instanceRow0");
      const row1 = draw.geometry.getAttribute("instanceRow1");
      const row2 = draw.geometry.getAttribute("instanceRow2");
      if (!(draw.geometry instanceof InstancedBufferGeometry) || !row0 || !row1 || !row2) return;
      local.set(
        row0.getX(index), row0.getY(index), row0.getZ(index), row0.getW(index),
        row1.getX(index), row1.getY(index), row1.getZ(index), row1.getW(index),
        row2.getX(index), row2.getY(index), row2.getZ(index), row2.getW(index),
        0, 0, 0, 1,
      );
    }
    const matrix = draw.matrixWorld.clone().multiply(local);
    if (!draw.geometry.boundingBox) draw.geometry.computeBoundingBox();
    if (draw.geometry.boundingBox) bounds.union(draw.geometry.boundingBox.clone().applyMatrix4(matrix));
    if (!boundsOnly) geometry.push({ positions: positions.array, indices: draw.geometry.index?.array, matrix });
  };
  const entry = importedRoot ? instanceIndex(importedRoot)?.records.get(id) : undefined;
  if (entry) {
    for (const slot of entry.slots) if (slot.draw instanceof Mesh) append(slot.draw, slot.index);
  } else {
    for (const draw of brickRoot?.children ?? []) {
      if (!(draw instanceof Mesh)) continue;
      const index = (draw.userData.brickIds as string[] | undefined)?.indexOf(id) ?? -1;
      if (index >= 0) append(draw, index);
    }
  }
  if (!bounds.isEmpty()) return { geometry, bounds };
  // Some GPU-budgeted scenes retain only edge batches. Those cannot supply a
  // filled silhouette, but their occurrence bounds still identify the part.
  if (entry && importedRoot) {
    const box = instanceIndex(importedRoot)?.bounds(id);
    if (box) return { geometry: [], bounds: box };
  }
  const record = software?.records.get(id);
  if (!software || !record) return null;
  const matrix = worldMatrix(record.currentMatrix);
  matrix.premultiply(new Matrix4().makeTranslation(0, importedOffset, 0));
  const box = software.instanceBounds.get(id);
  if (box) bounds.copy(box).translate(new Vector3(0, importedOffset, 0));
  if (boundsOnly) return bounds.isEmpty() ? null : { geometry: [], bounds };
  // Software display sampling must not turn a part outline into disconnected
  // triangle fragments. Reuse the existing full compiled source buffers.
  for (const surface of visibleSurfaces(software.model, record.instance)) {
    geometry.push({ positions: surface.positions, matrix });
  }
  return geometry.length && !bounds.isEmpty() ? { geometry, bounds } : null;
}
