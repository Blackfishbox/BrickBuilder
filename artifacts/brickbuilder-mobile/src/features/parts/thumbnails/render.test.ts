import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, Vector3 } from "three";
import { expect, it } from "vitest";
import { configurePrintThumbnail, configureThumbnailEdges, createThumbnailCamera, fitThumbnailCamera } from "./render";
import { wideLineMaterial } from "../../engine/wide-lines";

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
