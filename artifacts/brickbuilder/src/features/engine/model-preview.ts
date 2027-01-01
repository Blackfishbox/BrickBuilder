import {
  Box3, InstancedMesh, Light, type Object3D, PerspectiveCamera, type Scene, SRGBColorSpace, WebGLRenderer, WebGLRenderTarget,
} from "three";
import { fitBoundsToView } from "./builder-canvas-utils";
import { EDITOR_DEFAULT_THETA } from "./camera-views";
import { DEFAULT_INSTRUCTION_PHI } from "./instruction-camera";

/** Small image of the whole model as a data URL; null for an empty model, undefined while none can be drawn. */
export type ModelPreviewer = () => string | null | undefined;

const WIDTH = 192;
const HEIGHT = 144;

/**
 * Draws the shown model once more, small and without the workspace around it. The
 * renderer of the canvas is reused: a second one would cost graphics memory.
 */
export function renderModelPreview(renderer: WebGLRenderer, scene: Scene, roots: readonly Object3D[]): string | null {
  const bounds = new Box3();
  for (const root of roots) {
    // Moved parts leave the remembered box of their mesh behind.
    root.traverse(object => { if (object instanceof InstancedMesh) object.boundingBox = null; });
    bounds.union(new Box3().setFromObject(root));
  }
  if (bounds.isEmpty()) return null;
  const camera = new PerspectiveCamera(36, WIDTH / HEIGHT, 0.1, 2000);
  fitBoundsToView(camera, bounds, {
    target: bounds.min.clone(), distance: 1, theta: EDITOR_DEFAULT_THETA, phi: DEFAULT_INSTRUCTION_PHI,
  });
  camera.updateMatrixWorld(true);

  const hidden = scene.children.filter(child => child.visible && !roots.includes(child) && !(child instanceof Light) &&
    !child.getObjectByProperty("isLight", true));
  const { background } = scene;
  const previousTarget = renderer.getRenderTarget();
  const previousAlpha = renderer.getClearAlpha();
  const target = new WebGLRenderTarget(WIDTH, HEIGHT, { samples: 4, colorSpace: SRGBColorSpace });
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  try {
    for (const child of hidden) child.visible = false;
    scene.background = null;
    renderer.setClearAlpha(0);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, WIDTH, HEIGHT, pixels);
  } finally {
    renderer.setRenderTarget(previousTarget);
    renderer.setClearAlpha(previousAlpha);
    scene.background = background;
    for (const child of hidden) child.visible = true;
    target.dispose();
  }
  const output = document.createElement("canvas");
  output.width = WIDTH;
  output.height = HEIGHT;
  const context = output.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(WIDTH, HEIGHT);
  // WebGL rows run from bottom to top, and the workspace is shown mirrored from
  // left to right: together that is simply the reverse pixel order.
  const count = WIDTH * HEIGHT;
  const source = new Uint32Array(pixels.buffer), reversed = new Uint32Array(image.data.buffer);
  for (let index = 0; index < count; index++) reversed[index] = source[count - 1 - index];
  context.putImageData(image, 0, 0);
  return output.toDataURL("image/webp", 0.82);
}
