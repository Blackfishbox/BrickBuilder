import {
  Box3, MeshPhysicalMaterial, PerspectiveCamera, PlaneGeometry, RepeatWrapping,
  SRGBColorSpace, TextureLoader, Vector3,
} from "three";
import type { ViewExportOptions } from "./view-export-job";
import colorUrl from "./photo-oak-color.jpg?url";
import normalUrl from "./photo-oak-normal.jpg?url";
import roughnessUrl from "./photo-oak-roughness.jpg?url";

/** Richer stained-oak tint applied to the bundled oak albedo map. */
export const PHOTO_TABLE_COLOR = 0x9c826a;

export interface PhotoTableFocus {
  cameraPosition: Vector3;
  cameraForward: Vector3;
  focusEnd: number;
  modelDepth: number;
}

/**
 * Derive camera-axis focal plane bounds from the model so the tabletop stays
 * sharp around the subject and softens progressively behind it like an open
 * camera aperture, without obliterating wood structure like the far backdrop.
 */
export function photoTableFocusMetrics(bounds: Box3, camera: PerspectiveCamera): PhotoTableFocus {
  const cameraPosition = camera.getWorldPosition(new Vector3());
  const cameraForward = camera.getWorldDirection(new Vector3()).normalize();
  let minDepth = Infinity;
  let maxDepth = -Infinity;
  const corner = new Vector3();
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).sub(cameraPosition);
        const depth = corner.dot(cameraForward);
        if (depth < minDepth) minDepth = depth;
        if (depth > maxDepth) maxDepth = depth;
      }
    }
  }
  const extent = Math.max(...bounds.getSize(new Vector3()).toArray(), 0.01);
  const modelDepth = Math.max(maxDepth - minDepth, extent * 0.35);
  const focusCenter = (minDepth + maxDepth) * 0.5;
  const focusEnd = focusCenter + (maxDepth - focusCenter) * 0.72;
  return { cameraPosition, cameraForward, focusEnd, modelDepth };
}

/**
 * Optical depth-of-field softening for the oak surface behind the model.
 * Runs inside the tabletop material with zero extra full-screen render targets.
 */
export function configurePhotoTableDepthOfField(
  material: MeshPhysicalMaterial,
  focus: PhotoTableFocus,
): void {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.photoDofCamPos = { value: focus.cameraPosition.clone() };
    shader.uniforms.photoDofCamFwd = { value: focus.cameraForward.clone() };
    shader.uniforms.photoDofFocusEnd = { value: focus.focusEnd };
    shader.uniforms.photoDofModelDepth = { value: focus.modelDepth };
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `
      #include <common>
      varying vec3 vPhotoTableWorldPos;
    `).replace("#include <worldpos_vertex>", `
      #include <worldpos_vertex>
      vPhotoTableWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    `);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `
      #include <common>
      uniform vec3 photoDofCamPos;
      uniform vec3 photoDofCamFwd;
      uniform float photoDofFocusEnd;
      uniform float photoDofModelDepth;
      varying vec3 vPhotoTableWorldPos;
      float photoTableDepthCoc() {
        float fragDepth = dot(vPhotoTableWorldPos - photoDofCamPos, photoDofCamFwd);
        float behind = max(0.0, fragDepth - photoDofFocusEnd);
        return clamp(behind / (behind + max(photoDofModelDepth * 1.15, 0.001)), 0.0, 0.82);
      }
    `).replace("#include <map_fragment>", `
      float photoTableCoc = photoTableDepthCoc();
      #ifdef USE_MAP
        vec4 sampledDiffuseColor;
        if (photoTableCoc <= 0.005) {
          sampledDiffuseColor = texture2D(map, vMapUv);
        } else {
          float blurRadius = photoTableCoc * 0.024;
          float lodBias = photoTableCoc * 2.0;
          vec4 accum = texture2D(map, vMapUv, lodBias) * 0.16;
          float totalWeight = 0.16;
          const float goldenAngle = 2.39996323;
          for (int tap = 1; tap <= 12; tap++) {
            float r = sqrt((float(tap) - 0.5) / 12.0) * blurRadius;
            float a = float(tap) * goldenAngle;
            vec2 offset = vec2(cos(a), sin(a)) * r;
            float w = 1.0 - 0.35 * (float(tap) / 12.0);
            accum += texture2D(map, vMapUv + offset, lodBias) * w;
            totalWeight += w;
          }
          sampledDiffuseColor = accum / totalWeight;
        }
        diffuseColor *= sampledDiffuseColor;
      #endif
    `).replace("#include <roughnessmap_fragment>", `
      #include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, roughness * 0.88, photoTableCoc * 0.65);
    `).replace("#include <normal_fragment_maps>", `
      #include <normal_fragment_maps>
      normal = normalize(mix(nonPerturbedNormal, normal, mix(1.0, 0.2, photoTableCoc * photoTableCoc)));
    `);
  };
  material.customProgramCacheKey = () => `${previousKey}:photo-table-dof`;
}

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
