import {
  BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, PerspectiveCamera,
  PlaneGeometry, Scene, ShadowMaterial, Vector3, WebGLRenderer,
} from "three";
import { createPhotoOcclusion } from "./photo-occlusion";
import { photoMemoryPlan } from "./photo-view-export";

interface PhotoAoBenchmarkScenario {
  name: "normal" | "large-tiled";
  width: number;
  height: number;
  sourceBytes: number;
  triangles: number;
}

export interface PhotoAoBenchmarkResult {
  name: PhotoAoBenchmarkScenario["name"];
  output: { width: number; height: number };
  tileSize: { width: number; height: number };
  tileCount: number;
  modelTriangles: number;
  aoTarget: { width: number; height: number };
  aoPeakGpuBytes: number;
  aoPeakGpuMiB: number;
  /** Wall time for normal, AO and bilateral-filter GPU passes, including GPU completion. */
  elapsedMs: number;
  warmupPasses: number;
}

const SCENARIOS: readonly PhotoAoBenchmarkScenario[] = [
  { name: "normal", width: 1920, height: 1080, sourceBytes: 2 * 1024 * 1024, triangles: 50_000 },
  { name: "large-tiled", width: 3840, height: 2160, sourceBytes: 24 * 1024 * 1024, triangles: 2_000_000 },
];

function createSyntheticScene(triangles: number, aspect: number) {
  const count = Math.ceil(triangles / 12);
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const group = new Group();
  const geometry = new BoxGeometry(2, 1, 1);
  const material = new MeshLambertMaterial({ color: 0xb84a36 });
  const bricks = new InstancedMesh(geometry, material, count);
  const matrix = new Matrix4();
  const centerX = (columns - 1) * 1.1 / 2;
  const centerZ = (rows - 1) * 1.1 / 2;
  for (let i = 0; i < count; i++) {
    const x = i % columns;
    const z = Math.floor(i / columns);
    matrix.makeTranslation(x * 1.1 - centerX, 0.5, z * 1.1 - centerZ);
    bricks.setMatrixAt(i, matrix);
  }
  bricks.instanceMatrix.needsUpdate = true;
  bricks.receiveShadow = true;
  group.add(bricks);

  const scene = new Scene();
  scene.add(group);
  const extent = Math.max(columns * 1.1, rows * 1.1);
  const floor = new Mesh(new PlaneGeometry(extent * 1.3, extent * 1.3), new ShadowMaterial());
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.01;
  floor.receiveShadow = true;
  scene.add(floor);
  const camera = new PerspectiveCamera(38, aspect, 0.1, extent * 6);
  camera.position.set(extent * 0.9, extent * 0.8, extent * 1.1);
  camera.lookAt(0, 0.5, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return {
    scene, camera, floor, extent,
    dispose: () => {
      geometry.dispose();
      material.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
    },
  };
}

/**
 * Run from the browser console in a development preview:
 * import("/src/features/engine/photo-occlusion-benchmark.ts")
 *   .then(({ runPhotoOcclusionBenchmark }) => runPhotoOcclusionBenchmark())
 *
 * The benchmark measures real WebGL AO work. Its GPU-memory estimate covers
 * AO attachments only, not the model, shadow map, beauty targets, or driver
 * allocation overhead. The large case uses the same AO pass as a tiled 4K export.
 */
export function runPhotoOcclusionBenchmark(): PhotoAoBenchmarkResult[] {
  const renderer = new WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
  const results: PhotoAoBenchmarkResult[] = [];
  try {
    const maxTextureSize = renderer.capabilities.maxTextureSize;
    const warmup = createSyntheticScene(12_000, 16 / 9);
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(128, 72, false);
      const warmupAo = createPhotoOcclusion(
        warmup.scene, warmup.camera, renderer, 128, 72, warmup.extent, warmup.floor, 128,
      );
      renderer.getContext().finish();
      warmupAo.dispose();
    } finally {
      warmup.dispose();
    }
    for (const scenario of SCENARIOS) {
      const plan = photoMemoryPlan(
        scenario.width, scenario.height, scenario.sourceBytes, scenario.triangles, maxTextureSize,
      );
      const fixture = createSyntheticScene(scenario.triangles, scenario.width / scenario.height);
      try {
        renderer.setPixelRatio(1);
        renderer.setSize(plan.tileWidth, plan.tileHeight, false);
        const started = performance.now();
        const occlusion = createPhotoOcclusion(
          fixture.scene, fixture.camera, renderer, scenario.width, scenario.height,
          fixture.extent, fixture.floor, plan.occlusionMaxEdge,
        );
        renderer.getContext().finish();
        const elapsedMs = performance.now() - started;
        occlusion.dispose();
        results.push({
          name: scenario.name,
          output: { width: scenario.width, height: scenario.height },
          tileSize: { width: plan.tileWidth, height: plan.tileHeight },
          tileCount: plan.tiles.length,
          modelTriangles: scenario.triangles,
          aoTarget: { width: plan.occlusionWidth, height: plan.occlusionHeight },
          aoPeakGpuBytes: plan.occlusionPeakGpuBytes,
          aoPeakGpuMiB: plan.occlusionPeakGpuBytes / (1024 * 1024),
          elapsedMs: Number(elapsedMs.toFixed(2)),
          warmupPasses: 1,
        });
      } finally {
        fixture.dispose();
      }
    }
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  console.info("Photo AO benchmark", JSON.stringify(results, null, 2));
  return results;
}
