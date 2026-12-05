import {
  Color, MeshLambertMaterial, MeshPhysicalMaterial, MeshStandardMaterial, SRGBColorSpace, Texture, Vector2,
} from "three";
import { describe, expect, it, vi } from "vitest";
import { photoMaterial, photoTextureCopies } from "./photo-material";
import { configurePhotoOcclusion } from "./photo-occlusion";

describe("physical photo material fidelity", () => {
  it("preserves authored metalness, roughness and all standard data maps", () => {
    const source = new MeshStandardMaterial({
      color: 0xaa7733, metalness: 0.95, roughness: 0.18,
      roughnessMap: new Texture(), metalnessMap: new Texture(), normalMap: new Texture(),
      bumpMap: new Texture(), displacementMap: new Texture(), aoMap: new Texture(),
      normalScale: new Vector2(0.4, 0.7), displacementScale: 0.015,
    });
    const copy = photoMaterial(source);
    expect(copy.defines).toHaveProperty("PHYSICAL");
    for (const key of ["metalness", "roughness", "roughnessMap", "metalnessMap", "normalMap",
      "bumpMap", "displacementMap", "aoMap", "displacementScale"] as const) expect(copy[key]).toBe(source[key]);
    expect(copy.normalScale.equals(source.normalScale)).toBe(true);
    expect(copy.normalScale).not.toBe(source.normalScale);
    expect(copy.color.equals(source.color)).toBe(true);
    const shader = { vertexShader: "", fragmentShader: "#include <roughnessmap_fragment>" };
    copy.onBeforeCompile(shader as never, {} as never);
    expect(shader.fragmentShader).not.toContain("photoWear");
  });

  it("preserves physical transmission, attenuation, coating and emissive properties", () => {
    const source = new MeshPhysicalMaterial({
      transmission: 0.8, thickness: 0.03, ior: 1.47, attenuationColor: new Color(0x88aa99),
      attenuationDistance: 4, clearcoat: 0.7, clearcoatRoughness: 0.08,
      specularIntensity: 0.93, emissive: 0x443311, emissiveIntensity: 0.3,
      transmissionMap: new Texture(), thicknessMap: new Texture(), clearcoatNormalMap: new Texture(),
    });
    const copy = photoMaterial(source);
    for (const key of ["transmission", "thickness", "ior", "attenuationDistance", "clearcoat",
      "clearcoatRoughness", "specularIntensity", "emissiveIntensity",
      "transmissionMap", "thicknessMap", "clearcoatNormalMap"] as const) expect(copy[key]).toBe(source[key]);
    expect(copy.attenuationColor.equals(source.attenuationColor)).toBe(true);
    expect(copy.emissive.equals(source.emissive)).toBe(true);
  });

  it("retains legacy normal, alpha, AO, emissive and bump maps", () => {
    const source = new MeshLambertMaterial({
      normalMap: new Texture(), alphaMap: new Texture(), aoMap: new Texture(),
      emissiveMap: new Texture(), bumpMap: new Texture(), bumpScale: 0.13,
      emissive: 0x123456, emissiveIntensity: 0.2, normalScale: new Vector2(0.3, 0.5),
    });
    const copy = photoMaterial(source);
    expect(copy.bumpScale).toBe(source.bumpScale);
    expect(copy.aoMap).toBe(source.aoMap);
    expect(copy.emissiveMap).toBe(source.emissiveMap);
    expect(copy.normalScale.equals(source.normalScale)).toBe(true);
    expect(copy.emissive.equals(source.emissive)).toBe(true);
  });

  it("improves filtering on owned texture copies without changing color spaces or source resources", () => {
    const texture = new Texture();
    texture.colorSpace = SRGBColorSpace;
    texture.repeat.set(2, 3);
    texture.channel = 1;
    const dispose = vi.spyOn(texture, "dispose");
    const a = photoMaterial(new MeshStandardMaterial({ map: texture }));
    const b = photoMaterial(new MeshPhysicalMaterial({ map: texture }));
    const cleanup = photoTextureCopies([a, b], 8);
    expect(a.map).toBe(b.map);
    expect(a.map).not.toBe(texture);
    expect(a.map?.anisotropy).toBe(8);
    expect(a.map?.colorSpace).toBe(SRGBColorSpace);
    expect(a.map?.repeat.toArray()).toEqual([2, 3]);
    expect(a.map?.channel).toBe(1);
    expect(texture.anisotropy).toBe(1);
    cleanup();
    expect(dispose).not.toHaveBeenCalled();
  });

  it("applies contact visibility only to indirect diffuse, preserving direct light and specular highlights", () => {
    const material = photoMaterial(new MeshLambertMaterial());
    configurePhotoOcclusion(material, new Texture(), 1200, 800);
    const shader = {
      uniforms: {},
      vertexShader: "#include <beginnormal_vertex>",
      fragmentShader: "#include <common>\n#include <aomap_fragment>",
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.fragmentShader).toContain("reflectedLight.indirectDiffuse *=");
    expect(shader.fragmentShader).not.toMatch(/\bdirectDiffuse\s*\*=/);
    expect(shader.fragmentShader).not.toMatch(/\bdirectSpecular\s*\*=/);
    expect(shader.fragmentShader).not.toContain("diffuseColor.rgb *=");
  });
});
