import { PerspectiveCamera, PlaneGeometry, RepeatWrapping, SRGBColorSpace, TextureLoader, Vector3 } from "three";
import type { ViewExportOptions } from "./view-export-job";
import colorUrl from "./photo-oak-color.jpg?url";
import normalUrl from "./photo-oak-normal.jpg?url";
import roughnessUrl from "./photo-oak-roughness.jpg?url";

/** Keep the rear edge, but extend the sides and foreground past the camera's clipping volume. */
export function createPhotoTableGeometry(
  area: NonNullable<ViewExportOptions["photoFloor"]>, camera: PerspectiveCamera,
): PlaneGeometry {
  const front = camera.getWorldDirection(new Vector3()).negate();
  front.y = 0;
  if (front.lengthSq() < 1e-8) front.set(0, 0, 1);
  front.normalize();
  const right = new Vector3(front.z, 0, -front.x);
  const center = new Vector3(area.centerX, 0, area.centerZ);
  const rear = center.dot(front) -
    (Math.abs(front.x) * area.width + Math.abs(front.z) * area.depth) / 2;
  const side = center.dot(right);
  // Every point visible to this camera is inside this span. Only the rear edge
  // can be in frame, so the surface cannot look like a floating rectangular board.
  const span = Math.max(camera.far * 4, camera.position.distanceTo(center) * 4,
    area.width * 4, area.depth * 4);
  const geometry = new PlaneGeometry(span, span);
  geometry.rotateX(-Math.PI / 2);
  geometry.rotateY(Math.atan2(front.x, front.z));
  geometry.translate(
    front.x * (rear + span / 2) + right.x * side, area.top,
    front.z * (rear + span / 2) + right.z * side,
  );
  // Anchor the photographed grain to world units, not the enlarged mesh.
  // Extending the surface must not stretch fibers into giant uniform stripes.
  const positions = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  const grainSpan = Math.max(area.width, area.depth, 1);
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (positions.getX(i) - area.centerX) / grainSpan + 0.5,
      (positions.getZ(i) - area.centerZ) / grainSpan + 0.5);
  }
  return geometry;
}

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
