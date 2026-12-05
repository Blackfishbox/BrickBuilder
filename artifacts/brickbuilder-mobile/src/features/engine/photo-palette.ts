import { Box3, Color, InstancedMesh, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, SRGBColorSpace, Vector3 } from "three";

/** Only stage the model on a table when the current camera includes the whole build. */
export function photoShowsWholeModel(bounds: Box3, camera: PerspectiveCamera): boolean {
  if (bounds.isEmpty()) return false;
  camera.updateWorldMatrix(true, false);
  const point = new Vector3();
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        point.set(x, y, z).project(camera);
        if (!Number.isFinite(point.x + point.y + point.z) ||
          Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || Math.abs(point.z) > 1) return false;
      }
    }
  }
  return true;
}

/** Sample the actual visible plastic, including packed vertex and instance colors. */
export function photoBackdropHue(model: Object3D): number {
  const bins = new Float64Array(24);
  const color = new Color();
  const instance = new Color();
  const hsl = { h: 0, s: 0, l: 0 };
  model.traverseVisible(object => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    const vertices = object.geometry.getAttribute("color");
    const positions = object.geometry.getAttribute("position");
    const index = object.geometry.index;
    const elementCount = index?.count ?? positions?.count ?? 1;
    const count = object instanceof InstancedMesh ? object.count : 1;
    const instanceSamples = Math.min(count, 64);
    const vertexSamples = Math.min(elementCount, 32);
    for (let i = 0; i < instanceSamples; i++) {
      instance.setRGB(1, 1, 1);
      if (object instanceof InstancedMesh && object.instanceColor) {
        object.getColorAt(Math.floor(i * count / instanceSamples), instance);
      }
      for (let j = 0; j < vertexSamples; j++) {
        const offset = Math.floor(j * elementCount / vertexSamples);
        const vertex = index ? index.getX(offset) : offset;
        const group = materials.length > 1
          ? object.geometry.groups.find((group: { start: number; count: number; materialIndex?: number }) =>
            offset >= group.start && offset < group.start + group.count)
          : undefined;
        const materialIndex = group?.materialIndex ?? 0;
        const material = materials[materialIndex] as MeshStandardMaterial;
        if (!material?.visible || material.opacity === 0) continue;
        color.copy(material.color ?? new Color(0xffffff)).multiply(instance);
        if (material.vertexColors && vertices) {
          color.multiply(new Color().fromBufferAttribute(vertices, vertex));
        }
        color.getHSL(hsl, SRGBColorSpace);
        // White, black and gray do not have a meaningful complementary hue.
        const chroma = hsl.s * (1 - Math.abs(2 * hsl.l - 1));
        if (chroma < 0.04) continue;
        bins[Math.round(hsl.h * 24) % 24] += chroma * count *
          elementCount / (instanceSamples * vertexSamples);
      }
    }
  });
  let dominant = -1;
  for (let i = 0; i < bins.length; i++) {
    if (bins[i] > (dominant < 0 ? 0 : bins[dominant])) dominant = i;
  }
  // Quiet blue complements the warm wood when the model is entirely neutral.
  return dominant < 0 ? 0.59 : (dominant / 24 + 0.5) % 1;
}

export function photoBackdropColor(hue: number, lightness: number, saturation = 0.25): string {
  return new Color().setHSL(hue, saturation, lightness, SRGBColorSpace).getStyle();
}
