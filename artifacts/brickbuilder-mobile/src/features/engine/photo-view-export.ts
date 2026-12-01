import {
  ACESFilmicToneMapping, Box3, Color, DirectionalLight, Group, Line, Material, Mesh,
  MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PCFShadowMap,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Points, Scene, Sprite, SRGBColorSpace,
  Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ViewExportError, type ViewExportOptions } from "./view-export-job";

/** Materials are export-owned; source colors, textures and instance colors stay intact. */
export function photoMaterial(source: Material): MeshPhysicalMaterial {
  const appearance = source as MeshStandardMaterial;
  return new MeshPhysicalMaterial({
    color: appearance.color?.clone() ?? new Color(0xffffff),
    map: appearance.map ?? null,
    normalMap: appearance.normalMap ?? null,
    alphaMap: appearance.alphaMap ?? null,
    vertexColors: source.vertexColors,
    side: source.side,
    opacity: source.opacity,
    transparent: source.transparent,
    alphaTest: source.alphaTest,
    depthWrite: source.depthWrite,
    roughness: 0.26,
    metalness: appearance.metalness ?? 0,
    clearcoat: 0.32,
    clearcoatRoughness: 0.2,
    ior: 1.46,
    envMapIntensity: 0.85,
  });
}

/** Clone only presentation state. Geometry and texture ownership stays with the editor. */
export function createPhotoModel(roots: readonly Object3D[]) {
  const model = new Group();
  const materials = new Map<Material, MeshPhysicalMaterial>();
  const convert = (source: Material) => {
    let material = materials.get(source);
    if (!material) { material = photoMaterial(source); materials.set(source, material); }
    return material;
  };
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    const clone = root.clone(true);
    clone.matrixAutoUpdate = false;
    clone.matrix.copy(root.matrixWorld);
    clone.traverse(object => {
      // Edge overlays, outlines and manipulation helpers are not physical objects.
      if (object instanceof Line || object instanceof Points || object instanceof Sprite) object.visible = false;
      if (object instanceof Mesh) {
        object.material = Array.isArray(object.material)
          ? object.material.map(convert) : convert(object.material);
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
    model.add(clone);
  }
  model.updateMatrixWorld(true);
  return { model, dispose: () => { for (const material of materials.values()) material.dispose(); } };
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
  const { model, dispose } = createPhotoModel(roots);
  const scene = new Scene();
  scene.background = new Color(0xf1f1f1);
  scene.add(model);
  let renderer: WebGLRenderer | undefined;
  let environment: ReturnType<PMREMGenerator["fromScene"]> | undefined;
  let room: RoomEnvironment | undefined;
  let pmrem: PMREMGenerator | undefined;
  let floor: Mesh<PlaneGeometry, MeshStandardMaterial> | undefined;
  let key: DirectionalLight | undefined;
  let output: HTMLCanvasElement | undefined;
  try {
    const bounds = new Box3();
    model.traverseVisible(object => {
      if (object instanceof Mesh) bounds.expandByObject(object);
    });
    if (bounds.isEmpty()) throw new ViewExportError("empty");
    const center = bounds.getCenter(new Vector3());
    const extent = Math.max(...bounds.getSize(new Vector3()).toArray(), 0.01);
    renderer = new WebGLRenderer({ antialias: true, alpha: false });
    if (Math.max(width, height) > renderer.capabilities.maxTextureSize) throw new ViewExportError("gpu");
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    room = new RoomEnvironment();
    pmrem = new PMREMGenerator(renderer);
    environment = pmrem.fromScene(room, 0.06);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.7;
    floor = new Mesh(new PlaneGeometry(extent * 200, extent * 200),
      new MeshStandardMaterial({ color: 0xf1f1f1, roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(center.x, bounds.min.y - extent * 0.0002, center.z);
    floor.receiveShadow = true;
    scene.add(floor);
    key = new DirectionalLight(0xffffff, 3);
    // A large neutral key light and the room's softboxes describe glossy plastic.
    key.position.copy(center).add(new Vector3(-0.8, 1.6, 1).multiplyScalar(extent));
    key.target.position.copy(center);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(Math.min(2048, renderer.capabilities.maxTextureSize));
    Object.assign(key.shadow.camera, {
      left: -extent, right: extent, top: extent, bottom: -extent,
      near: extent * 0.01, far: extent * 6,
    });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.normalBias = extent * 0.00015;
    key.shadow.bias = -0.00005;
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
    const samples = 16;
    for (let index = 0; index < samples; index++) {
      options.onProgress?.({ phase: "photo", completed: index, total: samples });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      checkCancelled();
      const radius = Math.sqrt((index + 0.5) / samples) * extent * 0.32;
      const angle = index * Math.PI * (3 - Math.sqrt(5));
      key.position.copy(lightPosition).add(new Vector3(
        Math.cos(angle) * radius, 0, Math.sin(angle) * radius,
      ));
      renderer.render(scene, camera);
      if (renderer.getContext().isContextLost()) throw new ViewExportError("gpu");
      context.globalAlpha = 1 / (index + 1);
      context.drawImage(renderer.domElement, 0, 0);
    }
    options.onProgress?.({ phase: "photo", completed: samples, total: samples });
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new ViewExportError("gpu")), "image/png");
    });
    checkCancelled();
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    if (error instanceof ViewExportError) throw error;
    throw new ViewExportError("gpu");
  } finally {
    key?.shadow.dispose();
    floor?.geometry.dispose();
    floor?.material.dispose();
    environment?.dispose();
    room?.dispose();
    pmrem?.dispose();
    dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    if (output) { output.width = 0; output.height = 0; }
  }
}
