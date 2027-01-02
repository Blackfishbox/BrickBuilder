import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { builderDatabase } from "./database";
import {
  clearPartImages, loadPartImage, MAX_PART_IMAGE_BYTES, MAX_PART_IMAGES, partImageKey, partImageStorage, savePartImage,
} from "./part-images";

const key = partImageKey("3001", "#B40000", "4");
/** The limits are checked with every twentieth picture. */
const saveUntilChecked = async (image: string) => {
  for (let n = 0; n < 20; n++) await savePartImage(`new|${n}`, "a", "s", image);
};

beforeEach(() => builderDatabase.partImages.clear());

describe("saved part pictures", () => {
  it("returns a picture only for the same code and, if given, the same geometry", async () => {
    await savePartImage(key, "a", "geometry-1", "data:one");
    expect(await loadPartImage(key, "a")).toBe("data:one");
    expect(await loadPartImage(key, "a", "geometry-1")).toBe("data:one");
    expect(await loadPartImage(key, "a", "geometry-2")).toBeUndefined();
    expect(await loadPartImage(key, "b")).toBeUndefined();
    expect(await loadPartImage(partImageKey("3001", "#1E5AA8", "1"), "a")).toBeUndefined();
    expect(partImageKey("3001", "#b40000", "4")).toBe(key);
  });

  it("keeps the number of pictures limited and drops those not seen for longest", async () => {
    await builderDatabase.partImages.bulkPut(Array.from({ length: MAX_PART_IMAGES + 30 }, (_, n) => (
      { key: `old|${n}`, source: "s", build: "a", image: "x", bytes: 1, usedAt: n })));
    await saveUntilChecked("x");
    const { count } = await partImageStorage();
    expect(count).toBeGreaterThan(MAX_PART_IMAGES - 20);
    expect(count).toBeLessThanOrEqual(MAX_PART_IMAGES + 20);
    expect(await loadPartImage("old|0", "a")).toBeUndefined();
    expect(await loadPartImage(`old|${MAX_PART_IMAGES + 29}`, "a")).toBe("x");
  });

  it("keeps the space limited and removes the pictures of older app versions", async () => {
    const large = "x".repeat(1024 * 1024);
    await builderDatabase.partImages.bulkPut(Array.from({ length: 9 }, (_, n) => (
      { key: `old|${n}`, source: "s", build: "a", image: large, bytes: large.length, usedAt: n })));
    await builderDatabase.partImages.put({ key: "before", source: "s", build: "older", image: "x", bytes: 1, usedAt: Date.now() });
    await saveUntilChecked("x");
    expect((await partImageStorage()).bytes).toBeLessThanOrEqual(MAX_PART_IMAGE_BYTES + 20);
    expect(await builderDatabase.partImages.get("before")).toBeUndefined();
  });

  it("remembers that an old picture was shown again", async () => {
    await builderDatabase.partImages.put({ key, source: "s", build: "a", image: "x", bytes: 1, usedAt: 5 });
    expect(await loadPartImage(key, "a")).toBe("x");
    await vi.waitFor(async () => expect((await builderDatabase.partImages.get(key))!.usedAt).toBeGreaterThan(5));
  });

  it("reports and clears the space and never fails when the storage is full", async () => {
    await savePartImage(key, "a", "s", "12345");
    expect(await partImageStorage()).toEqual({ count: 1, bytes: 5 });
    await clearPartImages();
    expect(await partImageStorage()).toEqual({ count: 0, bytes: 0 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const put = vi.spyOn(builderDatabase.partImages, "put").mockRejectedValue(new Error("QuotaExceededError"));
    await expect(savePartImage(key, "a", "s", "x")).resolves.toBeUndefined();
    put.mockRestore(); warn.mockRestore();
  });
});
