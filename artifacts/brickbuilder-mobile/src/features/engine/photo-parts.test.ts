import { describe, expect, it } from "vitest";
import { Box3, BoxGeometry, Group, InstancedMesh, Matrix4, MeshLambertMaterial, Vector3 } from "three";
import { createPhotoModel } from "./photo-view-export";
import { separatePhotoParts } from "./photo-parts";

function fixture(width = 2) {
  const geometry = new BoxGeometry(width, 1, 1);
  const material = new MeshLambertMaterial();
  const mesh = new InstancedMesh(geometry, material, 2);
  mesh.userData.brickIds = ["left", "right"];
  mesh.setMatrixAt(0, new Matrix4().makeTranslation(-width / 2, 0, 0));
  mesh.setMatrixAt(1, new Matrix4().makeTranslation(width / 2, 0, 0));
  const root = new Group();
  root.add(mesh);
  return { root, mesh, geometry, material, dispose: () => { geometry.dispose(); material.dispose(); } };
}

describe("photographic part separation", () => {
  it("opens small joints between verified parts without changing the editor transforms", () => {
    const source = fixture();
    const originalMatrices = source.mesh.instanceMatrix.array.slice();
    const originalPositions = source.geometry.getAttribute("position").array.slice();
    const photo = createPhotoModel([source.root]);
    try {
      const mesh = photo.model.children[0].children[0] as InstancedMesh;
      const left = new Matrix4(), right = new Matrix4();
      mesh.getMatrixAt(0, left); mesh.getMatrixAt(1, right);
      expect(left.elements[0]).toBeCloseTo(0.994, 5);
      expect(left.elements[12]).toBe(-1);
      expect(right.elements[12]).toBe(1);
      const a = new Box3().setFromBufferAttribute(mesh.geometry.getAttribute("position")).applyMatrix4(left);
      const b = new Box3().setFromBufferAttribute(mesh.geometry.getAttribute("position")).applyMatrix4(right);
      expect(b.min.x - a.max.x).toBeGreaterThan(0);
      expect(b.min.x - a.max.x).toBeLessThanOrEqual(0.016);
      expect(source.mesh.instanceMatrix.array).toEqual(originalMatrices);
      expect(source.geometry.getAttribute("position").array).toEqual(originalPositions);
    } finally { photo.dispose(); source.dispose(); }
  });

  it("keeps a printed face and its brick registered around one complete-part pivot", () => {
    const source = fixture();
    const printGeometry = new BoxGeometry(0.8, 0.02, 0.5).translate(0, 0.51, 0);
    const print = new InstancedMesh(printGeometry, source.material, 1);
    print.userData.brickIds = ["left"];
    const original = new Matrix4().makeTranslation(-1, 0, 0);
    print.setMatrixAt(0, original);
    source.root.add(print);
    const photo = createPhotoModel([source.root]);
    try {
      const [body, ink] = photo.model.children[0].children as InstancedMesh[];
      const bodyMatrix = new Matrix4(), printMatrix = new Matrix4();
      body.getMatrixAt(0, bodyMatrix); ink.getMatrixAt(0, printMatrix);
      expect(bodyMatrix.elements).toEqual(printMatrix.elements);
      expect(bodyMatrix.elements[13]).toBeGreaterThan(0); // Pivot includes the raised print.
      const sourceMatrix = new Matrix4();
      print.getMatrixAt(0, sourceMatrix);
      expect(sourceMatrix.elements).toEqual(original.elements);
    } finally { photo.dispose(); printGeometry.dispose(); source.dispose(); }
  });

  it("caps the gap on long parts and preserves their centers under transformed parents", () => {
    const source = fixture(100);
    source.root.position.set(7, 4, -3);
    source.root.rotation.y = 0.7;
    source.root.scale.set(2, 1.5, 0.8);
    source.root.updateMatrixWorld(true);
    const matrix = new Matrix4();
    source.mesh.getMatrixAt(0, matrix);
    const before = new Box3().setFromBufferAttribute(source.geometry.getAttribute("position"))
      .applyMatrix4(new Matrix4().multiplyMatrices(source.mesh.matrixWorld, matrix));
    try {
      separatePhotoParts(source.root);
      source.mesh.getMatrixAt(0, matrix);
      const after = new Box3().setFromBufferAttribute(source.geometry.getAttribute("position"))
        .applyMatrix4(new Matrix4().multiplyMatrices(source.mesh.matrixWorld, matrix));
      expect(after.getCenter(new Vector3()).distanceTo(before.getCenter(new Vector3()))).toBeLessThan(0.0001);
      expect(before.getSize(new Vector3()).x - after.getSize(new Vector3()).x).toBeLessThanOrEqual(0.0161);
    } finally { source.dispose(); }
  });

  it("does not invent part boundaries for unlabelled mesh batches", () => {
    const source = fixture();
    delete source.mesh.userData.brickIds;
    const before = source.mesh.instanceMatrix.array.slice();
    try {
      separatePhotoParts(source.root);
      expect(source.mesh.instanceMatrix.array).toEqual(before);
    } finally { source.dispose(); }
  });
});
