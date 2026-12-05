import { describe, expect, it, vi } from "vitest";
import { NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader } from "three";
import { createPhotoWoodTextures } from "./photo-table";

describe("photographic oak tabletop", () => {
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
});
