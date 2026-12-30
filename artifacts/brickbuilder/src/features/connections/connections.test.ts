import { Vector3 } from "three";
import { matingVolume } from "./obstruction";
import { describe, expect, it } from "vitest";
import { describeConnections, transformConnector, matrix4 } from "./description";
import { potentialPair, profileOverlap } from "./profiles";
import {
  activeConnections, constructionTransform, magneticConstructionTransform, restoreExistingConnection, snapConnection,
} from "./engine";
import { connectionFixture, partLine } from "./fixtures";
import { IDENTITY } from "../formats/ldraw/parser";
import { createEmptyDocument } from "../editor/model";
import { moveImported } from "../editor/ldraw-editing";
import { createHistory, commit, undo, redo } from "../editor/history";
import { importInternal, exportInternal } from "../formats/internal/adapter";
import type { Affine } from "../formats/types";
import { contactCaptureApproach, transformContacts } from "../engine/collision-contact-fixtures";
import { stackingBounds } from "../engine/stacking";

describe("pinned source expansion", () => {
  it("inherits genuine primitive studs and anti-stud grids without a part whitelist", () => {
    for (const part of ["3001", "3700", "2412b", "4275a", "14417"]) {
      const result = describeConnections(`${part}.dat`);
      expect(result.connectors.length, part).toBeGreaterThan(0);
      expect(result.connectors.every(c => c.evidence.sha256.length === 64)).toBe(true);
    }
    expect(describeConnections("3001.dat").connectors.filter(c => c.clearId === "studC")).toHaveLength(8);
    expect(describeConnections("3001p-does-not-exist.dat").connectors).toHaveLength(0);
  });
  it("resolves a real pin redirect and clear, not stripped filename suffixes", () => {
    const pin = describeConnections("2780.dat");
    expect(pin.connectors.some(c => c.sections.some(s => s.shape === "_L"))).toBe(true);
    expect(pin.connectors.some(c => c.evidence.path === "parts/3673.dat")).toBe(true);
    expect(describeConnections("3705.dat").connectors.some(c => c.sections.some(s => s.shape === "A"))).toBe(true);
  });
  it("reports incomplete includes and rejected parameters rather than enabling them", () => {
    const result = describeConnections("joint8socket1.dat");
    expect(result.diagnostics.some(d => d.code === "unsupported-meta")).toBe(true);
    expect(result.connectors).toHaveLength(0);
  });
  it("keeps documented snap data when the source repeats implicit connector flags", () => {
    const finger = describeConnections("2348a.dat");
    expect(finger.diagnostics.some(d => d.code === "unsupported-meta")).toBe(false);
    expect(finger.connectors.some(connector => connector.family === "fingers")).toBe(true);

    const clip = describeConnections("2551.dat");
    expect(clip.diagnostics.some(d => d.code === "unsupported-meta")).toBe(false);
    expect(clip.connectors.some(connector => connector.family === "clip")).toBe(true);

    const beam = describeConnections("45411.dat");
    const includedHoles = beam.connectors.filter(connector => connector.evidence.path === "p/connhole.dat");
    expect(beam.diagnostics.some(d => d.code === "unsupported-meta")).toBe(false);
    expect(includedHoles).toHaveLength(6);
    expect(includedHoles.every(connector => connector.slide)).toBe(true);
  });
  it("honors inherited Y-only scale and mirror correction, but rejects shear", () => {
    const axle = describeConnections("3705.dat").connectors[0];
    const mirrored = transformConnector(axle, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(mirrored).not.toBeNull();
    expect(transformConnector(axle, [0.707, 0, 0.707, 0, 0, 1, 0, 0, -0.707, 0, 0.707, 0])).not.toBeNull();
    expect(transformConnector(axle, [1, 0.2, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toBeNull();
    expect(transformConnector(axle, [1, 0.0003, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toBeNull();
    const scaled = transformConnector({ ...axle, scale: "YOnly" }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0]);
    expect(scaled).toBeNull();
    expect(transformConnector(axle, [1.0003, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toBeNull();
  });
});

describe("genuine source profile families", () => {
  const desc = (part: string) => describeConnections(part).connectors;
  it("supports pin/hole insertion across actual multi-section profiles", () => {
    const pin = desc("2780.dat").find(c => c.gender === "M")!;
    const hole = desc("connhole.dat")[0];
    expect(potentialPair(pin, hole)).toBe(true);
    expect([8, 10, 12, -8, -10, -12].some(n => profileOverlap(pin, hole, n, 1))).toBe(true);
    expect(profileOverlap(pin, hole, 0, 1)).toBe(false); // central collar
  });
  it("accepts an axle in its matching hole but rejects a round pin in an axle hole", () => {
    const axle = desc("3705.dat").find(c => c.sections.some(s => s.shape === "A"))!;
    const hole = desc("32064.dat").find(c => c.gender === "F" && c.sections.some(s => s.shape === "A"))!;
    expect(hole).toBeDefined();
    expect(profileOverlap(axle, hole, 0, 1)).toBe(true);
    const pin = desc("2780.dat").find(c => c.gender === "M")!;
    expect(profileOverlap(pin, hole, 10, 1)).toBe(false);
    expect(profileOverlap(axle, hole, 0, 1, Math.SQRT1_2)).toBe(false);
  });
  it("accepts equally small rounding of an axle's roll next to every quarter turn", () => {
    const axle = desc("3705.dat").find(c => c.sections.some(s => s.shape === "A"))!;
    const hole = desc("32064.dat").find(c => c.gender === "F" && c.sections.some(s => s.shape === "A"))!;
    for (const quarter of [0, 90, 180, 270]) for (const [degrees, fits] of [[0.7, true], [-0.7, true], [3, false], [-3, false]] as const) {
      expect(profileOverlap(axle, hole, 0, 1, Math.cos((quarter + degrees) * Math.PI / 180))).toBe(fits);
    }
  });
  it("keeps a collared pin engaged when its placement is rounded along the axis", () => {
    const pin = desc("2780.dat").find(c => c.gender === "M" && c.centered)!, hole = desc("connhole.dat")[0];
    for (const seat of [10, -10]) for (const drift of [-0.02, 0, 0.02]) {
      expect(profileOverlap(pin, hole, seat + drift, 1, 1, 0.06)).toBe(true);
    }
    // Pushed in further than the position tolerance, the collar jams.
    for (const offset of [9, -9]) expect(profileOverlap(pin, hole, offset, 1, 1, 0.06)).toBe(false);
  });
  it("supports licensed bar/clip profiles, not bars of arbitrary radius", () => {
    const bar = desc("30374.dat").find(c => c.gender === "M")!, clip = desc("4085a.dat").find(c => c.family === "clip")!;
    expect(profileOverlap(bar, clip, 0, 1)).toBe(true);
    expect(profileOverlap({ ...bar, sections: bar.sections.map(s => ({ ...s, radius: 6 })) }, clip, 0, 1)).toBe(false);
    expect(profileOverlap(bar, desc("connhole.dat")[0], 0, 1)).toBe(false);
    expect(profileOverlap({ ...bar, sections: bar.sections.map(s => ({ ...s, radius: 2 })) }, clip, 0, 1)).toBe(false);
  });
  it("interlocks genuine alternating finger sequences", () => {
    // The actual hinge parts reflect these primitives without a mirror policy;
    // those inherited entries are rejected, not silently corrected.
    const a = desc("h2.dat").find(c => c.family === "fingers")!, b = desc("h1.dat").find(c => c.family === "fingers")!;
    expect(a).toBeDefined(); expect(b).toBeDefined();
    expect(profileOverlap(a, b, 0, 1)).toBe(true);
    expect(profileOverlap(a, a, 0, 1)).toBe(false);
  });
  it("allows small mesh deviations only inside compatible free ball seats", () => {
    const socket = desc("14417.dat").find(c => c.family === "generic")!;
    const head = desc("30396.dat").find(c => c.family === "generic")!;
    for (const radius of [4, 13]) {
      const bounding = `sph ${radius}`;
      const a = { ...socket, bounding, frame: IDENTITY };
      const b = { ...head, bounding, frame: IDENTITY };
      const edge = new Vector3(radius + Math.min(radius * 0.009, 0.11), 0, 0);
      expect(matingVolume(a, b)(edge)).toBe(true);
      expect(matingVolume(b, a)(edge)).toBe(true);
      expect(matingVolume(a, b)(new Vector3(radius + 0.13, 0, 0))).toBe(false);
      expect(matingVolume({ ...a, placement: "normal" }, b)(edge)).toBe(false);
      expect(potentialPair(a, { ...b, bounding: `sph ${radius + 0.01}` })).toBe(false);
    }
  });
  it("uses explicit generic size matching and preserves free ball orientation", () => {
    const a = desc("14417.dat").find(c => c.family === "generic")!, b = desc("30396.dat").find(c => c.family === "generic")!;
    expect(potentialPair(a, b)).toBe(true);
    expect(potentialPair(a, { ...b, bounding: "sph 12" })).toBe(false);
  });
});

describe("oriented connection transactions", () => {
  it("aligns an odd-width part's footprint with floor lines, not its centre", () => {
    const model = connectionFixture(partLine("3700"));
    const id = model.instances[0].id;
    const onFloor = constructionTransform(model, id, { x: 0.28, y: 0, z: 0.72 }, true);
    expect(onFloor.matrix[3] / 20).toBe(0);
    expect(onFloor.matrix[11] / 20).toBe(0.5);
  });
  it("snaps the part anchor to floor-grid intersections, keeping half steps above it", () => {
    const model = connectionFixture(partLine("3001"));
    const id = model.instances[0].id;
    const onFloor = constructionTransform(model, id, { x: 0.28, y: 0, z: 0.72 }, true);
    expect(onFloor.matrix[3] / 20).toBe(0);
    expect(onFloor.matrix[11] / 20).toBe(1);

    const raised = constructionTransform(model, id, { x: 0.28, y: 1.2, z: 0.72 });
    expect(raised.matrix[3] / 20).toBe(0.5);
    expect(raised.matrix[11] / 20).toBe(0.5);
  });
  it("keeps clear floor drags aligned to whole floor squares", () => {
    const model = connectionFixture(partLine("3700", 0, -8, 0));
    const instance = model.instances[0], bounds = stackingBounds(model).get(instance.id)!;
    const originY = -instance.matrix[7] / 20;
    const floorY = originY - bounds.min.y;
    const result = magneticConstructionTransform(
      model, instance.id, { x: 0.28, y: floorY, z: 0.72 }, undefined, true, true,
    ).transform;

    expect(result.matrix[3] / 20).toBe(0);
    expect(result.matrix[11] / 20).toBe(0.5);
  });

  it("captures studs across the diagonal midpoint rather than leaving grid dead zones", () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 160, -24)].join("\n"));
    const snap = snapConnection(model, model.instances[1].id, { x: 0.49, y: 1.2, z: 0.49 });
    expect(snap?.contacts.length).toBeGreaterThan(0);
    expect(snap!.matrix[7]).toBe(-48);
    expect(snap!.matrix[3] % 20).toBeCloseTo(0);
    expect(snap!.matrix[11] % 20).toBeCloseTo(0);
  });
  it("keeps the exact capture boundary through shared rotation and four-decimal rounding", () => {
    const source = connectionFixture([partLine("14417"), partLine("30396", 160, 4, -30)].join("\n"));
    source.format = "io";
    source.resources = {};
    source.instances.forEach(instance => { instance.part.status = "missing"; });

    for (const transform of ["straight", "tilted", "rounded"] as const) {
      const model = transformContacts(source, transform);
      const id = model.instances[1].id;
      const inside = snapConnection(model, id, contactCaptureApproach(model, 14.99));
      const outside = snapConnection(model, id, contactCaptureApproach(model, 15.01));
      expect(inside?.contacts.length, `${transform} just inside`).toBeGreaterThan(0);
      // The miss is only 0.01 LDU beyond the 15-LDU capture radius, less than
      // the separate 0.05-LDU contact-position tolerance.
      expect(outside, `${transform} just outside`).toBeNull();
    }
  });
  it("keeps the magnetic release boundary separate from capture and rounding", () => {
    const source = connectionFixture([partLine("14417"), partLine("30396", 160, 4, -30)].join("\n"));
    source.format = "io";
    source.resources = {};
    source.instances.forEach(instance => { instance.part.status = "missing"; });

    for (const transform of ["straight", "tilted", "rounded"] as const) {
      const model = transformContacts(source, transform);
      const id = model.instances[1].id;
      const initial = magneticConstructionTransform(model, id, contactCaptureApproach(model, 0));
      expect(initial.latch, `${transform} initial latch`).toBeDefined();
      const matrix = initial.latch!.transform.matrix;
      const releasedPosition = (distance: number) => ({
        x: matrix[3] / 20 + distance,
        y: initial.latch!.anchor.y,
        z: matrix[11] / 20,
      });
      const held = magneticConstructionTransform(model, id, releasedPosition(0.949), initial.latch);
      expect(held.latch, `${transform} inside release boundary`).toBe(initial.latch);
      const released = magneticConstructionTransform(model, id, releasedPosition(0.951), initial.latch);
      expect(released.latch, `${transform} outside release boundary`).not.toBe(initial.latch);
    }
  });
  it("holds an acquired stud through pointer jitter, then releases and catches the next stud", () => {
    const model = connectionFixture([partLine("3001", 4.6, -24, 3.4), partLine("3003", 160, -24)].join("\n"));
    const id = model.instances[1].id;
    const first = magneticConstructionTransform(model, id, { x: 0.28, y: 1.2, z: 0.2 });
    expect(first.latch).toBeDefined();
    // The raw drag plane stays at 1.2 while the magnet lifts the brick to 2.4.
    for (const x of [0.7, 0.82, 0.73, 1.05]) {
      const held = magneticConstructionTransform(model, id, { x, y: 1.2, z: 0.2 }, first.latch);
      expect(held.transform).toBe(first.transform);
      expect(held.latch).toBe(first.latch);
    }
    const next = magneticConstructionTransform(model, id, { x: 1.25, y: 1.2, z: 0.2 }, first.latch);
    expect(next.transform.matrix[3]).toBeCloseTo(24.6);
    expect(next.transform.matrix[7]).toBe(-48);
    expect(next.latch).not.toBe(first.latch);
    const free = magneticConstructionTransform(model, id, { x: 15, y: 1.2, z: 0.2 }, next.latch);
    expect(free.latch).toBeUndefined();
    expect(free.transform.contacts).toHaveLength(0);
  });
  it("drops a magnetic latch on model changes and explicit vertical movement", () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 160, -24)].join("\n"));
    const id = model.instances[1].id, desired = { x: 0.03, y: 1.2, z: 0.02 };
    const first = magneticConstructionTransform(model, id, desired);
    expect(first.latch).toBeDefined();
    const changed = { ...model, instances: [model.instances[1]] };
    expect(magneticConstructionTransform(changed, id, desired, first.latch).latch).toBeUndefined();
    expect(magneticConstructionTransform(model, id, { ...desired, y: 12 }, first.latch).latch).toBeUndefined();
  });
  it("snaps ordinary off-grid studs and persists the complete exact matrix", () => {
    const model = connectionFixture([partLine("3001", 4.6, -24, 3.4), partLine("3003", 160, -24)].join("\n"));
    const id = model.instances[1].id;
    const snap = snapConnection(model, id, { x: 0.28, y: 1.2, z: 0.2 });
    expect(snap).not.toBeNull();
    expect(snap!.matrix[3]).toBe(4.6); expect(snap!.matrix[7]).toBe(-48); expect(snap!.matrix[11]).toBe(3.4);
    const document = { ...createEmptyDocument(), imported: model };
    const next = moveImported(document, id, { x: snap!.matrix[3] / 20, y: -snap!.matrix[7] / 20, z: snap!.matrix[11] / 20 }, false, snap!.matrix);
    const history = commit(createHistory(document), next);
    expect(undo(history).document).toBe(document); expect(redo(undo(history)).document).toBe(next);
    expect(importInternal(exportInternal(next)).imported!.instances[1].matrix).toEqual(snap!.matrix);
    expect(activeConnections(next.imported!, id).length).toBeGreaterThan(0);
    expect(next.imported!.originalBytes).toBe(model.originalBytes);
    expect(activeConnections(model, id)).toHaveLength(0);
  });
  it("keeps verified contacts through Studio float rounding", () => {
    const model = connectionFixture([
      partLine("3001", 0, -24),
      partLine("3003", 0.001, -48.001, -0.001),
    ].join("\n"));
    expect(activeConnections(model, model.instances[1].id).length).toBeGreaterThan(0);
  });
  it("offers a prior verified connection as a return target after a separate move", () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 0, -48)].join("\n"));
    const moving = model.instances[1];
    const originalMatrix = [...moving.matrix] as Affine;

    const document = { ...createEmptyDocument(), imported: model };
    const detached = moveImported(document, moving.id, { x: 4, y: 2.4, z: 0 }, false);
    expect(activeConnections(detached.imported!, moving.id)).toHaveLength(0);

    const restored = restoreExistingConnection(detached.imported!, moving.id, { x: 0, y: 2.4, z: 0 });
    expect(restored?.status).toBe("candidate");
    expect(restored?.matrix).toEqual(originalMatrix);
    expect(restored?.contacts.length).toBeGreaterThan(0);
    expect(restored?.contacts.every(contact => contact.state === "candidate")).toBe(true);
    expect(restoreExistingConnection(detached.imported!, moving.id, { x: 4, y: 2.4, z: 0 })).toBeNull();

    const changedTarget = moveImported(detached, model.instances[0].id, { x: 4, y: 1.2, z: 0 }, false);
    expect(restoreExistingConnection(changedTarget.imported!, moving.id, { x: 0, y: 2.4, z: 0 })).toBeNull();
  });
  it("magnetically reconnects parts when their render meshes are not installed", () => {
    const model = connectionFixture([partLine("3001"), partLine("3003", 160)].join("\n"));
    model.resources = { ...model.resources };
    for (const instance of model.instances) {
      instance.part.status = "missing";
      delete model.resources[`parts/${instance.reference.toLowerCase()}`];
    }
    const id = model.instances[1].id;
    expect(activeConnections(model, id)).toHaveLength(0);

    const away = constructionTransform(model, id, { x: 10, y: 0, z: 0 });
    expect(away.contacts).toHaveLength(0);
    const separated = moveImported({ ...createEmptyDocument(), imported: model }, id,
      { x: away.matrix[3] / 20, y: -away.matrix[7] / 20, z: away.matrix[11] / 20 }, false, away.matrix);
    expect(activeConnections(separated.imported!, id)).toHaveLength(0);

    const back = constructionTransform(separated.imported!, id, { x: 0.02, y: 1.2, z: 0.02 });
    expect(back.contacts.length).toBeGreaterThan(0);
    const reconnected = moveImported(separated, id,
      { x: back.matrix[3] / 20, y: -back.matrix[7] / 20, z: back.matrix[11] / 20 }, false, back.matrix);
    expect(activeConnections(reconnected.imported!, id).length).toBeGreaterThan(0);
  });
  it("finds oriented pin insertion without rejecting the whole-part bounding overlap", () => {
    const model = connectionFixture([partLine("3700"), partLine("2780", 160, 10, 0)].join("\n"));
    const id = model.instances[1].id;
    const snap = snapConnection(model, id, { x: 0.03, y: -0.5, z: 0.5 });
    expect(snap?.contacts.some(c => c.evidence.some(e => e.path === "parts/3673.dat"))).toBe(true);
    expect(snap!.matrix.some((v, i) => ![3, 7, 11].includes(i) && v !== model.instances[1].matrix[i])).toBe(true);
  });
  it("magnetically inserts a new pin during a 3D drag without prior connection history", () => {
    const model = connectionFixture([partLine("3700"), partLine("2780", 160, 10, 0)].join("\n"));
    const id = model.instances[1].id;
    expect(activeConnections(model, id)).toHaveLength(0);

    const result = snapConnection(model, id, { x: 0.03, y: -0.5, z: 0.5 }, undefined, true);

    expect(result?.contacts.some(contact =>
      contact.evidence.some(evidence => evidence.path === "parts/3673.dat"))).toBe(true);
  });
  it("commits the validated nonzero depth of a genuine asymmetric friction-pin profile", () => {
    // Unlike the symmetric complete pin, confric5 has one base collar and a
    // single flexible tip: R8/2, R6/16, _L6.25/2, non-centered, capped A.
    // It is genuine licensed primitive geometry inherited by 2780.
    const model = connectionFixture([partLine("3700"), partLine("confric5", 160, 10, 12)].join("\n"));
    const id = model.instances[1].id;
    const snap = snapConnection(model, id, { x: 0.02, y: -0.5, z: 0.6 });
    expect(snap).not.toBeNull();
    expect(snap!.matrix[3]).toBe(0);
    expect(snap!.matrix[7]).toBe(10);
    expect(snap!.matrix[11]).toBe(12); // Not -12: the collar stays at the near mouth.
    const document = { ...createEmptyDocument(), imported: model };
    const committed = moveImported(document, id, { x: 0, y: -0.5, z: 0.6 }, false, snap!.matrix);
    expect(committed.imported!.instances[1].id).toBe(id);
    expect(activeConnections(committed.imported!, id)).toHaveLength(1);
    const persisted = importInternal(exportInternal(committed));
    expect(persisted.imported!.instances[1].matrix).toEqual(snap!.matrix);
    // Importing a JSON file creates a new project with fresh instance IDs.
    const contacts = activeConnections(persisted.imported!, persisted.imported!.instances[1].id);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ state: "verified", movingConnectorId: snap!.contacts[0].movingConnectorId });
    expect(contacts[0].evidence.some(e => e.path === "p/confric5.dat")).toBe(true);
    const moving = transformConnector(describeConnections("confric5.dat", model).connectors[0], snap!.matrix)!;
    const target = describeConnections("3700.dat", persisted.imported!).connectors.find(c => c.evidence.path === "p/connhole.dat")!;
    const worldTarget = transformConnector(target, model.instances[0].matrix)!;
    const inverse = matrix4(worldTarget.frame).invert(), relative = matrix4(moving.frame).premultiply(inverse);
    expect(relative.elements[13]).toBe(-12);
    expect(profileOverlap(moving, worldTarget, -12, -1)).toBe(true);
    expect(profileOverlap(moving, worldTarget, 12, -1)).toBe(false);
  });
  it("snaps the genuine axle and clip examples using actual geometry", () => {
    for (const [target, moving, position] of [
      ["32064", "3705", { x: 0.02, y: -0.5, z: 0.02 }],
      ["4085a", "30374", { x: 0.02, y: -0.2, z: -1.02 }],
    ] as const) {
      const model = connectionFixture([partLine(target), partLine(moving, 160)].join("\n"));
      const id = model.instances[1].id, snap = snapConnection(model, id, position);
      expect(snap, `${moving}/${target}`).not.toBeNull();
      const next = { ...model, instances: model.instances.map(i => i.id === id ? { ...i, matrix: snap!.matrix } : i) };
      expect(activeConnections(next, id).length, `${moving}/${target}`).toBeGreaterThan(0);
    }
  });
  it("snaps actual finger primitives with opposite bodies and free spherical profiles", () => {
    const hinge = connectionFixture([partLine("h1"), partLine("h2", 160, 20, 0, "-1 0 0 0 -1 0 0 0 1")].join("\n"));
    expect(snapConnection(hinge, hinge.instances[1].id, { x: 0.02, y: -1, z: 0.02 })?.contacts.some(c => c.family === "fingers")).toBe(true);
    const ball = connectionFixture([partLine("14417"), partLine("30396", 160, 4, -30)].join("\n"));
    expect(snapConnection(ball, ball.instances[1].id, { x: 0.02, y: -0.2, z: -1.5 })?.contacts.some(c => c.family === "generic")).toBe(true);
  });
  it("expands genuine 3D grids and normalizes rounded rotation frames", () => {
    const grid = describeConnections("11299.dat");
    expect(grid.diagnostics.some(d => d.detail.includes("grid"))).toBe(false);
    expect(grid.connectors.filter(c => c.evidence.path === "parts/11299.dat")).toHaveLength(8);
    expect(describeConnections("3820.dat").connectors.some(c => c.family === "clip")).toBe(true);
  });
  it("releases away from connectors and does not mark touching bounding boxes", () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 160, -24)].join("\n"));
    const id = model.instances[1].id;
    const result = constructionTransform(model, id, { x: 12.1, y: 1.2, z: 0 });
    expect(result.contacts).toHaveLength(0);
    expect(result.matrix[3]).toBe(240);
    expect(activeConnections(model, id)).toHaveLength(0);
  });
  it("uses the next free layer and rejects an occupied socket", () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3003", 0, -48), partLine("3003", 160, -24)].join("\n"));
    const result = snapConnection(model, model.instances[2].id, { x: 0.02, y: 1.2, z: 0.02 });
    expect(result).not.toBeNull();
    expect(result!.matrix[7]).toBeCloseTo(-72);
  });
  it("records representative cold/warm Node costs without claiming Android FPS", () => {
    const before = process.memoryUsage().heapUsed, start = performance.now();
    const model = connectionFixture(Array.from({ length: 3000 }, (_, i) => partLine("3003", i * 80, -24)).join("\n"));
    const id = model.instances.at(-1)!.id;
    const first = snapConnection(model, id, { x: 0.03, y: 1.2, z: 0.02 });
    const cold = performance.now() - start, warmStart = performance.now();
    for (let i = 0; i < 50; i++) expect(snapConnection(model, id, { x: 0.03 + i / 10000, y: 1.2, z: 0.02 })).not.toBeNull();
    const warm = performance.now() - warmStart;
    console.info(JSON.stringify({ benchmark: "3000-part-generalized-connections-Node", coldMs: cold,
      warm50Ms: warm, heapDeltaMiB: (process.memoryUsage().heapUsed - before) / 1048576, contacts: first?.contacts.length }));
    expect(first).not.toBeNull();
  });
});
