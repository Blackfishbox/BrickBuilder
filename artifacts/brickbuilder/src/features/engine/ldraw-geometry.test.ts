import { Color, CylinderGeometry, Mesh, SRGBColorSpace } from "three";
import { describe, expect, it } from "vitest";
import { resolveColor } from "../formats/colors";
import type { ImportedModel } from "../formats/types";
import { compilePart, visibleEdgeData } from "./ldraw-geometry";
import { createImportedGroup, disposeImportedScene } from "./imported-scene";

describe("derived LDraw edge smoothing", () => {
  it("removes 16-sided stud facet seams while keeping the top and bottom rims", () => {
    const cylinder = new CylinderGeometry(0.27, 0.27, 0.16, 16);
    const flat = cylinder.toNonIndexed();
    try {
      const edges = visibleEdgeData([{
        colorCode: "16",
        positions: flat.getAttribute("position").array as Float32Array,
        normals: flat.getAttribute("normal").array as Float32Array,
        edges: new Float32Array(),
      }]);
      expect(edges.positions.length / 6).toBe(32);

      for (let offset = 0; offset < edges.positions.length; offset += 6) {
        const dx = Math.abs(edges.positions[offset] - edges.positions[offset + 3]);
        const dz = Math.abs(edges.positions[offset + 2] - edges.positions[offset + 5]);
        expect(dx + dz).toBeGreaterThan(0.01);
      }
    } finally {
      flat.dispose();
      cylinder.dispose();
    }
  });
});

it("inherits the part color through a nested color-24 edge subpart", () => {
  const model = {
    version: 1,
    format: "io",
    sourceName: "synthetic.io",
    originalBytes: [],
    sourceText: "",
    root: "synthetic-part.dat",
    sections: {},
    instances: [{
      id: "green-synthetic-part",
      reference: "synthetic-part.dat",
      colorCode: "2",
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      sourcePath: [],
      part: { ldrawId: "synthetic-part", status: "resolved" },
    }],
    issues: [],
    resources: {
      "parts/synthetic-part.dat": {
        content: "1 16 0 0 0 1 0 0 0 1 0 0 0 1 p/stud2a.dat",
      },
      "p/stud2a.dat": {
        content: "1 24 0 0 0 1 0 0 0 1 0 0 0 1 p/4-4edge.dat",
      },
      "p/4-4edge.dat": {
        content: "2 24 0 0 0 1 0 0",
      },
    },
    legalDocuments: [],
  } as ImportedModel;

  const inheritedSurfaces = compilePart(model, "synthetic-part.dat", "16");
  const inheritedEdges = visibleEdgeData(inheritedSurfaces);
  const greenSurfaces = compilePart(model, "synthetic-part.dat", "2");
  const greenEdges = visibleEdgeData(greenSurfaces);

  expect(inheritedEdges.positions).toHaveLength(6);
  expect(inheritedEdges.colorCodes).toEqual(["16"]);
  expect(greenEdges.colorCodes).toEqual(["2"]);
  expect([...inheritedSurfaces, ...greenSurfaces].some(surface => surface.colorCode === "24")).toBe(false);

  const scene = createImportedGroup(model);
  try {
    const edgeMesh = scene.children.find(object => object.userData.isWideEdgeMesh) as Mesh | undefined;
    expect(edgeMesh).toBeDefined();
    const geometry = edgeMesh!.geometry;
    expect(geometry.getAttribute("edgeUseInstanceColor").getX(0)).toBe(1);
    const expectedHex = new Color(resolveColor("2")!.hex).getHex(SRGBColorSpace);
    expect(Array.from(geometry.getAttribute("instanceEdgeColor").array)).toEqual([
      (expectedHex >> 16) & 0xff, (expectedHex >> 8) & 0xff, expectedHex & 0xff,
    ]);
  } finally {
    disposeImportedScene(scene);
  }
});
