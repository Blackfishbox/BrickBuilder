import {
  Color, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, PlaneGeometry, Scene, BoxGeometry, WebGLRenderer,
} from "three";
import { expect, it } from "vitest";
import { EDITOR_DEFAULT_THETA, cameraGroundBasis } from "./camera-views";
import { DEFAULT_INSTRUCTION_PHI } from "./instruction-camera";
import { renderModelPreview } from "./model-preview";

async function pixelsOf(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  const center = (matches: (r: number, g: number, b: number) => boolean) => {
    let x = 0, y = 0, count = 0;
    for (let index = 0; index < width * height; index++) {
      const [r, g, b, a] = data.subarray(index * 4, index * 4 + 4);
      if (a < 250 || !matches(r, g, b)) continue;
      x += index % width; y += Math.floor(index / width); count++;
    }
    return { x: x / count / width, y: y / count / height, count };
  };
  return { data, width, height, center };
}

it("draws only the model, as the workspace shows it, and leaves the scene as it was", async () => {
  const renderer = new WebGLRenderer({ alpha: false });
  renderer.setSize(64, 64, false);
  renderer.setClearColor(0x123456, 1);
  const scene = new Scene();
  const background = new Color("#00ff00");
  scene.background = background;
  const box = (color: number, x: number, y: number, z: number) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color }));
    mesh.position.set(x, y, z);
    return mesh;
  };
  const { right } = cameraGroundBasis(EDITOR_DEFAULT_THETA, DEFAULT_INSTRUCTION_PHI);
  const model = new Group();
  model.add(box(0xff0000, right.x * 2, 0, right.z * 2), box(0x0000ff, -right.x * 2, 0, -right.z * 2), box(0xffff00, 0, 2, 0));
  const ground = new Mesh(new PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: 0xff00ff, side: 2 }));
  ground.position.y = -0.6;
  const alreadyHidden = new Group();
  alreadyHidden.visible = false;
  scene.add(model, ground, alreadyHidden, new HemisphereLight(), new DirectionalLight());

  const url = renderModelPreview(renderer, scene, [model])!;
  expect(url).toMatch(/^data:image\/(webp|png);base64,/);
  expect(url.length).toBeLessThan(12_000);
  const { data, width, height, center } = await pixelsOf(url);
  expect([width, height]).toEqual([192, 144]);
  expect(data[3]).toBe(0);
  const red = center((r, g, b) => r > 200 && g < 80 && b < 80);
  const blue = center((r, g, b) => b > 200 && r < 80 && g < 80);
  const yellow = center((r, g, b) => r > 200 && g > 200 && b < 80);
  expect(center((r, g, b) => r > 200 && b > 200 && g < 80).count).toBe(0);
  for (const { count } of [red, blue, yellow]) expect(count).toBeGreaterThan(300);
  expect(red.x).toBeGreaterThan(0.6);
  expect(blue.x).toBeLessThan(0.4);
  expect(yellow.y).toBeLessThan(red.y - 0.15);

  expect(scene.background).toBe(background);
  expect([model.visible, ground.visible, alreadyHidden.visible]).toEqual([true, true, false]);
  expect(renderer.getRenderTarget()).toBeNull();
  expect(renderer.getClearAlpha()).toBe(1);
  expect(renderModelPreview(renderer, scene, [new Group()])).toBeNull();
  renderer.dispose();
});
