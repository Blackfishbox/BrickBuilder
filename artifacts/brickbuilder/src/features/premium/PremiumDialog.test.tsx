// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import PremiumDialog from "./PremiumDialog";

const editorCss = readFileSync("src/components/mobile/editor.css", "utf8");

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}), buy: vi.fn(async () => "pending"),
  restore: vi.fn(async (): Promise<boolean | null> => false),
  ...(() => {
    const listeners = new Set<() => void>();
    let state = {
      active: false, status: "ready" as "idle" | "loading" | "ready" | "error", appUserId: "rc-user-123",
      package: { product: { title: "BrickBuilder Premium (BrickBuilder)", priceString: "€6.49" } } as any,
    };
    return {
      get state() { return state; },
      set state(value) { state = value; },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      emit: () => {
        state = { ...state };
        listeners.forEach(listener => listener());
      },
    };
  })(),
}));
vi.mock("./usePremium", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePremium: () => useSyncExternalStore(mocks.subscribe, () => mocks.state, () => mocks.state),
  };
});
vi.mock("./store", () => ({ refreshPremium: mocks.refresh, purchasePremium: mocks.buy, restorePremium: mocks.restore }));
let root: Root | undefined, host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount()); host?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  localStorage.clear();
  mocks.state = {
    ...mocks.state, active: false, status: "ready", appUserId: "rc-user-123",
    package: { product: { title: "BrickBuilder Premium (BrickBuilder)", priceString: "€6.49" } } as any,
  };
});
async function mount(locale: "en" | "de", onClose = vi.fn(), previewMode = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("brickbuilder-language", locale);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<PremiumDialog onClose={onClose} previewMode={previewMode} />));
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
  expect(dialog.textContent).not.toMatch(/\bPWA\b/i);
  const benefits = [...dialog.querySelectorAll(".premium-benefit-list li")];
  expect(benefits).toHaveLength(6);
  expect(benefits.every(item => item.querySelector(".premium-benefit-check"))).toBe(true);
  expect(benefits[0].textContent).toContain("*");
  expect(benefits[0].getAttribute("aria-describedby")).toBe("premium-parts-footnote");
  const footnote = dialog.querySelector<HTMLElement>("#premium-parts-footnote")!;
  expect(benefits.at(-1)?.parentElement?.nextElementSibling).toBe(footnote);
  expect(footnote.textContent).toContain(locale === "de"
    ? "Das Nachladen erfordert die Zustimmung unter Datenschutz und -einstellungen."
    : "Downloading parts requires consent under Privacy & settings.");
  expect(dialog.textContent).not.toMatch(/10 content pages|10 Inhaltsseiten|Privacy & settings\\. Your models|Deine Modelle bleiben/i);
  expect(dialog.textContent).toContain(locale === "de" ? "Anleitungs-PDFs ohne Seitenlimit" : "Unlimited instruction PDFs");
  expect(dialog.textContent).toContain(locale === "de"
    ? "Untermodelle erstellen, bearbeiten, organisieren und sperren."
    : "Create, edit, organize and lock submodels.");
  expect(dialog.textContent).toContain(locale === "de"
    ? "Scharniere und Gelenke mit Winkelgrenzen bewegen."
    : "Turn hinges and joints, with angle limits.");
  const price = dialog.querySelector<HTMLElement>('[data-testid="text-premium-price"]')!;
  expect(price.textContent).toContain("€6.49");
  expect(price.classList.contains("premium-price")).toBe(true);
  const purchase = dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!;
  expect(purchase.classList.contains("flex-primary-action")).toBe(true);
  expect(purchase.querySelector(".lucide-star")?.getAttribute("fill")).toBe("currentColor");
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')?.classList.contains("flex-chip")).toBe(true);
  expect(dialog.querySelector('[data-testid="button-premium-retry"]')?.classList.contains("flex-chip")).toBe(true);
  expect(editorCss).toMatch(/\.premium-purchase-area\s*\{\s*margin-top:\s*20px/s);
  expect(editorCss).toMatch(/\.premium-purchase-button\s*\{[^}]*min-height:\s*48px/s);
  expect(editorCss).toMatch(/\.dark \.premium-dialog \.premium-purchase-button\s*\{/);
});
it.each(["en", "de"] as const)("shows an Android Premium preview without enabling store actions in %s", async locale => {
  await mount(locale, vi.fn(), true);

  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[data-testid="text-premium-preview-only"]')?.textContent).toBe(locale === "de"
    ? "Nur Vorschau. Kaufen und Wiederherstellen sind deaktiviert."
    : "Preview only. Purchase and restore actions are disabled.");
  expect(dialog.querySelector('[data-testid="text-premium-preview-price"]')?.textContent).toBe(locale === "de"
    ? "Der Google-Play-Preis wird in der Android-App angezeigt."
    : "Google Play price appears in the Android app.");
  expect(dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')?.disabled).toBe(true);
  expect(dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')?.disabled).toBe(true);
  expect(dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-retry"]')?.disabled).toBe(true);

  await act(async () => {
    dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!.click();
    dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click();
    dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-retry"]')!.click();
  });

  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.buy).not.toHaveBeenCalled();
  expect(mocks.restore).not.toHaveBeenCalled();
});
it.each(["en", "de"] as const)("explains recovery when the Premium product listing is unavailable in %s", async locale => {
  mocks.state.package = null;
  await mount(locale);

  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  const unavailable = dialog.querySelector('[data-testid="text-premium-unavailable"]');
  expect(unavailable?.textContent).toContain(locale === "de"
    ? "Prüfe deine Verbindung und tippe auf „Kaufdetails neu laden“"
    : "Check your connection and tap “Reload purchase details.”");
  expect(unavailable?.textContent).toContain(locale === "de"
    ? "Google-Konto in der Lizenztesterliste der Play Console"
    : "Google account is included in Play Console’s License testing list");

  mocks.refresh.mockImplementationOnce(async () => {
    mocks.state.package = {
      product: { title: "BrickBuilder Premium (BrickBuilder)", priceString: "€6.49" },
    } as any;
    mocks.emit();
  });
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-retry"]')!.click());

  expect(mocks.refresh).toHaveBeenCalledTimes(2);
  expect(dialog.querySelector('[data-testid="text-premium-unavailable"]')).toBeNull();
  expect(dialog.textContent).toContain("€6.49");
  expect(dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')?.disabled).toBe(false);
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
it("wraps long RevenueCat IDs inside the dialog without allowing horizontal overflow", async () => {
  mocks.state.active = true;
  mocks.state.appUserId = `rc-user-${"x".repeat(320)}`;
  await mount("en");

  const dialog = document.querySelector<HTMLElement>('[data-testid="dialog-premium"]')!;
  const idRow = dialog.querySelector<HTMLElement>('[data-testid="text-premium-revenuecat-id"]')!;
  const idText = idRow.querySelector<HTMLElement>(".premium-revenuecat-id-value")!;
  expect(idText.textContent).toContain(mocks.state.appUserId);
  expect(idRow.querySelector('[data-testid="button-copy-premium-user-id"]')).not.toBeNull();
  expect(editorCss).toMatch(/\.premium-dialog\s*\{[^}]*overflow-x:\s*hidden/s);
  expect(editorCss).toMatch(/\.premium-revenuecat-id-value\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  expect(editorCss).toMatch(/\.premium-revenuecat-id-row[^}]*\.premium-dialog-action\s*\{[^}]*max-width:\s*100%/s);
});

it.each(["en", "de"] as const)("shows updated verified ownership in the open dialog in %s", async locale => {
  await mount(locale);
  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).not.toBeNull();

  await act(async () => {
    mocks.state = { ...mocks.state, active: true, status: "ready" };
    mocks.emit();
  });

  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(dialog.querySelector('[data-testid="text-premium-revenuecat-id"]')?.textContent).toContain("rc-user-123");
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).toBeNull();
});

it.each(["en", "de"] as const)("lets an existing Premium owner retry an unverified status check in %s", async locale => {
  mocks.state.active = true;
  mocks.refresh
    .mockImplementationOnce(async () => {
      mocks.state.status = "error";
      throw new Error("offline");
    })
    .mockImplementationOnce(async () => {
      mocks.state.status = "ready";
    });
  await mount(locale);

  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[data-testid="premium-status-unverified"]')?.textContent).toContain(locale === "de"
    ? "Premium bleibt aufgrund einer bestätigten RevenueCat-Aktualisierung freigeschaltet"
    : "Premium remains unlocked based on a verified RevenueCat update");
  expect(dialog.querySelector('[data-testid="button-premium-retry"]')?.textContent).toContain(locale === "de"
    ? "Kaufdetails neu laden"
    : "Reload purchase details");
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(dialog.querySelector('[data-testid="text-premium-revenuecat-id"]')?.textContent).toContain("rc-user-123");
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).toBeNull();

  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="button-premium-retry"]')!.click());

  expect(mocks.refresh).toHaveBeenCalledTimes(2);
  expect(dialog.querySelector('[data-testid="premium-status-unverified"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-retry"]')).toBeNull();
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(dialog.querySelector('[data-testid="text-premium-revenuecat-id"]')?.textContent).toContain("rc-user-123");
});

