import { describe, expect, it } from "vitest";
import { createEmptyDocument, normalizeDocument, type BuilderDocument } from "../editor/model";
import { commit, createHistory, undo } from "../editor/history";
import { jointScopeIds, setJointAngle } from "../editor/joint-edit";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { hierarchyRecords } from "./dataset";
import { detectJointLimits } from "../engine/joint-limits";
import { activeConnections, snapConnection } from "./engine";
import { connectionFixture, partLine } from "./fixtures";
import { splitAssembly } from "./joint-assembly";
import { contactKind, detectJoints, jointViews } from "./joints";
import { isUnitBrick } from "./unit-brick";
import type { Connector } from "./types";

const ALONG_Z = "0 0 -1 0 1 0 1 0 0";

function build(...lines: string[]) {
  const imported = connectionFixture(lines.join("\n"));
  const document: BuilderDocument = { ...createEmptyDocument(), imported };
  return { document, ids: imported.instances.map(instance => instance.id) };
}

function installAssemblyResources(document: BuilderDocument, references: string[]) {
  const model = document.imported!;
  const template = Object.values(model.resources)[0];
  for (const reference of references) {
    const path = `parts/${reference}.dat`;
    const record = hierarchyRecords()[path];
    if (!record) throw new Error(`Missing pinned assembly fixture: ${path}`);
    model.resources[path] = {
      ...template, path, content: record.refs.join("\n"), sha256: record.sha256,
    };
  }
}

/** Two 1×2 Technic bricks side by side on one pin. */
const pinned = (...extra: string[]) =>
  build(partLine("3700"), partLine("3700", 0, 0, 20), partLine("2780", 0, 10, 10, ALONG_Z), ...extra);

const matrixOf = (document: BuilderDocument, id: string) =>
  document.imported!.instances.find(instance => instance.id === id)!.matrix;

function snappedPair(target: string, moving: string, position: { x: number; y: number; z: number }) {
  const fixture = connectionFixture([partLine(target), partLine(moving, 160)].join("\n"));
  const ids = fixture.instances.map(instance => instance.id);
  const snap = snapConnection(fixture, ids[1], position);
  if (!snap) throw new Error(`Could not build ${moving}/${target} joint fixture`);
  const imported = {
    ...fixture,
    instances: fixture.instances.map(instance =>
      instance.id === ids[1] ? { ...instance, matrix: snap.matrix } : instance,
    ),
  };
  return { document: { ...createEmptyDocument(), imported }, ids };
}

