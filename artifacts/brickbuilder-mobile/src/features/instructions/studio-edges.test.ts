import { expect, it } from "vitest";
import { BufferGeometry, Group, Mesh, MeshLambertMaterial } from "three";
import { wideLineMaterial } from "../engine/wide-lines";
import { configureStudioEdges, configureStudioPartLighting } from "./studio-edges";

it("lifts only dark imported surfaces through the Studio WebGL shader", () => {
  const material = new MeshLambertMaterial();
  const mesh = new Mesh(new BufferGeometry(), material);
  const root = new Group().add(mesh);
  try {
    configureStudioPartLighting(root);
    const shader = {
      uniforms: {},
      fragmentShader: "#include <common>\n#include <color_fragment>\n#include <colorspace_fragment>",
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.fragmentShader).toContain("uniform bool studioDarkPartLiftEnabled");
    expect(shader.fragmentShader).toContain("studioPartLuminance > 0.0");
    expect(shader.fragmentShader).toContain("studioPartLuminance < 0.08");
    expect(shader.fragmentShader).toContain("diffuseColor.rgb *= 1.45");
    expect(shader.fragmentShader.indexOf("studioPartLuminance"))
      .toBeGreaterThan(shader.fragmentShader.indexOf("#include <color_fragment>"));
    configureStudioPartLighting(root);
    expect(material.customProgramCacheKey()).toContain("studio-dark-part-lift-v1");
  } finally { material.dispose(); mesh.geometry.dispose(); }
});

it("inserts Studio contrast into the real edge shader before color output, only once", () => {
  const material = wideLineMaterial();
  const mesh = new Mesh(new BufferGeometry(), material);
  mesh.userData.isWideEdgeMesh = true;
  const root = new Group().add(mesh);
  try {
    configureStudioEdges(root, 2000, 1520);
    expect(material.fragmentShader).toContain("if (pdfStudioEdges)");
    expect(material.fragmentShader).toContain("luminance < 0.10 ? vec3(1.0) : vec3(0.002)");
    expect(material.fragmentShader.indexOf("if (pdfStudioEdges)"))
      .toBeLessThan(material.fragmentShader.indexOf("#include <colorspace_fragment>"));
    expect(material.uniforms.pdfStudioEdges.value).toBe(true);
    expect(material.uniforms.lineWidth.value).toBe(4);
    configureStudioEdges(root, 160, 120);
    expect(material.fragmentShader.match(/uniform bool pdfStudioEdges/g)).toHaveLength(1);
    expect(material.uniforms.lineWidth.value).toBe(1);
    configureStudioEdges(root, 160, 120, false);
    expect(material.uniforms.pdfStudioEdges.value).toBe(false);
  } finally { material.dispose(); mesh.geometry.dispose(); }
});
