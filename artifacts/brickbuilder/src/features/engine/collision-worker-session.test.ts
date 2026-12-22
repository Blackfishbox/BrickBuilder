import { afterEach, expect, it, vi } from "vitest";
import { OBB } from "three/examples/jsm/math/OBB.js";
import type { Brick } from "../editor/model";
import { engineFixture } from "./engine-fixtures";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("retains actual worker results across add, move, delete, restore and canceled transactions", async () => {
  const waiting = new Map<number, (message: any) => void>();
  const scope = {
    onmessage: undefined as undefined | ((event: MessageEvent) => void),
    postMessage(message: any) {
      if (!message.progress) { waiting.get(message.requestId)?.(message); waiting.delete(message.requestId); }
    },
  };
  vi.stubGlobal("self", scope);
  await import("./collision-warning.worker");
  const query = vi.spyOn(OBB.prototype, "intersectsOBB");
  let sequence = 0;
  function ask(bricks: Brick[], cancel = false, model?: ReturnType<typeof engineFixture>): Promise<any> {
    const requestId = ++sequence;
    return new Promise(resolve => {
      waiting.set(requestId, resolve);
      scope.onmessage!({ data: { requestId, bricks, model } } as MessageEvent);
      if (cancel) scope.onmessage!({ data: { cancel: requestId } } as MessageEvent);
    });
  }
  const brick = (id: string, x: number): Brick => ({
    id, x, y: 0, z: 0, rotation: 0, type: "brick-1x2", color: "#fff",
  });
  const keys = (result: any) => result.boxes.map(([id]: [string]) => id).sort();
  const a = brick("a", 0), b = brick("b", 0), c = brick("c", 100), d = brick("d", 100);
  const first = await ask([a, b, c, d]);
  expect(keys(first)).toEqual(["a", "b", "c", "d"]);
  expect(first.pairs).toEqual([["a", "b"], ["c", "d"]]);
  expect(query).toHaveBeenCalledTimes(2); query.mockClear();

  await ask([{ ...a, color: "#000" }, b, c, d]);
  expect(query).not.toHaveBeenCalled();
  const moved = { ...a, x: 20 };
  const afterMove = await ask([moved, b, c, d]);
  expect(keys(afterMove)).toEqual(["c", "d"]);
  expect(afterMove.pairs).toEqual([["c", "d"]]);
  expect(query).not.toHaveBeenCalled();
  const added = brick("e", 20);
  const afterAdd = await ask([moved, b, c, d, added]);
  expect(keys(afterAdd)).toEqual(["a", "c", "d", "e"]);
  expect(afterAdd.pairs).toEqual([["a", "e"], ["c", "d"]]);
  expect(query).toHaveBeenCalledTimes(1); query.mockClear();

  const afterDelete = await ask([moved, b, c, d]);
  expect(keys(afterDelete)).toEqual(["c", "d"]);
  expect(afterDelete.pairs).toEqual([["c", "d"]]);
  expect(query).not.toHaveBeenCalled();
  await ask([moved, b, c, d, added]);
  expect(query).toHaveBeenCalledTimes(1); query.mockClear();
  const latest = [{ ...moved, x: 200 }, b, c, d, { ...added, x: 200.25 }];
  await ask(latest);
  expect(query).toHaveBeenCalledTimes(1); query.mockClear();

  expect((await ask([{ ...moved, x: 300 }, b, c, d, added], true)).error.name).toBe("AbortError");
  const afterCancel = await ask(latest);
  expect(keys(afterCancel)).toEqual(["a", "c", "d", "e"]);
  expect(afterCancel.pairs).toEqual([["a", "e"], ["c", "d"]]);
  expect(query).not.toHaveBeenCalled();

  const ambiguous = engineFixture(2, 1);
  ambiguous.instances[1].matrix = [...ambiguous.instances[0].matrix];
  const uncertain = await ask([], false, ambiguous);
  expect(uncertain.uncertain).toBe(true);
  expect(uncertain.pairs).toEqual([]);
  expect(uncertain.uncertainIds).toEqual(ambiguous.instances.map(instance => instance.id).sort());
  const resolved = await ask([], false, { ...ambiguous, instances: ambiguous.instances.slice(1) });
  expect(resolved.uncertain).toBe(false);
  expect(resolved.pairs).toEqual([]);
  expect(resolved.uncertainIds).toEqual([]);
});
