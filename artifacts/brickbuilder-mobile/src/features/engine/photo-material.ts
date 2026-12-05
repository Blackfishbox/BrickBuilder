import {
  Color, Material, MeshPhysicalMaterial, MeshStandardMaterial,
  type Texture,
} from "three";
import { resolveColor } from "../formats/colors";
import { configurePhotoBevel } from "./photo-bevel";
import { configurePhotoSurfaceFilter } from "./photo-surface-filter";
import { configurePhotoWear, type PhotoWearSurfaceClass } from "./photo-wear";

export type PhotoSurfaceClass = PhotoWearSurfaceClass | "clear";

const CHROME_PATTERN = /\bchrome\b/i;
const METALLIC_PATTERN = /\b(?:metallic|metal)\b/i;
const PEARL_PATTERN = /\b(?:pearl|flat[ _]silver|speckle|glitter|opal)\b/i;
const RUBBER_PATTERN = /\brubber\b/i;
const MATTE_PATTERN = /\b(?:matte|canvas|modulex|fabric)\b/i;

/** Infer physical surface class from an LDraw color code without altering color values. */
export function classifyLdrawMaterial(colorCode?: string): PhotoSurfaceClass {
  if (!colorCode || colorCode === "16" || colorCode === "24") return "abs";
  const resolved = resolveColor(colorCode);
  if (!resolved) return "abs";
  if (resolved.alpha < 255) return "clear";
  const name = `${resolved.name} ${resolved.brickLinkName ?? ""}`.replace(/_/g, " ");
  if (CHROME_PATTERN.test(name)) return "chrome";
  if (METALLIC_PATTERN.test(name)) return "metallic";
  if (PEARL_PATTERN.test(name)) return "pearl";
  if (RUBBER_PATTERN.test(name)) return "rubber";
  if (MATTE_PATTERN.test(name)) return "matte";
  return "abs";
}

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

/** Upgrade legacy Lambert plastic with physically differentiated surfaces; authored physical materials stay physical. */
export function photoMaterial(
  source: Material,
  bevel = false,
  surfaceClass?: PhotoSurfaceClass,
): MeshPhysicalMaterial {
  const appearance = source as MeshStandardMaterial;
  const physical = source instanceof MeshPhysicalMaterial;
  const standard = source instanceof MeshStandardMaterial;
  const clearPlastic = !standard && (
    surfaceClass === "clear" || (source.transparent && source.opacity > 0 && source.opacity < 1)
  );
  const resolvedClass: PhotoSurfaceClass = clearPlastic ? "clear" : (surfaceClass ?? "abs");
  const material = new MeshPhysicalMaterial();
  if (physical) material.copy(source);
  else if (standard) {
    MeshStandardMaterial.prototype.copy.call(material, source);
    material.defines = { STANDARD: "", PHYSICAL: "" };
  } else {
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

    switch (resolvedClass) {
      case "clear":
        material.roughness = 0.028;
        material.metalness = 0;
        material.clearcoat = 0.35;
        material.clearcoatRoughness = 0.025;
        material.specularIntensity = 1;
        material.ior = 1.52;
        material.envMapIntensity = 0.95;
        material.opacity = 1;
        material.transparent = false;
        material.depthWrite = true;
        material.transmission = 1 - source.opacity * 0.12;
        material.thickness = 0.18;
        material.attenuationDistance = 2.0;
        material.attenuationColor.copy(material.color);
        break;
      case "chrome":
        material.roughness = 0.055;
        material.metalness = 0.96;
        material.clearcoat = 0.12;
        material.clearcoatRoughness = 0.03;
        material.specularIntensity = 1;
        material.ior = 1.5;
        material.envMapIntensity = 1.0;
        break;
      case "metallic":
        material.roughness = 0.21;
        material.metalness = 0.86;
        material.clearcoat = 0.22;
        material.clearcoatRoughness = 0.11;
        material.specularIntensity = 1;
        material.ior = 1.5;
        material.envMapIntensity = 0.9;
        break;
      case "pearl":
        material.roughness = 0.27;
        material.metalness = 0.38;
        material.clearcoat = 0.32;
        material.clearcoatRoughness = 0.16;
        material.specularIntensity = 0.95;
        material.ior = 1.53;
        material.envMapIntensity = 0.72;
        break;
      case "rubber":
        material.roughness = 0.8;
        material.metalness = 0;
        material.clearcoat = 0;
        material.clearcoatRoughness = 1;
        material.specularIntensity = 0.24;
        material.ior = 1.52;
        material.sheen = 0.16;
        material.sheenRoughness = 0.85;
        material.sheenColor.copy(material.color).lerp(new Color(0xffffff), 0.15);
        material.envMapIntensity = 0.35;
        break;
      case "matte":
        material.roughness = 0.62;
        material.metalness = 0;
        material.clearcoat = 0;
        material.clearcoatRoughness = 1;
        material.specularIntensity = 0.42;
        material.ior = 1.49;
        material.envMapIntensity = 0.4;
        break;
      case "abs":
      default:
        material.roughness = 0.23;
        material.metalness = 0;
        material.clearcoat = 0.18;
        material.clearcoatRoughness = 0.14;
        material.specularIntensity = 0.92;
        material.ior = 1.54;
        material.envMapIntensity = 0.42;
        break;
    }
  }
  correctPhotoNormals(material);
  if (bevel) configurePhotoBevel(material);
  // Respect authored roughness/normal maps. Legacy molded surfaces get subtle,
  // material-specific microsurface variation, not diffuse recoloring or geometry changes.
  if (!standard && resolvedClass !== "clear") configurePhotoWear(material, resolvedClass);
  configurePhotoSurfaceFilter(material);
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
