import { describe, expect, it, vi } from "vitest";
import {
  Box3, BoxGeometry, Color, Group, InstancedMesh, LineBasicMaterial,
  LineSegments, Matrix4, Mesh, MeshLambertMaterial, Vector3,
} from "three";
import { createPhotoModel, photoMaterial } from "./photo-view-export";
import { renderView } from "./view-export";
import { PerspectiveCamera } from "three";

describe("photographic PNG export", () => {
  it("uses glossy non-metallic plastic without altering the source material", () => {
    const source = new MeshLambertMaterial({ color: 0x0055bb, transparent: true, opacity: 0.4 });
    const copy = photoMaterial(source);
    expect(copy.color.equals(source.color)).toBe(true);
    expect(copy.opacity).toBe(0.4);
    expect(copy.transparent).toBe(true);
    expect(copy.metalness).toBe(0);
    expect(copy.roughness).toBeLessThan(0.4);
    expect(copy.clearcoat).toBeGreaterThan(0);
    copy.color.set("red");
    expect(source.color.getHex()).toBe(0x0055bb);
  });

  it("preserves world transforms, instance colors, hidden parts and source resources", () => {
    const parent = new Group();
    parent.position.set(10, 4, -8);
    const root = new Group();
    root.position.set(2, 0, 1);
    parent.add(root);
    const geometry = new BoxGeometry();
    const material = new MeshLambertMaterial({ color: "white" });
    const mesh = new InstancedMesh(geometry, material, 2);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(-2, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(2, 0, 0));
    mesh.setColorAt(0, new Color("blue"));
    mesh.setColorAt(1, new Color("yellow"));
    const hidden = new Mesh(geometry, material);
    hidden.visible = false;
    const lines = new LineSegments(geometry, new LineBasicMaterial());
    root.add(mesh, hidden, lines);
    const originalGeometryDispose = vi.spyOn(geometry, "dispose");
    const originalMaterialDispose = vi.spyOn(material, "dispose");
    const photo = createPhotoModel([root]);
    const copy = photo.model.children[0].children[0] as InstancedMesh;
    expect(copy.geometry).toBe(geometry);
    expect(copy.material).not.toBe(material);
    expect(copy.instanceColor?.array).toEqual(mesh.instanceColor?.array);
    expect(copy.castShadow && copy.receiveShadow).toBe(true);
    expect(photo.model.children[0].children[1].visible).toBe(false);
    expect(photo.model.children[0].children[2].visible).toBe(false);
    expect(new Box3().setFromObject(copy).getCenter(new Vector3()).toArray()).toEqual([12, 4, -7]);
    photo.dispose();
    expect(originalGeometryDispose).not.toHaveBeenCalled();
    expect(originalMaterialDispose).not.toHaveBeenCalled();
    expect(mesh.material).toBe(material);
    expect(lines.visible).toBe(true);
    expect(root.parent).toBe(parent);
  });

  it("rejects empty or canceled photo exports instead of saving a blank image", async () => {
    const camera = new PerspectiveCamera();
    await expect(renderView([], camera, "photo")).rejects.toThrow("empty");
    const controller = new AbortController();
    controller.abort();
    await expect(renderView([], camera, "photo", { signal: controller.signal })).rejects.toThrow("cancelled");
  });
});
