import { Box3, Group, InstancedMesh, Matrix4, Vector3 } from "three";

/**
 * Open tiny molding gaps in the photographic copy only. All surface batches
 * carrying the same verified brick ID share one pivot and scale, so a printed
 * face or a second color never detaches from its own part.
 */
export function separatePhotoParts(model: Group): void {
  const meshes: { mesh: InstancedMesh; ids: string[] }[] = [];
  const bounds = new Map<string, Box3>();
  const instance = new Matrix4(), world = new Matrix4();
  const box = new Box3();
  model.updateMatrixWorld(true);
  model.traverseVisible(object => {
    if (!(object instanceof InstancedMesh)) return;
    const ids: unknown = object.userData.brickIds;
    // Do not guess part boundaries from individual triangles, colors or groups.
    if (!Array.isArray(ids) || ids.length !== object.count ||
        !ids.every(id => typeof id === "string" && id.length > 0)) return;
    const mesh = object;
    mesh.geometry.computeBoundingBox();
    if (!mesh.geometry.boundingBox || mesh.geometry.boundingBox.isEmpty()) return;
    meshes.push({ mesh, ids });
    ids.forEach((id, index) => {
      mesh.getMatrixAt(index, instance);
      world.multiplyMatrices(mesh.matrixWorld, instance);
      box.copy(mesh.geometry.boundingBox!).applyMatrix4(world);
      const part = bounds.get(id);
      if (part) part.union(box);
      else bounds.set(id, box.clone());
    });
  });
  const center = new Vector3(), size = new Vector3();
  const aroundCenter = new Matrix4(), toLocal = new Matrix4();
  const inverse = new Matrix4();
  for (const { mesh, ids } of meshes) {
    inverse.copy(mesh.matrixWorld).invert();
    ids.forEach((id, index) => {
      const part = bounds.get(id)!;
      part.getCenter(center);
      part.getSize(size);
      const longest = Math.max(size.x, size.y, size.z);
      if (longest < 0.0001) return;
      // At most 0.6% shrink and 0.016 world units across the longest dimension:
      // enough for light to distinguish joints, not enough to visibly unbuild it.
      const scale = Math.max(0.994, 1 - 0.016 / longest);
      aroundCenter.makeScale(scale, scale, scale);
      aroundCenter.setPosition(center.clone().multiplyScalar(1 - scale));
      toLocal.copy(inverse).multiply(aroundCenter).multiply(mesh.matrixWorld);
      mesh.getMatrixAt(index, instance);
      instance.premultiply(toLocal);
      mesh.setMatrixAt(index, instance);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
  }
}
