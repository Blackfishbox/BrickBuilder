import { Euler, PerspectiveCamera, Quaternion, Vector3, type Camera, type OrthographicCamera } from "three";

export const DEFAULT_INSTRUCTION_THETA = 0.72;
export const DEFAULT_INSTRUCTION_PHI = 0.93;

/**
 * The world is the LDraw model with only Y negated, i.e. its mirror image.
 * Every picture shown to the user therefore has to be reflected horizontally.
 */
export function refreshProjection(camera: PerspectiveCamera | OrthographicCamera): void {
  const mirrored = camera.projectionMatrix.elements[0] < 0;
  camera.updateProjectionMatrix();
  setInstructionCameraMirrorX(camera, mirrored);
}

/** Reflect clip-space X; camera.scale is intentionally ignored by Three.js cameras. */
export function setInstructionCameraMirrorX(camera: Camera, mirrored: boolean): void {
  const elements = camera.projectionMatrix.elements;
  const currentlyMirrored = elements[0] < 0;
  if (currentlyMirrored === mirrored) return;
  for (const index of [0, 4, 8, 12]) elements[index] *= -1;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

/** Turns orbit-camera directions into the rotated instruction view. */
export function instructionViewQuaternion(rotation: readonly [number, number, number]): Quaternion {
  const radians = rotation.map(angle => (angle % 360) * Math.PI / 180) as [number, number, number];
  return new Quaternion().setFromEuler(new Euler(...radians, "XYZ")).invert();
}

/** Inverse camera rotation gives the same model view as the PDF's XYZ pivot. */
export function applyInstructionCameraRotation(
  camera: PerspectiveCamera,
  target: Vector3,
  rotation?: readonly [number, number, number],
): void {
  camera.up.set(0, 1, 0);
  if (rotation) {
    const inverse = instructionViewQuaternion(rotation);
    camera.position.sub(target).applyQuaternion(inverse).add(target);
    camera.up.applyQuaternion(inverse);
  }
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
}

/**
 * Express an orbit camera plus its existing XYZ pivot as one equivalent
 * instruction rotation around the standard instruction camera.
 */
export function instructionRotationFromCameraPose(
  theta: number,
  phi: number,
  rotation?: readonly [number, number, number],
  referenceTheta = DEFAULT_INSTRUCTION_THETA,
  referencePhi = DEFAULT_INSTRUCTION_PHI,
): [number, number, number] {
  const orientation = (orbitTheta: number, orbitPhi: number, pivot?: readonly [number, number, number]) => {
    const camera = new PerspectiveCamera();
    const target = new Vector3();
    camera.position.set(
      Math.sin(orbitPhi) * Math.sin(orbitTheta),
      Math.cos(orbitPhi),
      Math.sin(orbitPhi) * Math.cos(orbitTheta),
    );
    camera.lookAt(target);
    applyInstructionCameraRotation(camera, target, pivot);
    return camera.quaternion.clone();
  };

  const reference = orientation(referenceTheta, referencePhi);
  const current = orientation(theta, phi, rotation);
  const combined = reference.multiply(current.invert());
  const angles = new Euler().setFromQuaternion(combined, "XYZ");
  return [angles.x, angles.y, angles.z].map(radians => {
    const degrees = radians * 180 / Math.PI;
    const normalized = ((degrees + 180) % 360 + 360) % 360 - 180;
    return Math.abs(normalized) < 0.000001 ? 0 : Number(normalized.toFixed(6));
  }) as [number, number, number];
}
