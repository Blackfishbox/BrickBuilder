import {
  BufferGeometry, Group, InstancedMesh, LineSegments, Material, Mesh, PCFShadowMap,
  SRGBColorSpace, WebGLRenderer,
} from "three";
import type { BrickType } from "../editor/model";
import { createLocalBrickGeometry } from "./local-brick-geometry";
import { disposeImportedScene } from "./imported-scene";
import type { GraphicsProfile } from "./builder-canvas-utils";

export const geometryCache = new Map<BrickType, BufferGeometry>();

export function brickGeometry(type: BrickType): BufferGeometry {
  const cached = geometryCache.get(type);
  if (cached) return cached;
  const merged = createLocalBrickGeometry(type);
  geometryCache.set(type, merged);
  return merged;
}

export function geometryCacheHas(geometry: InstancedMesh["geometry"]): boolean {
  return [...geometryCache.values()].some(cached => cached === geometry);
}

export function disposePlacementRoot(root: Mesh | Group): void {
  if (root instanceof Group) {
    disposeImportedScene(root);
    return;
  }
  root.traverse(child => {
    if (!(child instanceof Mesh) || child === root) return;
    disposeMaterial(child.material);
    child.geometry.dispose();
  });
  root.geometry.dispose();
  disposeMaterial(root.material);
}

export function disposeImported(root: Group): void {
  disposeImportedScene(root);
}

export function createViewportRenderer(profile: GraphicsProfile): WebGLRenderer | null {
  if (profile === "software") return null;
  const canvas = document.createElement("canvas");
  const standard = profile === "standard";
  try {
    const context = canvas.getContext("webgl2", {
      antialias: standard, alpha: false, powerPreference: standard ? "high-performance" : "default",
    });
    if (context) {
      const renderer = new WebGLRenderer({ canvas, context });
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.shadowMap.enabled = standard;
      renderer.shadowMap.type = PCFShadowMap;
      return renderer;
    }
  } catch (error) {
    console.warn("Failed to initialize the builder WebGL renderer.", error);
  }
  return null;
}

export function setRendererSize(
  renderer: WebGLRenderer | { setSize(width: number, height: number): void },
  width: number,
  height: number,
): void {
  if (renderer instanceof WebGLRenderer) renderer.setSize(width, height, false);
  else renderer.setSize(width, height);
}

export function disposeMaterial(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const item of material) item.dispose();
  } else {
    material.dispose();
  }
}

export function disposeSceneObjects(scene: Group | { traverse(callback: (object: unknown) => void): void }): void {
  scene.traverse(object => {
    if (!(object instanceof InstancedMesh || object instanceof Mesh || object instanceof LineSegments)) return;
    if (object instanceof InstancedMesh) object.dispose();
    if (object instanceof Mesh) {
      disposeMaterial(object.material);
      if (!geometryCacheHas(object.geometry)) object.geometry.dispose();
    } else {
      disposeMaterial(object.material);
      object.geometry.dispose();
    }
  });
}
