import type { Material } from "three";

export type PhotoWearSurfaceClass = "abs" | "chrome" | "metallic" | "pearl" | "rubber" | "matte";

interface WearProfile {
  roughnessMinScale: number;
  roughnessMaxScale: number;
  wearOffset: number;
  noiseRoughnessAmp: number;
  scratchRoughnessAmp: number;
  microNormalStrength: number;
  microNormalFreq: number;
}

const WEAR_PROFILES: Record<PhotoWearSurfaceClass, WearProfile> = {
  abs: {
    roughnessMinScale: 0.93,
    roughnessMaxScale: 1.07,
    wearOffset: 0.014,
    noiseRoughnessAmp: 0.022,
    scratchRoughnessAmp: 0.042,
    microNormalStrength: 0.011,
    microNormalFreq: 6.5,
  },
  chrome: {
    roughnessMinScale: 0.95,
    roughnessMaxScale: 1.05,
    wearOffset: 0.005,
    noiseRoughnessAmp: 0.006,
    scratchRoughnessAmp: 0.012,
    microNormalStrength: 0.003,
    microNormalFreq: 8.0,
  },
  metallic: {
    roughnessMinScale: 0.94,
    roughnessMaxScale: 1.06,
    wearOffset: 0.01,
    noiseRoughnessAmp: 0.016,
    scratchRoughnessAmp: 0.022,
    microNormalStrength: 0.014,
    microNormalFreq: 11.5,
  },
  pearl: {
    roughnessMinScale: 0.94,
    roughnessMaxScale: 1.06,
    wearOffset: 0.012,
    noiseRoughnessAmp: 0.018,
    scratchRoughnessAmp: 0.024,
    microNormalStrength: 0.013,
    microNormalFreq: 10.5,
  },
  rubber: {
    roughnessMinScale: 0.96,
    roughnessMaxScale: 1.04,
    wearOffset: 0.018,
    noiseRoughnessAmp: 0.032,
    scratchRoughnessAmp: 0.012,
    microNormalStrength: 0.03,
    microNormalFreq: 14.5,
  },
  matte: {
    roughnessMinScale: 0.95,
    roughnessMaxScale: 1.05,
    wearOffset: 0.016,
    noiseRoughnessAmp: 0.026,
    scratchRoughnessAmp: 0.018,
    microNormalStrength: 0.022,
    microNormalFreq: 10.0,
  },
};

/**
 * Stable, part-varying microsurface and wear for the photograph only.
 * Model-space seeds keep marks and micro-normals fixed across camera changes
 * and all accumulated lighting samples. Roughness and subtle micro-normals
 * carry the surface character; diffuse catalog colors remain unchanged.
 */
