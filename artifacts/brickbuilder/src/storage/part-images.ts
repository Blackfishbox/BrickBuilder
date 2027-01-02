import { builderDatabase } from "./database";

/** A finished picture of a part in the part lists. Derived data: it can always be drawn again. */
export interface PartImageRecord {
  /** Part number and color, see `partImageKey`. */
  key: string;
  /** Geometry and color data the picture was drawn from. */
  source: string;
  /** Identifies the code that drew the picture. */
  build: string;
  image: string;
  bytes: number;
  usedAt: number;
}

export const MAX_PART_IMAGES = 600;
export const MAX_PART_IMAGE_BYTES = 6 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const SAVES_PER_CLEANUP = 20;
let saves = 0;

export const partImageKey = (ldrawId: string, hex: string, colorCode = "") =>
  `${ldrawId}|${hex}|${colorCode}`.toLowerCase();

/** Without `source` the picture counts whatever geometry it was drawn from. */
export async function loadPartImage(key: string, build: string, source?: string): Promise<string | undefined> {
  try {
    const record = await builderDatabase.partImages.get(key);
    if (!record || record.build !== build || source !== undefined && record.source !== source) return undefined;
    // Precise enough to find the pictures not seen for longest, without a write for every row.
    if (Date.now() - record.usedAt > DAY) {
      void builderDatabase.partImages.update(key, { usedAt: Date.now() }).catch(() => undefined);
    }
    return record.image;
  } catch { return undefined; }
}

/** Never fails: without storage the picture is drawn again next time. */
export async function savePartImage(key: string, build: string, source: string, image: string): Promise<void> {
  try {
    const { partImages } = builderDatabase;
    await partImages.put({ key, source, build, image, bytes: image.length, usedAt: Date.now() });
    if (saves++ % SAVES_PER_CLEANUP) return;
    await partImages.where("build").notEqual(build).delete();
    await removeOldPartImages();
  } catch (error) {
    console.warn("A part picture could not be saved.", error);
  }
}

/** Reads only the index, so that checking the limits does not load the pictures. */
async function partImageSizes(): Promise<number[]> {
  return (await builderDatabase.partImages.orderBy("[usedAt+bytes]").keys() as unknown as [number, number][])
    .map(([, bytes]) => bytes);
}

async function removeOldPartImages(): Promise<void> {
  const { partImages } = builderDatabase;
  await builderDatabase.transaction("rw", partImages, async () => {
    const sizes = await partImageSizes();
    let bytes = sizes.reduce((sum, size) => sum + size, 0), removed = 0;
    while (sizes.length - removed > MAX_PART_IMAGES || bytes > MAX_PART_IMAGE_BYTES) bytes -= sizes[removed++];
    if (!removed) return;
    await partImages.bulkDelete(await partImages.orderBy("[usedAt+bytes]").limit(removed).primaryKeys());
  });
}

export async function partImageStorage(): Promise<{ count: number; bytes: number }> {
  const sizes = await partImageSizes();
  return { count: sizes.length, bytes: sizes.reduce((sum, size) => sum + size, 0) };
}

export async function clearPartImages(): Promise<void> {
  await builderDatabase.partImages.clear();
}
