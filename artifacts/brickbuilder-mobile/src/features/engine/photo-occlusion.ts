import {
  DoubleSide, Mesh, MeshPhysicalMaterial, UnsignedByteType, Vector2,
  type PerspectiveCamera, type Scene, type Texture, type WebGLRenderer,
} from "three";
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js";
import { correctPhotoNormals } from "./photo-material";

/** Screen-space visibility affects indirect diffuse only, never direct lighting. */
export function configurePhotoOcclusion(material: MeshPhysicalMaterial, texture: Texture, width: number, height: number) {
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
    `).replace("#include <aomap_fragment>", `
      #include <aomap_fragment>
      // Bounded screen-space visibility is supplemental, not a substitute for GI.
      reflectedLight.indirectDiffuse *= mix(1.0,
        texture2D(photoVisibility, gl_FragCoord.xy / photoResolution).r, 0.65);
    `);
  };
  material.customProgramCacheKey = () => `${key}:indirect-contact-visibility`;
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
  pass.kernelRadius = extent * 0.022;
  pass.minDistance = extent * 0.00008 / (camera.far - camera.near);
  pass.maxDistance = extent * 0.06 / (camera.far - camera.near);
  pass.output = SSAOPass.OUTPUT.Blur;
  pass.renderToScreen = true;
  const hidden: Mesh[] = [];
  scene.traverseVisible(object => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    if (object === floor || materials.every(material =>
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
