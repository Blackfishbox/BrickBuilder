import { describe, expect, it } from "vitest";
import { Box3, BoxGeometry, BufferAttribute, Color, Group, InstancedMesh, Mesh, MeshStandardMaterial, PerspectiveCamera, Vector3 } from "three";
import { createPhotoModel } from "./photo-view-export";
import { photoBackdropHue, photoShowsWholeModel } from "./photo-palette";

describe("model-dependent photo scenery", () => {
  it("shows a table only when the entire model fits, including zoom, panning, aspect and clipping", () => {
    const bounds = new Box3(new Vector3(-1, 0, -1), new Vector3(1, 2, 1));
    const camera = new PerspectiveCamera(40, 1.4, 0.1, 100);
    camera.position.set(6, 5, 8);
    camera.lookAt(0, 1, 0);
    expect(photoShowsWholeModel(bounds, camera)).toBe(true);
    camera.zoom = 8;
    camera.updateProjectionMatrix();
    expect(photoShowsWholeModel(bounds, camera)).toBe(false);
    camera.zoom = 1;
    camera.aspect = 0.12;
    camera.updateProjectionMatrix();
    expect(photoShowsWholeModel(bounds, camera)).toBe(false);
    camera.aspect = 1.4;
    camera.updateProjectionMatrix();
    camera.lookAt(8, 1, 0);
    expect(photoShowsWholeModel(bounds, camera)).toBe(false);
    camera.lookAt(0, 1, 0);
    camera.far = 2;
    camera.updateProjectionMatrix();
    expect(photoShowsWholeModel(bounds, camera)).toBe(false);
    camera.far = 100;
    camera.updateProjectionMatrix();
    camera.lookAt(12, 9, 16);
    expect(photoShowsWholeModel(bounds, camera)).toBe(false);
    expect(photoShowsWholeModel(new Box3(), camera)).toBe(false);
  });
  it.each([
    [0xff0000, 0.5], [0x0000ff, 1 / 6], [0x004400, 5 / 6],
  ])("complements the visible model color %s", (color, expected) => {
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color }));
    expect(photoBackdropHue(mesh)).toBeCloseTo(expected);
  });

  it("uses a stable quiet background for black, white and gray models", () => {
    for (const color of [0, 0xffffff, 0x666666]) {
      expect(photoBackdropHue(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color })))).toBe(0.59);
    }
  });

  it("accounts for instance colors, packed face colors and hidden overlays without modifying the editor", () => {
    const geometry = new BoxGeometry().toNonIndexed();
    geometry.setAttribute("color", new BufferAttribute(
      new Uint8Array(geometry.getAttribute("position").count * 3).fill(255), 3, true,
    ));
    const material = new MeshStandardMaterial({ vertexColors: true });
    const mesh = new InstancedMesh(geometry, material, 4);
    for (let i = 0; i < 4; i++) mesh.setColorAt(i, new Color(i === 0 ? "red" : "blue"));
    const root = new Group();
    root.add(mesh);
    const overlay = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: "red" }));
    overlay.userData.isWideEdgeMesh = true;
    overlay.scale.setScalar(100);
    root.add(overlay);
    const photo = createPhotoModel([root]);
    expect(photoBackdropHue(photo.model)).toBeCloseTo(1 / 6);
    expect(overlay.visible).toBe(true);
    expect(material.color.getHex()).toBe(0xffffff);
    photo.dispose();
    // Packed colors alone also select the background hue.
    const colors = geometry.getAttribute("color");
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, 0, 1, 0);
    expect(photoBackdropHue(new Mesh(geometry, material))).toBeCloseTo(5 / 6);
  });

  it("honors material groups and ignores hidden material surfaces", () => {
    const geometry = new BoxGeometry();
    const red = new MeshStandardMaterial({ color: "red", visible: false });
    const blue = new MeshStandardMaterial({ color: "blue" });
    expect(photoBackdropHue(new Mesh(geometry, [red, blue, blue, blue, blue, blue]))).toBeCloseTo(1 / 6);
  });

});
