import { describe, expect, it, vi } from "vitest";
import {
  Box3, BoxGeometry, BufferAttribute, Color, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, LineBasicMaterial,
  LineSegments, Matrix4, Mesh, MeshLambertMaterial, PlaneGeometry, Scene, ShaderMaterial, ShadowMaterial, Vector3,
} from "three";
import {
  classifyLdrawMaterial, createPhotoModel, PHOTO_LIGHTING, photoGeometry, photoMaterial, photoMemoryPlan,
} from "./photo-view-export";
import { photoOcclusionFootprint, photoContactRadius } from "./photo-occlusion";
import { renderView } from "./view-export";
import { PerspectiveCamera } from "three";

describe("photographic PNG export", () => {
  it("balances directional key, cool fill, oak bounce and calibrated environment reflections", () => {
    expect(PHOTO_LIGHTING.hemisphere).toBeGreaterThan(Math.PI * 0.19);
    expect(PHOTO_LIGHTING.key).toBeGreaterThan(Math.PI * 1.02);
    expect(PHOTO_LIGHTING.fill).toBeGreaterThan(Math.PI * 0.12);
    expect(PHOTO_LIGHTING.tableBounce).toBeGreaterThan(0);
    expect(PHOTO_LIGHTING.environment).toBeGreaterThan(0.3);
    expect(PHOTO_LIGHTING.environment).toBeLessThan(0.7);
  });

  it("corrects lighting normals for reflected imported instances before Three transforms them", () => {
    const source = new MeshLambertMaterial();
    const material = photoMaterial(source);
    const shader = {
      vertexShader: "#include <beginnormal_vertex>\n#include <defaultnormal_vertex>",
      fragmentShader: "#include <normal_fragment_begin>",
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.vertexShader).toContain("#ifdef USE_INSTANCING");
    expect(shader.vertexShader).toContain("determinant(mat3(instanceMatrix))");
    expect(shader.vertexShader).toContain("objectNormal *=");
    expect(shader.vertexShader.indexOf("objectNormal *="))
      .toBeLessThan(shader.vertexShader.indexOf("#include <defaultnormal_vertex>"));
    expect(shader.fragmentShader).toBe("#include <normal_fragment_begin>");
    expect(source.customProgramCacheKey()).not.toBe(material.customProgramCacheKey());
  });

  it("uses glossy non-metallic plastic without altering the source material", () => {
    const source = new MeshLambertMaterial({ color: 0x0055bb });
    const copy = photoMaterial(source);
    expect(copy.color.equals(source.color)).toBe(true);
    expect(copy.opacity).toBe(1);
    expect(copy.transparent).toBe(false);
    expect(copy.transmission).toBe(0);
    expect(copy.metalness).toBe(0);
    expect(copy.roughness).toBe(0.23);
    expect(copy.clearcoatRoughness).toBe(0.14);
    expect(copy.clearcoat).toBe(0.18);
    expect(copy.specularIntensity).toBe(0.92);
    expect(copy.ior).toBe(1.54);
    expect(copy.envMapIntensity).toBe(0.42);
    copy.color.set("red");
    expect(source.color.getHex()).toBe(0x0055bb);
  });

  it.each([0xffffff, 0x0055bb])("keeps clear and tinted windows transmissive with physical refraction and sharp reflections (%s)", color => {
    const source = new MeshLambertMaterial({
      color, transparent: true, opacity: 0.5, depthWrite: false, vertexColors: true,
    });
    const copy = photoMaterial(source, true);
    expect(copy.transmission).toBeCloseTo(0.94);
    expect(copy.thickness).toBeGreaterThan(0.1);
    expect(copy.attenuationDistance).toBeGreaterThan(0);
    expect(copy.attenuationColor.equals(source.color)).toBe(true);
    expect(copy.opacity).toBe(1);
    expect(copy.transparent).toBe(false);
    expect(copy.depthWrite).toBe(true);
    expect(copy.roughness).toBeLessThan(0.05);
    expect(copy.clearcoat).toBe(0.35);
    expect(copy.clearcoatRoughness).toBeLessThan(0.05);
    expect(copy.specularIntensity).toBe(1);
    expect(copy.envMapIntensity).toBe(0.95);
    expect(copy.color.equals(source.color)).toBe(true);
    expect(copy.vertexColors).toBe(true);
    const shader = {
      vertexShader: "#include <beginnormal_vertex>\n#include <defaultnormal_vertex>",
      fragmentShader: "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>",
    };
    copy.onBeforeCompile(shader as never, {} as never);
    expect(shader.vertexShader).toContain("determinant(mat3(instanceMatrix))");
    expect(shader.fragmentShader).not.toContain("photoWearPattern");
    expect(source.opacity).toBe(0.5);
    expect(source.depthWrite).toBe(false);
    copy.dispose();
    source.dispose();
  });

  it("classifies LDraw material finishes and splits mixed instanced batches without mutating editor meshes", () => {
    expect(classifyLdrawMaterial("383")).toBe("chrome");
    expect(classifyLdrawMaterial("184")).toBe("metallic");
    expect(classifyLdrawMaterial("297")).toBe("pearl");
    expect(classifyLdrawMaterial("256")).toBe("rubber");
    expect(classifyLdrawMaterial("47")).toBe("clear");
    expect(classifyLdrawMaterial("4")).toBe("abs");

    const root = new Group();
    const geometry = new BoxGeometry(1, 1, 1);
    const sourceMaterial = new MeshLambertMaterial({ color: 0xffffff });
    const mesh = new InstancedMesh(geometry, sourceMaterial, 3);
    mesh.name = "ldraw:3001.dat";
    mesh.userData.instanceColorCodes = ["4", "383", "256"];
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(-2, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(0, 0, 0));
    mesh.setMatrixAt(2, new Matrix4().makeTranslation(2, 0, 0));
    mesh.setColorAt(0, new Color("#b40000"));
    mesh.setColorAt(1, new Color("#cecece"));
    mesh.setColorAt(2, new Color("#212121"));
    root.add(mesh);

    const photo = createPhotoModel([root]);
    const splitMeshes = photo.model.children[0].children as InstancedMesh[];
    expect(splitMeshes).toHaveLength(3);
    const byName = new Map(splitMeshes.map(item => [item.name, item]));
    const absMat = byName.get("ldraw:3001.dat:abs")!.material as ReturnType<typeof photoMaterial>;
    const chromeMat = byName.get("ldraw:3001.dat:chrome")!.material as ReturnType<typeof photoMaterial>;
    const rubberMat = byName.get("ldraw:3001.dat:rubber")!.material as ReturnType<typeof photoMaterial>;
    expect(absMat.metalness).toBe(0);
    expect(chromeMat.metalness).toBeGreaterThan(0.9);
    expect(chromeMat.roughness).toBeLessThan(0.1);
    expect(rubberMat.roughness).toBeGreaterThan(0.7);
    expect(rubberMat.sheen).toBeGreaterThan(0);
    expect(mesh.count).toBe(3);
    expect(mesh.material).toBe(sourceMaterial);
    photo.dispose();
    geometry.dispose();
    sourceMaterial.dispose();
  });

  it("does not turn invisible or fully opaque materials into clear plastic", () => {
    for (const opacity of [0, 1]) {
      const source = new MeshLambertMaterial({ transparent: true, opacity });
      const copy = photoMaterial(source);
      expect(copy.transmission).toBe(0);
      expect(copy.opacity).toBe(opacity);
      copy.dispose();
      source.dispose();
    }
  });

  it("does not let clear windows cast opaque shadows or change their editor materials", () => {
    const source = new MeshLambertMaterial({ transparent: true, opacity: 0.5, depthWrite: false });
    const pane = new Mesh(new BoxGeometry(2, 2, 0.1), source);
    pane.castShadow = true;
    const photo = createPhotoModel([pane]);
    const copy = photo.model.children[0] as Mesh;
    expect(copy.castShadow).toBe(false);
    expect(pane.castShadow).toBe(true);
    expect(pane.material).toBe(source);
    expect(source.opacity).toBe(0.5);
    photo.dispose();
  });

  it("keeps the physical environment BRDF and catalog colors without arbitrary light attenuation", () => {
    const source = new MeshLambertMaterial({ color: 0x0055bb, vertexColors: true });
    const material = photoMaterial(source);
    const shader = {
      vertexShader: "#include <beginnormal_vertex>\n#include <defaultnormal_vertex>",
      fragmentShader: "#include <lights_fragment_maps>\n#include <lights_fragment_end>",
    };
    material.onBeforeCompile(shader as never, {} as never);
    expect(shader.fragmentShader).not.toContain("iblIrradiance *=");
    expect(shader.fragmentShader).not.toMatch(/\bradiance\s*\*=/);
    expect(shader.fragmentShader).toContain("#include <lights_fragment_maps>");
    expect(material.color.equals(source.color)).toBe(true);
    expect(material.vertexColors).toBe(true);
    expect(shader.vertexShader).toContain("determinant(mat3(instanceMatrix))");
    expect(material.metalness).toBe(0);
    material.dispose();
    source.dispose();
  });

  it("preserves world transforms, instance colors, hidden parts and source resources", () => {
    const parent = new Group();
    parent.position.set(10, 4, -8);
    const root = new Group();
    root.position.set(2, 0, 1);
    parent.add(root);
    const geometry = new BoxGeometry();
    const material = new MeshLambertMaterial({ color: "white" });
    const mesh = new InstancedMesh(geometry, material, 2);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(-2, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(2, 0, 0));
    mesh.setColorAt(0, new Color("blue"));
    mesh.setColorAt(1, new Color("yellow"));
    const hidden = new Mesh(geometry, material);
    hidden.visible = false;
    const lines = new LineSegments(geometry, new LineBasicMaterial());
    root.add(mesh, hidden, lines);
    const originalGeometryDispose = vi.spyOn(geometry, "dispose");
    const originalMaterialDispose = vi.spyOn(material, "dispose");
    const photo = createPhotoModel([root]);
    const copy = photo.model.children[0].children[0] as InstancedMesh;
    expect(copy.geometry).not.toBe(geometry);
    expect(copy.material).not.toBe(material);
    expect(copy.instanceColor?.array).toEqual(mesh.instanceColor?.array);
    expect(copy.castShadow && copy.receiveShadow).toBe(true);
    expect(photo.model.children[0].children[1].visible).toBe(false);
    expect(photo.model.children[0].children[2].visible).toBe(false);
    expect(new Box3().setFromObject(copy).getCenter(new Vector3()).toArray()).toEqual([12, 4, -7]);
    photo.dispose();
    expect(originalGeometryDispose).not.toHaveBeenCalled();
    expect(originalMaterialDispose).not.toHaveBeenCalled();
    expect(mesh.material).toBe(material);
    expect(lines.visible).toBe(true);
    expect(root.parent).toBe(parent);
  });

  it("smooths curved facets without rounding off right-angled brick corners", () => {
    const cylinder = new CylinderGeometry(1, 1, 2, 16).toNonIndexed();
    cylinder.computeVertexNormals();
    const originalNormals = cylinder.getAttribute("normal").array.slice();
    const smooth = photoGeometry(cylinder);
    const positions = smooth.getAttribute("position");
    const normals = smooth.getAttribute("normal");
    let compared = 0;
    for (let i = 0; i < positions.count; i++) {
      if (Math.abs(normals.getY(i)) > 0.5) continue; // Top/bottom caps stay sharp.
      const radial = new Vector3(positions.getX(i), 0, positions.getZ(i)).normalize();
      expect(radial.dot(new Vector3().fromBufferAttribute(normals, i))).toBeGreaterThan(0.99);
      compared++;
    }
    expect(compared).toBeGreaterThan(0);
    expect(cylinder.getAttribute("normal").array).toEqual(originalNormals);
    const box = photoGeometry(new BoxGeometry());
    const boxNormals = box.getAttribute("normal");
    for (let i = 0; i < boxNormals.count; i++) {
      const normal = new Vector3().fromBufferAttribute(boxNormals, i);
      expect(Math.max(Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z))).toBe(1);
    }
  });

  it("retains authored smooth normals instead of replacing them with inferred crease normals", () => {
    const geometry = new CylinderGeometry(1, 1, 2, 12);
    const original = geometry.getAttribute("normal").array.slice();
    const result = photoGeometry(geometry);
    expect(result.getAttribute("normal").array).toEqual(original);
    expect(result.index?.array).toEqual(geometry.index?.array);
    expect(result.getAttribute("normal")).not.toBe(geometry.getAttribute("normal"));
    result.dispose(); geometry.dispose();
  });

  it("excludes mesh-based edge shaders, including their fake bounds and materials", () => {
    const root = new Group();
    const material = new MeshLambertMaterial();
    root.add(new Mesh(new BoxGeometry(), material));
    const overlay = new Mesh(new BoxGeometry(100, 100, 100), new ShaderMaterial());
    overlay.userData.isWideEdgeMesh = true;
    overlay.name = "ldraw:instanced-edges";
    root.add(overlay);
    const photo = createPhotoModel([root]);
    const copy = photo.model.children[0].children[1] as Mesh;
    expect(copy.visible).toBe(false);
    expect(copy.material).toBe(overlay.material);
    expect(copy.geometry).toBe(overlay.geometry);
    const bounds = new Box3();
    photo.model.traverseVisible(object => {
      if (object instanceof Mesh) bounds.expandByObject(object);
    });
    expect(bounds.getSize(new Vector3()).toArray()).toEqual([1, 1, 1]);
    expect(overlay.visible).toBe(true);
    photo.dispose();
  });

  it("preserves packed face colors while replacing packed normals and excluding instance-only editor attributes", () => {
    const source = new BoxGeometry();
    const normals = source.getAttribute("normal");
    source.setAttribute("normal", new BufferAttribute(
      Int8Array.from(normals.array, value => Math.round(value * 127)), 3, true,
    ));
    source.setAttribute("color", new BufferAttribute(
      new Uint8Array(source.getAttribute("position").count * 3).fill(128), 3, true,
    ));
    source.setAttribute("instructionFocus", new InstancedBufferAttribute(new Float32Array([0, 1]), 1));
    const result = photoGeometry(source);
    expect(result.getAttribute("normal").array).toBeInstanceOf(Float32Array);
    expect(result.getAttribute("normal").normalized).toBe(false);
    expect(result.getAttribute("color").normalized).toBe(true);
    expect(result.getAttribute("color").getX(0)).toBeCloseTo(128 / 255);
    expect(result.getAttribute("instructionFocus")).toBeUndefined();
    expect(source.getAttribute("instructionFocus").count).toBe(2);
    expect(source.getAttribute("normal").array).toBeInstanceOf(Int8Array);
    result.dispose();
  });

  it("rejects empty or canceled photo exports instead of saving a blank image", async () => {
    const camera = new PerspectiveCamera();
    await expect(renderView([], camera, "photo")).rejects.toThrow("empty");
    const controller = new AbortController();
    controller.abort();
    await expect(renderView([], camera, "photo", { signal: controller.signal })).rejects.toThrow("cancelled");
  });

  it("tiles 4K exports and scales GPU memory budgets down for large models and compact fallback", () => {
    const normal = photoMemoryPlan(3840, 2160, 2 * 1024 * 1024, 50_000, 8192, false);
    expect(normal.tiles).toHaveLength(4);
    expect(normal.tileWidth).toBe(1920);
    expect(normal.tileHeight).toBe(1080);
    expect(normal.tiles.reduce((sum, t) => sum + t.width * t.height, 0)).toBe(3840 * 2160);

    const large = photoMemoryPlan(3840, 2160, 24 * 1024 * 1024, 2_000_000, 4096, false);
    expect(large.tileWidth).toBeLessThanOrEqual(1280);
    expect(large.tileHeight).toBeLessThanOrEqual(1280);
    expect(large.samples).toBe(12);
    expect(large.shadowMapSize).toBe(1024);
    expect(large.occlusionMaxEdge).toBe(1024);
    expect(large.tiles.reduce((sum, t) => sum + t.width * t.height, 0)).toBe(3840 * 2160);

    const fallback = photoMemoryPlan(3840, 2160, 24 * 1024 * 1024, 2_000_000, 2048, true);
    expect(fallback.tileWidth).toBeLessThanOrEqual(960);
    expect(fallback.samples).toBe(8);
    expect(fallback.geometryBudget).toBe(0);
    expect(fallback.bevelBudget).toBe(0);
    expect(fallback.tiles.reduce((sum, t) => sum + t.width * t.height, 0)).toBe(3840 * 2160);
  });

  it("reports reproducible AO target and peak attachment memory for normal and tiled exports", () => {
    const normal = photoMemoryPlan(1920, 1080, 2 * 1024 * 1024, 50_000, 8192);
    expect(normal.tiles).toHaveLength(1);
    expect([normal.occlusionWidth, normal.occlusionHeight]).toEqual([1536, 864]);
    expect(normal.occlusionPeakGpuBytes).toBe(1536 * 864 * 16);
    expect(normal.occlusionPeakGpuBytes / (1024 * 1024)).toBeCloseTo(20.25);

    const large = photoMemoryPlan(3840, 2160, 24 * 1024 * 1024, 2_000_000, 4096);
    expect(large.tiles).toHaveLength(6);
    expect([large.occlusionWidth, large.occlusionHeight]).toEqual([1024, 576]);
    expect(large.occlusionPeakGpuBytes).toBe(1024 * 576 * 16);
    expect(large.occlusionPeakGpuBytes / (1024 * 1024)).toBe(9);
    expect(photoOcclusionFootprint(3840, 2160, large.occlusionMaxEdge)).toEqual({
      width: large.occlusionWidth,
      height: large.occlusionHeight,
      peakGpuBytes: large.occlusionPeakGpuBytes,
    });
  });

  it("keeps contact radius tied to brick thickness rather than export resolution", () => {
    const scene = new Scene();
    const floor = new Mesh(new PlaneGeometry(10, 10), new ShadowMaterial());
    const brick = new Mesh(new BoxGeometry(2, 1, 1), new MeshLambertMaterial());
    brick.receiveShadow = true;
    scene.add(brick, floor);
    expect(photoContactRadius(scene, 20, floor)).toBeCloseTo(0.25);
    expect(photoOcclusionFootprint(1920, 1080, 1536).height).toBe(864);
    expect(photoOcclusionFootprint(3840, 2160, 1024).height).toBe(576);
    floor.geometry.dispose();
    (floor.material as ShadowMaterial).dispose();
    brick.geometry.dispose();
    (brick.material as MeshLambertMaterial).dispose();
  });

  it("keeps large indexed meshes compact without de-indexing when the geometry budget is exhausted", () => {
    const source = new BoxGeometry(2, 1, 1);
    const disposeSpy = vi.spyOn(source, "dispose");
    const root = new Group();
    root.add(new Mesh(source, new MeshLambertMaterial({ color: 0xffffff })));
    const photo = createPhotoModel([root], { geometryBudget: 0, bevelBudget: 0 });
    const copy = photo.model.children[0].children[0] as Mesh;
    expect(copy.geometry).not.toBe(source);
    expect(copy.geometry.index).toBe(source.index);
    expect(copy.geometry.getAttribute("position")).toBe(source.getAttribute("position"));
    expect(copy.geometry.hasAttribute("photoEdgeDistance")).toBe(false);
    photo.dispose();
    expect(disposeSpy).not.toHaveBeenCalled();
    source.dispose();
  });

  it("adds sharp side-seam bevel edges to indexed curved parts with smooth authored normals", () => {
    // Indexed curved geometry (like an arch or cylinder) has smooth normals along the curve
    // and sharp 90-degree seams where the curve meets flat side faces.
    const curved = new CylinderGeometry(1, 1, 2, 16);
    expect(curved.index).not.toBeNull();
    const root = new Group();
    root.add(new Mesh(curved, new MeshLambertMaterial({ color: 0xffffff })));
    const photo = createPhotoModel([root]);
    const copy = photo.model.children[0].children[0] as Mesh;
    expect(copy.geometry.index).toBeNull();
    const distances = copy.geometry.getAttribute("photoEdgeDistance");
    expect(distances).toBeDefined();
    let marked = 0, smooth = 0;
    for (let i = 0; i < distances.array.length; i++) {
      if (distances.array[i] < 1_000_000) marked++;
      else smooth++;
    }
    expect(marked).toBeGreaterThan(0);
    expect(smooth).toBeGreaterThan(0);
    photo.dispose();
    curved.dispose();
  });
});
