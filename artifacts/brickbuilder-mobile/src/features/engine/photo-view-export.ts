import {
  Box3, BufferGeometry, DirectionalLight, Group, HemisphereLight, Line, Material, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PCFShadowMap,
  NeutralToneMapping, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Points, Scene, ShadowMaterial, Sprite, SRGBColorSpace,
  Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ViewExportError, type ViewExportOptions } from "./view-export-job";
import { requirePhotoExportAccess } from "../premium/photo-export-access";
import { addPhotoBevel, PHOTO_BEVEL_BUDGET } from "./photo-bevel";
import { photoMaterial, photoTextureCopies } from "./photo-material";
export { correctPhotoNormals, photoMaterial } from "./photo-material";
import { createPhotoAccumulation } from "./photo-accumulation";
import { fitPhotoShadow, photoLightBasis, photoSample, photoSampleCamera, PHOTO_SAMPLES } from "./photo-sampling";
import { configurePhotoOcclusion, createPhotoOcclusion } from "./photo-occlusion";
import { createPhotoBackdrop } from "./photo-backdrop";
import { photoBackdropHue, photoShowsWholeModel } from "./photo-palette";
import { createPhotoTableGeometry, createPhotoWoodTextures } from "./photo-table";
import { constructionArea } from "./construction-floor";

/** Slightly brighter diffuse light keeps the photographed model readable without bleaching the backdrop. */
export const PHOTO_LIGHTING = {
  hemisphere: Math.PI * 0.23,
  key: Math.PI * 1.1,
  fill: Math.PI * 0.12,
  environment: 0.18,
} as const;

/** Smooth shallow facet joins, but retain molded corners and all source attributes. */
export function photoGeometry(source: BufferGeometry): BufferGeometry {
  const working = source.clone();
  // These are per-instance editor state, not per-vertex geometry; deindexing
  // them as vertices would both corrupt the data and waste export memory.
  for (const [name, attribute] of Object.entries(working.attributes)) {
    if ("isInstancedBufferAttribute" in attribute) working.deleteAttribute(name);
  }
  // Respect authored smooth/custom normals (and their tangent-space maps).
  // Only importer-style flat triangle normals need reconstruction.
  const position = source.getAttribute("position"), normal = source.getAttribute("normal");
  if (normal && position && normal.count === position.count) {
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
    const count = source.index?.count ?? position.count;
    for (let base = 0; base + 2 < count; base += 3) {
      const indices = [0, 1, 2].map(offset => source.index?.getX(base + offset) ?? base + offset);
      a.fromBufferAttribute(position, indices[0]);
      b.fromBufferAttribute(position, indices[1]);
      c.fromBufferAttribute(position, indices[2]);
      b.sub(a).cross(c.sub(a));
      if (b.lengthSq() < 1e-16) continue;
      b.normalize();
      if (indices.some(index => n.fromBufferAttribute(normal, index).normalize().dot(b) < 0.999)) {
        return working;
      }
    }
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
        object.castShadow = surfaces.some(material =>
          material.visible && material.opacity > 0 && !material.transparent && material.transmission === 0);
        object.receiveShadow = true;
      }
    });
    model.add(clone);
  }
  model.updateMatrixWorld(true);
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
  let occlusion: ReturnType<typeof createPhotoOcclusion> | undefined;
  let floor: Mesh<BufferGeometry, MeshStandardMaterial | ShadowMaterial> | undefined;
  let wood: Awaited<ReturnType<typeof createPhotoWoodTextures>> | undefined;
  let key: DirectionalLight | undefined;
  let output: HTMLCanvasElement | undefined;
  let accumulation: ReturnType<typeof createPhotoAccumulation> | undefined;
  let disposeTextures: (() => void) | undefined;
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
    renderer = new WebGLRenderer({ antialias: false, alpha: false });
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
    // Accumulate linear HDR first; apply the highlight shoulder and sRGB once.
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    accumulation = createPhotoAccumulation(renderer, width, height);
    const physicalMaterials = new Set<MeshPhysicalMaterial>();
    model.traverse(object => {
      if (object instanceof Mesh) for (const material of
        Array.isArray(object.material) ? object.material : [object.material]) {
        if (material instanceof MeshPhysicalMaterial) physicalMaterials.add(material);
      }
    });
    disposeTextures = photoTextureCopies(physicalMaterials, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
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
        if (material instanceof MeshPhysicalMaterial && material.transmission > 0 && !material.envMap) {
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
    floor = new Mesh(wood
      ? createPhotoTableGeometry(tableArea, camera)
      : new PlaneGeometry(extent * 200, extent * 200),
      wood ? new MeshStandardMaterial({
        map: wood.color, normalMap: wood.normal, roughnessMap: wood.roughness,
        roughness: 0.85, metalness: 0, envMapIntensity: 0.15,
      }) : new ShadowMaterial({ opacity: 0.34 }));
    if (!wood) {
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
    scene.add(key, key.target);
    const lightRadius = extent * 0.18;
    fitPhotoShadow(key, bounds, lightRadius);
    occlusion = createPhotoOcclusion(scene, camera, renderer, width, height, extent, floor);
    for (const material of physicalMaterials) {
      if (material.transmission === 0 && !material.transparent) {
        configurePhotoOcclusion(material, occlusion.texture, width, height);
      }
    }
    // Average a deterministic disk of light positions, approximating a studio
    // softbox without allocating many simultaneous shadow maps or model copies.
    const canvas = output = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new ViewExportError("gpu");
    const lightPosition = key.position.clone();
    const basis = photoLightBasis(lightPosition, center);
    const samplingCamera = camera.clone();
    const projection = camera.projectionMatrix.clone();
    const samples = PHOTO_SAMPLES;
    for (let index = 0; index < samples; index++) {
      options.onProgress?.({ phase: "photo", completed: index, total: samples });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkCancelled();
      const sample = photoSample(index);
      key.position.copy(lightPosition).addScaledVector(basis.right, sample.light.x * lightRadius)
        .addScaledVector(basis.up, sample.light.y * lightRadius);
      photoSampleCamera(samplingCamera, projection, sample.pixel, width, height);
      renderer.setRenderTarget(accumulation.sample);
      renderer.render(scene, samplingCamera);
      if (renderer.getContext().isContextLost()) throw new ViewExportError("gpu");
      accumulation.add(index);
    }
    accumulation.finish();
    context.drawImage(renderer.domElement, 0, 0);
    options.onProgress?.({ phase: "photo", completed: samples, total: samples });
    checkCancelled();
    if (renderer.getContext().isContextLost()) throw new ViewExportError("gpu");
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
    accumulation?.dispose();
    disposeTextures?.();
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