export function configurePhotoWear(material: Material, surfaceClass: PhotoWearSurfaceClass = "abs"): void {
  const profile = WEAR_PROFILES[surfaceClass];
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
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float photoWearNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(photoWearHash(i), photoWearHash(i + vec3(1,0,0)), f.x),
              mix(photoWearHash(i + vec3(0,1,0)), photoWearHash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(photoWearHash(i + vec3(0,0,1)), photoWearHash(i + vec3(1,0,1)), f.x),
              mix(photoWearHash(i + vec3(0,1,1)), photoWearHash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      // Analytic gradient of smooth value noise: no biased forward differences.
      vec3 photoWearGradient(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        vec3 u = f * f * (3.0 - 2.0 * f);
        vec3 du = 6.0 * f * (1.0 - f);
        float a = photoWearHash(i), b = photoWearHash(i + vec3(1,0,0));
        float c = photoWearHash(i + vec3(0,1,0)), d = photoWearHash(i + vec3(1,1,0));
        float e = photoWearHash(i + vec3(0,0,1)), g = photoWearHash(i + vec3(1,0,1));
        float h = photoWearHash(i + vec3(0,1,1)), j = photoWearHash(i + vec3(1,1,1));
        return du * vec3(
          mix(mix(b-a, d-c, u.y), mix(g-e, j-h, u.y), u.z),
          mix(mix(c-a, d-b, u.x), mix(h-e, j-g, u.x), u.z),
          mix(mix(e-a, g-b, u.x), mix(h-c, j-d, u.x), u.y)
        );
      }
      // Fade unresolved slopes, transferring their variance into the BRDF lobe.
      vec3 photoMicroNormalDelta(vec3 localPos, float seed, float freq) {
        vec3 q = localPos * freq + vec3(seed * 19.0, seed * 31.0, seed * 47.0);
        return mat3(viewMatrix) * photoWearGradient(q);
      }
      // x: irregular short scuffs, y: smooth surface variation, z: part wear.
      vec3 photoWearPattern(vec3 worldNormal) {
        vec3 p = vPhotoWearSurface.xyz;
        float seed = vPhotoWearSurface.w;
        float wear = smoothstep(0.55, 0.95, seed);
        // Choose projection in world space, not view space: moving the camera
        // must never move marks around on a brick.
        vec3 n = abs(worldNormal);
        vec2 uv = n.x > n.y && n.x > n.z ? p.yz : (n.y > n.z ? p.xz : p.xy);
        vec2 cell = floor(uv * 8.0);
        vec3 key = vec3(cell, seed * 37.0);
        float angle = photoWearHash(key + 11.7) * 6.2831853;
        vec2 direction = vec2(cos(angle), sin(angle));
        vec2 center = vec2(photoWearHash(key + 3.1), photoWearHash(key + 7.9)) * 0.6 + 0.2;
        vec2 q = fract(uv * 8.0) - center;
        float along = dot(q, direction);
        float across = dot(q, vec2(-direction.y, direction.x));
        float aa = max(fwidth(across), 0.002);
        float scratchLength = mix(0.09, 0.3, photoWearHash(key + 21.3));
        float line = 1.0 - smoothstep(0.008, 0.008 + aa, abs(across));
        float segment = 1.0 - smoothstep(scratchLength, scratchLength + aa, abs(along));
        float marked = step(0.87, photoWearHash(key + 49.1));
        float surface = photoWearNoise(p * 3.7 + seed * 19.0);
        return vec3(marked * line * segment, surface, wear);
      }
    `).replace("#include <color_fragment>", `
      #include <color_fragment>
      vec3 photoSurfaceWear = photoWearPattern(
        transformDirectionByInverseViewMatrix(normalize(vNormal), viewMatrix));
    `).replace("#include <roughnessmap_fragment>", `
      #include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor * mix(${profile.roughnessMinScale.toFixed(4)}, ${profile.roughnessMaxScale.toFixed(4)}, vPhotoWearSurface.w) +
        photoSurfaceWear.z * (${profile.wearOffset.toFixed(4)} + (photoSurfaceWear.y - 0.5) * ${profile.noiseRoughnessAmp.toFixed(4)} +
        photoSurfaceWear.x * ${profile.scratchRoughnessAmp.toFixed(4)}), 0.0, 1.0);
    `).replace("#include <normal_fragment_maps>", `
      #include <normal_fragment_maps>
      vec3 photoMicroGrad = photoMicroNormalDelta(vPhotoWearSurface.xyz, vPhotoWearSurface.w, ${profile.microNormalFreq.toFixed(2)});
      vec3 photoTangentMicro = photoMicroGrad - normal * dot(photoMicroGrad, normal);
      vec3 photoFootprint = fwidth(vPhotoWearSurface.xyz * ${profile.microNormalFreq.toFixed(2)});
      float photoResolved = 1.0 - smoothstep(0.25, 1.0,
        max(photoFootprint.x, max(photoFootprint.y, photoFootprint.z)));
      float photoSlope = ${profile.microNormalStrength.toFixed(4)};
      normal = normalize(normal + photoTangentMicro * photoSlope * photoResolved);
      // Preserve unresolved microsurface energy instead of making distant plastic smoother.
      roughnessFactor = min(1.0, sqrt(roughnessFactor * roughnessFactor +
        photoSlope * photoSlope * (1.0 - photoResolved * photoResolved)));
    `);
  };
  material.customProgramCacheKey = () => `${previousKey}:individual-molded-${surfaceClass}`;
}
