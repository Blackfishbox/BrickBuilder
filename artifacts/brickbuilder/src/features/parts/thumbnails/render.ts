import { setInstructionCameraMirrorX } from "../../engine/instruction-camera";
import {
  AmbientLight, Box3, DirectionalLight, Group, Mesh, MeshLambertMaterial, OrthographicCamera, Scene, ShaderMaterial, Vector3, WebGLRenderer,
} from "three";
import { createImportedGroup, disposeImportedScene } from "../../engine/imported-scene";
import { setWideLineResolution } from "../../engine/wide-lines";
import type { ImportedModel } from "../../formats/types";
import { reuseGeometryCache } from "../../engine/ldraw-geometry";
import { THUMBNAIL_LIGHTING } from "../../engine/lighting";
import {
  PART_PREVIEW_DIRECTION, PRINT_PART_REFERENCE_VIEW_HEIGHT_LOCAL,
} from "./camera";
import { configureStudioEdges, configureStudioPartLighting } from "../../instructions/studio-edges";

let renderer: WebGLRenderer | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let unavailableUntil = 0;
const DEFAULT_RENDER_SIZE = { width: 160, height: 120 };

function releaseRenderer() {
  renderer?.dispose();
  renderer?.forceContextLoss();
  renderer = undefined;
}

/** Keep screen-space part edges at the thumbnail's real pixel dimensions. */
export function configureThumbnailEdges(root: Group, width: number, height: number): void {
  root.traverse(object => {
    if (!(object instanceof Mesh) || !object.userData.isWideEdgeMesh ||
      !(object.material instanceof ShaderMaterial)) return;
    object.material.uniforms.lineWidth.value = 1;
    setWideLineResolution(object.material, width, height);
  });
  configureStudioEdges(root, width, height);
}

/** Fit the projected box, rather than a sphere that wastes print-resolution pixels. */
export function fitThumbnailCamera(
  camera: OrthographicCamera, bounds: Box3, width: number, height: number, minimumViewHeight = 0,
): void {
  camera.updateMatrixWorld(true);
  const projected = bounds.clone().applyMatrix4(camera.matrixWorldInverse);
  const extent = projected.getSize(new Vector3());
  const center = projected.getCenter(new Vector3());
  const halfHeight = Math.max(extent.y, extent.x * height / width, minimumViewHeight) * 0.52;
  const halfWidth = halfHeight * width / height;
  camera.left = center.x - halfWidth;
  camera.right = center.x + halfWidth;
  camera.top = center.y + halfHeight;
  camera.bottom = center.y - halfHeight;
  camera.updateProjectionMatrix();
}

/** Print-scale edges must remain visible after antialiasing and PDF downsampling. */
export function configurePrintThumbnail(root: Group, width: number, height: number): void {
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    if (object.userData.isWideEdgeMesh && object.material instanceof ShaderMaterial) {
      object.material.uniforms.lineWidth.value = Math.max(3, Math.min(width, height) / 120);
    }
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!(material instanceof MeshLambertMaterial)) continue;
      material.polygonOffset = true;
      material.polygonOffsetFactor = 2;
      material.polygonOffsetUnits = 2;
    }
  });
}

export function createThumbnailCamera(radius: number, width: number, height: number): OrthographicCamera {
  const viewHeight = radius * 2.22;
  const viewWidth = viewHeight * width / height;
  return new OrthographicCamera(
    -viewWidth / 2, viewWidth / 2, viewHeight / 2, -viewHeight / 2, radius * 0.01, radius * 12,
  );
}

/** A single detached canvas, never a WebGL context for each library row. */
export function renderThumbnail(
  model: ImportedModel, colorCode: string,
  configureEdges: (root: Group, width: number, height: number) => void = configureThumbnailEdges,
  size = DEFAULT_RENDER_SIZE,
  studio = false,
  preservePrintScale = false,
): string {
  if (idle) clearTimeout(idle);
  if (Date.now() < unavailableUntil) throw new Error("3D-Vorschau derzeit nicht verfügbar.");
  try {
    if (!renderer) {
      renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: "low-power" });
      renderer.setPixelRatio(1);
      renderer.setClearColor(0xffffff, 0);
    }
    renderer.setSize(size.width, size.height);
    const colored = { ...model, instances: model.instances.map(instance => ({ ...instance, colorCode })) };
    reuseGeometryCache(model, colored);
    const group = createImportedGroup(colored);
    try {
      if (studio) configureStudioPartLighting(group);
      configureEdges(group, size.width, size.height);
      const bounds = new Box3().setFromObject(group);
      if (bounds.isEmpty()) throw new Error("Keine Vorschaugeometrie.");
      const center = bounds.getCenter(new Vector3());
      const modelSize = bounds.getSize(new Vector3());
      const radius = modelSize.length() / 2;
      if (!Number.isFinite(radius) || radius <= 0) throw new Error("Ungültige Vorschaugeometrie.");
      // createImportedGroup applies worldMatrix: rendered bounds are in studs, not LDU.
      const minimumViewHeight = preservePrintScale ? PRINT_PART_REFERENCE_VIEW_HEIGHT_LOCAL : 0;
      const cameraRadius = Math.max(radius, minimumViewHeight / 2.22);
      const camera = createThumbnailCamera(cameraRadius, size.width, size.height);
      camera.position.copy(center).add(new Vector3(...PART_PREVIEW_DIRECTION).normalize().multiplyScalar(cameraRadius * 4));
      camera.lookAt(center);
      if (studio || preservePrintScale) {
        fitThumbnailCamera(camera, bounds, size.width, size.height, minimumViewHeight);
        // Source faces and edge quads share depths. Bias faces away so both
        // halves of the print-width edge survive, including stud rims.
        configurePrintThumbnail(group, size.width, size.height);
      }
      const scene = new Scene();
      scene.add(group, new AmbientLight(0xffffff, THUMBNAIL_LIGHTING.ambient));
      const light = new DirectionalLight(0xffffff, THUMBNAIL_LIGHTING.sun);
      light.position.copy(center).add(new Vector3(radius * 2, radius * 4, radius * 3));
      light.target.position.copy(center);
      scene.add(light, light.target);
      // LDraw's reflected Y axis and mixed BFC winding need illumination on
      // both sides of double-sided surfaces, otherwise studs look unshaded.
      const backLight = new DirectionalLight(0xffffff, THUMBNAIL_LIGHTING.sun);
      backLight.position.copy(center).add(new Vector3(-radius * 2, -radius * 4, -radius * 3));
      backLight.target.position.copy(center);
      scene.add(backLight, backLight.target);
      // Only double-sided LDraw materials and symmetric lights: mirroring the
      // projection is safe and shows the part as it really is.
      setInstructionCameraMirrorX(camera, true);
      renderer.render(scene, camera);
      if (renderer.getContext().isContextLost()) throw new Error("3D-Vorschau unterbrochen.");
      return renderer.domElement.toDataURL("image/png");
    } finally { disposeImportedScene(group); }
  } catch (error) {
    releaseRenderer();
    unavailableUntil = Date.now() + 15_000;
    throw error;
  } finally {
    // Opening the library must not leave an extra GPU context alive indefinitely.
    idle = setTimeout(releaseRenderer, 30_000);
  }
}
