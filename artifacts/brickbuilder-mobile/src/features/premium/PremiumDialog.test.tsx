// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import PremiumDialog from "./PremiumDialog";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}), buy: vi.fn(async () => "pending"), restore: vi.fn(async () => false),
  state: {
    active: false, appUserId: "rc-user-123",
    package: { product: { title: "BrickBuilder Premium (BrickBuilder)", priceString: "€6.49" } } as any,
  },
}));
vi.mock("./usePremium", () => ({ usePremium: () => mocks.state }));
vi.mock("./store", () => ({ refreshPremium: mocks.refresh, purchasePremium: mocks.buy, restorePremium: mocks.restore }));
let root: Root | undefined, host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount()); host?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  localStorage.clear();
  mocks.state.active = false; mocks.state.appUserId = "rc-user-123";
});
async function mount(locale: "en" | "de", onClose = vi.fn()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("brickbuilder-language", locale);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<PremiumDialog onClose={onClose} />));
  return onClose;
}
it.each(["en", "de"] as const)("uses the store price and offers restoration in %s", async locale => {
  await mount(locale);
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain("€6.49");
  expect(dialog.textContent).toContain("BrickBuilder Premium");
  expect(dialog.querySelector("h2")?.textContent).toBe("BrickBuilder Premium");
  expect(dialog.textContent).not.toContain("BrickBuilder Premium (BrickBuilder)");
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).not.toBeNull();
  expect(dialog.textContent).toContain(locale === "de" ? "Kein Abonnement" : "No subscription");
  expect(dialog.textContent).toContain(locale === "de" ? "10 Inhaltsseiten" : "10 content pages");
  expect(dialog.textContent).not.toMatch(/\bPWA\b/i);
  expect(dialog.textContent).toContain(locale === "de" ? "Premium hebt diese Grenze auf" : "Premium removes this limit");
  expect(dialog.textContent).toContain(locale === "de" ? "wahlweise ohne BrickBuilder" : "option to omit BrickBuilder");
  expect(dialog.textContent).toContain(locale === "de" ? "Fotorealistische 4K-PNG" : "photorealistic 4K PNG");
  expect(dialog.textContent).toContain(locale === "de" ? "Untermodelle mit Vorschauen" : "Browse submodels with previews");
});
it.each(["en", "de"] as const)("shows the RevenueCat ID instead of purchase actions for an existing Premium owner in %s", async locale => {
  mocks.state.active = true;
  await mount(locale);
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="text-premium-revenuecat-id"]')?.textContent)
    .toContain(locale === "de" ? "RevenueCat-Nutzer-ID: rc-user-123" : "RevenueCat user ID: rc-user-123");
  expect(dialog.querySelector('[data-testid="button-copy-premium-user-id"]')?.textContent)
    .toContain(locale === "de" ? "Nutzer-ID kopieren" : "Copy user ID");
  expect(dialog.querySelector("h2")?.textContent).toBe("BrickBuilder Premium");
  expect(dialog.textContent).not.toMatch(/\bPWA\b/i);
});

it.each(["en", "de"] as const)("copies the RevenueCat user ID in %s", async locale => {
  mocks.state.active = true;
  await mount(locale);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const button = document.querySelector<HTMLButtonElement>('[data-testid="button-copy-premium-user-id"]')!;

  await act(async () => button.click());

  expect(writeText).toHaveBeenCalledWith("rc-user-123");
  expect([...document.querySelectorAll('[role="status"]')].map(status => status.textContent))
    .toContain(locale === "de" ? "RevenueCat-Nutzer-ID kopiert." : "RevenueCat user ID copied.");
});
it("copies the RevenueCat user ID through the WebView fallback when needed", async () => {
  mocks.state.active = true;
  await mount("en");
  const execCommand = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-copy-premium-user-id"]')!.click());

  expect(execCommand).toHaveBeenCalledWith("copy");
  expect([...document.querySelectorAll('[role="status"]')].map(status => status.textContent))
    .toContain("RevenueCat user ID copied.");
});
it("keeps the Premium heading and close control outside the scroll area", async () => {
  const onClose = vi.fn();
  await mount("en", onClose);
  const dialog = document.querySelector<HTMLElement>('[data-testid="dialog-premium"]')!;
  const header = dialog.querySelector<HTMLElement>('[data-testid="premium-dialog-header"]')!;
  const scrollArea = dialog.querySelector<HTMLElement>('[data-testid="premium-dialog-scroll"]')!;
  const closeButton = dialog.querySelector<HTMLButtonElement>(":scope > button")!;

  expect(dialog.classList.contains("gesture-guide-dialog")).toBe(true);
  expect(header.querySelector("h2")?.textContent).toBe("BrickBuilder Premium");
  expect(scrollArea.contains(header)).toBe(false);
  expect(dialog.contains(closeButton)).toBe(true);
  expect([...dialog.querySelectorAll("button")].some(button =>
    button.classList.contains("popover-action") &&
    /^(Close|Schließen)$/.test(button.textContent?.trim() ?? ""))).toBe(false);

  await act(async () => closeButton.click());
  expect(onClose).toHaveBeenCalledOnce();
});
it("shows pending confirmation rather than claiming an unconfirmed payment succeeded", async () => {
  await mount("en");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain("Payment is pending");
});
it("reports that an account has no purchase after restoration", async () => {
  await mount("en");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain("No Premium purchase");
});
it("shows the Premium success message only once after purchase", async () => {
  await mount("en");
  mocks.buy.mockImplementation(async () => {
    mocks.state.active = true;
    return "purchased";
  });
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!.click());
  const statuses = [...document.querySelectorAll('[role=status]')];
  expect(statuses).toHaveLength(1);
  expect(statuses[0].textContent).toContain("Premium is unlocked");
});
