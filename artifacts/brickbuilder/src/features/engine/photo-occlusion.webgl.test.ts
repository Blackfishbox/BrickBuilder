import {
  Box3,
  BoxGeometry,
  Color,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshNormalMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  NoToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  WebGLRenderTarget,
  Vector3,
  WebGLRenderer,
  type Texture,
} from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { describe, expect, it } from "vitest";
import { createPhotoAccumulation } from "./photo-accumulation";
import {
  configurePhotoOcclusion,
  createPhotoOcclusion,
  photoOcclusionFootprint,
} from "./photo-occlusion";
import {
  applyPhotoTileViewOffset, photoMemoryPlan, setPhotoTileOcclusionOffset,
} from "./photo-view-export";
import {
  configurePhotoTableDepthOfField, createPhotoTableGeometry, createPhotoWoodTextures,
  PHOTO_TABLE_COLOR, photoTableFocusMetrics,
} from "./photo-table";
import { createPhotoEnvironment } from "./photo-environment";
import { photoLightBasis, photoSample, photoSampleCamera } from "./photo-sampling";

describe("photographic contact occlusion in browser WebGL", () => {
  it.each([
    { name: "clear", color: 0xd8ecff, opacity: 0.18, fov: 34 },
    { name: "tinted", color: 0x4d78b8, opacity: 0.42, fov: 38 },
  ])("keeps a touching-brick crease shaded through a $name window at $fov degrees", ({
    color,
    opacity,
    fov,
  }) => {
    const width = 144;
    const height = 96;
    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.toneMapping = NoToneMapping;

    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(8, 8), new ShadowMaterial());
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.8;
    scene.add(floor);

    const probeMaterial = new MeshPhysicalMaterial({ color: 0xffffff });
    const lowerBrick = new Mesh(new BoxGeometry(1.4, 0.8, 1), probeMaterial);
    lowerBrick.position.set(0, -0.4, 0);
    lowerBrick.receiveShadow = true;
    const upperBrick = new Mesh(new BoxGeometry(1, 0.8, 0.82), probeMaterial);
    upperBrick.position.set(0.15, 0.4, -0.08);
    upperBrick.receiveShadow = true;
    scene.add(lowerBrick, upperBrick);

    const windowMaterial = new MeshPhysicalMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      transmission: 0.5,
      roughness: 0.05,
    });
    const secondaryWindowMaterial = new MeshStandardMaterial({
      color,
      transparent: true,
      opacity: opacity * 0.8,
      depthWrite: false,
      roughness: 0.05,
    });
    const windowGeometry = new PlaneGeometry(2.2, 2);
    windowGeometry.addGroup(0, 3, 0);
    windowGeometry.addGroup(3, 3, 1);
    const windowPane = new Mesh(windowGeometry, [windowMaterial, secondaryWindowMaterial]);
    windowPane.position.set(0, 0, 0.72);
    scene.add(windowPane);

    const camera = new PerspectiveCamera(fov, width / height, 0.1, 20);
    camera.position.set(1.2, 1.15, 4.4);
    camera.lookAt(0.1, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const target = new WebGLRenderTarget(width, height);
    const aoReadbackTarget = new WebGLRenderTarget(width, height);
    const aoReadbackMaterial = new ShaderMaterial({
      uniforms: { tSource: { value: null } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tSource;
        varying vec2 vUv;
        void main() {
          float value = texture2D(tSource, vUv).r;
          gl_FragColor = vec4(vec3(value), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const aoReadbackQuad = new FullScreenQuad(aoReadbackMaterial);
    let output: ReturnType<typeof createPhotoOcclusion> | undefined;
    try {
      output = createPhotoOcclusion(scene, camera, renderer, width, height, 2, floor, width);
      const aoPixels = new Uint8Array(width * height * 4);
      aoReadbackMaterial.uniforms.tSource.value = output.texture;
      renderer.setRenderTarget(aoReadbackTarget);
      renderer.clear(true, false, false);
      aoReadbackQuad.render(renderer);
      renderer.readRenderTargetPixels(aoReadbackTarget, 0, 0, width, height, aoPixels);

      configurePhotoOcclusion(probeMaterial, output.texture, width, height, 1);
      const configuredCompile = probeMaterial.onBeforeCompile;
      probeMaterial.onBeforeCompile = (shader, webglRenderer) => {
        configuredCompile.call(probeMaterial, shader, webglRenderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          "gl_FragColor = vec4(vec3(photoContactRaw), 1.0);",
        );
      };

      const render = () => {
        renderer.setRenderTarget(target);
        renderer.clear(true, true, true);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        return pixels;
      };
      const sample = (pixels: Uint8Array, worldY: number) => {
        const projected = new Vector3(0.15, worldY, 0.33).project(camera);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * (width - 1));
        const centerY = Math.round((projected.y * 0.5 + 0.5) * (height - 1));
        const totals = [0, 0, 0];
        let count = 0;
        for (let y = centerY - 2; y <= centerY + 2; y++) {
          for (let x = centerX - 2; x <= centerX + 2; x++) {
            if (x < 0 || y < 0 || x >= width || y >= height) continue;
            const index = (y * width + x) * 4;
            for (let channel = 0; channel < 3; channel++) totals[channel] += pixels[index + channel];
            count++;
          }
        }
        return totals.map(total => total / count);
      };

      expect(windowPane.visible).toBe(true);
      const throughWindow = render();
      const panePixel = sample(throughWindow, 0.27);
      windowPane.visible = false;
      const withoutWindow = render();
      windowPane.visible = true;
      const barePixel = sample(withoutWindow, 0.27);
      expect(Math.max(...panePixel.map((value, channel) => Math.abs(value - barePixel[channel]))))
        .toBeGreaterThan(3);

      const sampleAo = (worldY: number) => {
        const projected = new Vector3(0.15, worldY, 0.33).project(camera);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * (width - 1));
        const centerY = Math.round((projected.y * 0.5 + 0.5) * (height - 1));
        let total = 0;
        let count = 0;
        for (let y = centerY - 2; y <= centerY + 2; y++) {
          for (let x = centerX - 2; x <= centerX + 2; x++) {
            if (x < 0 || y < 0 || x >= width || y >= height) continue;
            total += aoPixels[(y * width + x) * 4];
            count++;
          }
        }
        return total / count;
      };
      expect(sampleAo(0.27) - sampleAo(0.055)).toBeGreaterThan(8);
    } finally {
      output?.dispose();
      renderer.setRenderTarget(null);
      target.dispose();
      aoReadbackQuad.dispose();
      aoReadbackMaterial.dispose();
      aoReadbackTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });

  it("keeps AO brightness aligned across the uneven last photo column", () => {
    const width = 1025;
    const height = 769;
    const plan = photoMemoryPlan(width, height, 0, 0, 512);
    const columns = [...new Set(plan.tiles.map(tile => tile.x))];
    const lastColumn = plan.tiles.find(tile => tile.x === columns.at(-1));
    expect(columns.length).toBeGreaterThanOrEqual(3);
    expect(width % 2).toBe(1);
    expect(lastColumn?.width).toBeLessThan(plan.tileWidth);

    const canvas = document.createElement("canvas");
    const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: "low-power" });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.toneMapping = NoToneMapping;

    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(24, 8), new ShadowMaterial());
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.8;
    scene.add(floor);

    const lowerBrick = new Mesh(
      new BoxGeometry(1.4, 0.8, 1),
      new MeshPhysicalMaterial({ color: 0xb04030 }),
    );
    lowerBrick.position.set(0, -0.4, 0);
    lowerBrick.scale.x = 4;
    lowerBrick.receiveShadow = true;
    const upperBrick = new Mesh(
      new BoxGeometry(1, 0.8, 0.82),
      new MeshPhysicalMaterial({ color: 0x3060b0 }),
    );
    upperBrick.position.set(0.15, 0.4, -0.08);
    upperBrick.scale.x = 4;
    upperBrick.receiveShadow = true;
    scene.add(lowerBrick, upperBrick);

    const camera = new PerspectiveCamera(24, width / height, 0.1, 20);
    camera.position.set(1.35, 1.15, 4.73);
    const cameraTarget = new Vector3(0.15, 0, 0.33);
    camera.lookAt(cameraTarget);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    // Translate the camera parallel to its image plane without changing its
    // angle, placing the contact crease at the last interior column boundary.
    const cameraRight = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const contactPoint = new Vector3(0.15, 0.055, 0.33);
    const lastInteriorBoundary = [...new Set(plan.tiles.map(tile => tile.x))].at(-1)!;
    const focalPixels = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (let attempt = 0; attempt < 3; attempt++) {
      const projected = contactPoint.clone().project(camera);
      const currentX = (projected.x * 0.5 + 0.5) * (width - 1);
      const depth = contactPoint.distanceTo(camera.position);
      const worldShift = ((lastInteriorBoundary - currentX) * depth) / focalPixels;
      camera.position.addScaledVector(cameraRight, -worldShift);
      cameraTarget.addScaledVector(cameraRight, -worldShift);
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld(true);
    }

    const probeMaterial = new MeshPhysicalMaterial({ color: 0xffffff });
    lowerBrick.material = probeMaterial;
    upperBrick.material = probeMaterial;

    const readTarget = (target: WebGLRenderTarget) => {
      const pixels = new Uint8Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      return pixels;
    };
    const fullTarget = new WebGLRenderTarget(width, height);
    let output: ReturnType<typeof createPhotoOcclusion> | undefined;
    try {
      output = createPhotoOcclusion(
        scene, camera, renderer, width, height, 2, floor, plan.occlusionMaxEdge,
      );
      const tileOffset = new Vector2();
      configurePhotoOcclusion(probeMaterial, output.texture, width, height, 1, tileOffset);
      const configuredCompile = probeMaterial.onBeforeCompile;
      probeMaterial.onBeforeCompile = (shader, webglRenderer) => {
        configuredCompile.call(probeMaterial, shader, webglRenderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          "gl_FragColor = vec4(vec3(photoContactRaw), 1.0);",
        );
      };

      const renderFullFrame = () => {
        renderer.setRenderTarget(fullTarget);
        renderer.clear(true, true, true);
        renderer.render(scene, camera);
        return readTarget(fullTarget);
      };
      const fullPixels = renderFullFrame();
      const tiledPixels = new Uint8Array(fullPixels.length);
      const contact = contactPoint.clone().project(camera);
      const centerX = Math.round((contact.x * 0.5 + 0.5) * (width - 1));
      const centerY = Math.round((contact.y * 0.5 + 0.5) * (height - 1));
      expect(Math.abs(centerX - lastInteriorBoundary)).toBeLessThanOrEqual(5);

      for (const tile of plan.tiles) {
        renderer.setSize(tile.width, tile.height, false);
        const target = new WebGLRenderTarget(tile.width, tile.height);
        const tileCamera = camera.clone();
        try {
          applyPhotoTileViewOffset(tileCamera, camera, width, height, tile);
          setPhotoTileOcclusionOffset(tileOffset, height, tile);
          renderer.setRenderTarget(target);
          renderer.clear(true, true, true);
          renderer.render(scene, tileCamera);
          const pixels = readTarget(target);
          const bottomOriginOffset = height - (tile.y + tile.height);
          for (let y = 0; y < tile.height; y++) {
            const sourceStart = y * tile.width * 4;
            const destinationStart = ((bottomOriginOffset + y) * width + tile.x) * 4;
            tiledPixels.set(
              pixels.subarray(sourceStart, sourceStart + tile.width * 4),
              destinationStart,
            );
          }
        } finally {
          tileCamera.clearViewOffset();
          target.dispose();
        }
      }

      let maxBoundaryDifference = 0;
      let minFullBrightness = 255;
      let maxFullBrightness = 0;
      const sampleRegions = [
        { xStart: lastInteriorBoundary - 5, xEnd: lastInteriorBoundary + 4 },
        { xStart: width - 5, xEnd: width - 1 },
      ];
      let interiorBoundaryCoverage = 0;
      let rightEdgeCoverage = 0;
      for (const region of sampleRegions) {
        for (let y = Math.max(0, centerY - 8); y <= Math.min(height - 1, centerY + 8); y++) {
          for (let x = region.xStart; x <= region.xEnd; x++) {
            const index = (y * width + x) * 4;
            if (fullPixels[index + 3] > 0) {
              minFullBrightness = Math.min(minFullBrightness, fullPixels[index]);
              maxFullBrightness = Math.max(maxFullBrightness, fullPixels[index]);
            }
            if (region.xStart === lastInteriorBoundary - 5 && fullPixels[index + 3] > 0) {
              interiorBoundaryCoverage++;
            }
            if (region.xStart === width - 5 && fullPixels[(y * width + x) * 4] > 0) {
              rightEdgeCoverage++;
            }
            maxBoundaryDifference = Math.max(
              maxBoundaryDifference,
              Math.abs(fullPixels[index] - tiledPixels[index]),
            );
          }
        }
      }
      expect(interiorBoundaryCoverage).toBeGreaterThan(0);
      expect(rightEdgeCoverage).toBeGreaterThan(0);
      expect(maxFullBrightness - minFullBrightness).toBeGreaterThan(0);
      expect(maxBoundaryDifference).toBeLessThanOrEqual(3);
    } finally {
      output?.dispose();
      renderer.setRenderTarget(null);
      fullTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });

  it.each([
    {
      name: "narrow portrait at the final-row boundary",
      width: 1025, height: 1537, expectedRows: 4, edge: "row",
    },
    {
      name: "wide portrait at the final-row boundary",
      width: 1025, height: 1283, expectedRows: 3, edge: "row",
    },
    {
      name: "narrow portrait at the bottom edge",
      width: 1025, height: 1537, expectedRows: 4, edge: "bottom",
    },
    {
      name: "wide portrait at the bottom edge",
      width: 1025, height: 1283, expectedRows: 3, edge: "bottom",
    },
  ])("keeps touching-brick AO aligned through the short final row in a $name export", ({
    width,
    height,
    expectedRows,
    edge,
  }) => {
    const plan = photoMemoryPlan(width, height, 0, 0, 512);
    const rowStarts = [...new Set(plan.tiles.map(tile => tile.y))];
    const lastRow = plan.tiles.find(tile => tile.y === rowStarts.at(-1));
    expect(rowStarts).toHaveLength(expectedRows);
    expect(height % 2).toBe(1);
    expect(lastRow?.height).toBeLessThan(plan.tileHeight);

    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.toneMapping = NoToneMapping;

    const scene = new Scene();
    const floor = new Mesh(
      new PlaneGeometry(24, 8),
      new MeshPhysicalMaterial({ color: 0x8a6748, roughness: 0.86 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.8;
    scene.add(floor);

    const probeMaterial = new MeshPhysicalMaterial({ color: 0xffffff });
    const lowerBrick = new Mesh(new BoxGeometry(1.4, 0.8, 1), probeMaterial);
    lowerBrick.position.set(0, -0.4, 0);
    lowerBrick.scale.x = 4;
    lowerBrick.receiveShadow = true;
    const upperBrick = new Mesh(new BoxGeometry(1, 0.8, 0.82), probeMaterial);
    upperBrick.position.set(0.15, 0.4, -0.08);
    upperBrick.scale.x = 4;
    upperBrick.receiveShadow = true;
    scene.add(lowerBrick, upperBrick);

    const camera = new PerspectiveCamera(24, width / height, 0.1, 20);
    camera.position.set(1.35, 1.15, 4.73);
    const cameraTarget = new Vector3(0.15, 0, 0.33);
    camera.lookAt(cameraTarget);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const lastInteriorColumn = [...new Set(plan.tiles.map(tile => tile.x))].at(-1)!;
    const cameraRight = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const contactPoint = new Vector3(0.15, 0.055, 0.33);
    const focalPixels = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (let attempt = 0; attempt < 3; attempt++) {
      const projected = contactPoint.clone().project(camera);
      const currentX = (projected.x * 0.5 + 0.5) * (width - 1);
      const depth = contactPoint.distanceTo(camera.position);
      const worldShift = ((lastInteriorColumn - currentX) * depth) / focalPixels;
      camera.position.addScaledVector(cameraRight, -worldShift);
      cameraTarget.addScaledVector(cameraRight, -worldShift);
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld(true);
    }
    const cameraUp = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
    const targetY = edge === "row" ? height - (rowStarts.at(-1)! + 4) : 64;
    for (let attempt = 0; attempt < 4; attempt++) {
      const point = contactPoint.clone().project(camera);
      const projectedY = (point.y * 0.5 + 0.5) * (height - 1);
      const nextY = (
        contactPoint.clone().add(cameraUp).project(camera).y * 0.5 + 0.5
      ) * (height - 1);
      const pixelsPerWorldUnit = nextY - projectedY;
      const shift = (projectedY - targetY) / pixelsPerWorldUnit;
      camera.position.addScaledVector(cameraUp, shift);
      cameraTarget.addScaledVector(cameraUp, shift);
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld(true);
    }

    const fullTarget = new WebGLRenderTarget(width, height);
    let output: ReturnType<typeof createPhotoOcclusion> | undefined;
    const readTarget = (target: WebGLRenderTarget) => {
      const pixels = new Uint8Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      return pixels;
    };
    try {
      output = createPhotoOcclusion(
        scene, camera, renderer, width, height, 2, floor, plan.occlusionMaxEdge,
      );
      const tileOffset = new Vector2();
      configurePhotoOcclusion(probeMaterial, output.texture, width, height, 1, tileOffset);
      const configuredCompile = probeMaterial.onBeforeCompile;
      probeMaterial.onBeforeCompile = (shader, webglRenderer) => {
        configuredCompile.call(probeMaterial, shader, webglRenderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          "gl_FragColor = vec4(vec3(photoContactRaw), 1.0);",
        );
      };

      renderer.setRenderTarget(fullTarget);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      const fullPixels = readTarget(fullTarget);
      const tiledPixels = new Uint8Array(fullPixels.length);
      for (const tile of plan.tiles) {
        renderer.setSize(tile.width, tile.height, false);
        const tileTarget = new WebGLRenderTarget(tile.width, tile.height);
        const tileCamera = camera.clone();
        try {
          applyPhotoTileViewOffset(tileCamera, camera, width, height, tile);
          setPhotoTileOcclusionOffset(tileOffset, height, tile);
          renderer.setRenderTarget(tileTarget);
          renderer.clear(true, true, true);
          renderer.render(scene, tileCamera);
          const pixels = readTarget(tileTarget);
          const bottomOriginOffset = height - (tile.y + tile.height);
          for (let y = 0; y < tile.height; y++) {
            const sourceStart = y * tile.width * 4;
            const destinationStart = ((bottomOriginOffset + y) * width + tile.x) * 4;
            tiledPixels.set(
              pixels.subarray(sourceStart, sourceStart + tile.width * 4),
              destinationStart,
            );
          }
        } finally {
          tileCamera.clearViewOffset();
          tileTarget.dispose();
        }
      }

      const sampleContactRegion = (point: Vector3) => {
        const projected = point.clone().project(camera);
        const centerY = Math.round((projected.y * 0.5 + 0.5) * (height - 1));
        let minBrightness = 255;
        let maxBrightness = 0;
        let coverage = 0;
        let maxDifference = 0;
        const regions = [
          { xStart: lastInteriorColumn - 5, xEnd: lastInteriorColumn + 4 },
          { xStart: width - 5, xEnd: width - 1 },
        ];
        for (const region of regions) {
          for (let y = Math.max(0, centerY - 32); y <= Math.min(height - 1, centerY + 32); y++) {
            for (let x = region.xStart; x <= region.xEnd; x++) {
              const index = (y * width + x) * 4;
              if (fullPixels[index + 3] > 0) {
                minBrightness = Math.min(minBrightness, fullPixels[index]);
                maxBrightness = Math.max(maxBrightness, fullPixels[index]);
                coverage++;
              }
              maxDifference = Math.max(
                maxDifference,
                Math.abs(fullPixels[index] - tiledPixels[index]),
              );
            }
          }
        }
        return { minBrightness, maxBrightness, coverage, maxDifference, centerY };
      };

      const region = sampleContactRegion(contactPoint);
      expect(Math.abs(region.centerY - targetY), `${edge} edge row placement`)
        .toBeLessThanOrEqual(1);
      expect(region.coverage, `${edge} edge contact coverage`).toBeGreaterThan(0);
      expect(region.maxBrightness - region.minBrightness, `${edge} edge AO contrast`)
        .toBeGreaterThan(0);
      expect(region.maxDifference, `${edge} edge tiled AO mismatch`).toBeLessThanOrEqual(3);
    } finally {
      output?.dispose();
      renderer.setRenderTarget(null);
      fullTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });

  it("keeps mapped oak grain and highlights continuous across beauty-render tile edges", async () => {
    const width = 513;
    const height = 385;
    const plan = photoMemoryPlan(width, height, 0, 0, 256);
    const columnStarts = [...new Set(plan.tiles.map(tile => tile.x))];
    const rowStarts = [...new Set(plan.tiles.map(tile => tile.y))];
    const lastRow = plan.tiles.find(tile => tile.y === rowStarts.at(-1));
    expect(columnStarts.length).toBeGreaterThan(1);
    expect(rowStarts.length).toBeGreaterThan(1);
    expect(lastRow?.height).toBeLessThan(plan.tileHeight);

    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 1;

    const scene = new Scene();
    scene.background = new Color(0x202830);
    const camera = new PerspectiveCamera(38, width / height, 0.1, 100);
    camera.position.set(1.1, 2.8, 4.7);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const bounds = new Box3(
      new Vector3(-1.1, 0.02, -0.9),
      new Vector3(1.1, 1.5, 0.9),
    );
    const tableArea = { centerX: 0, centerZ: 0, width: 2.2, depth: 1.8, top: 0 };
    const geometry = createPhotoTableGeometry(tableArea, camera);
    let wood: Awaited<ReturnType<typeof createPhotoWoodTextures>> | undefined;
    let environment: ReturnType<typeof createPhotoEnvironment> | undefined;
    let tableMaterial: MeshPhysicalMaterial | undefined;
    let table: Mesh | undefined;
    let accumulation: ReturnType<typeof createPhotoAccumulation> | undefined;
    let key: DirectionalLight | undefined;
    const lightPosition = new Vector3(-3, 5, 4);
    try {
      wood = await createPhotoWoodTextures(4);
      const keyDirection = new Vector3(-0.4, 0.8, 0.45).normalize();
      const fillDirection = new Vector3(0.55, 0.45, -0.55).normalize();
      environment = createPhotoEnvironment(renderer, {
        backdropHue: 0.08,
        keyDirection,
        fillDirection,
        showTable: true,
      });
      scene.environment = environment.texture;
      scene.environmentIntensity = 0.42;
      tableMaterial = new MeshPhysicalMaterial({
        color: new Color(PHOTO_TABLE_COLOR),
        map: wood.color,
        normalMap: wood.normal,
        normalScale: new Vector2(0.85, 0.85),
        roughnessMap: wood.roughness,
        roughness: 0.84,
        metalness: 0,
        clearcoat: 0.08,
        clearcoatRoughness: 0.54,
        specularIntensity: 0.36,
        envMap: environment.texture,
        envMapIntensity: 0.3,
      });
      configurePhotoTableDepthOfField(tableMaterial, photoTableFocusMetrics(bounds, camera));
      table = new Mesh(geometry, tableMaterial);
      table.receiveShadow = true;
      scene.add(table);
      scene.add(new HemisphereLight(0xe7f0ff, 0x74583e, Math.PI * 0.22));
      key = new DirectionalLight(0xfff2e2, Math.PI * 1.12);
      key.position.copy(lightPosition);
      scene.add(key);

      expect(tableMaterial.map).toBe(wood.color);
      expect(tableMaterial.normalMap).toBe(wood.normal);
      expect(tableMaterial.roughnessMap).toBe(wood.roughness);

      const renderBeauty = (renderCamera: PerspectiveCamera, renderWidth: number, renderHeight: number) => {
        const samples = 4;
        accumulation = createPhotoAccumulation(renderer, renderWidth, renderHeight, samples);
        const samplingCamera = renderCamera.clone();
        const tileProjection = renderCamera.projectionMatrix.clone();
        const lightBasis = photoLightBasis(lightPosition, new Vector3());
        try {
          for (let index = 0; index < samples; index++) {
            const sample = photoSample(index, samples);
            key!.position.copy(lightPosition)
              .addScaledVector(lightBasis.right, sample.light.x * 0.4)
              .addScaledVector(lightBasis.up, sample.light.y * 0.4);
            photoSampleCamera(samplingCamera, tileProjection, sample.pixel, renderWidth, renderHeight);
            renderer.setRenderTarget(accumulation.sample);
            renderer.clear(true, true, true);
            renderer.render(scene, samplingCamera);
            accumulation.add(index);
          }
          accumulation.finish();
          const pixels = new Uint8Array(renderWidth * renderHeight * 4);
          const gl = renderer.getContext();
          gl.readPixels(0, 0, renderWidth, renderHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels;
        } finally {
          accumulation.dispose();
          accumulation = undefined;
          renderer.setRenderTarget(null);
        }
      };
      const fullPixels = renderBeauty(camera, width, height);
      const tiledPixels = new Uint8Array(fullPixels.length);

      for (const tile of plan.tiles) {
        renderer.setSize(tile.width, tile.height, false);
        const tileCamera = camera.clone();
        try {
          applyPhotoTileViewOffset(tileCamera, camera, width, height, tile);
          const pixels = renderBeauty(tileCamera, tile.width, tile.height);
          const bottomOriginOffset = height - (tile.y + tile.height);
          for (let y = 0; y < tile.height; y++) {
            const sourceStart = y * tile.width * 4;
            const destinationStart = ((bottomOriginOffset + y) * width + tile.x) * 4;
            tiledPixels.set(
              pixels.subarray(sourceStart, sourceStart + tile.width * 4),
              destinationStart,
            );
          }
        } finally {
          tileCamera.clearViewOffset();
        }
      }

      const maxDifferenceInBand = (
        pixelsA: Uint8Array,
        pixelsB: Uint8Array,
        xStart: number,
        xEnd: number,
        yStart: number,
        yEnd: number,
      ) => {
        let difference = 0;
        let totalDifference = 0;
        let coverage = 0;
        let maxAt = { x: -1, y: -1, channel: -1, full: -1, tiled: -1 };
        const background = [32, 40, 48];
        for (let y = Math.max(0, yStart); y <= Math.min(height - 1, yEnd); y++) {
          for (let x = Math.max(0, xStart); x <= Math.min(width - 1, xEnd); x++) {
            const offset = (y * width + x) * 4;
            if (background.some((value, channel) => Math.abs(pixelsA[offset + channel] - value) > 8)) {
              coverage++;
            }
            for (let channel = 0; channel < 3; channel++) {
              const nextDifference = Math.abs(pixelsA[offset + channel] - pixelsB[offset + channel]);
              totalDifference += nextDifference;
              if (nextDifference > difference) {
                difference = nextDifference;
                maxAt = { x, y, channel, full: pixelsA[offset + channel], tiled: pixelsB[offset + channel] };
              }
            }
          }
        }
        const pixelCount = (Math.min(height - 1, yEnd) - Math.max(0, yStart) + 1) *
          (Math.min(width - 1, xEnd) - Math.max(0, xStart) + 1);
        return { difference, meanDifference: totalDifference / (pixelCount * 3), coverage, maxAt };
      };
      const verticalSeam = columnStarts[1]!;
      const horizontalSeam = height - rowStarts[1]!;
      const vertical = maxDifferenceInBand(
        fullPixels, tiledPixels, verticalSeam - 2, verticalSeam + 2, 0, height - 1,
      );
      const horizontal = maxDifferenceInBand(
        fullPixels, tiledPixels, 0, width - 1, horizontalSeam - 2, horizontalSeam + 2,
      );
      const finalRow = maxDifferenceInBand(
        fullPixels, tiledPixels, 0, width - 1, 0, height - lastRow!.height + 3,
      );
      expect(vertical.coverage, "mapped tabletop visible at the vertical seam").toBeGreaterThan(0);
      expect(horizontal.coverage, "mapped tabletop visible at the row seam").toBeGreaterThan(0);
      expect(finalRow.coverage, "mapped tabletop visible in the shorter final row").toBeGreaterThan(0);
      expect(vertical.difference, `beauty-pass mismatch around the vertical seam: ${JSON.stringify(vertical)}`)
        .toBeLessThanOrEqual(4);
      expect(horizontal.difference, `beauty-pass mismatch around the row seam: ${JSON.stringify(horizontal)}`)
        .toBeLessThanOrEqual(4);
      expect(finalRow.difference, `beauty-pass mismatch in the shorter final row: ${JSON.stringify(finalRow)}`)
        .toBeLessThanOrEqual(4);
      expect(vertical.meanDifference, "mean beauty-pass error around the vertical seam").toBeLessThan(1);
      expect(horizontal.meanDifference, "mean beauty-pass error around the row seam").toBeLessThan(1);
      expect(finalRow.meanDifference, "mean beauty-pass error in the shorter final row").toBeLessThan(1);

      const luminance = (index: number) =>
        fullPixels[index] * 0.2126 + fullPixels[index + 1] * 0.7152 + fullPixels[index + 2] * 0.0722;
      const values: number[] = [];
      for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.75); y++) {
        for (let x = Math.floor(width * 0.2); x < Math.floor(width * 0.8); x++) {
          values.push(luminance((y * width + x) * 4));
        }
      }
      values.sort((a, b) => a - b);
      const median = values[Math.floor(values.length * 0.5)]!;
      const brightHighlight = values[Math.floor(values.length * 0.98)]!;
      expect(brightHighlight - median, "mapped grain and photographic highlights remain visible")
        .toBeGreaterThan(5);
      const centerOffset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      expect(
        [0, 1, 2].some(channel => Math.abs(fullPixels[centerOffset + channel] - [32, 40, 48][channel]) > 8),
        "the mapped tabletop renders in the image rather than only as the scene background",
      ).toBe(true);
    } finally {
      renderer.setRenderTarget(null);
      accumulation?.dispose();
      geometry.dispose();
      tableMaterial?.dispose();
      wood?.dispose();
      environment?.dispose();
      renderer.dispose();
    }
  });

  it.each([
    { name: "shallow", maxY: 0.35 },
    { name: "deep", maxY: 1.6 },
  ])("keeps the tabletop textured through $name-build focus falloff", async ({ maxY }) => {
    const width = 192;
    const height = 144;
    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = NeutralToneMapping;

    const scene = new Scene();
    scene.background = new Color(0x202830);
    const camera = new PerspectiveCamera(38, width / height, 0.1, 100);
    camera.position.set(0, 4, 6);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const bounds = new Box3(
      new Vector3(-0.35, 0.02, -0.35),
      new Vector3(0.35, maxY, 0.35),
    );
    const focus = photoTableFocusMetrics(bounds, camera);
    const geometry = createPhotoTableGeometry(
      { centerX: 0, centerZ: 0, width: 12, depth: 12, top: 0 },
      camera,
    );
    let wood: Awaited<ReturnType<typeof createPhotoWoodTextures>> | undefined;
    let environment: ReturnType<typeof createPhotoEnvironment> | undefined;
    let tableMaterial: MeshPhysicalMaterial | undefined;
    let referenceMaterial: MeshPhysicalMaterial | undefined;

    try {
      wood = await createPhotoWoodTextures(4);
      environment = createPhotoEnvironment(renderer, {
        backdropHue: 0.08,
        keyDirection: new Vector3(-0.4, 0.8, 0.45).normalize(),
        fillDirection: new Vector3(0.55, 0.45, -0.55).normalize(),
        showTable: true,
      });
      scene.environment = environment.texture;
      scene.environmentIntensity = 0.42;
      scene.add(new HemisphereLight(0xe7f0ff, 0x74583e, Math.PI * 0.22));
      const key = new DirectionalLight(0xfff2e2, Math.PI * 1.12);
      key.position.set(-3, 5, 4);
      scene.add(key);

      const makeTableMaterial = () => new MeshPhysicalMaterial({
        color: new Color(PHOTO_TABLE_COLOR),
        map: wood!.color,
        normalMap: wood!.normal,
        normalScale: new Vector2(0.85, 0.85),
        roughnessMap: wood!.roughness,
        roughness: 0.84,
        metalness: 0,
        clearcoat: 0.08,
        clearcoatRoughness: 0.54,
        specularIntensity: 0.36,
        envMap: environment!.texture,
        envMapIntensity: 0.3,
      });
      referenceMaterial = makeTableMaterial();
      tableMaterial = makeTableMaterial();
      configurePhotoTableDepthOfField(tableMaterial, focus);
      const table = new Mesh(geometry, referenceMaterial);
      scene.add(table);

      const render = (material: MeshPhysicalMaterial) => {
        table.material = material;
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        renderer.getContext().readPixels(
          0, 0, width, height, renderer.getContext().RGBA,
          renderer.getContext().UNSIGNED_BYTE, pixels,
        );
        return pixels;
      };
      const reference = render(referenceMaterial);
      const focused = render(tableMaterial);
      const pointAtDepth = (depth: number) => {
        const forward = camera.getWorldDirection(new Vector3()).normalize();
        const horizontalLengthSq = forward.x * forward.x + forward.z * forward.z;
        const distance = (depth + camera.position.y * forward.y) / horizontalLengthSq;
        return new Vector3(
          camera.position.x + forward.x * distance,
          0,
          camera.position.z + forward.z * distance,
        ).project(camera);
      };
      const patchStats = (pixels: Uint8Array, depth: number) => {
        const projected = pointAtDepth(depth);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * width);
        const centerY = Math.round((projected.y * 0.5 + 0.5) * height);
        expect(centerX).toBeGreaterThanOrEqual(6);
        expect(centerX).toBeLessThan(width - 6);
        expect(centerY).toBeGreaterThanOrEqual(6);
        expect(centerY).toBeLessThan(height - 6);
        const luminance: number[] = [];
        for (let y = centerY - 5; y <= centerY + 5; y++) {
          for (let x = centerX - 5; x <= centerX + 5; x++) {
            const offset = (y * width + x) * 4;
            luminance.push(
              pixels[offset]! * 0.2126 +
              pixels[offset + 1]! * 0.7152 +
              pixels[offset + 2]! * 0.0722,
            );
          }
        }
        luminance.sort((a, b) => a - b);
        return {
          low: luminance[Math.floor(luminance.length * 0.1)]!,
          middle: luminance[Math.floor(luminance.length * 0.5)]!,
          high: luminance[Math.floor(luminance.length * 0.9)]!,
        };
      };
      const meanDifference = (depth: number) => {
        const projected = pointAtDepth(depth);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * width);
        const centerY = Math.round((projected.y * 0.5 + 0.5) * height);
        let total = 0;
        for (let y = centerY - 5; y <= centerY + 5; y++) {
          for (let x = centerX - 5; x <= centerX + 5; x++) {
            const offset = (y * width + x) * 4;
            for (let channel = 0; channel < 3; channel++) {
              total += Math.abs(reference[offset + channel]! - focused[offset + channel]!);
            }
          }
        }
        return total / (11 * 11 * 3);
      };

      const inFocusDepth = focus.focusEnd - focus.modelDepth * 0.12;
      const defocusedDepth = focus.focusEnd + focus.modelDepth * 1.5;
      const inFocusStats = patchStats(focused, inFocusDepth);
      const defocusedStats = patchStats(focused, defocusedDepth);
      expect(meanDifference(inFocusDepth), "in-focus grain and reflections match the sharp wood maps")
        .toBeLessThan(1);
      expect(inFocusStats.high - inFocusStats.low, "in-focus mapped grain remains distinct")
        .toBeGreaterThan(5);
      expect(meanDifference(defocusedDepth), "the distant tabletop visibly softens")
        .toBeGreaterThan(0.05);
      expect(defocusedStats.high - defocusedStats.low, "defocused wood retains mapped grain and highlights")
        .toBeGreaterThan(2);
      expect(defocusedStats.high - defocusedStats.middle, "defocused reflections remain visible")
        .toBeGreaterThan(0.25);
    } finally {
      geometry.dispose();
      tableMaterial?.dispose();
      referenceMaterial?.dispose();
      wood?.dispose();
      environment?.dispose();
      renderer.dispose();
    }
  });

  it("keeps a close-up brick contact crease visible at normal and reduced AO target sizes", () => {
    const sampleContactContrast = (maxEdge: number) => {
      const size = 96;
      const canvas = document.createElement("canvas");
      const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: "low-power" });
      renderer.setSize(size, size, false);
      renderer.debug.checkShaderErrors = true;

      const scene = new Scene();
      const floor = new Mesh(new PlaneGeometry(8, 8), new ShadowMaterial());
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.8;
      scene.add(floor);

      const lowerBrick = new Mesh(
        new BoxGeometry(1.4, 0.8, 1),
        new MeshPhysicalMaterial({ color: 0xb04030 }),
      );
      lowerBrick.position.set(0, -0.4, 0);
      lowerBrick.receiveShadow = true;
      const upperBrick = new Mesh(
        new BoxGeometry(1, 0.8, 0.82),
        new MeshPhysicalMaterial({ color: 0x3060b0 }),
      );
      // The bricks touch at y=0. The upper brick sits slightly behind the lower
      // one so the shared contact edge is visible from the close-up camera.
      upperBrick.position.set(0.15, 0.4, -0.08);
      upperBrick.receiveShadow = true;
      scene.add(lowerBrick, upperBrick);

      const camera = new PerspectiveCamera(34, 1, 0.1, 20);
      camera.position.set(1.2, 1.15, 4.4);
      camera.lookAt(0.1, 0, 0);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);

      const readbackTarget = new WebGLRenderTarget(maxEdge, maxEdge);
      const readbackMaterial = new ShaderMaterial({
        uniforms: { tSource: { value: null } },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D tSource;
          varying vec2 vUv;
          void main() {
            float value = texture2D(tSource, vUv).r;
            gl_FragColor = vec4(vec3(value), 1.0);
          }
        `,
        depthTest: false,
        depthWrite: false,
      });
      const readbackQuad = new FullScreenQuad(readbackMaterial);
      let output: ReturnType<typeof createPhotoOcclusion> | undefined;
      let normalPixels: Uint8Array | undefined;
      const originalRender = renderer.render.bind(renderer);
      renderer.render = ((renderScene, renderCamera) => {
        originalRender(renderScene, renderCamera);
        if (renderScene !== scene || !(scene.overrideMaterial instanceof MeshNormalMaterial)) return;
        const target = renderer.getRenderTarget();
        if (!target) throw new Error("Normal pass did not bind its render target.");
        normalPixels = new Uint8Array(maxEdge * maxEdge * 4);
        renderer.readRenderTargetPixels(target, 0, 0, maxEdge, maxEdge, normalPixels);
      }) as WebGLRenderer["render"];
      try {
        output = createPhotoOcclusion(scene, camera, renderer, size, size, 2, floor, maxEdge);
        const pixels = new Uint8Array(maxEdge * maxEdge * 4);
        const previousTarget = renderer.getRenderTarget();
        readbackMaterial.uniforms.tSource.value = output.texture;
        renderer.setRenderTarget(readbackTarget);
        renderer.clear(true, false, false);
        readbackQuad.render(renderer);
        renderer.readRenderTargetPixels(readbackTarget, 0, 0, maxEdge, maxEdge, pixels);
        renderer.setRenderTarget(previousTarget);

        const sampleMean = (worldY: number) => {
          const projected = new Vector3(0.15, worldY, 0.33).project(camera);
          const centerX = Math.round((projected.x * 0.5 + 0.5) * (maxEdge - 1));
          const centerY = Math.round((projected.y * 0.5 + 0.5) * (maxEdge - 1));
          let total = 0;
          let count = 0;
          let covered = 0;
          for (let y = centerY - 2; y <= centerY + 2; y++) {
            for (let x = centerX - 2; x <= centerX + 2; x++) {
              if (x < 0 || y < 0 || x >= maxEdge || y >= maxEdge) continue;
              const index = (y * maxEdge + x) * 4;
              total += pixels[index];
              if (normalPixels?.[index + 3]) covered++;
              count++;
            }
          }
          return { mean: total / count, coverage: covered / count };
        };
        const crease = sampleMean(0.055);
        const nearbyFace = sampleMean(0.27);
        return {
          crease: crease.mean,
          nearbyFace: nearbyFace.mean,
          coverage: Math.min(crease.coverage, nearbyFace.coverage),
          contrast: nearbyFace.mean - crease.mean,
        };
      } finally {
        output?.dispose();
        renderer.render = originalRender;
        readbackQuad.dispose();
        readbackMaterial.dispose();
        readbackTarget.dispose();
        scene.traverse(object => {
          if (!(object instanceof Mesh)) return;
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach(material => material.dispose());
        });
        renderer.dispose();
      }
    };

    const normal = sampleContactContrast(96);
    const reduced = sampleContactContrast(48);
    expect(normal.coverage).toBeGreaterThan(0.6);
    expect(reduced.coverage).toBeGreaterThan(0.6);
    expect(normal.contrast).toBeGreaterThan(8);
    expect(reduced.contrast).toBeGreaterThan(8);
  });

  it("keeps zoomed tabletop and brick depth behind a clear pane and shades their contact", () => {
    const width = 128;
    const height = 96;
    const maxEdge = 48;
    const targetScale = maxEdge / Math.max(width, height);
    const targetWidth = Math.max(1, Math.round(width * targetScale));
    const targetHeight = Math.max(1, Math.round(height * targetScale));
    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;

    const scene = new Scene();
    const floor = new Mesh(
      new PlaneGeometry(8, 8),
      new MeshPhysicalMaterial({ color: 0x8a6546, roughness: 0.82 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.4;
    scene.add(floor);

    const brick = new Mesh(
      new BoxGeometry(1, 0.8, 1),
      new MeshPhysicalMaterial({ color: 0xb04030 }),
    );
    brick.position.y = 0;
    brick.receiveShadow = true;
    scene.add(brick);

    const pane = new Mesh(
      new PlaneGeometry(4, 3),
      new MeshPhysicalMaterial({
        color: 0xd8ecff,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        transmission: 0.7,
        roughness: 0.05,
      }),
    );
    pane.position.set(0, 0, 0.8);
    pane.rotation.y = 0.35;
    scene.add(pane);

    const camera = new PerspectiveCamera(38, width / height, 0.1, 20);
    camera.position.set(0, 2.2, 4.8);
    camera.lookAt(0, 0, 0);
    camera.zoom = 1.8;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const readbackTarget = new WebGLRenderTarget(targetWidth, targetHeight);
    const readbackMaterial = new ShaderMaterial({
      uniforms: {
        tSource: { value: null },
        uDepthCheck: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tSource;
        uniform float uDepthCheck;
        varying vec2 vUv;
        void main() {
          float value = texture2D(tSource, vUv).r;
          if (uDepthCheck > 0.5) {
            gl_FragColor = vec4(value < 1.0 ? 0.0 : 1.0, value, 0.0, 1.0);
            return;
          }
          gl_FragColor = vec4(vec3(value), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const readbackQuad = new FullScreenQuad(readbackMaterial);
    let normalPixels: Uint8Array | undefined;
    let normalWidth = 0;
    let normalHeight = 0;
    let hasNormalDepthAttachment = false;
    let depthPixels: Uint8Array | undefined;
    const readTexture = (texture: Texture, checkDepth = false) => {
      const previousTarget = renderer.getRenderTarget();
      readbackMaterial.uniforms.tSource.value = texture;
      readbackMaterial.uniforms.uDepthCheck.value = checkDepth ? 1 : 0;
      renderer.setRenderTarget(readbackTarget);
      renderer.clear(true, false, false);
      readbackQuad.render(renderer);
      const pixels = new Uint8Array(targetWidth * targetHeight * 4);
      renderer.readRenderTargetPixels(readbackTarget, 0, 0, targetWidth, targetHeight, pixels);
      renderer.setRenderTarget(previousTarget);
      return pixels;
    };
    const originalRender = renderer.render.bind(renderer);
    renderer.render = ((renderScene, renderCamera) => {
      originalRender(renderScene, renderCamera);
      if (renderScene !== scene || !(scene.overrideMaterial instanceof MeshNormalMaterial)) return;
      const target = renderer.getRenderTarget();
      if (!target) throw new Error("Normal pass did not bind its render target.");
      normalWidth = target.width;
      normalHeight = target.height;
      hasNormalDepthAttachment = Boolean(target.depthTexture);
      normalPixels = new Uint8Array(normalWidth * normalHeight * 4);
      renderer.readRenderTargetPixels(target, 0, 0, normalWidth, normalHeight, normalPixels);
      if (!target.depthTexture) throw new Error("Normal/depth pass did not create a depth texture.");
      depthPixels = readTexture(target.depthTexture, true);
    }) as WebGLRenderer["render"];

    let output: ReturnType<typeof createPhotoOcclusion> | undefined;
    try {
      output = createPhotoOcclusion(scene, camera, renderer, width, height, 2, floor, maxEdge);
      expect({ width: normalWidth, height: normalHeight }).toEqual({ width: targetWidth, height: targetHeight });
      expect({ width: targetWidth, height: targetHeight }).toEqual({ width: 48, height: 36 });
      expect(hasNormalDepthAttachment).toBe(true);
      expect(pane.visible).toBe(true);
      readbackMaterial.uniforms.tSource.value = output.texture;
      readbackMaterial.uniforms.uDepthCheck.value = 0;
      renderer.setRenderTarget(readbackTarget);
      renderer.clear(true, false, false);
      readbackQuad.render(renderer);
      const aoPixels = new Uint8Array(targetWidth * targetHeight * 4);
      renderer.readRenderTargetPixels(readbackTarget, 0, 0, targetWidth, targetHeight, aoPixels);

      const sample = (worldX: number, worldY: number, worldZ: number) => {
        const projected = new Vector3(worldX, worldY, worldZ).project(camera);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * (targetWidth - 1));
        const centerY = Math.round((projected.y * 0.5 + 0.5) * (targetHeight - 1));
        let aoTotal = 0;
        const normalTotals = [0, 0, 0];
        let coverage = 0;
        let depthCoverage = 0;
        let count = 0;
        for (let y = centerY - 2; y <= centerY + 2; y++) {
          for (let x = centerX - 2; x <= centerX + 2; x++) {
            if (x < 0 || y < 0 || x >= targetWidth || y >= targetHeight) continue;
            const index = (y * targetWidth + x) * 4;
            aoTotal += aoPixels[index];
            const normalIndex = (y * normalWidth + x) * 4;
            if (normalPixels?.[normalIndex + 3]) {
              coverage++;
              for (let channel = 0; channel < 3; channel++) {
                normalTotals[channel] += normalPixels[normalIndex + channel];
              }
            }
            if (depthPixels?.[index] === 0) depthCoverage++;
            count++;
          }
        }
        return {
          ao: aoTotal / count,
          coverage: coverage / count,
          depthCoverage: depthCoverage / count,
          normal: normalTotals.map(total => total / coverage),
        };
      };

      const tabletop = sample(0.7, -0.4, 0.8);
      const contact = sample(0, -0.35, 0.5);
      const nearbyFace = sample(0, 0.25, 0.5);
      expect(tabletop.coverage).toBeGreaterThan(0.6);
      expect(tabletop.depthCoverage).toBeGreaterThan(0.6);
      expect(contact.coverage).toBeGreaterThan(0.6);
      expect(contact.depthCoverage).toBeGreaterThan(0.6);
      expect(nearbyFace.coverage).toBeGreaterThan(0.6);
      expect(nearbyFace.depthCoverage).toBeGreaterThan(0.6);
      expect(
        Math.max(...tabletop.normal.map((value, channel) =>
          Math.abs(value - nearbyFace.normal[channel]))),
        JSON.stringify({ tabletop, nearbyFace }),
      ).toBeGreaterThan(8);
      expect(nearbyFace.ao - contact.ao, JSON.stringify({ contact, nearbyFace }))
        .toBeGreaterThan(3);
    } finally {
      output?.dispose();
      renderer.render = originalRender;
      readbackQuad.dispose();
      readbackMaterial.dispose();
      readbackTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });

  it("keeps zoom-cropped touching-brick AO aligned at the bottom-right of a partial final tile", () => {
    const width = 1025;
    const height = 513;
    const plan = photoMemoryPlan(width, height, 0, 0, 512);
    const rowStarts = [...new Set(plan.tiles.map(tile => tile.y))];
    const lastRow = plan.tiles.find(tile => tile.y === rowStarts.at(-1));
    expect(plan.tiles).toHaveLength(6);
    expect(rowStarts.length).toBeGreaterThan(1);
    expect(height % 2).toBe(1);
    expect(lastRow?.height).toBeLessThan(plan.tileHeight);
    const rightEdge = width - 24;
    const renderer = new WebGLRenderer({
      canvas: document.createElement("canvas"),
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.toneMapping = NoToneMapping;

    const scene = new Scene();
    const probeMaterial = new MeshPhysicalMaterial({ color: 0xb04030, roughness: 0.82 });
    const tabletop = new Mesh(new PlaneGeometry(8, 8), probeMaterial);
    tabletop.rotation.x = -Math.PI / 2;
    tabletop.position.y = -0.4;
    scene.add(tabletop);
    const brick = new Mesh(new BoxGeometry(1, 0.8, 1), probeMaterial);
    brick.position.y = 0;
    brick.receiveShadow = true;
    scene.add(brick);

    const camera = new PerspectiveCamera(38, width / height, 0.1, 20);
    camera.position.set(0, 2.2, 4.8);
    const cameraTarget = new Vector3(0, 0, 0);
    camera.lookAt(cameraTarget);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    // Model a photo export that starts from the editor's already-zoomed camera.
    // Keep the view's aspect equal to the output while its larger full frame
    // makes the existing crop explicit.
    camera.setViewOffset(width * 2, height * 2, width / 2, height / 2, width, height);
    camera.updateMatrixWorld(true);

    const contactPoint = new Vector3(0, -0.4, 0.5);
    const cameraRight = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const focalPixels = height / (2 * Math.tan((camera.fov * Math.PI) / 360)) *
      (camera.view!.fullWidth / camera.view!.width);
    for (let attempt = 0; attempt < 3; attempt++) {
      const projected = contactPoint.clone().project(camera);
      const currentX = (projected.x * 0.5 + 0.5) * (width - 1);
      const depth = contactPoint.distanceTo(camera.position);
      const worldShift = ((rightEdge - currentX) * depth) / focalPixels;
      camera.position.addScaledVector(cameraRight, -worldShift);
      cameraTarget.addScaledVector(cameraRight, -worldShift);
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld(true);
    }

    const cameraUp = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
    // Keep the touching-brick crease close to the image's bottom edge, within
    // the shortened final tile row, rather than only testing an interior seam.
    const bottomEdge = 24;
    for (let attempt = 0; attempt < 4; attempt++) {
      const projected = contactPoint.clone().project(camera);
      const currentY = (projected.y * 0.5 + 0.5) * (height - 1);
      const shiftedY = (
        contactPoint.clone().add(cameraUp).project(camera).y * 0.5 + 0.5
      ) * (height - 1);
      const cameraPixelsPerUnit = currentY - shiftedY;
      const shift = (bottomEdge - currentY) / cameraPixelsPerUnit;
      camera.position.addScaledVector(cameraUp, shift);
      cameraTarget.addScaledVector(cameraUp, shift);
      camera.lookAt(cameraTarget);
      camera.updateMatrixWorld(true);
    }
    const contactY = (
      contactPoint.clone().project(camera).y * 0.5 + 0.5
    ) * (height - 1);
    expect(Math.abs(contactY - bottomEdge)).toBeLessThanOrEqual(1);

    const aoWidth = plan.occlusionWidth;
    const aoHeight = plan.occlusionHeight;
    const aoReadbackTarget = new WebGLRenderTarget(aoWidth, aoHeight);
    const aoReadbackMaterial = new ShaderMaterial({
      uniforms: { tSource: { value: null } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tSource;
        varying vec2 vUv;
        void main() {
          float value = texture2D(tSource, vUv).r;
          gl_FragColor = vec4(vec3(value), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const aoReadbackQuad = new FullScreenQuad(aoReadbackMaterial);
    const fullTarget = new WebGLRenderTarget(width, height);
    let normalPixels: Uint8Array | undefined;
    let normalWidth = 0;
    let normalHeight = 0;
    const originalRender = renderer.render.bind(renderer);
    renderer.render = ((renderScene, renderCamera) => {
      originalRender(renderScene, renderCamera);
      if (renderScene !== scene || !(scene.overrideMaterial instanceof MeshNormalMaterial)) return;
      const target = renderer.getRenderTarget();
      if (!target) throw new Error("Normal pass did not bind its render target.");
      normalWidth = target.width;
      normalHeight = target.height;
      normalPixels = new Uint8Array(normalWidth * normalHeight * 4);
      renderer.readRenderTargetPixels(target, 0, 0, normalWidth, normalHeight, normalPixels);
    }) as WebGLRenderer["render"];

    let output: ReturnType<typeof createPhotoOcclusion> | undefined;
    try {
      output = createPhotoOcclusion(
        scene, camera, renderer, width, height, 2, tabletop, plan.occlusionMaxEdge,
      );
      expect({ width: normalWidth, height: normalHeight }).toEqual({ width: aoWidth, height: aoHeight });
      expect(normalPixels).toBeDefined();

      const tabletopNormal = new Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      const tabletopColor = tabletopNormal.toArray()
        .map(component => (component * 0.5 + 0.5) * 255);
      for (const rowY of rowStarts) {
        const row = plan.tiles.find(tile => tile.y === rowY)!;
        const rowBottom = Math.floor((height - (row.y + row.height)) * normalHeight / height);
        const rowTop = Math.ceil((height - row.y) * normalHeight / height);
        let tabletopCoverage = 0;
        for (let y = rowBottom; y < rowTop; y++) {
          for (let x = 0; x < normalWidth; x++) {
            const index = (y * normalWidth + x) * 4;
            if (normalPixels![index + 3] === 0) continue;
            if (tabletopColor.every((value, channel) =>
              Math.abs(normalPixels![index + channel] - value) <= 12)) {
              tabletopCoverage++;
            }
          }
        }
        expect(tabletopCoverage, `tabletop AO-pass coverage in tile row ${rowY}`)
          .toBeGreaterThan(0);
      }

      aoReadbackMaterial.uniforms.tSource.value = output.texture;
      renderer.setRenderTarget(aoReadbackTarget);
      renderer.clear(true, false, false);
      aoReadbackQuad.render(renderer);
      const aoPixels = new Uint8Array(aoWidth * aoHeight * 4);
      renderer.readRenderTargetPixels(aoReadbackTarget, 0, 0, aoWidth, aoHeight, aoPixels);

      const sampleAo = (point: Vector3) => {
        const projected = point.clone().project(camera);
        const centerX = Math.round((projected.x * 0.5 + 0.5) * (aoWidth - 1));
        const centerY = Math.round((projected.y * 0.5 + 0.5) * (aoHeight - 1));
        let total = 0;
        let coverage = 0;
        let count = 0;
        for (let y = centerY - 2; y <= centerY + 2; y++) {
          for (let x = centerX - 2; x <= centerX + 2; x++) {
            if (x < 0 || y < 0 || x >= aoWidth || y >= aoHeight) continue;
            const index = (y * aoWidth + x) * 4;
            total += aoPixels[index];
            if (normalPixels![(y * normalWidth + x) * 4 + 3] > 0) coverage++;
            count++;
          }
        }
        return { ao: total / count, coverage: coverage / count };
      };
      const contact = sampleAo(contactPoint);
      expect(contact.coverage).toBeGreaterThan(0.6);
      expect(contact.ao, JSON.stringify({ contact })).toBeLessThan(255);

      const tileOffset = new Vector2();
      configurePhotoOcclusion(probeMaterial, output.texture, width, height, 1, tileOffset);
      const configuredCompile = probeMaterial.onBeforeCompile;
      probeMaterial.onBeforeCompile = (shader, webglRenderer) => {
        configuredCompile.call(probeMaterial, shader, webglRenderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          "gl_FragColor = vec4(vec3(photoContactRaw), 1.0);",
        );
      };

      renderer.setRenderTarget(fullTarget);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      const fullPixels = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(fullTarget, 0, 0, width, height, fullPixels);
      const tiledPixels = new Uint8Array(fullPixels.length);
      for (const tile of plan.tiles) {
        renderer.setSize(tile.width, tile.height, false);
        const tileTarget = new WebGLRenderTarget(tile.width, tile.height);
        const tileCamera = camera.clone();
        try {
          applyPhotoTileViewOffset(tileCamera, camera, width, height, tile);
          setPhotoTileOcclusionOffset(tileOffset, height, tile);
          renderer.setRenderTarget(tileTarget);
          renderer.clear(true, true, true);
          renderer.render(scene, tileCamera);
          const pixels = new Uint8Array(tile.width * tile.height * 4);
          renderer.readRenderTargetPixels(tileTarget, 0, 0, tile.width, tile.height, pixels);
          const bottomOriginOffset = height - (tile.y + tile.height);
          for (let y = 0; y < tile.height; y++) {
            const sourceStart = y * tile.width * 4;
            const destinationStart = ((bottomOriginOffset + y) * width + tile.x) * 4;
            tiledPixels.set(
              pixels.subarray(sourceStart, sourceStart + tile.width * 4),
              destinationStart,
            );
          }
        } finally {
          tileCamera.clearViewOffset();
          tileTarget.dispose();
        }
      }

      let maxFrameDifference = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;
          maxFrameDifference = Math.max(
            maxFrameDifference,
            Math.abs(fullPixels[index] - tiledPixels[index]),
          );
        }
      }
      expect(maxFrameDifference, `tile mismatch at image edge x=${rightEdge}, y=${bottomEdge}`)
        .toBeLessThanOrEqual(3);
    } finally {
      output?.dispose();
      renderer.render = originalRender;
      renderer.setRenderTarget(null);
      fullTarget.dispose();
      aoReadbackQuad.dispose();
      aoReadbackMaterial.dispose();
      aoReadbackTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });

  it("renders aligned normal/depth and contact AO across portrait and landscape camera ranges", () => {
    let width = 128;
    let height = 80;
    let aoWidth = width;
    let aoHeight = height;
    const canvas = document.createElement("canvas");
    const renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: "low-power",
    });
    renderer.setSize(width, height, false);
    renderer.debug.checkShaderErrors = true;
    renderer.debug.onShaderError = (context, program, vertexShader, fragmentShader) => {
      const diagnostics = [
        context.getProgramInfoLog(program),
        context.getShaderInfoLog(vertexShader),
        context.getShaderInfoLog(fragmentShader),
      ].filter(Boolean).join("\n");
      throw new Error(`Photo occlusion shader compilation failed:\n${diagnostics}`);
    };

    const scene = new Scene();
    scene.background = new Color(0x202020);
    const floor = new Mesh(new PlaneGeometry(8, 8), new ShadowMaterial());
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.8;
    scene.add(floor);

    const brickGeometry = new BoxGeometry(1.4, 0.8, 1);
    const lowerBrick = new Mesh(brickGeometry, new MeshPhysicalMaterial({ color: 0xb04030 }));
    lowerBrick.position.set(0, -0.4, 0);
    lowerBrick.receiveShadow = true;
    const upperBrick = new Mesh(
      new BoxGeometry(1, 0.8, 0.82),
      new MeshPhysicalMaterial({ color: 0x3060b0 }),
    );
    upperBrick.position.set(0.15, 0.4, -0.08);
    upperBrick.receiveShadow = true;
    scene.add(lowerBrick, upperBrick);

    const instances = new InstancedMesh(
      new BoxGeometry(0.9, 0.65, 0.75),
      new MeshPhysicalMaterial({ color: 0x3060b0 }),
      2,
    );
    const reflectedInstanceCenter = new Vector3(-1.05, 0.85, 0.25);
    const reflected = new Matrix4().makeScale(-1, 1, 1);
    reflected.setPosition(reflectedInstanceCenter.x, reflectedInstanceCenter.y, reflectedInstanceCenter.z);
    const ordinary = new Matrix4().makeScale(1, 1, 1);
    ordinary.setPosition(1.05, 0.85, -0.15);
    instances.setMatrixAt(0, reflected);
    instances.setMatrixAt(1, ordinary);
    instances.instanceMatrix.needsUpdate = true;
    instances.receiveShadow = true;
    scene.add(instances);

    const readbackTarget = new WebGLRenderTarget(width, height);
    const readbackMaterial = new ShaderMaterial({
      uniforms: {
        tSource: { value: null },
        uDepthCheck: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tSource;
        uniform float uDepthCheck;
        varying vec2 vUv;
        void main() {
          float value = texture2D(tSource, vUv).r;
          if (uDepthCheck > 0.5) {
            gl_FragColor = vec4(value < 1.0 ? 0.0 : 1.0, value, 0.0, 1.0);
            return;
          }
          gl_FragColor = vec4(vec3(value), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const readbackQuad = new FullScreenQuad(readbackMaterial);
    const readTexture = (texture: Texture, checkDepth = false) => {
      const previousTarget = renderer.getRenderTarget();
      readbackMaterial.uniforms.tSource.value = texture;
      readbackMaterial.uniforms.uDepthCheck.value = checkDepth ? 1 : 0;
      renderer.setRenderTarget(readbackTarget);
      renderer.clear(true, false, false);
      readbackQuad.render(renderer);
      const pixels = new Uint8Array(aoWidth * aoHeight * 4);
      renderer.readRenderTargetPixels(readbackTarget, 0, 0, aoWidth, aoHeight, pixels);
      renderer.setRenderTarget(previousTarget);
      return pixels;
    };

    let normalColor: Uint8Array | undefined;
    let depthColor: Uint8Array | undefined;
    let renderCalls = 0;
    const originalRender = renderer.render.bind(renderer);
    renderer.render = ((renderScene, renderCamera) => {
      renderCalls += 1;
      originalRender(renderScene, renderCamera);
      if (renderScene !== scene || !(scene.overrideMaterial instanceof MeshNormalMaterial)) return;

      const target = renderer.getRenderTarget();
      if (!target) throw new Error("Normal/depth pass did not bind its render target.");
      normalColor = new Uint8Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(
        target, 0, 0, target.width, target.height, normalColor,
      );
      if (!target.depthTexture) throw new Error("Normal/depth pass did not create a depth texture.");
      depthColor = readTexture(target.depthTexture, true);
    }) as WebGLRenderer["render"];

    try {
      for (const dimensions of [
        { name: "landscape", width: 128, height: 80 },
        { name: "reduced landscape", width: 128, height: 80, maxEdge: 64 },
        { name: "portrait", width: 80, height: 128 },
        { name: "reduced portrait", width: 80, height: 128, maxEdge: 64 },
      ]) {
        width = dimensions.width;
        height = dimensions.height;
        renderer.setSize(width, height, false);
        const footprint = photoOcclusionFootprint(
          width,
          height,
          dimensions.maxEdge ?? Math.max(width, height),
        );
        aoWidth = footprint.width;
        aoHeight = footprint.height;
        if (dimensions.maxEdge !== undefined) {
          expect(aoWidth, `${dimensions.name} target width`).toBeLessThan(width);
          expect(aoHeight, `${dimensions.name} target height`).toBeLessThan(height);
        }
        readbackTarget.setSize(aoWidth, aoHeight);
        for (const fov of [42, 58]) {
          for (const [near, far] of [[0.1, 30], [0.5, 12], [0.01, 1000]] as const) {
            const camera = new PerspectiveCamera(fov, width / height, near, far);
            camera.position.set(0.2, 1.1, 5.8);
            camera.lookAt(0, 0, 0);
            camera.updateProjectionMatrix();
            camera.updateMatrixWorld(true);
            normalColor = undefined;
            depthColor = undefined;
            renderCalls = 0;
            const context = `${dimensions.name}, AO=${aoWidth}x${aoHeight}, fov=${fov}, aspect=${width / height}, near=${near}, far=${far}`;
            const output = createPhotoOcclusion(
              scene, camera, renderer, width, height, 4, floor,
              dimensions.maxEdge ?? Math.max(width, height),
            );
            try {
              expect(output.texture, context).toBeDefined();
              const textureSize = output.texture.image as { width: number; height: number };
              expect(textureSize.width, context).toBe(aoWidth);
              expect(textureSize.height, context).toBe(aoHeight);
              expect(normalColor, context).toBeDefined();
              expect(normalColor!.some((_, index) => index % 4 === 3 && normalColor![index] > 0), context)
                .toBe(true);

              const filteredAo = readTexture(output.texture);
              const sampleAt = (point: Vector3) => {
                const projected = point.clone().project(camera);
                const centerX = Math.round((projected.x * 0.5 + 0.5) * (aoWidth - 1));
                const centerY = Math.round((projected.y * 0.5 + 0.5) * (aoHeight - 1));
                let count = 0;
                let covered = 0;
                let depthCovered = 0;
                let aoTotal = 0;
                for (let y = centerY - 2; y <= centerY + 2; y++) {
                  for (let x = centerX - 2; x <= centerX + 2; x++) {
                    if (x < 0 || y < 0 || x >= aoWidth || y >= aoHeight) continue;
                    const index = (y * aoWidth + x) * 4;
                    if (normalColor![index + 3] > 0) covered++;
                    if (depthColor![index] === 0) depthCovered++;
                    aoTotal += filteredAo![index];
                    count++;
                  }
                }
                return {
                  coverage: covered / count,
                  depthCoverage: depthCovered / count,
                  ao: aoTotal / count,
                };
              };

              if (dimensions.name === "landscape") {
                const reflectedSample = sampleAt(reflectedInstanceCenter);
                expect(reflectedSample.coverage, context).toBeGreaterThan(0.2);
              }
              const frontFace = sampleAt(new Vector3(0, -0.35, 0.5));
              expect(frontFace.coverage, context).toBeGreaterThan(0.6);
              expect(frontFace.depthCoverage, context).toBeGreaterThan(0.6);

              const crease = sampleAt(new Vector3(0.15, 0.055, 0.33));
              const nearbyFace = sampleAt(new Vector3(0.15, 0.65, 0.33));
              expect(crease.coverage, context).toBeGreaterThan(0.6);
              expect(crease.depthCoverage, context).toBeGreaterThan(0.6);
              expect(nearbyFace.coverage, context).toBeGreaterThan(0.6);
              expect(nearbyFace.depthCoverage, context).toBeGreaterThan(0.6);
              expect(crease.ao, context).toBeLessThan(255);
              expect(nearbyFace.ao - crease.ao, context).toBeGreaterThan(3);

              expect(depthColor, context).toBeDefined();
              expect(depthColor!.some((_, index) => index % 4 === 0 && depthColor![index] < 255), context)
                .toBe(true);
              expect(filteredAo.some((_, index) => index % 4 === 0 && filteredAo[index] === 255), context)
                .toBe(true);
              expect(depthColor!.some((_, index) => index % 4 === 0 && depthColor![index] === 255), context)
                .toBe(true);
              expect(renderCalls, context).toBeGreaterThanOrEqual(5);
            } finally {
              output.dispose();
            }
          }
        }
      }
    } finally {
      renderer.render = originalRender;
      readbackQuad.dispose();
      readbackMaterial.dispose();
      readbackTarget.dispose();
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach(material => material.dispose());
      });
      renderer.dispose();
    }
  });
});
