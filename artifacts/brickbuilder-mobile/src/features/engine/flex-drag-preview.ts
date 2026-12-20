import {
  CatmullRomCurve3,
  Mesh,
  MeshStandardMaterial,
  type Scene,
  TubeGeometry,
  Vector3,
} from "three";
import type { Affine } from "../formats/types";
import { sampleFlexCurve } from "../flex/geometry";
import { FLEX_PRESETS } from "../flex/presets";
import type { FlexSpec } from "../flex/types";
import { worldMatrix } from "./ldraw-geometry";

/**
 * Lightweight Three.js tube preview rendered directly in the active scene while
 * dragging a 3D Flex anchor handle, avoiding full-model LDraw/React rebuilds on
 * every pointer-move frame.
 */
export class FlexDragPreview {
  private mesh: Mesh | null = null;
  private material: MeshStandardMaterial | null = null;

  constructor(private readonly scene: Scene) {}

  update(spec: FlexSpec, matrix: Affine, colorHex: string, offsetY: number): boolean {
    const samples = sampleFlexCurve(spec, 28);
    if (samples.length < 2) {
      this.clear();
      return false;
    }
    const wm = worldMatrix(matrix);
    const points = samples.map(sample => {
      const p = sample.clone().applyMatrix4(wm);
      p.y += offsetY;
      return p;
    });
    const preset = FLEX_PRESETS[spec.profile];
    const radiusStuds = Math.max(0.06, preset.radiusLdu / 20);
    const curve = new CatmullRomCurve3(points, false, "centripetal");
    const geometry = new TubeGeometry(curve, Math.max(16, samples.length), radiusStuds, 8, false);

    if (!this.material) {
      this.material = new MeshStandardMaterial({
        color: colorHex,
        roughness: 0.45,
        metalness: 0.08,
      });
    } else {
      this.material.color.set(colorHex);
    }

    if (!this.mesh) {
      this.mesh = new Mesh(geometry, this.material);
      this.mesh.name = "flex-drag-preview";
      this.mesh.renderOrder = 4;
      this.scene.add(this.mesh);
    } else {
      this.mesh.geometry.dispose();
      this.mesh.geometry = geometry;
      this.mesh.visible = true;
    }
    return true;
  }

  clear(): void {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
  }

  dispose(): void {
    this.clear();
    if (this.material) {
      this.material.dispose();
      this.material = null;
    }
  }
}
