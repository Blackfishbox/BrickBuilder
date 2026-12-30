import { afterEach, describe, expect, it, vi } from "vitest";
import { activeConnections, snapConnection } from "../connections/engine";
import { connectionFixture, partLine } from "../connections/fixtures";
import type { ImportedModel } from "../formats/types";
import { importedWarningQuery } from "./imported-collision";
import { collisionModelSnapshot, collisionWarnings } from "./collision-warning";
import { CollisionPairIndex } from "./collision-pairs";
import { localPartBounds } from "./stacking";
import { worldMatrix } from "./ldraw-geometry";
import { contactStack, contactTransforms, stackParts, transformContacts } from "./collision-contact-fixtures";
import { containmentCases, containmentFixture, containmentReported } from "./collision-containment-fixtures";

const signal = () => new AbortController().signal;
const keys = (result: { boxes: Map<string, unknown> }) => [...result.boxes.keys()].sort();
const ids = (model: ImportedModel) => model.instances.map(i => i.id).sort();
function query(model: ImportedModel) {
  const [a, b] = model.instances;
  return importedWarningQuery(model)(a.reference, a.matrix, b.reference, b.matrix);
}
afterEach(() => vi.unstubAllGlobals());

describe.each(contactTransforms)("licensed ordinary connections (%s)", transform => {
  it.each(stackParts.flatMap(bottom => stackParts.map(top => [bottom, top])))(
    "certifies %s/%s clearance, but detects body penetration", async (bottom, top) => {
      const baseline = contactStack(bottom, top, "straight");
      const expectedContacts = activeConnections(baseline, baseline.instances[1].id).length;
      const legal = contactStack(bottom, top, transform);
      const nearContact = contactStack(bottom, top, transform, .02); // 0.008 mm nominal sliver.
      const slack = contactStack(bottom, top, transform, .5); // 0.2 mm: real bricks give way.
      const penetrating = contactStack(bottom, top, transform, 2.5); // 1 mm actual body penetration.
      for (const model of [legal, penetrating]) {
        if (model === legal) {
          expect(activeConnections(model, model.instances[1].id)).toHaveLength(expectedContacts);
        }
        const [a, b] = model.instances;
        // These are real narrow-phase candidates, not broad-phase exclusions.
        expect(localPartBounds(model, a.reference).clone().applyMatrix4(worldMatrix(a.matrix))
          .intersectsBox(localPartBounds(model, b.reference).clone().applyMatrix4(worldMatrix(b.matrix)))).toBe(true);
      }
      for (let warm = 0; warm < 2; warm++) {
        expect(query(legal)).toBe("clear");
        expect(query(nearContact)).toBe("clear");
        expect(query(slack)).toBe("overlap");
        expect(query(penetrating)).toBe("overlap");
      }
      const clear = await collisionWarnings([], legal, signal());
      expect(keys(clear)).toEqual([]);
      expect(clear.uncertainIds).toEqual([]);
      const tolerated = await collisionWarnings([], slack, signal());
      expect(keys(tolerated)).toEqual([]);
      expect(tolerated.uncertain).toBe(false);
      const warnings = await collisionWarnings([], penetrating, signal());
      expect(keys(warnings)).toEqual(ids(penetrating));
      expect(warnings.uncertain).toBe(false);
    },
  );
});

