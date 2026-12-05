import {
  Box3, BoxGeometry, BufferGeometry, Color, DirectionalLight, DoubleSide, Group, HemisphereLight, Line, Material, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PCFShadowMap,
  NoToneMapping, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Points, Scene, ShadowMaterial, Sprite, SRGBColorSpace,
  UnsignedByteType, Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ViewExportError, type ViewExportOptions } from "./view-export-job";
import { requirePhotoExportAccess } from "../premium/photo-export-access";
import { addPhotoBevel, configurePhotoBevel, PHOTO_BEVEL_BUDGET } from "./photo-bevel";
import { configurePhotoWear } from "./photo-wear";
import { separatePhotoParts } from "./photo-parts";
import { createPhotoBackdrop } from "./photo-backdrop";
import { photoBackdropHue, photoShowsWholeModel } from "./photo-palette";
import { createPhotoWoodTextures } from "./photo-table";
import { constructionArea } from "./construction-floor";

/** Slightly brighter diffuse light keeps the photographed model readable without bleaching the backdrop. */
export const PHOTO_LIGHTING = {
  hemisphere: Math.PI * 0.23,
  key: Math.PI * 1.1,
  fill: Math.PI * 0.12,
  environment: 0.18,
} as const;

/** Materials are export-owned; source colors, textures and instance colors stay intact. */
export function photoMaterial(source: Material, bevel = false): MeshPhysicalMaterial {
  const appearance = source as MeshStandardMaterial;
  const clearPlastic = source.transparent && source.opacity > 0 && source.opacity < 1;
  const material = new MeshPhysicalMaterial({
    color: appearance.color?.clone() ?? new Color(0xffffff),
    map: appearance.map ?? null,
    normalMap: appearance.normalMap ?? null,
    alphaMap: appearance.alphaMap ?? null,
    vertexColors: source.vertexColors,
    side: source.side,
    // Alpha blending dulls the highlights along with the surface. Transmission
    // lets the scene show through while retaining full Fresnel reflections.
    opacity: clearPlastic ? 1 : source.opacity,
    transparent: clearPlastic ? false : source.transparent,
    alphaTest: source.alphaTest,
    depthWrite: clearPlastic ? true : source.depthWrite,
    roughness: clearPlastic ? 0.025 : 0.37,
    transmission: clearPlastic ? 1 - source.opacity * 0.12 : 0,
    // Thin-sheet transmission avoids guessing thickness in model-dependent units.
    thickness: 0,
    metalness: 0,
    clearcoat: clearPlastic ? 0.3 : 0.02,
    clearcoatRoughness: clearPlastic ? 0.025 : 0.45,
    specularIntensity: clearPlastic ? 1 : 0.85,
    ior: clearPlastic ? 1.49 : 1.53,
    envMapIntensity: clearPlastic ? 0.65 : 0.2,
  });
  correctPhotoNormals(material);
  const correctNormals = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    correctNormals.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", `
      #include <lights_fragment_maps>
      #if defined(RE_IndirectDiffuse)
        // Increase reflected softbox detail separately from diffuse HDR fill:
        // stronger plastic highlights must not wash out the catalog colors.
        iblIrradiance *= 0.4;
      #endif
    `);
  };
  material.customProgramCacheKey = () => "photo-plastic-reflections-v2";
  if (bevel) configurePhotoBevel(material);
  // The opaque-brick wear profile must not frost windows and windscreens.
  if (!clearPlastic) configurePhotoWear(material);
  return material;
}

export function correctPhotoNormals(material: Material): void {
  // Imported instance transforms include LDraw's reflected coordinate axis.
  // Three's object-level front-face correction cannot see a reflected instance:
  // double-sided PBR would otherwise flip its outward lighting normal inward.
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <beginnormal_vertex>", `
      #include <beginnormal_vertex>
      #ifdef USE_INSTANCING
        objectNormal *= determinant(mat3(instanceMatrix)) < 0.0 ? -1.0 : 1.0;
      #endif
    `);
  };
  material.customProgramCacheKey = () => "photo-instance-handedness";
}

/** Smooth shallow facet joins, but retain molded corners and all source attributes. */
export function photoGeometry(source: BufferGeometry): BufferGeometry {
  const working = source.clone();
  // These are per-instance editor state, not per-vertex geometry; deindexing
  // them as vertices would both corrupt the data and waste export memory.
  for (const [name, attribute] of Object.entries(working.attributes)) {
    if ("isInstancedBufferAttribute" in attribute) working.deleteAttribute(name);
  }
  // The utility mutates non-indexed inputs, so never hand it editor geometry.
  const result = toCreasedNormals(working, Math.PI / 6);
  if (result !== working) working.dispose();
  return result;
}

/** Export-owned geometry/materials; textures and editor resources remain untouched. */
export function createPhotoModel(roots: readonly Object3D[]) {
  const model = new Group();
  const materials = new Map<Material, Map<boolean, MeshPhysicalMaterial>>();
  const geometries = new Map<BufferGeometry, BufferGeometry>();
  let bevelBudget = PHOTO_BEVEL_BUDGET;
  const convert = (source: Material, bevel: boolean) => {
    let variants = materials.get(source);
    if (!variants) { variants = new Map(); materials.set(source, variants); }
    let material = variants.get(bevel);
    if (!material) { material = photoMaterial(source, bevel); variants.set(bevel, material); }
    return material;
  };
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    const clone = root.clone(true);
    clone.matrixAutoUpdate = false;
    clone.matrix.copy(root.matrixWorld);
    clone.traverse(object => {
      // Edge overlays, outlines and manipulation helpers are not physical objects.
      if (object instanceof Line || object instanceof Points || object instanceof Sprite ||
          object.userData.isWideEdgeMesh || object.name === "ldraw:instanced-edges") {
        object.visible = false;
        return;
      }
      if (object instanceof Mesh) {
        let geometry = geometries.get(object.geometry);
        if (!geometry) {
          geometry = photoGeometry(object.geometry);
          bevelBudget -= addPhotoBevel(geometry, bevelBudget);
          geometries.set(object.geometry, geometry);
        }
        object.geometry = geometry;
        const bevel = geometry.hasAttribute("photoEdgeDistance");
        object.material = Array.isArray(object.material)
          ? object.material.map(material => convert(material, bevel)) : convert(object.material, bevel);
        const surfaces = Array.isArray(object.material) ? object.material : [object.material];
        object.castShadow = surfaces.some(material => material.transmission === 0);
        object.receiveShadow = true;
      }
    });
    model.add(clone);
  }
  model.updateMatrixWorld(true);
  separatePhotoParts(model);
  return { model, dispose: () => {
    for (const variants of materials.values()) {
      for (const material of variants.values()) material.dispose();
    }
    for (const geometry of geometries.values()) geometry.dispose();
  } };
}

/** Local photographic lighting, without fitting or changing the user's camera. */
export async function renderPhotoView(
  roots: readonly Object3D[], camera: PerspectiveCamera,
  width: number, height: number, options: ViewExportOptions,
): Promise<Uint8Array> {
  const checkCancelled = () => {
    if (options.signal?.aborted) throw new ViewExportError("cancelled");
  };
  checkCancelled();
  requirePhotoExportAccess();
  const { model, dispose } = createPhotoModel(roots);
  const scene = new Scene();
  scene.add(model);
  let backdrop: ReturnType<typeof createPhotoBackdrop> | undefined;
  let renderer: WebGLRenderer | undefined;
  let environment: ReturnType<PMREMGenerator["fromScene"]> | undefined;
  let room: RoomEnvironment | undefined;
  let pmrem: PMREMGenerator | undefined;
  let occlusion: SSAOPass | undefined;
  let floor: Mesh<BufferGeometry, MeshStandardMaterial | ShadowMaterial> | undefined;
  let wood: Awaited<ReturnType<typeof createPhotoWoodTextures>> | undefined;
  let key: DirectionalLight | undefined;
  let output: HTMLCanvasElement | undefined;
  try {
    const backdropHue = photoBackdropHue(model);
    scene.background = backdrop = createPhotoBackdrop(backdropHue);
    const bounds = new Box3();
    model.traverseVisible(object => {
      if (object instanceof Mesh) bounds.expandByObject(object);
    });
    if (bounds.isEmpty()) throw new ViewExportError("empty");
    const center = bounds.getCenter(new Vector3());
    const extent = Math.max(...bounds.getSize(new Vector3()).toArray(), 0.01);
    const showTable = photoShowsWholeModel(bounds, camera);
    renderer = new WebGLRenderer({ antialias: true, alpha: false });
    // Three normally only logs shader failures and can still return a blank PNG.
    // Never report a successful photograph if a device cannot compile its shaders.
    renderer.debug.onShaderError = (gl, _program, vertex, fragment) => {
      console.error("Photo export shader compilation failed",
        gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment));
      throw new ViewExportError("gpu");
    };
    if (Math.max(width, height) > renderer.capabilities.maxTextureSize) throw new ViewExportError("gpu");
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = SRGBColorSpace;
    // Keep catalog colors out of highlight-desaturation tone curves. The
    // diffuse light budget is bounded by PI, matching the physical BRDF's 1/PI.
    renderer.toneMapping = NoToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    scene.add(new HemisphereLight(0xe7eeff, 0x797265, PHOTO_LIGHTING.hemisphere));
    // A blurred, low-strength softbox reflection adds plastic sheen, not a
    // metallic HDR coat. Diffuse fill is controlled separately above.
    room = new RoomEnvironment();
    pmrem = new PMREMGenerator(renderer);
    environment = pmrem.fromScene(room, 0.08);
    scene.environment = environment.texture;
    model.traverse(object => {
      if (!(object instanceof Mesh)) return;
      const surfaces = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of surfaces) {
        if (material instanceof MeshPhysicalMaterial && material.transmission > 0) {
          // An explicit map uses the window's stronger material intensity rather
          // than the deliberately subdued scene intensity for rough opaque bricks.
          material.envMap = environment!.texture;
        }
      }
    });
    // Three uses scene intensity (not material.envMapIntensity) when the map
    // comes from scene.environment. Keep this fill below the direct light budget.
    scene.environmentIntensity = PHOTO_LIGHTING.environment;
    if (showTable) {
      wood = await createPhotoWoodTextures(Math.min(8, renderer.capabilities.getMaxAnisotropy()));
      checkCancelled();
    }
    const tableArea = options.photoFloor ?? { ...constructionArea(bounds), top: bounds.min.y - extent * 0.0002 };
    const tableThickness = Math.max(0.14, Math.min(tableArea.width, tableArea.depth) * 0.025);
    floor = new Mesh(wood
      ? new BoxGeometry(tableArea.width, tableThickness, tableArea.depth)
      : new PlaneGeometry(extent * 200, extent * 200),
      wood ? new MeshStandardMaterial({
        map: wood.color, normalMap: wood.normal, roughnessMap: wood.roughness,
        roughness: 0.85, metalness: 0, envMapIntensity: 0.15,
      }) : new ShadowMaterial({ opacity: 0.34 }));
    if (wood) {
      floor.position.set(tableArea.centerX, tableArea.top - tableThickness / 2, tableArea.centerZ);
    } else {
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(center.x, bounds.min.y - extent * 0.0002, center.z);
    }
    floor.receiveShadow = true;
    scene.add(floor);
    key = new DirectionalLight(0xfff0de, PHOTO_LIGHTING.key);
    // One dominant window-like source gives surfaces direction and depth.
    // A much weaker cool fill keeps the opposite side readable, not evenly lit.
    const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const front = camera.position.clone().sub(center).normalize();
    key.position.copy(center).addScaledVector(front, extent * 1.1)
      .addScaledVector(right, -extent * 1.5).add(new Vector3(0, extent * 1.2, 0));
    const fill = new DirectionalLight(0xd8e6ff, PHOTO_LIGHTING.fill);
    fill.position.copy(center).addScaledVector(front, extent * 2);
    fill.target.position.copy(center);
    scene.add(fill, fill.target);
    key.target.position.copy(center);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(Math.min(2048, renderer.capabilities.maxTextureSize));
    Object.assign(key.shadow.camera, {
      left: -extent, right: extent, top: extent, bottom: -extent,
      near: extent * 0.01, far: extent * 6,
    });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.normalBias = extent * 0.001;
    key.shadow.bias = -0.0003;
    key.shadow.radius = 4;
    scene.add(key, key.target);
    // Average a deterministic disk of light positions, approximating a studio
    // softbox without allocating many simultaneous shadow maps or model copies.
    const canvas = output = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new ViewExportError("gpu");
    const lightPosition = key.position.clone();
    const samples = 24;
    for (let index = 0; index < samples; index++) {
      options.onProgress?.({ phase: "photo", completed: index, total: samples });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkCancelled();
      const radius = Math.sqrt((index + 0.5) / samples) * extent * 0.18;
      const angle = index * Math.PI * (3 - Math.sqrt(5));
      key.position.copy(lightPosition).add(new Vector3(
        Math.cos(angle) * radius, 0, Math.sin(angle) * radius,
      ));
      renderer.render(scene, camera);
      if (renderer.getContext().isContextLost()) throw new ViewExportError("gpu");
      context.globalAlpha = 1 / (index + 1);
      // A small sRGB saturation lift restores catalog colors without tinting
      // neutral highlights or introducing the washed-out look of tone curves.
      context.filter = "saturate(1.08)";
      context.drawImage(renderer.domElement, 0, 0);
    }
    context.filter = "none";
    options.onProgress?.({ phase: "photo", completed: samples, total: samples });
    checkCancelled();
    // Calculate only the soft contact-occlusion mask at bounded resolution,
    // then multiply it over the full-resolution photograph. The 4K beauty image
    // stays sharp without allocating a full 4K post-processing pipeline.
    const aoScale = Math.min(1, 1536 / Math.max(width, height));
    const aoWidth = Math.max(1, Math.round(width * aoScale));
    const aoHeight = Math.max(1, Math.round(height * aoScale));
    occlusion = new SSAOPass(scene, camera, aoWidth, aoHeight, 32);
    occlusion.normalRenderTarget.texture.type = UnsignedByteType;
    occlusion.ssaoRenderTarget.texture.type = UnsignedByteType;
    occlusion.blurRenderTarget.texture.type = UnsignedByteType;
    occlusion.normalMaterial.side = DoubleSide;
    correctPhotoNormals(occlusion.normalMaterial);
    occlusion.kernelRadius = extent * 0.022;
    occlusion.minDistance = extent * 0.00008 / (camera.far - camera.near);
    occlusion.maxDistance = extent * 0.06 / (camera.far - camera.near);
    occlusion.output = SSAOPass.OUTPUT.Blur;
    occlusion.renderToScreen = true;
    renderer.setSize(aoWidth, aoHeight, false);
    // Keep the infinite tabletop out of the AO normal pass to avoid horizon
    // bands. Its contact shadow already comes from accumulated window light.
    floor.visible = false;
    const clearSurfaces: Mesh[] = [];
    model.traverseVisible(object => {
      if (!(object instanceof Mesh)) return;
      const surfaces = Array.isArray(object.material) ? object.material : [object.material];
      if (surfaces.every(material => material instanceof MeshPhysicalMaterial && material.transmission > 0)) {
        clearSurfaces.push(object);
      }
    });
    // SSAO has no transmission: treating a clear pane as an opaque normal/depth
    // surface would paint a matte occlusion mask over the view through it.
    for (const surface of clearSurfaces) surface.visible = false;
    // A texture background otherwise gets interpreted as surface normals by
    // the override-material pass, producing occlusion bands in empty scenery.
    scene.background = null;
    try {
      occlusion.render(renderer, undefined as never, undefined as never, 0, false);
    } finally {
      floor.visible = true;
      for (const surface of clearSurfaces) surface.visible = true;
      scene.background = backdrop;
    }
    if (renderer.getContext().isContextLost()) throw new ViewExportError("gpu");
    context.globalCompositeOperation = "multiply";
    context.globalAlpha = 0.4;
    context.drawImage(renderer.domElement, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new ViewExportError("gpu")), "image/png");
    });
    checkCancelled();
    requirePhotoExportAccess();
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    if (error instanceof ViewExportError) throw error;
    throw new ViewExportError("gpu");
  } finally {
    key?.shadow.dispose();
    occlusion?.dispose();
    occlusion?.ssaoMaterial.dispose();
    occlusion?.noiseTexture?.dispose();
    environment?.dispose();
    room?.dispose();
    pmrem?.dispose();
    floor?.geometry.dispose();
    floor?.material.dispose();
    wood?.dispose();
    dispose();
    backdrop?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    if (output) { output.width = 0; output.height = 0; }
  }
}