it.each(["en", "de"] as const)("distinguishes confirmed Premium access from a failed status lookup in %s", async locale => {
  mocks.state.active = true;
  mocks.state.status = "error";
  await mount(locale);

  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[data-testid="premium-status-unverified"]')?.textContent).toContain(
    locale === "de" ? "bleibt aufgrund einer bestätigten RevenueCat-Aktualisierung freigeschaltet"
      : "remains unlocked based on a verified RevenueCat update",
  );
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(dialog.querySelector('[data-testid="button-premium-retry"]')).not.toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).toBeNull();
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
    button.classList.contains("premium-dialog-action") &&
    /^(Close|Schließen)$/.test(button.textContent?.trim() ?? ""))).toBe(false);

  await act(async () => closeButton.click());
  expect(onClose).toHaveBeenCalledOnce();
});
it.each(["en", "de"] as const)("shows pending confirmation rather than claiming an unconfirmed payment succeeded in %s", async locale => {
  await mount(locale);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!.click());
  const status = document.querySelector('[role=status]')?.textContent;
  expect(status).toContain(locale === "de"
    ? "Die Zahlung steht noch aus. Premium wird nach der Zahlungsbestätigung durch Google Play freigeschaltet."
    : "Payment is pending. Premium will unlock after Google Play confirms payment.");
  expect(status).not.toContain(locale === "de" ? "Premium ist freigeschaltet" : "Premium is unlocked");
  expect(document.querySelector('[data-testid="button-premium-purchase"]')).not.toBeNull();
  expect(mocks.state.active).toBe(false);
});
it.each(["en", "de"] as const)("replaces pending confirmation with one accessible success announcement after ownership is verified in %s", async locale => {
  await mount(locale);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!.click());
  expect([...document.querySelectorAll('[role="status"]')].map(status => status.textContent)).toContain(locale === "de"
    ? "Die Zahlung steht noch aus. Premium wird nach der Zahlungsbestätigung durch Google Play freigeschaltet."
    : "Payment is pending. Premium will unlock after Google Play confirms payment.");

  await act(async () => {
    mocks.state = { ...mocks.state, active: true, status: "ready" };
    mocks.emit();
  });

  const statuses = [...document.querySelectorAll('[role="status"]')];
  expect(statuses).toHaveLength(1);
  expect(statuses[0].textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(statuses[0].textContent).not.toContain(locale === "de" ? "Zahlung steht noch aus" : "Payment is pending");
  expect(document.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
});
it.each(["en", "de"] as const)("allows another purchase after Google Play rejects an attempt in %s", async locale => {
  mocks.buy
    .mockRejectedValueOnce(new Error("Google Play unavailable"))
    .mockResolvedValueOnce("purchased");
  await mount(locale);

  const purchase = document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!;
  await act(async () => purchase.click());

  expect(purchase.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(locale === "de"
    ? "Der Kauf konnte nicht abgeschlossen oder geprüft werden"
    : "The purchase could not be completed or verified");

  await act(async () => purchase.click());

  expect(mocks.buy).toHaveBeenCalledTimes(2);
  expect(purchase.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
it.each(["en", "de"] as const)("keeps the purchase action available after cancelling in %s", async locale => {
  mocks.buy.mockResolvedValueOnce("cancelled");
  await mount(locale);

  const purchase = document.querySelector<HTMLButtonElement>('[data-testid="button-premium-purchase"]')!;
  await act(async () => purchase.click());

  expect(mocks.buy).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(purchase.disabled).toBe(false);
  expect(document.querySelector('[data-testid="button-premium-purchase"]')).toBe(purchase);
});
it("reports that an account has no purchase after restoration", async () => {
  await mount("en");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain("No Premium purchase");
});
it.each(["en", "de"] as const)("shows restored Premium access immediately in the open dialog in %s", async locale => {
  mocks.restore.mockImplementationOnce(async () => {
    mocks.state.active = true;
    mocks.emit();
    return true;
  });
  await mount(locale);

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click());

  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(locale === "de"
    ? "Premium ist freigeschaltet"
    : "Premium is unlocked");
  expect(dialog.querySelector('[data-testid="text-premium-revenuecat-id"]')).not.toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-purchase"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="button-premium-restore"]')).toBeNull();
});
it.each(["en", "de"] as const)("does not claim no purchase when restoration fails in %s", async locale => {
  mocks.restore.mockRejectedValueOnce(new Error("offline"));
  await mount(locale);

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click());

  expect(document.querySelector('[role="alert"]')?.textContent).toContain(locale === "de"
    ? "Der Premium-Status konnte nicht geprüft werden"
    : "Premium status could not be verified");
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(locale === "de"
    ? "Kein Premium-Kauf"
    : "No Premium purchase");
  const retry = document.querySelector<HTMLButtonElement>('[data-testid="button-premium-retry"]')!;
  expect(retry.textContent).toContain(locale === "de" ? "Kaufdetails neu laden" : "Reload purchase details");
  await act(async () => retry.click());
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
});
it.each(["en", "de"] as const)("allows another restore after a failed attempt in %s", async locale => {
  mocks.restore
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(true);
  await mount(locale);

  const restore = document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!;
  await act(async () => restore.click());

  expect(restore.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(locale === "de"
    ? "Der Premium-Status konnte nicht geprüft werden"
    : "Premium status could not be verified");

  await act(async () => restore.click());

  expect(mocks.restore).toHaveBeenCalledTimes(2);
  expect(restore.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
it.each(["en", "de"] as const)("treats an unverified restoration result as unknown in %s", async locale => {
  mocks.restore.mockResolvedValueOnce(null);
  await mount(locale);

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="button-premium-restore"]')!.click());

  expect(document.querySelector('[role="alert"]')?.textContent).toContain(locale === "de"
    ? "Der Premium-Status konnte nicht geprüft werden"
    : "Premium status could not be verified");
  expect(document.body.textContent).not.toContain(locale === "de"
    ? "Für dieses Google-Play-Konto wurde kein Premium-Kauf gefunden."
    : "No Premium purchase was found for this Google Play account.");
});
it.each(["en", "de"] as const)("explains an unverified status and retains the retry action in %s", async locale => {
  mocks.state.status = "error";
  await mount(locale);
  const dialog = document.querySelector('[data-testid="dialog-premium"]')!;
  expect(dialog.querySelector('[data-testid="premium-status-unverified"]')?.textContent).toContain(locale === "de"
    ? "Der Premium-Status konnte nicht geprüft werden"
    : "Premium status could not be verified");
  expect(dialog.querySelector('[data-testid="button-premium-retry"]')?.textContent).toContain(locale === "de"
    ? "Kaufdetails neu laden"
    : "Reload purchase details");
});
it.each(["en", "de"] as const)("shows an unverified message when refreshing purchase details fails in %s", async locale => {
  mocks.refresh.mockImplementationOnce(async () => {
    mocks.state.status = "error";
    throw new Error("offline");
  });
  await mount(locale);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(locale === "de"
    ? "Der Premium-Status konnte nicht geprüft werden"
    : "Premium status could not be verified");
  expect(document.querySelector('[data-testid="button-premium-retry"]')?.textContent).toContain(locale === "de"
    ? "Kaufdetails neu laden"
    : "Reload purchase details");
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
