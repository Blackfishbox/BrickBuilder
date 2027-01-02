import { candidates } from "@workspace/ldraw-source";
import { builderDatabase } from "@/storage/database";
import { bundledGeometryPaths } from "../formats/bundled-geometry";
import { readFavoriteParts } from "./favorite-parts";
import { ensureBundledPackages } from "./library";
import { readRecentParts } from "./recent-parts";

/** Nothing has to be looked up again while this stays the same. */
let checked = "";

/** Which of these parts have no preview although the app contains their geometry. */
async function restorableParts(ldrawIds: readonly string[]): Promise<string[]> {
  const local = new Set<string>();
  await builderDatabase.libraryParts.where("ldrawId").anyOf(ldrawIds).each(part => { local.add(part.ldrawId); });
  const bundled = await bundledGeometryPaths();
  const open = new Map(ldrawIds.filter(id => !local.has(id)).map(id => [id, candidates(`${id}.dat`)] as const)
    .filter(([, paths]) => paths.some(path => bundled.has(path))));
  // One at a time: a snapshot holds the geometry of a whole imported model.
  if (open.size) await builderDatabase.geometrySnapshots.each(({ files }) => {
    const paths = new Set(files.map(file => file.path));
    for (const [id, possible] of open) if (possible.some(path => paths.has(path))) open.delete(id);
  });
  return [...open.keys()];
}

/**
 * Recently used and favorite parts stay in their lists when the offline data is
 * cleared. Restores what their previews need from the geometry that comes with
 * the app, without waiting for the next use.
 */
export async function restoreSavedPartGeometry(signal: AbortSignal): Promise<void> {
  const ids = [...new Set([...readRecentParts(), ...readFavoriteParts()].map(part => part.ldrawId))];
  if (!ids.length) return;
  await ensureBundledPackages();
  const state = async () => JSON.stringify([
    ids, await builderDatabase.libraryParts.count(), await builderDatabase.geometrySnapshots.count(),
  ]);
  if (checked === await state()) return;
  const missing = await restorableParts(ids);
  signal.throwIfAborted();
  if (missing.length) {
    const { acquireBundledGeometry } = await import("./thumbnails/acquire");
    // What fails now is tried again when the offline data has changed.
    await acquireBundledGeometry(missing, signal).catch(() => undefined);
    signal.throwIfAborted();
  }
  checked = await state();
}
