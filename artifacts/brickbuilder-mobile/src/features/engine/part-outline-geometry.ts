import { Box3, Group, InstancedMesh, Matrix4, Vector3 } from "three";
import { compilePart, worldMatrix } from "./ldraw-geometry";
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
  const append = (draw: InstancedMesh, index: number) => {
    if (draw.userData.isWideEdgeMesh || draw.userData.legacyEdges) return;
    const positions = draw.geometry.getAttribute("position");
    if (!positions) return;
    draw.updateWorldMatrix(true, false);
    const local = new Matrix4(); draw.getMatrixAt(index, local);
    const matrix = draw.matrixWorld.clone().multiply(local);
    if (!draw.geometry.boundingBox) draw.geometry.computeBoundingBox();
    if (draw.geometry.boundingBox) bounds.union(draw.geometry.boundingBox.clone().applyMatrix4(matrix));
    if (!boundsOnly) geometry.push({ positions: positions.array, indices: draw.geometry.index?.array, matrix });
  };
  const entry = importedRoot ? instanceIndex(importedRoot)?.records.get(id) : undefined;
  if (entry) {
    for (const slot of entry.slots) if (slot.draw instanceof InstancedMesh) append(slot.draw, slot.index);
  } else {
    for (const draw of brickRoot?.children ?? []) {
      if (!(draw instanceof InstancedMesh)) continue;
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
  for (const surface of compilePart(software.model, record.instance.reference, "16")) {
    geometry.push({ positions: surface.positions, matrix });
  }
  return geometry.length && !bounds.isEmpty() ? { geometry, bounds } : null;
}
