import { describe, expect, it, vi } from "vitest";
import {
  Box3, Color, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, NoColorSpace, PerspectiveCamera,
  Raycaster, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader, Vector2, Vector3,
} from "three";
import {
  configurePhotoTableDepthOfField, createPhotoTableGeometry, createPhotoWoodTextures,
  PHOTO_TABLE_COLOR, photoTableFocusMetrics,
} from "./photo-table";

describe("photographic oak tabletop", () => {
  it.each([0.6, 1.4, 2.4])("covers the full foreground and image width without visible side edges (aspect %s)", aspect => {
    const camera = new PerspectiveCamera(38, aspect, 0.1, 5000);
    camera.position.set(7, 5, 9);
    camera.lookAt(0, 1, 0);
    camera.updateMatrixWorld();
    const area = { width: 32, depth: 32, centerX: 0, centerZ: 0, top: 0 };
    const geometry = createPhotoTableGeometry(area, camera);
    const table = new Mesh(geometry, new MeshBasicMaterial());
    table.updateMatrixWorld();
    const ray = new Raycaster();
    for (const x of [-1, -0.5, 0, 0.5, 1]) {
      for (const y of [-1, -0.75, -0.5, 0]) {
        ray.setFromCamera(new Vector2(x, y), camera);
        expect(ray.intersectObject(table).length).toBeGreaterThan(0);
      }
    }
    const positions = geometry.getAttribute("position");
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < positions.count; i++) {
      expect(positions.getY(i)).toBeCloseTo(area.top);
      expect(uv.getX(i)).toBeCloseTo(positions.getX(i) / 32 + 0.5, 3);
    }
    geometry.dispose();
    table.material.dispose();
  });

  it("loads local scanned color, normal and roughness maps without tinting data maps", async () => {
    const maps = [new Texture(), new Texture(), new Texture()];
    const dispose = maps.map(texture => vi.spyOn(texture, "dispose"));
    const load = vi.spyOn(TextureLoader.prototype, "loadAsync");
    for (const texture of maps) load.mockResolvedValueOnce(texture);
    const wood = await createPhotoWoodTextures(8);
    expect(wood.color.colorSpace).toBe(SRGBColorSpace);
    expect(wood.normal.colorSpace).toBe(NoColorSpace);
    expect(wood.roughness.colorSpace).toBe(NoColorSpace);
    expect(load.mock.calls.every(([url]) => !/^https?:/.test(url))).toBe(true);
    for (const texture of maps) {
      expect(texture.wrapS).toBe(RepeatWrapping);
      expect(texture.repeat.x).toBe(1);
      expect(texture.anisotropy).toBe(8);
    }
    wood.dispose();
    for (const spy of dispose) expect(spy).toHaveBeenCalledOnce();
    load.mockRestore();
  });

  it("releases successfully loaded maps if another map fails", async () => {
    const color = new Texture();
    const normal = new Texture();
    const dispose = [vi.spyOn(color, "dispose"), vi.spyOn(normal, "dispose")];
    const load = vi.spyOn(TextureLoader.prototype, "loadAsync")
      .mockResolvedValueOnce(color).mockResolvedValueOnce(normal).mockRejectedValueOnce(new Error("failed"));
    await expect(createPhotoWoodTextures(1)).rejects.toThrow("Photo oak texture unavailable");
    for (const spy of dispose) expect(spy).toHaveBeenCalledOnce();
    load.mockRestore();
  });

  it("uses a darker warm oak tint and realistic bounded depth-of-field behind the model", () => {
    const tint = new Color(PHOTO_TABLE_COLOR);
    expect(tint.r).toBeGreaterThan(tint.g);
    expect(tint.g).toBeGreaterThan(tint.b);
    expect(tint.r).toBeLessThan(0.5);

    const camera = new PerspectiveCamera(38, 1.5, 0.1, 5000);
    camera.position.set(0, 6, 12);
    camera.lookAt(0, 1, 0);
    camera.updateMatrixWorld();
    const bounds = new Box3(new Vector3(-2, 0, -2), new Vector3(2, 3, 2));
    const focus = photoTableFocusMetrics(bounds, camera);
    expect(focus.modelDepth).toBeGreaterThan(2);
    expect(focus.focusEnd).toBeGreaterThan(10);

    const material = new MeshPhysicalMaterial();
    const baseKey = material.customProgramCacheKey();
    configurePhotoTableDepthOfField(material, focus);
    expect(material.customProgramCacheKey()).not.toBe(baseKey);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: "#include <common>\n#include <worldpos_vertex>",
      fragmentShader: "#include <common>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>",
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.uniforms.photoDofFocusEnd.value).toBeCloseTo(focus.focusEnd);
    expect(shader.uniforms.photoDofModelDepth.value).toBeCloseTo(focus.modelDepth);
    expect(shader.fragmentShader).toContain("photoTableDepthCoc");
    expect(shader.fragmentShader).toContain("0.82");
    expect(shader.fragmentShader).toContain("goldenAngle");
    expect(shader.fragmentShader).toContain("nonPerturbedNormal");
    material.dispose();
  });
});
