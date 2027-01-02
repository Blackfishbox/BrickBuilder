import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import { builderDatabase } from "@/storage/database";
import type { LibraryPart } from "../types";

const mocks = vi.hoisted(() => ({ render: vi.fn(() => "data:image/png;base64,red"), index: {} as object | undefined }));
vi.mock("./render", () => ({ renderThumbnail: mocks.render }));
vi.mock("./model", () => ({ thumbnailModel: vi.fn(async () => ({})) }));
vi.mock("@/platform/code-build", () => ({ codeBuild: () => "service-AbCd1234.js" }));
vi.mock("../../catalog/state", () => ({ getCatalogState: () => ({ status: "ready", index: mocks.index }) }));
vi.mock("../../formats/colors", () => ({ resolveColor: () => ({ hex: "#B40000" }) }));

const part = { id: "pkg:3001", packageId: "pkg", ldrawId: "3001", file: "parts/3001.dat", name: "", category: "", keywords: [] } as LibraryPart;
const signal = new AbortController().signal;
/** Like after a restart of the app: nothing is left in memory. */
const restarted = async () => { vi.resetModules(); return import("./service"); };
beforeEach(async () => { mocks.render.mockClear(); mocks.index = {}; await builderDatabase.partImages.clear(); });
const stored = () => builderDatabase.partImages.count();

it("shows a part drawn before without drawing it again, also after a restart", async () => {
  const first = await restarted();
  expect(await first.requestThumbnail(part, "v1", "#B40000", "4", signal)).toContain("red");
  expect(await first.requestThumbnail(part, "v1", "#B40000", "4", signal)).toContain("red");
  expect(mocks.render).toHaveBeenCalledOnce();
  await vi.waitFor(async () => expect(await stored()).toBe(1));
  const second = await restarted();
  expect(await second.savedThumbnail("3001", "#B40000", "4")).toContain("red");
  expect(await second.savedThumbnail("3001", "#1E5AA8", "1")).toBeUndefined();
  expect(await second.requestThumbnail(part, "v1", "#B40000", "4", signal)).toContain("red");
  expect(mocks.render).toHaveBeenCalledOnce();
  // A newer version of the part package.
  await second.requestThumbnail(part, "v2", "#B40000", "4", signal);
  expect(mocks.render).toHaveBeenCalledTimes(2);
});

it("does not save pictures drawn before the colors of the catalog are known", async () => {
  mocks.index = undefined;
  await (await restarted()).requestThumbnail(part, "v1", "#B40000", "4", signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(mocks.render).toHaveBeenCalledOnce();
  expect(await stored()).toBe(0);
});
