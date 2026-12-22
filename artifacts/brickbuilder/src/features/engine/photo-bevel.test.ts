import { BoxGeometry, BufferGeometry, Float32BufferAttribute, MeshLambertMaterial } from "three";
import { describe, expect, it } from "vitest";
import { addPhotoBevel, PHOTO_BEVEL_BUDGET } from "./photo-bevel";
import { photoMaterial } from "./photo-view-export";

describe("photographic molded-edge and wear shading", () => {
  it("adds narrow bevel lighting only at shared sharp edges, not triangle diagonals", () => {
    const geometry = new BoxGeometry(2, 1, 1).toNonIndexed();
    const originalPositions = geometry.getAttribute("position").array.slice();
    expect(addPhotoBevel(geometry, PHOTO_BEVEL_BUDGET)).toBe(36 * 48);
    const distances = geometry.getAttribute("photoEdgeDistance");
    const normals = [0, 1, 2].map(edge => geometry.getAttribute(`photoEdgeNormal${edge}`));
    let enabledEdges = 0, disabledEdges = 0;
    for (let base = 0; base < distances.count; base += 3) {
      for (let edge = 0; edge < 3; edge++) {
        const values = [0, 1, 2].map(vertex => distances.array[(base + vertex) * 3 + edge]);
        if (Math.max(...values) === 1_000_000) { disabledEdges++; continue; }
        enabledEdges++;
        expect(values.filter(value => value === 0)).toHaveLength(2);
        expect(values[edge]).toBeGreaterThan(1);
        const n = Array.from(normals[edge].array.slice(base * 3, base * 3 + 3));
        expect(Math.hypot(...n)).toBeCloseTo(1);
        expect(n.filter(value => Math.abs(value) > 0.5)).toHaveLength(2);
      }
    }
    expect(enabledEdges).toBe(24); // Each of twelve box edges has two neighbors.
    expect(disabledEdges).toBe(12); // Both sides of each coplanar diagonal.
    expect(geometry.getAttribute("position").array).toEqual(originalPositions);
    geometry.dispose();
  });

  it("keeps planar meshes and insufficient budgets free of optional GPU attributes", () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 1, 1, 0,
      0, 0, 0, 1, 1, 0, 0, 1, 0,
    ], 3));
    expect(addPhotoBevel(geometry, PHOTO_BEVEL_BUDGET)).toBe(0);
    const box = new BoxGeometry().toNonIndexed();
    expect(addPhotoBevel(box, 0)).toBe(0);
    expect(box.hasAttribute("photoEdgeDistance")).toBe(false);
    expect(geometry.hasAttribute("photoEdgeDistance")).toBe(false);
    geometry.dispose(); box.dispose();
  });

  it("marks open 3D brick boundary rims for edge seams without tilting normals", () => {
    // Open-bottom 3D wedge/corner (2 non-coplanar triangles sharing one crease plus open rims).
    const openBrick = new BufferGeometry();
    openBrick.setAttribute("position", new Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0, 0, 0, 0, 1, 0, 0, 0, 1,
    ], 3));
    expect(addPhotoBevel(openBrick, PHOTO_BEVEL_BUDGET)).toBe(6 * 48);
    const distances = openBrick.getAttribute("photoEdgeDistance");
    // Every edge of the 3D open corner has finite distance (shared crease + open boundary rims).
    for (let i = 0; i < distances.array.length; i++) {
      expect(distances.array[i]).toBeLessThan(1_000_000);
    }
    openBrick.dispose();
  });

  it("composes bevel normals, reflected-instance corrections and stable per-part wear", () => {
    const source = new MeshLambertMaterial({ color: 0x0055bb });
    const plain = photoMaterial(source);
    const beveled = photoMaterial(source, true);
    const shader = {
      vertexShader: "#include <common>\n#include <beginnormal_vertex>\n#include <defaultnormal_vertex>\n#include <project_vertex>",
      fragmentShader: "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_begin>\n#include <lights_fragment_maps>\n#include <aomap_fragment>",
    };
    beveled.onBeforeCompile(shader as never, {} as never);
    expect(shader.vertexShader).toContain("attribute vec3 photoEdgeDistance");
    expect(shader.vertexShader).toContain("determinant(im)");
    expect(shader.vertexShader).toContain("instanceMatrix * photoPartOrigin");
    expect(shader.vertexShader).toContain("photoPartOrigin = modelMatrix * photoPartOrigin");
    expect(shader.vertexShader).toContain("photoSurfacePoint.xyz - photoPartOrigin.xyz");
    expect(shader.fragmentShader).toContain("nonPerturbedNormal = normal");
    expect(shader.fragmentShader).toContain("photoMinEdge");
    expect(shader.fragmentShader).toContain("photoSeamVis");
    expect(shader.fragmentShader).toContain("photoRimBand");
    expect(shader.fragmentShader).toContain("fwidth(photoMinEdge)");
    expect(shader.fragmentShader).toContain("smoothstep(0.55, 0.95, seed)");
    expect(shader.fragmentShader).toContain("roughnessFactor = clamp");
    expect(shader.fragmentShader).not.toContain("diffuseColor.rgb *=");
    expect(shader.fragmentShader).toContain("photoWearNoise");
    expect(shader.fragmentShader).toContain("photoWearHash(key + 11.7)");
    expect(shader.fragmentShader).toContain("transformDirectionByInverseViewMatrix(normalize(vNormal), viewMatrix)");
    expect(shader.fragmentShader).toContain("vec3 photoWearPattern(vec3 worldNormal)");
    expect(shader.fragmentShader.match(/= photoWearPattern\(/g)).toHaveLength(1);
    expect(shader.fragmentShader).not.toContain("iblIrradiance *=");
    expect(shader.fragmentShader).not.toContain("uniform float time");
    expect(plain.customProgramCacheKey()).not.toBe(beveled.customProgramCacheKey());
    expect(plain.color.equals(source.color)).toBe(true);
    plain.dispose(); beveled.dispose(); source.dispose();
  });
});
