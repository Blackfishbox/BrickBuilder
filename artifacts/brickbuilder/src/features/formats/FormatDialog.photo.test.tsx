// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FormatDialog from "./FormatDialog";
import { createEmptyDocument } from "../editor/model";

const mocks = vi.hoisted(() => ({
  active: false, unlock: vi.fn(), save: vi.fn(async () => {}),
  render: vi.fn(async () => new Uint8Array([1])),
}));
vi.mock("../premium/usePremium", () => ({ usePremium: () => ({ active: mocks.active, status: "ready" }) }));
vi.mock("../premium/store", () => ({ premiumActive: () => mocks.active }));
vi.mock("@/platform/export-file", () => ({ exportFile: mocks.save }));
vi.mock("./adapters", () => ({ exportModel: vi.fn(), importModelFile: vi.fn(), preflightModelFile: vi.fn(), validateImportFile: vi.fn() }));
vi.mock("../catalog/CatalogPanel", () => ({ default: () => null }));
vi.mock("./ImportPartNotification", () => ({ default: () => null }));
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  localStorage.setItem("brickbuilder-language", "en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  mocks.active = false; vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  localStorage.clear();
});
async function mount(initialMode: "import" | "export" = "export") {
  await act(async () => root.render(<FormatDialog document={createEmptyDocument("Synthetic image")}
    initialMode={initialMode} onClose={() => {}} onImport={async () => {}}
    onUnlockPremium={mocks.unlock} viewExporterRef={{ current: mocks.render }} />));
}
const photoButton = () => host.querySelector<HTMLButtonElement>('[data-testid="button-export-photo"]')!;
async function clickPhoto() {
  await act(async () => { photoButton().click(); await new Promise(resolve => setTimeout(resolve, 70)); });
}
describe("photo export purchase entry", () => {
  it.each([
    ["import", "Import file"],
    ["export", "Export file"],
  ] as const)("omits the Files eyebrow from the %s dialog", async (mode, title) => {
    await mount(mode);
    expect(host.querySelector(".popover-eyebrow")).toBeNull();
    expect(host.querySelector("#fmt-title")?.textContent).toBe(title);
  });
  it("opens the unlock dialog instead of rendering or saving for a free Android user", async () => {
    await mount();
    expect(photoButton().textContent).toContain("Unlock with Android Premium");
    expect(photoButton().querySelector(".submodel-toggle-badge")).not.toBeNull();
    await clickPhoto();
    expect(mocks.unlock).toHaveBeenCalledOnce();
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each(["owned Android", "free browser"])("saves a real PNG for %s access", async mode => {
    if (mode === "owned Android") mocks.active = true;
    else vi.stubEnv("VITE_NATIVE_ANDROID", "false");
    await mount();
    expect(photoButton().querySelector(".submodel-toggle-badge")).toBeNull();
    await clickPhoto();
    expect(mocks.unlock).not.toHaveBeenCalled();
    expect(mocks.render).toHaveBeenCalledWith("photo", expect.any(Object));
    expect(mocks.save).toHaveBeenCalledWith(expect.any(Uint8Array), "Synthetic image-photo-4k.png", "image/png");
  });
  it("does not save if the entitlement is revoked while the image is rendering", async () => {
    mocks.active = true;
    mocks.render.mockImplementationOnce(async () => {
      mocks.active = false;
      return new Uint8Array([1]);
    });
    await mount();
    await clickPhoto();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.unlock).toHaveBeenCalledOnce();
  });
  it("uses the same requested icon dimensions for all three view exports", async () => {
    await mount();
    for (const format of ["png", "photo", "svg"]) {
      const icon = host.querySelector(`[data-testid="button-export-${format}"] > svg`)!;
      expect(icon.getAttribute("width")).toBe("16");
      expect(icon.getAttribute("height")).toBe("16");
    }
  });
});
