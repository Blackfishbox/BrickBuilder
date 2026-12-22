import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, Vector3 } from "three";
import { expect, it } from "vitest";
import { configurePrintThumbnail, configureThumbnailEdges, createThumbnailCamera, fitThumbnailCamera } from "./render";
import { wideLineMaterial } from "../../engine/wide-lines";
import { createImportedGroup, disposeImportedScene } from "../../engine/imported-scene";
import { parseLDraw } from "../../formats/ldraw/parser";
import { PRINT_PART_REFERENCE_VIEW_HEIGHT_LOCAL, PART_PREVIEW_DIRECTION } from "./camera";

it("preserves part proportions for print-sized landscape and portrait thumbnails", () => {
  const defaultCamera = createThumbnailCamera(10, 160, 120);
  expect(defaultCamera.left).toBeCloseTo(-14.8);
  expect(defaultCamera.right).toBeCloseTo(14.8);
  expect(defaultCamera.top).toBeCloseTo(11.1);
  expect(defaultCamera.bottom).toBeCloseTo(-11.1);

  for (const [width, height] of [[768, 240], [240, 768]]) {
    const camera = createThumbnailCamera(10, width, height);
    expect((camera.right - camera.left) / width).toBeCloseTo((camera.top - camera.bottom) / height, 8);
  }
});

it("sizes screen-space part edges to the thumbnail canvas", () => {
  const root = new Group();
  const edge = new Mesh(new BoxGeometry(), wideLineMaterial());
  edge.userData.isWideEdgeMesh = true;
  root.add(edge);

  configureThumbnailEdges(root, 160, 120);

  const uniforms = edge.material.uniforms;
  expect(uniforms.resolution.value.toArray()).toEqual([160, 120]);
  expect(uniforms.lineWidth.value).toBe(1);
  expect(uniforms.pdfStudioEdges.value).toBe(true);
  expect(edge.material.fragmentShader).toContain("luminance < 0.26 ? vec3(1.0)");
});

it("does not alter ordinary part surfaces", () => {
  const root = new Group();
  const surface = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  root.add(surface);

  expect(() => configureThumbnailEdges(root, 160, 120)).not.toThrow();
});

it.each([[8, 1, 1], [1, 8, 1], [1, 1, 8]])("fills print thumbnails for elongated geometry %j", (x, y, z) => {
  const camera = createThumbnailCamera(10, 600, 300);
  camera.position.set(20, 30, 40);
  camera.lookAt(0, 0, 0);
  const bounds = new Box3(new Vector3(-x, -y, -z), new Vector3(x, y, z));
  fitThumbnailCamera(camera, bounds, 600, 300);
  const projected = bounds.clone().applyMatrix4(camera.matrixWorldInverse).getSize(new Vector3());
  const fill = Math.max(projected.x / (camera.right - camera.left), projected.y / (camera.top - camera.bottom));
  expect(fill).toBeCloseTo(1 / 1.04);
  expect((camera.right - camera.left) / (camera.top - camera.bottom)).toBeCloseTo(2);
});

it("keeps a shared print camera scale so smaller parts do not grow to brick size", () => {
  const bounds = [
    new Box3(new Vector3(-10, -8, -20), new Vector3(10, 8, 20)),
    new Box3(new Vector3(-10, -12, -20), new Vector3(10, 12, 20)),
  ];
  const projectedHeights = bounds.map(partBounds => {
    const camera = createThumbnailCamera(40, 200, 200);
    camera.position.set(56, 42, 64);
    camera.lookAt(0, 0, 0);
    fitThumbnailCamera(camera, partBounds, 200, 200, 80);
    return {
      viewHeight: camera.top - camera.bottom,
      partHeight: partBounds.clone().applyMatrix4(camera.matrixWorldInverse).getSize(new Vector3()).y,
    };
  });
  expect(projectedHeights[0].viewHeight).toBeCloseTo(projectedHeights[1].viewHeight);
  expect(projectedHeights[1].partHeight).toBeGreaterThan(projectedHeights[0].partHeight);
});

it("keeps print contours wide enough and prevents coincident faces from covering them", () => {
  const root = new Group();
  const surface = new Mesh(new BoxGeometry(), new MeshLambertMaterial());
  const edge = new Mesh(new BoxGeometry(), wideLineMaterial());
  edge.userData.isWideEdgeMesh = true;
  root.add(surface, edge);
  try {
    configureThumbnailEdges(root, 240, 180);
    configurePrintThumbnail(root, 240, 180);
    expect(edge.material.uniforms.lineWidth.value).toBe(3);
    expect(surface.material.polygonOffset).toBe(true);
    expect(surface.material.polygonOffsetFactor).toBe(2);
    expect(surface.material.polygonOffsetUnits).toBe(2);
    expect(edge.material.depthTest).toBe(true);
  } finally {
    surface.geometry.dispose(); surface.material.dispose();
    edge.geometry.dispose(); edge.material.dispose();
  }
});

it("keeps actual imported brick geometry readable at the shared stud-space print scale", () => {
  const source = "1 0 0 0 0 1 0 0 0 1 0 0 0 1 synthetic.dat";
  const model = {
    version: 1 as const, format: "ldr" as const, sourceName: "synthetic.ldr", sourceText: source,
    originalBytes: [], ...parseLDraw(source), legalDocuments: [],
    resources: {
      "parts/synthetic.dat": {
        path: "parts/synthetic.dat", source: "synthetic",
        content: "0 Synthetic brick\n4 16 -10 0 -20 10 0 -20 10 24 20 -10 24 20",
        license: "CC BY 4.0", authors: [], legalTextRefs: [],
      },
    },
  };
  model.instances.forEach(instance => { instance.part.status = "resolved"; });
  const root = createImportedGroup(model);
  try {
    const bounds = new Box3().setFromObject(root);
    bounds.getSize(new Vector3()).toArray().forEach((value, index) => {
      expect(value).toBeCloseTo([1, 1.2, 2][index], 6);
    });
    const camera = createThumbnailCamera(4, 240, 240);
    const center = bounds.getCenter(new Vector3());
    camera.position.copy(center).add(new Vector3(...PART_PREVIEW_DIRECTION).multiplyScalar(4));
    camera.lookAt(center);
    fitThumbnailCamera(camera, bounds, 240, 240, PRINT_PART_REFERENCE_VIEW_HEIGHT_LOCAL);
    const projected = bounds.clone().applyMatrix4(camera.matrixWorldInverse).getSize(new Vector3());
    expect(projected.y / (camera.top - camera.bottom)).toBeGreaterThan(0.35);
    expect(projected.y / (camera.top - camera.bottom)).toBeLessThan(0.9);
  } finally { disposeImportedScene(root); }
});
