import {
  Color, Material, MeshPhysicalMaterial, MeshStandardMaterial,
  type Texture,
} from "three";
import { configurePhotoBevel } from "./photo-bevel";
import { configurePhotoWear } from "./photo-wear";

export function correctPhotoNormals(material: Material): void {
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

/** Upgrade legacy Lambert plastic only; authored physical surfaces stay physical. */
export function photoMaterial(source: Material, bevel = false): MeshPhysicalMaterial {
  const appearance = source as MeshStandardMaterial;
  const physical = source instanceof MeshPhysicalMaterial;
  const standard = source instanceof MeshStandardMaterial;
  const clearPlastic = !standard && source.transparent && source.opacity > 0 && source.opacity < 1;
  const material = new MeshPhysicalMaterial();
  if (physical) material.copy(source);
  else if (standard) {
    MeshStandardMaterial.prototype.copy.call(material, source);
    material.defines = { STANDARD: "", PHYSICAL: "" };
  }
  else {
    Material.prototype.copy.call(material, source);
    // Copy the properties shared by Lambert/Phong and physical materials,
    // including data-map scales and channels. Textures remain source-owned.
    const from = source as unknown as Record<string, unknown>;
    const to = material as unknown as Record<string, unknown>;
    for (const name of [
      "map", "alphaMap", "aoMap", "aoMapIntensity", "lightMap", "lightMapIntensity",
      "bumpMap", "bumpScale", "normalMap", "normalMapType", "displacementMap",
      "displacementScale", "displacementBias", "emissiveMap", "emissiveIntensity",
    ]) if (from[name] !== undefined) to[name] = from[name];
    material.color.copy(appearance.color ?? new Color(0xffffff));
    if (appearance.emissive) material.emissive.copy(appearance.emissive);
    if (appearance.normalScale) material.normalScale.copy(appearance.normalScale);
    material.roughness = clearPlastic ? 0.025 : 0.37;
    material.metalness = 0;
    material.clearcoat = clearPlastic ? 0.3 : 0.02;
    material.clearcoatRoughness = clearPlastic ? 0.025 : 0.45;
    material.specularIntensity = clearPlastic ? 1 : 0.85;
    material.ior = clearPlastic ? 1.49 : 1.53;
    material.envMapIntensity = clearPlastic ? 0.65 : 0.2;
    if (clearPlastic) {
      material.opacity = 1;
      material.transparent = false;
      material.depthWrite = true;
      material.transmission = 1 - source.opacity * 0.12;
      material.thickness = 0;
    }
  }
  correctPhotoNormals(material);
  if (bevel) configurePhotoBevel(material);
  // Respect authored roughness/normal maps. Legacy ABS gets subtle, stable
  // microsurface variation, not diffuse recoloring or additional geometry.
  if (!standard && !clearPlastic) configurePhotoWear(material);
  return material;
}

/** Texture clones allow export-quality filtering without mutating editor state. */
export function photoTextureCopies(materials: Iterable<MeshPhysicalMaterial>, anisotropy: number) {
  const copies = new Map<Texture, Texture>();
  for (const material of materials) {
    const surface = material as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(surface)) {
      if (!name.toLowerCase().endsWith("map") || !value || !(value as Texture).isTexture) continue;
      const source = value as Texture;
      if (source.isRenderTargetTexture) continue;
      let texture = copies.get(source);
      if (!texture) {
        texture = source.clone();
        texture.anisotropy = Math.max(source.anisotropy, anisotropy);
        texture.needsUpdate = true;
        copies.set(source, texture);
      }
      surface[name] = texture;
    }
  }
  return () => { for (const texture of copies.values()) texture.dispose(); };
}
