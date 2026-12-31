import { zlibSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hierarchyRecord, hierarchyRecords, prepareConnectionRecords, releaseConnectionRecords, shadowRecord, shadowRecords,
} from "./dataset";
import { RecordTable } from "./record-table";

type Entry = { text: string; refs: string[] };
const encode = (records: Record<string, Entry>) =>
  Buffer.from(zlibSync(new TextEncoder().encode(JSON.stringify(records)))).toString("base64");
afterEach(() => { vi.unstubAllGlobals(); });

describe("record table", () => {
  const tricky = { text: '},"a":{"text":"\\"}},\\"', refs: ['"},"'] };
  const records: Record<string, Entry> = {
    "a": { text: "first", refs: [] }, "a-b": tricky, "ab": { text: "", refs: [] },
    "b": { text: "x".repeat(5000), refs: ["1", "2"] }, "ba": { text: "ä€😀", refs: [] }, "c/1.dat": tricky,
  };

  it("finds every record and nothing else", () => {
    const table = new RecordTable<Entry>(encode(records));
    for (const [key, record] of Object.entries(records)) expect(table.get(key)).toEqual(record);
    for (const key of ["", " ", "A", "aa", "a-", "a-b0", "bb", "c", "c/1.da", "c/1.dat0", "z", "text", "constructor"]) {
      expect(table.get(key)).toBeUndefined();
    }
    expect(table.all()).toEqual(records);
    for (const small of [{}, { only: tricky }]) {
      const other = new RecordTable<Entry>(encode(small));
      expect(other.get("only")).toEqual((small as Record<string, Entry>).only);
      expect(other.get("zzz")).toBeUndefined();
    }
  });

  it("uses the data prepared in the background and can release it", async () => {
    const table = new RecordTable<Entry>(encode(records));
    const first = table.prepare();
    expect(table.prepare()).toBe(first);
    expect(table.get("b")).toEqual(records.b); // An access meanwhile does not wait.
    await first;
    table.release();
    expect(table.get("a-b")).toEqual(tricky);
    table.release();
    await table.prepare();
    expect(table.get("ba")).toEqual(records.ba);
  });

  it("still works where the browser cannot decompress in the background", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    const table = new RecordTable<Entry>(encode(records));
    await table.prepare();
    expect(table.get("c/1.dat")).toEqual(tricky);
  });

  it("reports damaged data when preparing", async () => {
    await expect(new RecordTable<Entry>(btoa("damaged data")).prepare()).rejects.toThrow();
  });
});

it("finds every shipped connection record", async () => {
  await prepareConnectionRecords();
  for (const [all, find] of [[hierarchyRecords(), hierarchyRecord], [shadowRecords(), shadowRecord]] as const) {
    const entries = Object.entries(all);
    expect(entries.length).toBeGreaterThan(4000);
    expect(entries.filter(([path, record]) => JSON.stringify(find(path)) !== JSON.stringify(record))).toEqual([]);
    expect(entries.filter(([path]) => find(`${path}x`) || find(path.slice(0, -1)))).toEqual([]);
  }
  releaseConnectionRecords();
}, 60_000);
