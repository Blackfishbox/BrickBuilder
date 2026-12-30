import {
  Color, Mesh, MeshLambertMaterial, PerspectiveCamera, Scene, ShadowMaterial, Vector3,
  type WebGLRenderer,
} from "three";
import { describe, expect, it, vi } from "vitest";
import { createPhotoOcclusion } from "./photo-occlusion";

function createRenderer() {
  const previousTarget = { name: "previous-target" };
  const renderer = {
    autoClear: true,
    getRenderTarget: vi.fn(() => previousTarget as never),
    getClearColor: vi.fn((target: Color) => target.set(0x315271)),
    getClearAlpha: vi.fn(() => 0.4),
    setRenderTarget: vi.fn(),
    setClearColor: vi.fn(),
    clear: vi.fn(),
    render: vi.fn(),
  } as unknown as WebGLRenderer;
  return { renderer, previousTarget };
}

describe("photographic contact occlusion", () => {
  it("renders an AO texture, frees intermediate buffers, and restores renderer and scene state", () => {
    const scene = new Scene();
    scene.background = new Color("skyblue");
    const originalOverride = new MeshLambertMaterial();
    scene.overrideMaterial = originalOverride;
    const floor = new Mesh(undefined, new ShadowMaterial());
    const glass = new Mesh(undefined, new MeshLambertMaterial({ transparent: true, opacity: 0.5 }));
    const brick = new Mesh(undefined, new MeshLambertMaterial());
    scene.add(floor, glass, brick);
    const camera = new PerspectiveCamera(35, 4 / 3, 0.1, 100);
    camera.position.set(4, 3, 5);
    camera.lookAt(new Vector3());
    const { renderer, previousTarget } = createRenderer();

    const output = createPhotoOcclusion(
      scene, camera, renderer, 1200, 900, 20, floor, 600,
    );

    expect(output.texture).toBeDefined();
    expect(renderer.setRenderTarget).toHaveBeenCalledTimes(4);
    expect(renderer.setRenderTarget.mock.calls.at(-1)?.[0]).toBe(previousTarget);
    expect(renderer.render).toHaveBeenCalledTimes(3);
    expect(renderer.autoClear).toBe(true);
    expect(scene.background).toEqual(new Color("skyblue"));
    expect(scene.overrideMaterial).toBe(originalOverride);
    expect(floor.visible).toBe(true);
    expect(glass.visible).toBe(true);
    expect(brick.visible).toBe(true);
    expect(scene.overrideMaterial).not.toBeNull();

    output.dispose();
    output.dispose();
    originalOverride.dispose();
    floor.material.dispose();
    glass.material.dispose();
    brick.material.dispose();
  });

  it("restores scene and renderer state and releases targets when a render fails", () => {
    const scene = new Scene();
    const floor = new Mesh(undefined, new ShadowMaterial());
    const brick = new Mesh(undefined, new MeshLambertMaterial());
    scene.add(floor, brick);
    const background = new Color("orange");
    scene.background = background;
    const camera = new PerspectiveCamera(35, 1, 0.1, 100);
    const { renderer, previousTarget } = createRenderer();
    vi.mocked(renderer.render).mockImplementationOnce(() => {
      throw new Error("synthetic render failure");
    });

    expect(() => createPhotoOcclusion(scene, camera, renderer, 800, 600, 10, floor))
      .toThrow("synthetic render failure");
    expect(scene.background).toBe(background);
    expect(scene.overrideMaterial).toBeNull();
    expect(floor.visible).toBe(true);
    expect(brick.visible).toBe(true);
    expect(renderer.setRenderTarget.mock.calls.at(-1)?.[0]).toBe(previousTarget);
    expect(renderer.autoClear).toBe(true);

    floor.material.dispose();
    brick.material.dispose();
  });
});
