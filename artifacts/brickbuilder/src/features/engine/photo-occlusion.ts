import {
  Color, DoubleSide, DepthTexture, InstancedMesh, LinearFilter, Matrix4, Mesh, MeshNormalMaterial,
  MeshPhysicalMaterial, MeshStandardMaterial, NoBlending, NoColorSpace, Scene, ShadowMaterial,
  ShaderMaterial, UnsignedByteType, Vector2, WebGLRenderTarget,
  type PerspectiveCamera, type Texture, type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { correctPhotoNormals } from "./photo-material";

/** Use typical part thickness, not only overall model size, for small joints. */
export function photoContactRadius(scene: Scene, extent: number, floor: Mesh): number {
  const sizes: number[] = [];
  const matrix = new Matrix4();
  scene.updateMatrixWorld(true);
  scene.traverseVisible(object => {
    if (!(object instanceof Mesh) || object === floor || !object.receiveShadow) return;
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    const box = object.geometry.boundingBox;
    if (!box || box.isEmpty()) return;
    matrix.copy(object.matrixWorld);
    if (object instanceof InstancedMesh && object.count) {
      const instance = new Matrix4();
      object.getMatrixAt(0, instance);
      matrix.multiply(instance);
    }
    const e = matrix.elements;
    const dimensions = [
      (box.max.x - box.min.x) * Math.hypot(e[0], e[1], e[2]),
      (box.max.y - box.min.y) * Math.hypot(e[4], e[5], e[6]),
      (box.max.z - box.min.z) * Math.hypot(e[8], e[9], e[10]),
    ].filter(value => value > extent * 1e-6);
    if (dimensions.length) sizes.push(Math.min(...dimensions));
  });
  sizes.sort((a, b) => a - b);
  const typical = sizes.length ? sizes[Math.floor(sizes.length / 2)] : extent * 0.072;
  return Math.max(extent * 0.0005, Math.min(extent * 0.018, typical * 0.25));
}

export const PHOTO_AO_TARGET_BYTES_PER_PIXEL = 16;

export interface PhotoOcclusionFootprint {
  width: number;
  height: number;
  /** Peak for the RGBA8 normal, depth, raw AO and filtered AO attachments. */
  peakGpuBytes: number;
}

/** Match the attachments allocated by createPhotoOcclusion and estimate their peak storage. */
export function photoOcclusionFootprint(
  width: number,
  height: number,
  maxEdge = 1536,
): PhotoOcclusionFootprint {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  return {
    width: targetWidth,
    height: targetHeight,
    peakGpuBytes: targetWidth * targetHeight * PHOTO_AO_TARGET_BYTES_PER_PIXEL,
  };
}

/** View-space hemisphere sampling for local, scale-aware photographic contact occlusion. */
export const PHOTO_CONTACT_AO = `
  #include <packing>
  uniform sampler2D tDepth;
  uniform sampler2D tNormal;
  uniform mat4 cameraProjectionMatrix;
  uniform mat4 cameraProjectionMatrixInverse;
  uniform float contactRadius;
  varying vec2 vUv;

  vec3 photoViewPosition(vec2 uv, float depth) {
    vec4 clipPosition = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 viewPosition = cameraProjectionMatrixInverse * clipPosition;
    return viewPosition.xyz / max(viewPosition.w, 1e-6);
  }

  float photoRandom(vec2 pixel) {
    return fract(sin(dot(pixel, vec2(12.9898, 78.233))) * 43758.5453);
  }

  void main() {
    float depth = texture2D(tDepth, vUv).x;
    if (depth >= 1.0) { gl_FragColor = vec4(1.0); return; }

    vec3 center = photoViewPosition(vUv, depth);
    vec3 normal = normalize(unpackRGBToNormal(texture2D(tNormal, vUv).xyz));
    vec3 reference = abs(normal.z) < 0.95 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
    vec3 tangent = normalize(cross(reference, normal));
    vec3 bitangent = cross(normal, tangent);
    float rotation = photoRandom(gl_FragCoord.xy) * 6.28318530718;
    float occlusion = 0.0;
    const int sampleCount = 16;

    for (int i = 0; i < sampleCount; i++) {
      float fraction = (float(i) + 0.5) / float(sampleCount);
      float hemisphereZ = 1.0 - fraction;
      float ring = sqrt(max(0.0, 1.0 - hemisphereZ * hemisphereZ));
      float angle = rotation + float(i) * 2.39996322973;
      vec3 localDirection = vec3(cos(angle) * ring, sin(angle) * ring, hemisphereZ);
      vec3 direction = normalize(tangent * localDirection.x
        + bitangent * localDirection.y + normal * localDirection.z);
      float sampleRadius = contactRadius * (0.1 + 0.9 * fraction * fraction);
      vec3 samplePosition = center + direction * sampleRadius;
      vec4 clipPosition = cameraProjectionMatrix * vec4(samplePosition, 1.0);
      if (clipPosition.w <= 0.0) continue;

      vec2 sampleUv = clipPosition.xy / clipPosition.w * 0.5 + 0.5;
      if (any(lessThan(sampleUv, vec2(0.0))) || any(greaterThan(sampleUv, vec2(1.0)))) continue;
      float sampleDepth = texture2D(tDepth, sampleUv).x;
      if (sampleDepth >= 1.0) continue;

      vec3 observedPosition = photoViewPosition(sampleUv, sampleDepth);
      float depthDelta = abs(observedPosition.z - center.z);
      float rangeWeight = 1.0 - smoothstep(contactRadius * 0.7, contactRadius * 2.0, depthDelta);
      float isOccluded = step(samplePosition.z + contactRadius * 0.035, observedPosition.z);
      occlusion += isOccluded * rangeWeight;
    }

    float visibility = 1.0 - clamp(occlusion * (1.35 / float(sampleCount)), 0.0, 0.72);
    gl_FragColor = vec4(vec3(visibility), 1.0);
  }
`;

/** Nine-tap depth/normal bilateral integration, never an image-space beauty filter. */
export const PHOTO_CONTACT_BLUR = `
  #include <packing>
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform sampler2D tNormal;
  uniform vec2 resolution;
  uniform float cameraNear;
  uniform float cameraFar;
  uniform float contactRadius;
  varying vec2 vUv;
  void main() {
    float depth = texture2D(tDepth, vUv).x;
    if (depth >= 1.0) { gl_FragColor = vec4(1.0); return; }
    float viewZ = perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
    vec3 normal = unpackRGBToNormal(texture2D(tNormal, vUv).xyz);
    float total = 0.0, weightSum = 0.0;
    float edgeNormalDiff = 0.0, edgeDepthDiff = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 uv = clamp(vUv + vec2(float(x), float(y)) / resolution,
          0.5 / resolution, 1.0 - 0.5 / resolution);
        float neighborDepth = texture2D(tDepth, uv).x;
        float neighborZ = perspectiveDepthToViewZ(neighborDepth, cameraNear, cameraFar);
        vec3 neighborNormal = unpackRGBToNormal(texture2D(tNormal, uv).xyz);
        float validNeighbor = step(neighborDepth, 0.999999);
        float spatial = exp(-0.5 * float(x*x + y*y));
        float normalDot = max(0.0, dot(normal, neighborNormal));
        float depthDelta = abs(neighborZ - viewZ);
        float weight = spatial * exp(-depthDelta / max(contactRadius * 0.1, 1e-6))
          * pow(normalDot, 8.0) * validNeighbor;
        total += texture2D(tDiffuse, uv).r * weight;
        weightSum += weight;
        if (x != 0 || y != 0) {
          edgeNormalDiff = max(edgeNormalDiff, (1.0 - normalDot) * validNeighbor);
          edgeDepthDiff = max(edgeDepthDiff, smoothstep(contactRadius * 0.35, contactRadius * 1.4, depthDelta) * validNeighbor);
        }
      }
    }
    float crease = 1.0 - 0.46 * max(smoothstep(0.22, 0.62, edgeNormalDiff), edgeDepthDiff * 0.85);
    gl_FragColor = vec4(vec3((total / max(weightSum, 1e-6)) * crease), 1.0);
  }
`;

/**
 * Screen-space contact visibility for indirect diffuse (with multi-bounce
 * albedo color preservation) and physical specular occlusion. Never alters
 * direct lighting or diffuse catalog albedo.
 */
export function configurePhotoOcclusion(
  material: MeshPhysicalMaterial | MeshStandardMaterial,
  texture: Texture,
  width: number,
  height: number,
  strength = 0.62,
  tileOffset = new Vector2(0, 0),
) {
  const previous = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.photoVisibility = { value: texture };
    shader.uniforms.photoResolution = { value: new Vector2(width, height) };
    shader.uniforms.photoTileOffset = { value: tileOffset };
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `
      #include <common>
      uniform sampler2D photoVisibility;
      uniform vec2 photoResolution;
      uniform vec2 photoTileOffset;
      // Jimenez et al. multi-bounce AO approximation preserves chromatic bounce in crevices.
      vec3 photoMultiBounceAO(float visibility, vec3 albedo) {
        vec3 a = 2.0404 * albedo - 0.3324;
        vec3 b = -4.7951 * albedo + 0.6417;
        vec3 c = 2.7552 * albedo + 0.6903;
        float x = clamp(visibility, 0.0, 1.0);
        return max(vec3(x), ((x * a + b) * x + c) * x);
      }
      // Lagarde/Rousiers specular occlusion suppresses glowing reflections inside tight joints.
      float photoSpecularOcclusion(float dotNV, float ao, float roughness) {
        return clamp(pow(dotNV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
      }
    `).replace("#include <aomap_fragment>", `
      #include <aomap_fragment>
      float photoContactRaw = texture2D(photoVisibility, (gl_FragCoord.xy + photoTileOffset) / photoResolution).r;
      float photoContactVis = mix(1.0, photoContactRaw, ${strength.toFixed(3)});
      reflectedLight.indirectDiffuse *= photoMultiBounceAO(photoContactVis, diffuseColor.rgb);
      float photoDotNV = saturate(dot(geometryNormal, geometryViewDir));
      reflectedLight.indirectSpecular *= photoSpecularOcclusion(photoDotNV, photoContactVis, roughnessFactor);
    `);
  };
  material.customProgramCacheKey = () => `${key}:indirect-contact-visibility:${strength.toFixed(2)}`;
}

