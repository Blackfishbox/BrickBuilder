import { describe, expect, it } from "vitest";
import { createEmptyDocument, normalizeDocument, type BuilderDocument } from "../editor/model";
import { commit, createHistory, undo } from "../editor/history";
import { jointScopeIds, setJointAngle, setJointLimits } from "../editor/joint-edit";
import { detectJointLimits } from "../engine/joint-limits";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { activeConnections } from "./engine";
import { connectionFixture, partLine } from "./fixtures";
import { contactKind, detectJoints, jointViews } from "./joints";
import type { Connector } from "./types";

const ALONG_Z = "0 0 -1 0 1 0 1 0 0";

function build(...lines: string[]) {
  const imported = connectionFixture(lines.join("\n"));
  const document: BuilderDocument = { ...createEmptyDocument(), imported };
  return { document, ids: imported.instances.map(instance => instance.id) };
}

/** Two 1×2 Technic bricks side by side on one pin. */
const pinned = (...extra: string[]) =>
  build(partLine("3700"), partLine("3700", 0, 0, 20), partLine("2780", 0, 10, 10, ALONG_Z), ...extra);

const matrixOf = (document: BuilderDocument, id: string) =>
  document.imported!.instances.find(instance => instance.id === id)!.matrix;

describe("joint detection", { timeout: 30_000 }, () => {
  it("turns a single stud but not two bricks held by several studs", () => {
    const one = build(partLine("3005"), partLine("3005", 0, -24));
    const joints = detectJoints(one.document, one.ids[1]).joints;
    expect(joints).toHaveLength(1);
    expect(joints[0]).toMatchObject({ kind: "stud", side: [one.ids[1]] });
    expect(joints[0].axis.toArray()).toEqual([0, 1, 0]);
    const many = build(partLine("3001"), partLine("3001", 0, -24));
    expect(detectJoints(many.document, many.ids[1]).joints).toHaveLength(0);
  });

  it("keeps stacked single studs as separate joints", () => {
    const stack = build(partLine("3005"), partLine("3005", 0, -24), partLine("3005", 0, -48));
    const [bottom, middle, top] = stack.ids;
    const sides = detectJoints(stack.document, middle).joints.map(joint => [...joint.side].sort());
    expect(sides).toHaveLength(2);
    expect(sides).toContainEqual([middle, top].sort());
    expect(sides).toContainEqual([middle, bottom].sort());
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

  it("keeps a finger hinge connected after turning", () => {
    const { document, ids } = build(partLine("3937"), partLine("3938"));
    const [view] = jointViews(document, ids[1]);
    const turned = setJointAngle(document, view, view.side, 30);
    expect(activeConnections(turned.imported!, ids[1])).not.toHaveLength(0);
    expect(Math.abs(jointViews(turned, ids[1])[0].angle)).toBe(30);
  });

  it("applies, keeps and saves limits", () => {
    const { document, ids } = pinned();
    const [view] = jointViews(document, ids[0]);
    const limited = setJointLimits(document, view, -20, 45);
    expect(matrixOf(limited, ids[0])).toEqual(matrixOf(document, ids[0]));
    const [bounded] = jointViews(limited, ids[0]);
    expect(bounded.setting).toMatchObject({ min: -20, max: 45 });
    const turned = setJointAngle(limited, bounded, bounded.side, 120);
    expect(jointViews(turned, ids[0])[0].angle).toBe(45);
    // A limit may never exclude the current pose.
    const [current] = jointViews(turned, ids[0]);
    expect(setJointLimits(turned, current, -20, 10).joints![0].max).toBe(45);
    expect(normalizeDocument(turned).joints).toEqual(turned.joints);
    expect(importInternal(exportInternal(turned)).joints).toEqual(turned.joints);
  });

  it("detects the range up to the first collision", async () => {
    const open = pinned();
    const free = await detectJointLimits(open.document, jointViews(open.document, open.ids[0])[0],
      [open.ids[0]], new AbortController().signal);
    expect(free).toMatchObject({ min: -180, max: 180 });
    // Searching from a turned pose must still cover the whole angle scale.
    const single = build(partLine("3005"), partLine("3005", 0, -24));
    const [stud] = jointViews(single.document, single.ids[1]);
    const turned = setJointAngle(single.document, stud, stud.side, 45);
    const [again] = jointViews(turned, single.ids[1]);
    expect(await detectJointLimits(turned, again, again.side, new AbortController().signal))
      .toMatchObject({ min: -180, max: 180 });
    // A brick just beside the turning one stops it in both directions.
    const blocked = pinned(partLine("3700", 42, 0, 0));
    const [view] = jointViews(blocked.document, blocked.ids[0]);
    const limits = await detectJointLimits(blocked.document, view, [blocked.ids[0]], new AbortController().signal);
    expect(limits.min).toBeGreaterThan(-90);
    expect(limits.min).toBeLessThanOrEqual(0);
    expect(limits.max).toBeLessThan(90);
    expect(limits.max).toBeGreaterThanOrEqual(0);
  });
});