describe("joint detection", { timeout: 30_000 }, () => {
  it("does not treat studs of larger parts as joints", () => {
    const stack = build(partLine("3024"), partLine("3024", 0, -8), partLine("3024", 0, -16));
    for (const id of stack.ids) {
      expect(detectJoints(stack.document, id).joints).toHaveLength(0);
      expect(jointViews(stack.document, id)).toHaveLength(0);
    }
  });

  it("turns each stacked 1×1 brick separately on its stud", () => {
    const stack = build(partLine("3005"), partLine("3005", 0, -24), partLine("3005", 0, -48));
    const [bottom, middle, top] = stack.ids;
    // Installed parts carry their library name; the connection fixture does not.
    stack.document.imported!.instances.forEach(instance => { instance.part.name = "Brick 1 x 1"; });
    expect(jointViews(stack.document, middle)).toHaveLength(2);
    const [view, ...more] = jointViews(stack.document, top);
    expect(more).toHaveLength(0);
    expect(view).toMatchObject({ kind: "stud", side: [top] });
    const turned = setJointAngle(stack.document, view, view.side, 45);
    expect(matrixOf(turned, top)).not.toEqual(matrixOf(stack.document, top));
    expect(matrixOf(turned, middle)).toEqual(matrixOf(stack.document, middle));
    expect(matrixOf(turned, bottom)).toEqual(matrixOf(stack.document, bottom));
    expect(jointViews(turned, top)[0]).toMatchObject({ saved: true, angle: 45 });
  });

  it.each([
    "Brick 1 x 1", "Brick  1 x  1 Round with Hollow Stud", "Brick, Round 1 x 1",
    "Brick, Modified 1 x 1 with Studs on 4 Sides", "Brick 1 x 1 x 2",
  ])("treats %s as a 1×1 brick", name => {
    const figure = build(partLine("3005"));
    figure.document.imported!.instances[0].part.name = name;
    expect(isUnitBrick(figure.document.imported!, figure.ids[0])).toBe(true);
  });

  it("offers a joint only to the parts that sit at it", () => {
    const hinge = build(partLine("3937"), partLine("3938"), partLine("3024", 0, -8));
    expect(jointViews(hinge.document, hinge.ids[1])).toHaveLength(1);
    expect(jointViews(hinge.document, hinge.ids[2])).toHaveLength(0);
  });

  it("keeps distinct saved pivots separate when the same parts share an axis", () => {
    const fixture = pinned();
    const [original] = jointViews(fixture.document, fixture.ids[0]);
    const secondSetting = {
      ...original.setting,
      point: [
        original.setting.point[0] + 1,
        original.setting.point[1],
        original.setting.point[2],
      ] as [number, number, number],
    };
    const document = { ...fixture.document, joints: [original.setting, secondSetting] };

    const samePair = jointViews(document, fixture.ids[0]).filter(view =>
      view.setting.first === original.setting.first && view.setting.second === original.setting.second);
    expect(samePair).toHaveLength(2);
    expect(new Set(samePair.map(view => view.key)).size).toBe(2);
  });

  it("recognizes hinge fingers, pins and axles in round holes", () => {
    const hinge = build(partLine("3937"), partLine("3938"));
    expect(detectJoints(hinge.document, hinge.ids[1]).joints.map(joint => joint.kind)).toEqual(["hinge"]);
    const pin = pinned();
    const [joint] = detectJoints(pin.document, pin.ids[0]).joints;
    expect(joint.kind).toBe("pin");
    // The pin joins two bodies; the angle is measured between the bricks.
    expect([joint.first, joint.second].sort()).toEqual([pin.ids[0], pin.ids[1]].sort());
    expect(joint.side).toEqual([pin.ids[0]]);
    const axle = build(partLine("3700"), partLine("3705", 0, 10, 0, ALONG_Z));
    expect(detectJoints(axle.document, axle.ids[1]).joints.map(joint => joint.kind)).toEqual(["axle"]);
  });

  it("offers both minifigure shoulders and wrists from the assembled torso", () => {
    const figure = build(partLine("76382"));
    installAssemblyResources(figure.document, ["76382", "973", "3818", "3819", "3820"]);
    const views = jointViews(figure.document, figure.ids[0]);
    expect(new Set(views.map(view => view.key)).size).toBe(views.length);
    const split = splitAssembly(figure.document, figure.ids[0])!;
    const referenceById = new Map(split.document.imported!.instances.map(part => [part.id, part.reference]));
    const pairs = views.map(view =>
      [referenceById.get(view.setting.first), referenceById.get(view.setting.second)].sort().join("|"),
    ).sort();

    expect(pairs).toEqual([
      "3818.dat|3820.dat", "3818.dat|973.dat", "3819.dat|3820.dat", "3819.dat|973.dat",
    ]);
    expect(views.every(view => view.kind === "pin" && view.split === figure.ids[0])).toBe(true);

    const wrist = views.find(view => {
      const pair = [referenceById.get(view.setting.first), referenceById.get(view.setting.second)];
      return pair.includes("3820.dat");
    })!;
    const selectedHand = wrist.side.find(id => split.document.imported!.instances.some(part => part.id === id))!;
    const turned = setJointAngle(figure.document, wrist, wrist.side, 45);
    expect(matrixOf(turned, selectedHand)).not.toEqual(matrixOf(split.document, selectedHand));
    expect(jointViews(turned, selectedHand).some(view => Math.abs(view.angle) === 45)).toBe(true);
  });

  it("offers independent pivots for both legs in the assembled minifigure legs", () => {
    const figure = build(partLine("970c00"));
    installAssemblyResources(figure.document, ["970c00", "3815c01", "3815", "3816", "3817"]);
    const views = jointViews(figure.document, figure.ids[0]);
    const split = splitAssembly(figure.document, figure.ids[0])!;
    const referenceById = new Map(split.document.imported!.instances.map(part => [part.id, part.reference]));
    const pairs = views.map(view =>
      [referenceById.get(view.setting.first), referenceById.get(view.setting.second)].sort().join("|"),
    ).sort();

    expect(pairs).toEqual(["3815.dat|3816.dat", "3815.dat|3817.dat"]);
    expect(views.every(view => view.kind === "pin" && view.split === figure.ids[0])).toBe(true);

    const leftLeg = split.document.imported!.instances.find(part => part.reference === "3816.dat")!;
    const rightLeg = split.document.imported!.instances.find(part => part.reference === "3817.dat")!;
    const hip = split.document.imported!.instances.find(part => part.reference === "3815.dat")!;
    const leftLegView = views.find(view =>
      [referenceById.get(view.setting.first), referenceById.get(view.setting.second)].includes("3816.dat"),
    )!;
    expect(leftLegView.side).toContain(leftLeg.id);
    expect(leftLegView.side).not.toContain(rightLeg.id);

    const turned = setJointAngle(figure.document, leftLegView, leftLegView.side, 45);
    expect(matrixOf(turned, leftLeg.id)).not.toEqual(matrixOf(split.document, leftLeg.id));
    expect(matrixOf(turned, rightLeg.id)).toEqual(matrixOf(split.document, rightLeg.id));
    expect(matrixOf(turned, hip.id)).toEqual(matrixOf(split.document, hip.id));
    expect(jointViews(turned, leftLeg.id).some(view => Math.abs(view.angle) === 45)).toBe(true);
  });

  it("connects minifigure arms that Studio places slightly beside the pivot", () => {
    // Tilted shoulder matrices are rounded, and the whole figure is turned by 20°.
    const turnedFigure = (x: number, z: number) => [Math.cos(0.35) * x + Math.sin(0.35) * z, -Math.sin(0.35) * x + Math.cos(0.35) * z];
    const line = (part: string, x: number, y: number, basis: number[]) => {
      const [px, pz] = turnedFigure(x, 0);
      const rows = [0, 1, 2].map(row => basis.slice(row * 3, row * 3 + 3));
      const c = Math.cos(0.35), s = Math.sin(0.35);
      const composed = [
        ...rows[0].map((value, i) => c * value + s * rows[2][i]), ...rows[1],
        ...rows[0].map((value, i) => -s * value + c * rows[2][i]),
      ];
      return partLine(part, px, y, pz, composed.join(" "));
    };
    const figure = build(
      line("973", 0, 0, [1, 0, 0, 0, 1, 0, 0, 0, 1]),
      line("3819", 15.65, 9.1, [0.985, 0.17, 0, -0.17, 0.985, 0, 0, 0, 1]),
    );
    installAssemblyResources(figure.document, ["973", "3819"]);
    expect(jointViews(figure.document, figure.ids[1])).toHaveLength(1);
  });

  it("excludes an axle locked in an axle hole", () => {
    const gear = build(partLine("3647"), partLine("3705", 0, 0, 0, ALONG_Z));
    expect(activeConnections(gear.document.imported!, gear.ids[1])).not.toHaveLength(0);
    expect(detectJoints(gear.document, gear.ids[1]).joints).toHaveLength(0);
  });

  it("classifies clips, ball joints and fixed generic connectors", () => {
    const connector = (patch: Partial<Connector>) => ({
      family: "generic", group: "", bounding: "sph 8", placement: "free", ...patch,
    }) as Connector;
    expect(contactKind(connector({ family: "clip" }), connector({ family: "cylinder" }))).toBe("clip");
    expect(contactKind(connector({}), connector({}))).toBe("ball");
    expect(contactKind(connector({ group: "hgPlB", bounding: "cyl 6 16" }), connector({}))).toBe("hinge");
    expect(contactKind(connector({ bounding: "box 2 2 2" }), connector({}))).toBeNull();
  });
});

