import { Color, DirectionalLight, Group, LineBasicMaterial, LineSegments, Scene, WebGLRenderer, BufferGeometry, Float32BufferAttribute, HemisphereLight } from "three";
import { expect, it } from "vitest";
import { createEmptyDocument } from "../editor/model";
import { type ModelPreviewer, renderModelPreview } from "./model-preview";
import { drawProjectPreview } from "./project-preview";

async function visiblePixels(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let red = 0, count = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 250) continue;
    count++;
    if (data[index] > 90 && data[index + 1] < 70 && data[index + 2] < 70) red++;
  }
  return { red, count };
}

it("draws a project that is not open and releases everything again", async () => {
  const renderer = new WebGLRenderer();
  const scene = new Scene();
  scene.background = new Color("#00ff00");
  scene.add(new HemisphereLight(0xffffff, 0xffffff, 2), new DirectionalLight());
  const children = [...scene.children];
  const previewer: ModelPreviewer = {
    available: () => true, drawOpen: () => null,
    draw: root => { scene.add(root); try { return renderModelPreview(renderer, scene, [root]); } finally { scene.remove(root); } },
  };
  const project = createEmptyDocument("Turm");
  project.bricks = [0, 1, 2].map(level => ({
    id: `b${level}`, type: "brick-2x4", color: "#c91a09", x: 0, y: level * 1.2, z: 0, rotation: 0,
  }) as (typeof project.bricks)[number]);
  const { signal } = new AbortController();
  const first = await drawProjectPreview(previewer, project, signal);
  const { red, count } = await visiblePixels(first!);
  expect(count).toBeGreaterThan(2000);
  expect(red / count).toBeGreaterThan(0.5);
  const { geometries } = renderer.info.memory;
  for (let index = 0; index < 3; index++) await drawProjectPreview(previewer, project, signal);
  expect(renderer.info.memory.geometries).toBe(geometries);
  expect(scene.children).toEqual(children);

  expect(await drawProjectPreview(previewer, createEmptyDocument("Leer"), signal)).toBeNull();
  await expect(drawProjectPreview(previewer, project, AbortSignal.abort())).rejects.toThrow();
  renderer.dispose();
});

it("leaves out edges that are a whole pixel wide", () => {
  const renderer = new WebGLRenderer();
  const scene = new Scene();
  const model = new Group();
  const lines = new LineSegments(
    new BufferGeometry().setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 1, 1], 3)), new LineBasicMaterial());
  model.add(lines);
  scene.add(model);
  let drawn = 0;
  lines.onBeforeRender = () => { drawn++; };
  renderModelPreview(renderer, scene, [model]);
  expect(drawn).toBe(0);
  expect(lines.visible).toBe(true);
  renderer.dispose();
});
