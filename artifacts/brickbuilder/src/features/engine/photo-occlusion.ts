import {
  DoubleSide, InstancedMesh, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, ShadowMaterial,
  UnsignedByteType, Vector2,
  type PerspectiveCamera, type Scene, type Texture, type WebGLRenderer,
} from "three";
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js";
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
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const pass = new SSAOPass(scene, camera, Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)), 32);
  let intermediateDisposed = false;
  const disposeIntermediate = () => {
    if (intermediateDisposed) return;
    intermediateDisposed = true;
    pass.normalRenderTarget.dispose();
    pass.ssaoRenderTarget.dispose();
    pass.normalMaterial.dispose();
    pass.ssaoMaterial.dispose();
    pass.blurMaterial.dispose();
    pass.noiseTexture.dispose();
  };
  const dispose = () => {
    disposeIntermediate();
    pass.blurRenderTarget.dispose();
    pass.dispose();
  };
  pass.normalRenderTarget.texture.type = UnsignedByteType;
  pass.ssaoRenderTarget.texture.type = UnsignedByteType;
  pass.blurRenderTarget.texture.type = UnsignedByteType;
  pass.normalMaterial.side = DoubleSide;
  correctPhotoNormals(pass.normalMaterial);
  pass.kernelRadius = photoContactRadius(scene, extent, floor);
  pass.blurMaterial.fragmentShader = PHOTO_CONTACT_BLUR;
  Object.assign(pass.blurMaterial.uniforms, {
    tDepth: { value: pass.normalRenderTarget.depthTexture },
    tNormal: { value: pass.normalRenderTarget.texture },
    cameraNear: { value: camera.near },
    cameraFar: { value: camera.far },
    contactRadius: { value: pass.kernelRadius },
  });
  pass.minDistance = extent * 0.00006 / (camera.far - camera.near);
  pass.maxDistance = extent * 0.05 / (camera.far - camera.near);
  pass.output = SSAOPass.OUTPUT.Blur;
  pass.renderToScreen = true;
  const hidden: Mesh[] = [];
  const floorIsShadowOnly = floor.material instanceof ShadowMaterial;
  scene.traverseVisible(object => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    // Keep a physical tabletop in the occlusion pass so bricks cast genuine contact
    // shadows onto the oak surface and never look like they float.
    if ((object === floor && floorIsShadowOnly) || materials.every(material =>
      material instanceof MeshPhysicalMaterial && (material.transmission > 0 || material.transparent))) {
      hidden.push(object);
    }
  });
  const background = scene.background;
  for (const mesh of hidden) mesh.visible = false;
  scene.background = null;
  try {
    pass.render(renderer, undefined as never, undefined as never, 0, false);
  } catch (error) {
    dispose();
    throw error;
  } finally {
    scene.overrideMaterial = null;
    scene.background = background;
    for (const mesh of hidden) mesh.visible = true;
    renderer.setRenderTarget(null);
  }
  // Free normal/depth/raw-SSAO targets before allocating beauty accumulation buffers.
  disposeIntermediate();
  return { texture: pass.blurRenderTarget.texture, dispose };
}