describe("turning a joint", { timeout: 60_000 }, () => {
  it.each([
    ["hinge", () => build(partLine("3937"), partLine("3938")), 1],
    ["clip", () => snappedPair("4085a", "30374", { x: 0.02, y: -0.2, z: -1.02 }), 1],
    ["pin", () => pinned(), 0],
    ["axle", () => build(partLine("3700"), partLine("3705", 0, 10, 0, ALONG_Z)), 1],
    ["ball", () => snappedPair("14417", "30396", { x: 0.02, y: -0.2, z: -1.5 }), 1],
  ] as const)("sets and undoes a 45° preset for a %s joint", (kind, fixture, selectedIndex) => {
    const { document, ids } = fixture();
    const selectedId = ids[selectedIndex];
    const view = jointViews(document, selectedId).find(entry => entry.kind === kind);
    expect(view, `${kind} joint view`).toBeDefined();
    expect(view!.angle).toBe(0);

    const turned = setJointAngle(document, view!, view!.side, 45);
    expect(matrixOf(turned, selectedId)).not.toEqual(matrixOf(document, selectedId));
    const saved = jointViews(turned, selectedId).find(entry => entry.kind === kind);
    expect(saved).toMatchObject({ saved: true, angle: 45 });

    const restored = undo(commit(createHistory(document), turned));
    expect(restored.document).toBe(document);
    expect(matrixOf(restored.document, selectedId)).toEqual(matrixOf(document, selectedId));
  });

  it("turns the chosen side around the axis, remembers 0° and can be undone", () => {
    const { document, ids } = pinned();
    const [view] = jointViews(document, ids[0]);
    expect(view).toMatchObject({ angle: 0, saved: false });
    const turned = setJointAngle(document, view, view.side, 90);
    expect(matrixOf(turned, ids[0])).not.toEqual(matrixOf(document, ids[0]));
    expect(matrixOf(turned, ids[1])).toEqual(matrixOf(document, ids[1]));
    expect(turned.joints).toHaveLength(1);
    const [after] = jointViews(turned, ids[0]);
    expect(after).toMatchObject({ saved: true, angle: 90 });
    // Turning the other side back by the same joint restores the relative pose.
    const back = setJointAngle(turned, after, jointScopeIds(after, "other", ids[0]), 0);
    expect(jointViews(back, ids[0])[0].angle).toBe(0);
    expect(matrixOf(back, ids[0])).toEqual(matrixOf(turned, ids[0]));
    const history = commit(createHistory(document), turned);
    expect(undo(history).document).toBe(document);
  });

  it("applies positive and negative absolute presets from the opposite side in one undo step", () => {
    const { document, ids } = pinned();
    const [view] = jointViews(document, ids[0]);
    const moving = view.side.includes(view.setting.first) ? view.other : view.side;
    const selectedId = moving[0];
    const stationaryId = [view.setting.first, view.setting.second].find(id => !moving.includes(id))!;

    expect(moving).toContain(selectedId);
    expect(moving).not.toContain(view.setting.first);
    for (const target of [45, -45]) {
      const turned = setJointAngle(document, view, moving, target);
      const after = jointViews(turned, selectedId).find(entry => entry.saved);
      expect(after).toBeDefined();
      expect(after.angle).toBeCloseTo(target, 1);
      expect(matrixOf(turned, stationaryId)).toEqual(matrixOf(document, stationaryId));

      const history = commit(createHistory(document), turned);
      expect(history.past).toHaveLength(1);
      const restored = undo(history);
      expect(restored.document).toBe(document);
      expect(matrixOf(restored.document, ids[0])).toEqual(matrixOf(document, ids[0]));
      expect(matrixOf(restored.document, ids[1])).toEqual(matrixOf(document, ids[1]));
    }
  });

  it("turns every rigidly connected part on the opposite side together", () => {
    const { document, ids } = pinned(partLine("3001", 0, -24, -10));
    const [view] = jointViews(document, ids[1]);
    const moving = view.other;
    const stationary = view.side;
    const originalMatrices = new Map(document.imported!.instances.map(instance => [instance.id, instance.matrix]));

    expect(activeConnections(document.imported!, ids[3]).map(contact => contact.targetId)).toEqual([ids[0], ids[0]]);
    expect(moving).toContain(ids[0]);
    expect(moving).toContain(ids[3]);
    expect(moving).toContain(ids[2]);
    expect(moving).toHaveLength(3);
    expect(stationary).toEqual([ids[1]]);

    for (const target of [45, -45]) {
      const turned = setJointAngle(document, view, moving, target);
      const after = jointViews(turned, ids[1]).find(entry => entry.key === view.key);
      expect(after).toBeDefined();
      expect(after!.angle).toBeCloseTo(target, 1);
      expect(matrixOf(turned, ids[0])).not.toEqual(originalMatrices.get(ids[0]));
      expect(matrixOf(turned, ids[3])).not.toEqual(originalMatrices.get(ids[3]));
      for (const id of stationary) expect(matrixOf(turned, id)).toEqual(originalMatrices.get(id));
      expect(activeConnections(turned.imported!, ids[3]).map(contact => contact.targetId)).toEqual([ids[0], ids[0]]);

      const restored = undo(commit(createHistory(document), turned));
      for (const [id, matrix] of originalMatrices) expect(matrixOf(restored.document, id)).toEqual(matrix);
    }
  });

  it("keeps a finger hinge connected and undoable after setting a preset angle", () => {
    const { document, ids } = build(partLine("3937"), partLine("3938"));
    const [view] = jointViews(document, ids[1]);
    const turned = setJointAngle(document, view, view.side, 45);
    expect(activeConnections(turned.imported!, ids[1])).not.toHaveLength(0);
    expect(Math.abs(jointViews(turned, ids[1])[0].angle)).toBe(45);
    expect(undo(commit(createHistory(document), turned)).document).toBe(document);
  });

  it("stops the movement where parts would collide", async () => {
    const signal = new AbortController().signal;
    const open = pinned();
    const [free] = jointViews(open.document, open.ids[0]);
    expect(await detectJointLimits(open.document, free, [open.ids[0]], signal)).toMatchObject({ min: -180, max: 180 });
    // A brick just beside the turning one stops it in both directions.
    const blocked = pinned(partLine("3700", 42, 0, 0));
    const [view] = jointViews(blocked.document, blocked.ids[0]);
    const progress: number[] = [];
    const limits = await detectJointLimits(blocked.document, view, view.side, signal, value => progress.push(value));
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
    expect(limits.min).toBeGreaterThan(-90);
    expect(limits.max).toBeLessThan(90);
    // Turned to a stop, the same range is found and 0° stays reachable.
    const atStop = setJointAngle(blocked.document, view, view.side, limits.max);
    const [again] = jointViews(atStop, blocked.ids[0]);
    const after = await detectJointLimits(atStop, again, again.side, signal);
    expect(after.min).toBeLessThanOrEqual(0);
    expect(after.max).toBe(limits.max);
  });

  it("keeps reachable presets and absolute angles correct at asymmetric collision stops", async () => {
    const signal = new AbortController().signal;
    const { document, ids } = pinned(
      partLine("3700", 30, 30, 0),
      partLine("3700", 30, 30, 20),
    );
    const [firstSide] = jointViews(document, ids[0]);
    const [secondSide] = jointViews(document, ids[1]);
    const firstLimits = await detectJointLimits(document, firstSide, firstSide.side, signal);
    const secondLimits = await detectJointLimits(document, secondSide, secondSide.side, signal);

    const limitsBySide = [firstLimits, secondLimits];
    const negativePresetLimits = limitsBySide.find(limits => limits.min <= -45 && limits.max >= -45);
    const positivePresetLimits = limitsBySide.find(limits => limits.min <= 45 && limits.max >= 45);
    expect(negativePresetLimits).toBeDefined();
    expect(positivePresetLimits).toBeDefined();
    expect(negativePresetLimits?.min).toBeLessThan(-45);
    expect(negativePresetLimits?.max).toBeLessThan(45);
    expect(positivePresetLimits?.min).toBeGreaterThan(-45);
    expect(positivePresetLimits?.max).toBeGreaterThan(45);

    for (const { view, selectedId, otherId, target, limits } of [
      {
        view: firstSide, selectedId: ids[0], otherId: ids[1],
        target: firstLimits.min <= -45 && firstLimits.max >= -45 ? -45 : 45, limits: firstLimits,
      },
      {
        view: secondSide, selectedId: ids[1], otherId: ids[0],
        target: secondLimits.min <= -45 && secondLimits.max >= -45 ? -45 : 45, limits: secondLimits,
      },
    ]) {
      expect(target).toBeGreaterThanOrEqual(limits.min);
      expect(target).toBeLessThanOrEqual(limits.max);
      const turned = setJointAngle(document, view, view.side, target);
      for (const id of [selectedId, otherId]) {
        const after = jointViews(turned, id).find(entry => entry.key === view.key);
        expect(after?.angle).toBeCloseTo(target, 1);
      }
    }
  });

  it("saves the turned joint with the project", () => {
    const { document, ids } = pinned();
    const [view] = jointViews(document, ids[0]);
    const turned = setJointAngle(document, view, view.side, 45);
    expect(normalizeDocument(turned).joints).toEqual(turned.joints);
    expect(importInternal(exportInternal(turned)).joints).toEqual(turned.joints);
  });

  it.each(["73983", "2429c01"])("turns the hinge inside the assembled part %s", part => {
    const { document, ids } = build(partLine(part));
    // Installed files of the assembled part, with their original references.
    const hierarchy = hierarchyRecords();
    for (const name of ["73983", "2429c01", "2429", "2430"]) {
      const path = `parts/${name}.dat`;
      document.imported!.resources[path] = { ...Object.values(document.imported!.resources)[0],
        path, content: hierarchy[path].refs.join("\n"), sha256: hierarchy[path].sha256 };
    }
    const [view, ...more] = jointViews(document, ids[0]);
    expect(more).toHaveLength(0);
    expect(view).toMatchObject({ kind: "hinge", split: ids[0], angle: 0 });
    expect(setJointAngle(document, view, view.side, 0)).toBe(document);
    const turned = setJointAngle(document, view, view.side, 90);
    expect(undo(commit(createHistory(document), turned)).document).toBe(document);
    expect(turned.imported!.instances.map(instance => instance.reference)).toEqual(["2429.dat", "2430.dat"]);
    expect(turned.imported!.instances[1].id).toBe(ids[0]);
    const [after] = jointViews(turned, ids[0]);
    expect(Math.abs(after.angle)).toBe(90);
    expect(after.split).toBeUndefined();
    // The fixture has no render geometry, so only the structure is validated.
    turned.imported!.instances.forEach(instance => { instance.part.status = "missing"; });
    expect(importInternal(exportInternal(turned)).imported!.instances).toHaveLength(2);
  });
});
