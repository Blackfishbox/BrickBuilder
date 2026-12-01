import type { Material } from "three";

/**
 * Stable, part-varying surface wear for the photograph only. Model-space seeds
 * keep marks fixed across camera changes and all accumulated lighting samples.
 * Roughness carries most of the wear; color changes stay small and localized.
 */
export function configurePhotoWear(material: Material): void {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    const varying = "varying vec4 vPhotoWearSurface;";
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `
      #include <common>
      ${varying}
    `).replace("#include <project_vertex>", `
      #include <project_vertex>
      vec4 photoSurfacePoint = vec4(transformed, 1.0);
      vec4 photoPartOrigin = vec4(0.0, 0.0, 0.0, 1.0);
      #ifdef USE_INSTANCING
        photoSurfacePoint = instanceMatrix * photoSurfacePoint;
        photoPartOrigin = instanceMatrix * photoPartOrigin;
      #endif
      photoSurfacePoint = modelMatrix * photoSurfacePoint;
      photoPartOrigin = modelMatrix * photoPartOrigin;
      vec3 photoSeedPosition = floor(photoPartOrigin.xyz * 1024.0 + 0.5);
      float photoPartSeed = fract(sin(dot(photoSeedPosition + vec3(0.317, 0.731, 0.193),
        vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      vPhotoWearSurface = vec4(photoSurfacePoint.xyz - photoPartOrigin.xyz, photoPartSeed);
    `);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `
      #include <common>
      ${varying}
      float photoWearHash(vec3 p) {
        return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      }
      // x: sparse surface scratches, y: fine variation, z: wear of this part.
      vec3 photoWearPattern() {
        vec3 p = vPhotoWearSurface.xyz;
        float seed = vPhotoWearSurface.w;
        float wear = smoothstep(0.55, 0.95, seed);
        float angle = seed * 6.2831853;
        vec2 direction = vec2(cos(angle), sin(angle));
        vec3 q = vec3(dot(p.xy, direction), dot(p.xy, vec2(-direction.y, direction.x)), p.z);
        vec3 cell = floor(q * 14.0);
        float marked = step(0.92, photoWearHash(cell + seed * 27.0));
        vec3 uv = fract(q * 14.0);
        float lineDistance = abs(uv.x - 0.5);
        float lineWidth = max(fwidth(q.x * 14.0), 0.015);
        float line = 1.0 - smoothstep(0.012, 0.012 + lineWidth, lineDistance);
        float segment = smoothstep(0.1, 0.22, uv.y) * (1.0 - smoothstep(0.75, 0.9, uv.y));
        float grain = photoWearHash(floor(p * 240.0) + seed);
        return vec3(marked * line * segment, grain, wear);
      }
    `).replace("#include <color_fragment>", `
      #include <color_fragment>
      vec3 photoColorWear = photoWearPattern();
      diffuseColor.rgb *= 1.0 - photoColorWear.z * photoColorWear.x * 0.07;
    `).replace("#include <roughnessmap_fragment>", `
      #include <roughnessmap_fragment>
      vec3 photoSurfaceWear = photoWearPattern();
      roughnessFactor = clamp(roughnessFactor + photoSurfaceWear.z *
        (0.07 + photoSurfaceWear.y * 0.08 + photoSurfaceWear.x * 0.18), 0.0, 1.0);
    `);
  };
  material.customProgramCacheKey = () => `${previousKey}:subtle-used-plastic`;
}