it("agrees through snapshots and the actual persistent worker for contact, penetration and local edits", async () => {
  const waiting = new Map<number, (message: any) => void>();
  const scope = {
    onmessage: undefined as undefined | ((event: MessageEvent) => void),
    postMessage(message: any) {
      if (!message.progress) { waiting.get(message.requestId)?.(message); waiting.delete(message.requestId); }
    },
  };
  vi.stubGlobal("self", scope);
  await import("./collision-warning.worker");
  let sequence = 0;
  async function ask(model: ImportedModel) {
    const snapshot = await collisionModelSnapshot(model, signal());
    // Exercise the worker's incoming structured clone and source stabilization.
    const requestId = ++sequence;
    const result = await new Promise<any>(resolve => {
      waiting.set(requestId, resolve);
      scope.onmessage!({ data: structuredClone({ requestId, bricks: [], model: snapshot }) } as MessageEvent);
    });
    expect(result.error).toBeUndefined();
    const direct = await collisionWarnings([], model, signal());
    expect(result.boxes.map(([id]: [string]) => id).sort()).toEqual(keys(direct));
    expect(result.uncertain).toBe(direct.uncertain);
    expect(result.uncertainIds).toEqual(direct.uncertainIds);
    const fromSnapshot = await collisionWarnings([], structuredClone(snapshot), signal());
    expect(keys(fromSnapshot)).toEqual(keys(direct));
    expect(fromSnapshot.uncertainIds).toEqual(direct.uncertainIds);
    return result;
  }
  for (const kind of containmentCases) {
    const model = containmentFixture(kind), expected = containmentReported(kind);
    for (let warm = 0; warm < 2; warm++) {
      const result = await ask(model);
      expect(result.boxes.map(([id]: [string]) => id).sort()).toEqual(expected === "overlap" ? ids(model) : []);
      expect(result.uncertain).toBe(expected === "unknown");
    }
  }
  // Retain a distant collision while updating the old and new neighborhoods,
  // including repeated occurrences, deletion, restoration and source changes.
  const contained = containmentFixture("contained");
  const [outer, inner] = contained.instances;
  const far = contained.instances.map(i => {
    const matrix = [...i.matrix] as typeof i.matrix;
    matrix[3] += 400;
    return { ...i, id: `far-${i.id}`, matrix };
  });
  const repeated = { ...inner, id: "repeated-insert" };
  const base = { ...contained, instances: [outer, inner, ...far, repeated] };
  const containmentIndex = new CollisionPairIndex();
  for (const [model, expected] of [
    [base, ids(base)],
    [{ ...base, instances: [outer, inner, ...far] }, [outer.id, inner.id, ...far.map(i => i.id)].sort()],
    [{ ...base, instances: [outer, ...far] }, far.map(i => i.id).sort()],
    [{ ...base, instances: [outer, { ...inner, matrix: far[1].matrix }, ...far] },
      [inner.id, ...far.map(i => i.id)].sort()],
    [base, ids(base)],
    [{ ...base, resources: containmentFixture("cavity").resources }, [inner.id, repeated.id].sort()],
  ] as const) {
    const result = await ask(model);
    expect(result.boxes.map(([id]: [string]) => id).sort()).toEqual(expected);
    const incremental = await collisionWarnings([], model, signal(), undefined, undefined, containmentIndex);
    expect(keys(incremental)).toEqual(expected);
    expect(incremental.uncertainIds).toEqual(result.uncertainIds);
  }
  for (const transform of contactTransforms) for (const bottom of stackParts) for (const top of stackParts) {
    const legal = contactStack(bottom, top, transform);
    const certified = await ask(legal);
    expect(certified.boxes).toEqual([]);
    expect(certified.uncertainIds).toEqual([]);
    expect((await ask(legal)).boxes).toEqual([]); // Warm snapshot/pair cache.
    expect((await ask(contactStack(bottom, top, transform, .02))).boxes).toEqual([]);
    expect((await ask(contactStack(bottom, top, transform, .5))).boxes).toEqual([]);
    expect((await ask(contactStack(bottom, top, transform, 2.5))).boxes).toHaveLength(2);
  }
  // Representative supported joint fixtures also use the same snapshot handler.
  for (const [target, moving, x, y, position, basis] of [
    ["3700", "2780", 160, 10, { x: .03, y: -.5, z: .5 }, "1 0 0 0 1 0 0 0 1"],
    ["32064", "3705", 160, 0, { x: .02, y: -.5, z: .02 }, "1 0 0 0 1 0 0 0 1"],
    ["4085a", "30374", 160, 0, { x: .02, y: -.2, z: -1.02 }, "1 0 0 0 1 0 0 0 1"],
    ["h1", "h2", 160, 20, { x: .02, y: -1, z: .02 }, "-1 0 0 0 -1 0 0 0 1"],
  ] as const) {
    const source = connectionFixture([partLine(target), partLine(moving, x, y, 0, basis)].join("\n"));
    const snap = snapConnection(source, source.instances[1].id, position)!;
    expect(snap).not.toBeNull();
    const connected = { ...source, instances: source.instances.map((i, n) => n ? { ...i, matrix: snap.matrix } : i) };
    for (const transform of contactTransforms) {
      const model = transformContacts(connected, transform);
      if (transform !== "rounded") expect(activeConnections(model, model.instances[1].id).length, target).toBeGreaterThan(0);
      expect((await ask(model)).boxes).toHaveLength(0);
    }
    if (target === "3700") {
      // Raw nominal pin surfaces can intersect while a declared, unobstructed
      // connection remains engaged. The diagnostic must apply its mating ROI.
      const extra = { ...connected, instances: connected.instances.map((i, n) => {
        const matrix = [...i.matrix] as typeof i.matrix;
        if (n) matrix[11] += 2;
        return { ...i, matrix };
      }) };
      for (const transform of contactTransforms) {
        const model = transformContacts(extra, transform);
        if (transform !== "rounded") expect(activeConnections(model, model.instances[1].id).length).toBeGreaterThan(0);
        expect(query(model)).toBe("overlap");
        expect((await ask(model)).boxes).toEqual([]);
      }
    }
    // Proven body penetrations remain visible; offset the bar into the clip's
    // wall rather than assuming coincident part origins imply solid overlap.
    if (target !== "h1") expect((await ask(connectionFixture([
      partLine(target), partLine(moving, target === "4085a" ? 4 : 0),
    ].join("\n")))).boxes).toHaveLength(2);
  }
  const source = contactStack("3003", "3001", "rounded", 2.5);
  const [a, b] = source.instances;
  const distant = source.instances.map(i => ({ ...i, id: `far-${i.id}`, matrix: [...i.matrix] as typeof i.matrix }));
  distant.forEach(i => { i.matrix[3] += 400; });
  const crowded = { ...source, instances: [a, b, ...distant, { ...b, id: "repeat" }] };
  const index = new CollisionPairIndex();
  for (const model of [
    crowded,
    { ...crowded, instances: [a, ...distant] }, // Delete both occurrences of the connected upper brick.
    { ...crowded, instances: [a, { ...b, matrix: contactStack("3003", "3001", "rounded").instances[1].matrix }, ...distant] },
    { ...crowded, instances: [a, { ...b, matrix: distant[1].matrix }, ...distant] }, // Move into a new neighborhood.
    crowded, // Restore the original repeated occurrences.
  ]) {
    const worker = await ask(model);
    const incremental = await collisionWarnings([], model, signal(), undefined, undefined, index);
    expect(keys(incremental)).toEqual(worker.boxes.map(([id]: [string]) => id).sort());
    expect(new Set(worker.boxes.map(([id]: [string]) => id)).size).toBe(worker.boxes.length);
  }
  expect((await ask(crowded)).boxes).toHaveLength(5); // Parts, not the number of collision pairs.
  const missing = { ...source, resources: {} };
  expect((await ask(missing)).uncertain).toBe(true);
  expect((await ask(missing)).boxes).toHaveLength(0);
}, 30000);
