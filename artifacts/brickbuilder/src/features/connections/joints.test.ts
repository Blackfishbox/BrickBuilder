import { describe, expect, it } from "vitest";
import { createEmptyDocument, normalizeDocument, type BuilderDocument } from "../editor/model";
import { commit, createHistory, undo } from "../editor/history";
import { jointScopeIds, setJointAngle } from "../editor/joint-edit";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { hierarchyRecords } from "./dataset";
import { detectJointLimits } from "../engine/joint-limits";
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
  it("does not treat studs as joints", () => {
    const stack = build(partLine("3005"), partLine("3005", 0, -24), partLine("3005", 0, -48));
    for (const id of stack.ids) {
      expect(detectJoints(stack.document, id).joints).toHaveLength(0);
      expect(jointViews(stack.document, id)).toHaveLength(0);
    }
  });

  it("offers a joint only to the parts that sit at it", () => {
    const hinge = build(partLine("3937"), partLine("3938"), partLine("3024", 0, -8));
    expect(jointViews(hinge.document, hinge.ids[1])).toHaveLength(1);
    expect(jointViews(hinge.document, hinge.ids[2])).toHaveLength(0);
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
