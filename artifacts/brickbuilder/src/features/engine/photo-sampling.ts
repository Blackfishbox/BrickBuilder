import { Box3, DirectionalLight, Matrix4, PerspectiveCamera, Vector2, Vector3 } from "three";

export const PHOTO_SAMPLES = 24;

/** Antithetic pairs keep both the light centroid and pixel footprint centered. */
export function photoSample(index: number, total = PHOTO_SAMPLES) {
  const pair = Math.floor(index / 2);
  const sign = index % 2 === 0 ? 1 : -1;
  const pairCount = Math.max(1, Math.floor(total / 2));
  const radius = Math.sqrt((pair + 0.5) / pairCount);
  const angle = pair * Math.PI * (3 - Math.sqrt(5));
  const radicalInverse = (value: number, base: number) => {
    let result = 0, weight = 1 / base;
    while (value > 0) {
      result += (value % base) * weight;
      value = Math.floor(value / base);
      weight /= base;
    }
    return result;
  };
  return {
    light: new Vector2(Math.cos(angle), Math.sin(angle)).multiplyScalar(radius * sign),
    pixel: new Vector2(radicalInverse(pair + 1, 2) - 0.5,
      radicalInverse(pair + 1, 3) - 0.5).multiplyScalar(sign),
  };
}

/** A private projection offset integrates the pixel, never refits the user's camera. */
export function photoSampleCamera(
  source: PerspectiveCamera, projection: Matrix4, pixel: Vector2, width: number, height: number,
): void {
  source.projectionMatrix.copy(projection);
  source.projectionMatrix.elements[8] += pixel.x * 2 / width;
  source.projectionMatrix.elements[9] += pixel.y * 2 / height;
  source.projectionMatrixInverse.copy(source.projectionMatrix).invert();
}

/** Fit the shadow depth range to the actual model, with room for the softbox disk. */
export function fitPhotoShadow(light: DirectionalLight, bounds: Box3, radius: number): void {
  light.target.updateMatrixWorld(true);
  light.updateMatrixWorld(true);
  light.shadow.updateMatrices(light);
  const view = light.shadow.camera.matrixWorldInverse;
  const lightBounds = bounds.clone().applyMatrix4(view);
  const camera = light.shadow.camera;
  const padding = Math.max(radius * 1.2, 0.001);
  camera.left = lightBounds.min.x - padding;
  camera.right = lightBounds.max.x + padding;
  camera.bottom = lightBounds.min.y - padding;
  camera.top = lightBounds.max.y + padding;
  camera.near = Math.max(0.001, -lightBounds.max.z - padding);
  camera.far = Math.max(camera.near + 0.01, -lightBounds.min.z + padding * 2);
  camera.updateProjectionMatrix();
  const texel = Math.max(camera.right - camera.left, camera.top - camera.bottom) / light.shadow.mapSize.x;
  light.shadow.normalBias = texel * 0.25;
  light.shadow.bias = -0.15 * texel / (camera.far - camera.near);
  light.shadow.radius = 1.25;
}

/** Sample a disk perpendicular to the key direction, not a horizontal ring. */
export function photoLightBasis(position: Vector3, target: Vector3) {
  const direction = target.clone().sub(position).normalize();
  const right = new Vector3().crossVectors(direction,
    Math.abs(direction.y) > 0.99 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)).normalize();
  return { right, up: new Vector3().crossVectors(right, direction).normalize() };
}
