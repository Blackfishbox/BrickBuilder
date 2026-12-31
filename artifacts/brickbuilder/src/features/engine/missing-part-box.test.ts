import { InstancedMesh, Material, Raycaster, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { engineFixture } from "./engine-fixtures";
import { createImportedGroup, createImportedGroupAsync, disposeImportedScene } from "./imported-scene";
import { InstanceIndex } from "./instance-index";
import { missingPartBox } from "./missing-part-box";
import { createSoftwareScene, updateSoftwareScene } from "./software-scene";
import { stackingBounds } from "./stacking";

const size = (name?: string) => missingPartBox(name).half.map(value => Math.round(value * 2));

function modelWithMissingPart() {
  const model = engineFixture(3, 1);
  const instance = model.instances[1];
  instance.reference = "3701.dat";
  instance.part = { ...instance.part, ldrawId: "3701", name: "Technic Brick  1 x  4 with Holes", status: "missing" };
  return model;
}

describe("boxes for missing parts", () => {
  it.each([
    ["Technic Brick  1 x  4 with Holes", [80, 24, 20]],
    ["Plate  2 x  6", [120, 8, 40]],
    ["Tile 1 × 2", [40, 8, 20]],
    ["Brick  1 x  2 x  5", [40, 120, 20]],
    ["Wedge  3 x  4 x  0.667", [80, 16, 60]],
    ["Panel  3 x  2 x  1/3", [40, 8, 60]],
    ["Slope Brick 45  2 x  4", [80, 24, 40]],
    ["Technic Beam  7", [20, 20, 140]],
    ["Technic Axle  5", [100, 12, 12]],
    ["Technic Pin Long with Friction", [60, 16, 16]],
    ["Technic Gear 24 Tooth", [65, 65, 20]],
    ["Something new", [20, 24, 20]],
    [undefined, [20, 24, 20]],
  ])("reads the size of %s", (name, expected) => expect(size(name)).toEqual(expected));

  it("stays small for absurd numbers", () => {
    for (const value of size("Plate 99999 x 0 x 99999")) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(48 * 24);
    }
  });

  it("shows a translucent, selectable box in the editor only", async () => {
    const model = modelWithMissingPart(), id = model.instances[1].id;
    const plain = createImportedGroup(model);
    expect(plain.children.some(child => (child.userData.brickIds as string[]).includes(id))).toBe(false);
    disposeImportedScene(plain);

    const root = await createImportedGroupAsync(model, { missingParts: true, viewport: "standard" });
    const index = new InstanceIndex(root, model);
    const faces = root.children.find(child => child instanceof InstancedMesh && (child.userData.brickIds as string[]).includes(id)) as InstancedMesh;
    expect((faces.material as Material).transparent).toBe(true);
    expect((faces.material as Material).opacity).toBeLessThan(0.5);
    const box = index.bounds(id)!, center = box.getCenter(new Vector3());
    expect(box.getSize(new Vector3()).x).toBeCloseTo(4);
    const ray = new Raycaster(new Vector3(center.x, 50, center.z), new Vector3(0, -1, 0));
    expect(index.pick(ray)?.id).toBe(id);
    disposeImportedScene(root);
  });

  it("does not take part in collisions or stacking", () => {
    const model = modelWithMissingPart();
    expect(stackingBounds(model).has(model.instances[1].id)).toBe(false);
  });

  it("keeps a loaded part apart from a missing one with the same number", () => {
    const model = engineFixture(2, 1), [loaded, missing] = model.instances;
    missing.part = { ...missing.part, name: "Plate  1 x  2", status: "missing" };
    const root = createImportedGroup(model, { compactFaces: false, edges: "wide", missingParts: true });
    const batches = root.children.map(child => child.userData.brickIds as string[]);
    expect(batches.every(ids => ids.length === 1)).toBe(true);
    expect(batches.flat()).toEqual(expect.arrayContaining([loaded.id, missing.id]));
    expect(new Set(root.children.map(child => child.userData.batchKey)).size).toBe(root.children.length);
    disposeImportedScene(root);
  });

  it("follows moves, deletion and undo", async () => {
    const model = modelWithMissingPart(), missing = model.instances[1];
    const root = await createImportedGroupAsync(model, { missingParts: true, viewport: "standard" });
    const index = new InstanceIndex(root, model);
    const before = index.bounds(missing.id)!.clone();
    const matrix = [...missing.matrix] as typeof missing.matrix; matrix[3] += 20;
    const moved = { ...model, instances: model.instances.map(value => value === missing ? { ...value, matrix } : value) };
    expect(index.update(moved)).toBe(true);
    expect(index.bounds(missing.id)!.min.x).toBeCloseTo(before.min.x + 1);
    expect(index.update({ ...model, instances: model.instances.filter(value => value !== missing) })).toBe(true);
    expect(index.bounds(missing.id)).toBeNull();
    expect(index.update({ ...model })).toBe(true);
    expect(index.bounds(missing.id)!.min.x).toBeCloseTo(before.min.x);
    disposeImportedScene(root);
  });

  it("is also drawn without WebGL", async () => {
    const model = modelWithMissingPart(), id = model.instances[1].id;
    const scene = await createSoftwareScene(model);
    const slots = scene.records.get(id)!.slots;
    expect(slots).toHaveLength(12);
    expect(slots.every(slot => scene.alpha[slot] < 0.5)).toBe(true);
    expect(updateSoftwareScene(scene, { ...model, instances: model.instances.filter(value => value.id !== id) })).toBe(true);
    expect(scene.instanceBounds.has(id)).toBe(false);
  });
});
