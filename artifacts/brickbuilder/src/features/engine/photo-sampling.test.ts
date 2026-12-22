import { Box3, DirectionalLight, PerspectiveCamera, Vector2, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { fitPhotoShadow, photoLightBasis, photoSample, photoSampleCamera, PHOTO_SAMPLES } from "./photo-sampling";

describe("photographic sampling", () => {
  it("centers the light and pixel sample distributions exactly", () => {
    const light = new Vector2(), pixel = new Vector2();
    for (let i = 0; i < PHOTO_SAMPLES; i++) {
      const sample = photoSample(i);
      expect(sample.light.length()).toBeLessThanOrEqual(1);
      expect(Math.abs(sample.pixel.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(sample.pixel.y)).toBeLessThanOrEqual(0.5);
      light.add(sample.light); pixel.add(sample.pixel);
    }
    expect(light.length()).toBeLessThan(1e-12);
    expect(pixel.length()).toBeLessThan(1e-12);
  });
  it.each([8, 12, 16])("keeps reduced large-model sample count %s centered", total => {
    const light = new Vector2(), pixel = new Vector2();
    for (let i = 0; i < total; i++) {
      const sample = photoSample(i, total);
      expect(sample.light.length()).toBeLessThanOrEqual(1);
      light.add(sample.light); pixel.add(sample.pixel);
    }
    expect(light.length()).toBeLessThan(1e-12);
    expect(pixel.length()).toBeLessThan(1e-12);
  });
  it("uses a private subpixel projection without changing the camera pose, FOV or framing", () => {
    const camera = new PerspectiveCamera(37, 1.7, 0.2, 120);
    camera.position.set(4, 7, 9);
    camera.lookAt(1, 2, 0);
    camera.zoom = 1.3;
    camera.setViewOffset(2000, 1200, 200, 100, 1600, 1000);
    camera.updateProjectionMatrix();
    const original = camera.clone();
    const sampling = camera.clone();
    for (let i = 0; i < PHOTO_SAMPLES; i++) {
      photoSampleCamera(sampling, original.projectionMatrix, photoSample(i).pixel, 1600, 1000);
      expect(sampling.position.equals(original.position)).toBe(true);
      expect(sampling.quaternion.equals(original.quaternion)).toBe(true);
      expect(sampling.fov).toBe(original.fov);
      expect(sampling.zoom).toBe(original.zoom);
      expect(sampling.view).toEqual(original.view);
      expect(camera.projectionMatrix.equals(original.projectionMatrix)).toBe(true);
    }
  });
  it("orients the softbox disk perpendicular to its light direction, even overhead", () => {
    for (const position of [new Vector3(3, 7, 2), new Vector3(0, 7, 0)]) {
      const direction = position.clone().normalize();
      const { right, up } = photoLightBasis(position, new Vector3());
      expect(right.dot(direction)).toBeCloseTo(0);
      expect(up.dot(direction)).toBeCloseTo(0);
      expect(up.dot(right)).toBeCloseTo(0);
      expect(right.length()).toBeCloseTo(1);
    }
  });
  it.each([0.1, 1, 1000])("fits all model corners inside a scale-aware shadow frustum at scale %s", scale => {
    const light = new DirectionalLight();
    light.position.set(-5 * scale, 8 * scale, 5 * scale);
    light.shadow.mapSize.setScalar(2048);
    const bounds = new Box3(new Vector3(-scale, 0, -scale), new Vector3(scale, 3 * scale, scale));
    fitPhotoShadow(light, bounds, scale * 0.2);
    light.shadow.updateMatrices(light);
    const camera = light.shadow.camera;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const ndc = new Vector3(x, y, z).project(camera);
        expect(Math.abs(ndc.x)).toBeLessThan(1);
        expect(Math.abs(ndc.y)).toBeLessThan(1);
        expect(Math.abs(ndc.z)).toBeLessThan(1);
      }
    }
    expect(light.shadow.normalBias).toBeLessThan(scale * 0.002);
  });
});
