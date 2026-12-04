import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, Mesh, ShaderMaterial, Vector3 } from "three";
import { connectionFixture, partLine } from "../connections/fixtures";
import { createImportedGroup } from "./imported-scene";
import { InstanceIndex } from "./instance-index";
import { partOutlineGeometry } from "./part-outline-geometry";
import { createSoftwareScene } from "./software-scene";
import { engineFixture } from "./engine-fixtures";

describe("live outline geometry", () => {
  it.each(["wide", "thin", "legacy"] as const)("ignores %s edge batches in a large compact indexed scene", mode => {
    const model = engineFixture(2_000, 4);
    const root = createImportedGroup(model, { compactFaces: true, edges: mode });
    if (mode === "wide") {
      const edges = root.children.find(child => child.name === "ldraw:instanced-edges") as Mesh;
      const material = edges.material as ShaderMaterial;
      material.uniforms.lineWidth.value = 18;
      material.uniforms.edgeContrast.value = 1;
    }
    const index = new InstanceIndex(root, model), id = model.instances[500].id;
    const before = partOutlineGeometry(id, root, null, undefined, 0)!;
    expect(before.geometry.length).toBeGreaterThan(0);
    expect(before.geometry.every(draw => draw.positions.length < 100)).toBe(true);
    expect(before.geometry.some(draw => draw.indices)).toBe(true);
    const moved = [...model.instances[500].matrix] as typeof model.instances[500]["matrix"];
    moved[3] += 20;
    index.preview(id, moved, false);
    const boundsOnly = partOutlineGeometry(id, root, null, undefined, 0, true)!;
    expect(boundsOnly.geometry).toHaveLength(0);
    expect(boundsOnly.bounds.min.x - before.bounds.min.x).toBeCloseTo(1);
    expect(root.children.some(child => child.name === "ldraw:instanced-edges")).toBe(true);
    for (const child of root.children) {
      if ("geometry" in child) (child.geometry as BoxGeometry).dispose();
    }
  });
  it("reads repeated local slots, their parent transform and live drag previews", () => {
    const root = new Group(), geometry = new BoxGeometry(2, 1, 1), material = new MeshBasicMaterial();
    const draw = new InstancedMesh(geometry, material, 2);
    draw.userData.brickIds = ["first", "second"];
    draw.setMatrixAt(0, new Matrix4());
    draw.setMatrixAt(1, new Matrix4().makeTranslation(4, 0, 0));
    root.position.y = 3; root.add(draw);
    const first = partOutlineGeometry("first", null, root, undefined, 12)!;
    const second = partOutlineGeometry("second", null, root, undefined, 12)!;
    expect(new Vector3().applyMatrix4(first.geometry[0].matrix).toArray()).toEqual([0, 3, 0]);
    expect(new Vector3().applyMatrix4(second.geometry[0].matrix).toArray()).toEqual([4, 3, 0]);
    expect(second.geometry[0].positions).toBe(geometry.getAttribute("position").array);
    draw.setMatrixAt(1, new Matrix4().makeTranslation(7, 2, 0));
    const moved = partOutlineGeometry("second", null, root, undefined, 12)!;
    expect(new Vector3().applyMatrix4(moved.geometry[0].matrix).toArray()).toEqual([7, 5, 0]);
    geometry.dispose(); material.dispose();
  });
  it("uses imported preview slots rather than the persisted occurrence matrix", () => {
    const model = connectionFixture(partLine("3003"));
    const root = createImportedGroup(model), index = new InstanceIndex(root, model);
    root.position.y = 4;
    const instance = model.instances[0], moved = [...instance.matrix] as typeof instance.matrix;
    moved[3] += 100; moved[7] -= 40;
    index.preview(instance.id, moved);
    const part = partOutlineGeometry(instance.id, root, null, undefined, 4)!;
    expect(new Vector3().applyMatrix4(part.geometry[0].matrix).toArray()).toEqual([5, 6, 0]);
    expect(instance.matrix[3]).toBe(0);
  });
  it("uses full source geometry and current matrices in sampled software scenes", async () => {
    const model = connectionFixture(partLine("3003")), scene = await createSoftwareScene(model);
    const instance = model.instances[0], record = scene.records.get(instance.id)!;
    record.local = record.local.subarray(0, 9);
    record.currentMatrix = [...record.currentMatrix];
    record.currentMatrix[3] = 60;
    const part = partOutlineGeometry(instance.id, null, null, scene, 4)!;
    expect(part.geometry.reduce((n, draw) => n + draw.positions.length, 0)).toBeGreaterThan(record.local.length);
    expect(new Vector3().applyMatrix4(part.geometry[0].matrix).toArray()).toEqual([3, 4, 0]);
    expect(partOutlineGeometry("deleted", null, null, scene, 4)).toBeNull();
  });
});