export function createPhotoOcclusion(
  scene: Scene, camera: PerspectiveCamera, renderer: WebGLRenderer,
  width: number, height: number, extent: number, floor: Mesh,
  maxEdge = 1536,
) {
  const { width: targetWidth, height: targetHeight } = photoOcclusionFootprint(width, height, maxEdge);
  const depthTexture = new DepthTexture(targetWidth, targetHeight);
  const normalTarget = new WebGLRenderTarget(targetWidth, targetHeight, {
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    type: UnsignedByteType,
    colorSpace: NoColorSpace,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
  });
  const aoTarget = new WebGLRenderTarget(targetWidth, targetHeight, {
    minFilter: LinearFilter, magFilter: LinearFilter, type: UnsignedByteType, colorSpace: NoColorSpace,
    depthBuffer: false, stencilBuffer: false,
  });
  const contactTarget = new WebGLRenderTarget(targetWidth, targetHeight, {
    minFilter: LinearFilter, magFilter: LinearFilter, type: UnsignedByteType, colorSpace: NoColorSpace,
    depthBuffer: false, stencilBuffer: false,
  });
  const normalMaterial = new MeshNormalMaterial({ side: DoubleSide });
  normalMaterial.blending = NoBlending;
  correctPhotoNormals(normalMaterial);
  const radius = photoContactRadius(scene, extent, floor);
  const aoMaterial = new ShaderMaterial({
    uniforms: {
      tDepth: { value: depthTexture },
      tNormal: { value: normalTarget.texture },
      cameraProjectionMatrix: { value: camera.projectionMatrix },
      cameraProjectionMatrixInverse: { value: camera.projectionMatrixInverse },
      contactRadius: { value: radius },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: PHOTO_CONTACT_AO,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
    toneMapped: false,
  });
  const blurMaterial = new ShaderMaterial({
    uniforms: {
      tDiffuse: { value: aoTarget.texture },
      tDepth: { value: depthTexture },
      tNormal: { value: normalTarget.texture },
      resolution: { value: new Vector2(targetWidth, targetHeight) },
      cameraNear: { value: camera.near },
      cameraFar: { value: camera.far },
      contactRadius: { value: radius },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: PHOTO_CONTACT_BLUR,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
    toneMapped: false,
  });
  const quad = new FullScreenQuad(aoMaterial);
  let intermediateDisposed = false;
  let disposed = false;
  const disposeIntermediate = () => {
    if (intermediateDisposed) return;
    intermediateDisposed = true;
    normalTarget.dispose();
    aoTarget.dispose();
    normalMaterial.dispose();
    aoMaterial.dispose();
    blurMaterial.dispose();
    quad.dispose();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    disposeIntermediate();
    contactTarget.dispose();
  };
  const hidden: Mesh[] = [];
  const floorIsShadowOnly = floor.material instanceof ShadowMaterial;
  scene.traverseVisible(object => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    // Keep solid tabletops in the G-buffer for genuine brick contact shadows.
    // Exclude clear physical meshes because overrideMaterial would make them opaque
    // and let their normals and depth replace the solid surfaces behind them.
    if ((object === floor && floorIsShadowOnly) || materials.some(material =>
      material instanceof MeshPhysicalMaterial && (material.transmission > 0 || material.transparent))) {
      hidden.push(object);
    }
  });
  const background = scene.background;
  const overrideMaterial = scene.overrideMaterial;
  const previousTarget = renderer.getRenderTarget();
  const previousAutoClear = renderer.autoClear;
  const previousClearColor = renderer.getClearColor(new Color()).clone();
  const previousClearAlpha = renderer.getClearAlpha();
  for (const mesh of hidden) mesh.visible = false;
  scene.background = null;
  try {
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);

    scene.overrideMaterial = normalMaterial;
    renderer.setRenderTarget(normalTarget);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);

    scene.overrideMaterial = null;
    renderer.setRenderTarget(aoTarget);
    renderer.clear(true, false, false);
    quad.material = aoMaterial;
    quad.render(renderer);

    renderer.setRenderTarget(contactTarget);
    renderer.clear(true, false, false);
    quad.material = blurMaterial;
    quad.render(renderer);
  } catch (error) {
    dispose();
    throw error;
  } finally {
    scene.overrideMaterial = overrideMaterial;
    scene.background = background;
    for (const mesh of hidden) mesh.visible = true;
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(previousClearColor, previousClearAlpha);
    renderer.autoClear = previousAutoClear;
  }
  // Free G-buffer and raw AO memory before allocating the beauty accumulation buffers.
  disposeIntermediate();
  return { texture: contactTarget.texture, dispose };
}
