import {
  DoubleSide, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, ShadowMaterial,
  UnsignedByteType, Vector2,
  type PerspectiveCamera, type Scene, type Texture, type WebGLRenderer,
} from "three";
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js";
import { correctPhotoNormals } from "./photo-material";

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
) {
  const previous = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.photoVisibility = { value: texture };
    shader.uniforms.photoResolution = { value: new Vector2(width, height) };
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `
      #include <common>
      uniform sampler2D photoVisibility;
      uniform vec2 photoResolution;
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
      float photoContactRaw = texture2D(photoVisibility, gl_FragCoord.xy / photoResolution).r;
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
) {
  const scale = Math.min(1, 1536 / Math.max(width, height));
  const pass = new SSAOPass(scene, camera, Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)), 32);
  const dispose = () => {
    pass.dispose();
    pass.ssaoMaterial.dispose();
    pass.noiseTexture.dispose();
  };
  pass.normalRenderTarget.texture.type = UnsignedByteType;
  pass.ssaoRenderTarget.texture.type = UnsignedByteType;
  pass.blurRenderTarget.texture.type = UnsignedByteType;
  pass.normalMaterial.side = DoubleSide;
  correctPhotoNormals(pass.normalMaterial);
  pass.kernelRadius = extent * 0.018;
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
  return { texture: pass.blurRenderTarget.texture, dispose };
}
