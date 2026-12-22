import { afterEach, describe, expect, it, vi } from "vitest";
import { PerspectiveCamera } from "three";
import { canExportPhoto, requirePhotoExportAccess } from "./photo-export-access";
import { renderView } from "../engine/view-export";
import { renderPhotoView } from "../engine/photo-view-export";
import { collectByteSource } from "../../types/byte-source";

const mocks = vi.hoisted(() => ({ active: false }));
vi.mock("./store", () => ({ premiumActive: () => mocks.active }));
afterEach(() => { mocks.active = false; vi.unstubAllEnvs(); });

describe("photographic export entitlement", () => {
  it("keeps the browser export free without starting billing", () => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "false");
    expect(canExportPhoto()).toBe(true);
    expect(() => requirePhotoExportAccess()).not.toThrow();
  });

  it("fails closed on Android until verified ownership is available", async () => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "true");
    expect(canExportPhoto()).toBe(false);
    expect(() => requirePhotoExportAccess()).toThrow("premium");
    // The guard runs before GPU allocation, camera traversal or empty-model checks.
    await expect(renderView([], new PerspectiveCamera(), "photo")).rejects.toThrow("premium");
    await expect(renderPhotoView([], new PerspectiveCamera(), 10, 10, {})).rejects.toThrow("premium");
  });

  it("unlocks the same entitlement and immediately respects revocation", () => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "true");
    mocks.active = true;
    expect(() => requirePhotoExportAccess()).not.toThrow();
    mocks.active = false;
    expect(() => requirePhotoExportAccess()).toThrow("premium");
  });

  it.each(["png", "svg"] as const)("does not gate the existing %s export", async format => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "true");
    await expect((async () => collectByteSource(await renderView([], new PerspectiveCamera(), format)))())
      .rejects.toThrow("empty");
  });
});
