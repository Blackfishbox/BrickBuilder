import shadowData from "./data/shadow";
import hierarchyData from "./data/hierarchy";
import { RecordTable } from "./record-table";

export interface ShadowRecord { text: string; sha256: string }
export interface HierarchyRecord { refs: string[]; author: string; license: string; sha256: string }

// Installed as part of the application bundle, never fetched from upstream.
// Lazy decoding avoids penalizing the project list before the first model.
const shadow = new RecordTable<ShadowRecord>(shadowData);
const hierarchy = new RecordTable<HierarchyRecord>(hierarchyData);

export const shadowRecord = (path: string) => shadow.get(path);
export const hierarchyRecord = (path: string) => hierarchy.get(path);

/** Decompresses the data without blocking the interface. */
export async function prepareConnectionRecords(): Promise<void> {
  await Promise.all([hierarchy.prepare(), shadow.prepare()]);
}
/** Frees the data; it is decompressed again if something asks for it. */
export function releaseConnectionRecords() { shadow.release(); hierarchy.release(); }

/** The whole data set needs a lot of memory; only for checks and tests. */
export const shadowRecords = () => shadow.all();
export const hierarchyRecords = () => hierarchy.all();
