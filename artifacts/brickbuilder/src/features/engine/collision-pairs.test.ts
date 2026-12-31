import { Box3, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { CollisionPairIndex, type CollisionEntry } from "./collision-pairs";

function entry(id: string, x: number, signature = `${x}`, size = 2): CollisionEntry {
  return { id, signature, box: new Box3(new Vector3(x, 0, 0), new Vector3(x + size, 2, 2)) };
}
const signal = () => new AbortController().signal;
const ids = (result: { boxes: Map<string, Box3> }) => [...result.boxes.keys()].sort();

describe("incremental collision neighborhoods", () => {
  it("checks every initial neighboring pair, including negative cells and very large parts", async () => {
    const entries = [entry("a", -6), entry("b", -5), entry("c", 20), entry("d", 21),
      entry("large", -100, "large", 5000), entry("far", 9000)];
    const expected = new Set<string>();
    for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
      if (Math.min(entries[i].box.max.x, entries[j].box.max.x) -
        Math.max(entries[i].box.min.x, entries[j].box.min.x) > 0.0001) {
        expected.add([entries[i].id, entries[j].id].sort().join("/"));
      }
    }
    const query = vi.fn(() => "clear" as const);
    await new CollisionPairIndex().update(entries, query, signal());
    expect(new Set(query.mock.calls.map(([a, b]) => [a, b].sort().join("/")))).toEqual(expected);
    expect(query).toHaveBeenCalledTimes(expected.size);
  });
  it("preserves confirmed and clear results without querying unchanged neighborhoods again", async () => {
    const index = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 1)];
    const query = vi.fn(() => "overlap" as const);
    await index.update(entries, query, signal()); query.mockClear();
    expect(ids(await index.update(entries.map(e => ({ ...e, box: e.box.clone() })), query, signal()))).toEqual(["a", "b"]);
    expect(query).not.toHaveBeenCalled();
  });
  it("continues from stored results and queries only what changed since", async () => {
    const first = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 1), entry("c", 20), entry("d", 21)];
    const query = vi.fn(() => "overlap" as const);
    expect(first.empty).toBe(true);
    await first.update(entries, query, signal());
    const { revision } = first; query.mockClear();
    await first.update(entries, query, signal());
    expect(first.revision).toBe(revision);
    const next = new CollisionPairIndex(); next.restore(structuredClone(first.state()));
    expect(next.empty).toBe(false);
    expect(ids(await next.update(entries, query, signal()))).toEqual(["a", "b", "c", "d"]);
    expect(query).not.toHaveBeenCalled();
    expect(ids(await next.update([entries[0], entries[1], entries[2], entry("d", 21, "edited")], query, signal())))
      .toEqual(["a", "b", "c", "d"]);
    expect(query.mock.calls).toHaveLength(1);
  });
  it("moves from old to new neighbors without rechecking a distant unchanged collision", async () => {
    const index = new CollisionPairIndex(), a = entry("a", 0), b = entry("b", 1);
    const c = entry("c", 20), d = entry("d", 100), e = entry("e", 101);
    const query = vi.fn(() => "overlap" as const);
    await index.update([a, b, c, d, e], query, signal()); query.mockClear();
    expect(ids(await index.update([entry("a", 21), b, c, d, e], query, signal()))).toEqual(["a", "c", "d", "e"]);
    expect(query.mock.calls.map(pair => [...pair].sort())).toEqual([["a", "c"]]);
  });
  it("removes deleted-part warnings without losing other neighbors' remaining collisions", async () => {
    const index = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 0.5), entry("c", 1)];
    const query = vi.fn(() => "overlap" as const);
    await index.update(entries, query, signal()); query.mockClear();
    expect(ids(await index.update(entries.slice(1), query, signal()))).toEqual(["b", "c"]);
    expect(query).not.toHaveBeenCalled();
    expect(ids(await index.update([entries[2]], query, signal()))).toEqual([]);
  });
  it("queries only a new part's neighbors when adding or restoring it", async () => {
    const index = new CollisionPairIndex(), a = entry("a", 0), b = entry("b", 1), far = entry("far", 100);
    const query = vi.fn(() => "overlap" as const);
    await index.update([a, far], query, signal()); query.mockClear();
    expect(ids(await index.update([a, b, far], query, signal()))).toEqual(["a", "b"]);
    expect(query).toHaveBeenCalledTimes(1);
    await index.update([a, far], query, signal()); query.mockClear();
    await index.update([a, b, far], query, signal());
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("rechecks rotations or geometry changes even if their world bounds are unchanged", async () => {
    const index = new CollisionPairIndex(), a = entry("a", 0), b = entry("b", 1);
    await index.update([a, b], () => "unknown", signal());
    const query = vi.fn(() => "clear" as const);
    const result = await index.update([{ ...a, signature: "rotated" }, b], query, signal());
    expect(query).toHaveBeenCalledTimes(1);
    expect(result.uncertain).toBe(false);
  });
  it("retains genuinely ambiguous pairs until their geometry changes or is removed", async () => {
    const index = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 1), entry("far", 30)];
    const initial = await index.update(entries, () => "unknown", signal());
    expect(initial.uncertainIds).toEqual(["a", "b"]);
    const query = vi.fn(() => "clear" as const);
    const unchanged = await index.update([...entries.slice(0, 2), entry("far", 40)], query, signal());
    expect(unchanged.uncertain).toBe(true);
    expect(unchanged.uncertainIds).toEqual(["a", "b"]);
    expect(query).not.toHaveBeenCalled();
    const deleted = await index.update(entries.slice(1), query, signal());
    expect(deleted.uncertain).toBe(false);
    expect(deleted.uncertainIds).toEqual([]);
  });
  it("does not commit an interrupted update or its partially changed results", async () => {
    const index = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 1)];
    await index.update(entries, () => "overlap", signal());
    const controller = new AbortController();
    await expect(index.update([entry("a", 10), entries[1]], () => "clear", controller.signal,
      () => controller.abort())).rejects.toHaveProperty("name", "AbortError");
    const query = vi.fn(() => "clear" as const);
    expect(ids(await index.update(entries, query, signal()))).toEqual(["a", "b"]);
    expect(query).not.toHaveBeenCalled();
  });
  it("keeps cached bounds independent of overlay result mutations", async () => {
    const index = new CollisionPairIndex(), entries = [entry("a", 0), entry("b", 1)];
    const result = await index.update(entries, () => "overlap", signal());
    result.boxes.get("a")!.translate(new Vector3(100, 0, 0));
    expect(index.cachedBounds("a", entries[0].signature)!.min.x).toBe(0);
  });
  it("does not mistake mere contact for a candidate collision", async () => {
    const query = vi.fn(() => "overlap" as const);
    await new CollisionPairIndex().update([entry("a", 0), entry("b", 2)], query, signal());
    expect(query).not.toHaveBeenCalled();
  });
  it("handles thousands of sparse parts without all-pairs geometry queries", async () => {
    const entries = Array.from({ length: 2000 }, (_, i) => entry(`part-${i}`, i * 10));
    const query = vi.fn(() => "overlap" as const);
    await new CollisionPairIndex().update(entries, query, signal());
    expect(query).not.toHaveBeenCalled();
  });
  it("exposes canonical confirmed pairs, excludes clear and uncertain pairs, and stays synced across edits and aborts", async () => {
    const index = new CollisionPairIndex();
    const a = entry("a", 0), b = entry("b", 0.5), c = entry("c", 1), u1 = entry("u1", 20), u2 = entry("u2", 20.5);
    const initial = await index.update([a, b, c, u1, u2], (first, second) => {
      const key = [first, second].sort().join("/");
      if (key === "u1/u2") return "unknown";
      if (key === "a/c") return "clear";
      return "overlap";
    }, signal());
    expect(initial.pairs).toEqual([["a", "b"], ["b", "c"]]);
    expect(initial.uncertainIds).toEqual(["u1", "u2"]);
    expect([...initial.boxes.keys()].sort()).toEqual(["a", "b", "c"]);

    // Move "a" away from "b": only ["b", "c"] remains; distant uncertain pair stays separate.
    const moved = await index.update([entry("a", 50), b, c, u1, u2], () => "overlap", signal());
    expect(moved.pairs).toEqual([["b", "c"]]);
    expect(moved.uncertainIds).toEqual(["u1", "u2"]);

    // Aborted update must not poison previously committed confirmed pairs.
    const controller = new AbortController();
    await expect(index.update([entry("b", 100), c, u1, u2], () => "clear", controller.signal,
      () => controller.abort())).rejects.toHaveProperty("name", "AbortError");
    const afterAbort = await index.update([entry("a", 50), b, c, u1, u2], () => "clear", signal());
    expect(afterAbort.pairs).toEqual([["b", "c"]]);

    // Deleting "c" clears the remaining confirmed pair.
    const deleted = await index.update([entry("a", 50), b, u1, u2], () => "overlap", signal());
    expect(deleted.pairs).toEqual([]);
    expect(deleted.uncertainIds).toEqual(["u1", "u2"]);
  });
});
