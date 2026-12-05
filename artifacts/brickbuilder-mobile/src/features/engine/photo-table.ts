import { RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";
import colorUrl from "./photo-oak-color.jpg?url";
import normalUrl from "./photo-oak-normal.jpg?url";
import roughnessUrl from "./photo-oak-roughness.jpg?url";

/** Bundled CC0 photographic oak maps; no runtime third-party requests, including on Android. */
export async function createPhotoWoodTextures(anisotropy: number) {
  const loader = new TextureLoader();
  const loaded = await Promise.allSettled(
    [colorUrl, normalUrl, roughnessUrl].map(url => loader.loadAsync(url)),
  );
  const textures = loaded.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  const dispose = () => { for (const texture of textures) texture.dispose(); };
  if (textures.length !== 3) {
    dispose();
    throw new Error("Photo oak texture unavailable");
  }
  for (const texture of textures) {
    texture.wrapS = texture.wrapT = RepeatWrapping;
    // A single scan covers the tabletop instead of repeating a small grain tile.
    texture.anisotropy = anisotropy;
  }
  const [color, normal, roughness] = textures;
  color.colorSpace = SRGBColorSpace;
  return { color, normal, roughness, dispose };
}
