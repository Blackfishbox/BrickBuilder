import { BoxGeometry, Mesh, MeshLambertMaterial, MeshPhysicalMaterial, Scene, Texture } from "three";
import { describe, expect, it } from "vitest";
import { photoMaterial } from "./photo-material";
import { photoContactRadius, PHOTO_CONTACT_AO, PHOTO_CONTACT_BLUR } from "./photo-occlusion";

function compile(material: MeshPhysicalMaterial) {
  const shader = {
    uniforms: {},
    vertexShader: "#include <common>\n#include <project_vertex>",
    fragmentShader: "#include <common>\n#include <normal_fragment_maps>\n#include <lights_physical_fragment>",
  };
  material.onBeforeCompile(shader as never, {} as never);
  return shader.fragmentShader;
}

describe("photographic microsurface integration", () => {
  it("filters unresolved procedural slopes before the physical BRDF, without recoloring", () => {
    const material = photoMaterial(new MeshLambertMaterial());
    const shader = compile(material);
    expect(shader).toContain("photoWearGradient");
    expect(shader).not.toContain("const float eps");
    expect(shader).toContain("fwidth(vPhotoWearSurface.xyz");
    expect(shader).toContain("photoResolved * photoResolved");
    expect(shader.indexOf("photoVariance")).toBeLessThan(shader.indexOf("#include <lights_physical_fragment>"));
    expect(shader).not.toContain("diffuseColor.rgb *=");
  });

  it("integrates authored normal maps without modifying maps or adding procedural wear", () => {
    const source = new MeshPhysicalMaterial({ normalMap: new Texture(), roughness: 0.17 });
    const material = photoMaterial(source);
    const shader = compile(material);
    expect(material.normalMap).toBe(source.normalMap);
    expect(material.roughness).toBe(0.17);
    expect(shader).toContain("photoBaseDx");
    expect(shader).toContain("min(0.02, 2.0 * photoVariance)");
    expect(shader).not.toContain("photoWearGradient");
  });

  it("retains small contact radii in large builds and scales with the geometry", () => {
    for (const scale of [0.1, 1, 100]) {
      const scene = new Scene();
      const floor = new Mesh();
      const brick = new Mesh(new BoxGeometry(2, 1, 4));
      brick.scale.setScalar(scale);
      brick.receiveShadow = true;
      scene.add(brick, floor);
      expect(photoContactRadius(scene, 100 * scale, floor)).toBeCloseTo(0.25 * scale);
      brick.geometry.dispose();
    }
  });

  it("rejects cross-silhouette and cross-depth blur contributions and sharpens brick creases", () => {
    expect(PHOTO_CONTACT_BLUR).toContain("perspectiveDepthToViewZ");
    expect(PHOTO_CONTACT_BLUR).toContain("dot(normal, neighborNormal)");
    expect(PHOTO_CONTACT_BLUR).toContain("abs(neighborZ - viewZ)");
    expect(PHOTO_CONTACT_BLUR).toContain("depth >= 1.0");
    expect(PHOTO_CONTACT_BLUR).toContain("edgeNormalDiff");
    expect(PHOTO_CONTACT_BLUR).toContain("edgeDepthDiff");
    expect(PHOTO_CONTACT_BLUR).toContain("crease");
  });

  it("computes contact occlusion from reconstructed view-space samples", () => {
    expect(PHOTO_CONTACT_AO).toContain("cameraProjectionMatrixInverse * clipPosition");
    expect(PHOTO_CONTACT_AO).toContain("cameraProjectionMatrix * vec4(samplePosition, 1.0)");
    expect(PHOTO_CONTACT_AO).toContain("const int sampleCount = 16");
    expect(PHOTO_CONTACT_AO).toContain("observedPosition.z");
    expect(PHOTO_CONTACT_AO).toContain("contactRadius");
    expect(PHOTO_CONTACT_AO).toContain("if (depth >= 1.0)");
  });
});
