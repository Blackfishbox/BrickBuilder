// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import PrivacyDialog from "./PrivacyDialog";
const premium = vi.hoisted(() => ({ active: true, status: "ready" as "idle" | "loading" | "ready" | "error" }));
vi.mock("../premium/usePremium", () => ({ usePremium: () => premium }));

it("opens the bundled policy without leaving the editor and allows closing", () => {
  premium.active = false;
  vi.stubEnv("VITE_NATIVE_ANDROID", "false");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host), onClose = vi.fn();
  try {
    act(() => root.render(<PrivacyDialog onClose={onClose} onOpenPremium={() => {}} />));
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.classList.contains("privacy-dialog")).toBe(true);
    expect(dialog.querySelector(".privacy-dialog-header h2")).not.toBeNull();
    expect(dialog.querySelector("h2")?.textContent).toMatch(/^(Datenschutz|Privacy)$/);
    expect(dialog.textContent).not.toMatch(/Datenschutzeinstellungen|Privacy settings/);
    expect(dialog.querySelector("[data-testid='privacy-premium-required']")).toBeNull();
    expect(dialog.querySelector("iframe")?.getAttribute("src")).toBe(`${import.meta.env.BASE_URL}privacy.html`);
    act(() => dialog.querySelector<HTMLButtonElement>("button")!.click());
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount()); host.remove(); premium.active = true; vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it("loads the Android-only privacy view without naming the PWA", () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.querySelector("iframe")?.getAttribute("src"))
      .toBe(`${import.meta.env.BASE_URL}privacy.html?platform=android`);
  } finally {
    act(() => root.unmount()); host.remove();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it("describes a pending entitlement check as unverified and offers the existing retry path", () => {
  const previousLocale = localStorage.getItem("brickbuilder-language");
  premium.active = false;
  premium.status = "loading";
  localStorage.setItem("brickbuilder-language", "en");
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host), onOpenPremium = vi.fn();
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={onOpenPremium} />));
    expect(document.querySelector("[data-testid='privacy-premium-required']")).toBeNull();
    const notice = document.querySelector<HTMLElement>("[data-testid='privacy-premium-unverified']");
    expect(notice?.textContent).toContain("Premium status is still being checked");
    expect(notice?.textContent).toContain("It has not been confirmed that you do not own Premium");
    const button = notice?.querySelector<HTMLButtonElement>("[data-testid='button-open-premium-from-privacy']");
    expect(button?.textContent).toBe("Check Premium status");
    act(() => button?.click());
    expect(onOpenPremium).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount()); host.remove(); premium.active = true; premium.status = "ready";
    if (previousLocale === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLocale);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it.each([
  ["en", "Premium status could not be verified", "Check Premium status"],
  ["de", "Der Premium-Status konnte nicht geprüft werden", "Premium-Status prüfen"],
] as const)("explains an unverified Premium check in %s", (locale, expected, actionLabel) => {
  const previousLocale = localStorage.getItem("brickbuilder-language");
  premium.active = false;
  premium.status = "error";
  localStorage.setItem("brickbuilder-language", locale);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    const notice = document.querySelector<HTMLElement>("[data-testid='privacy-premium-unverified']");
    expect(notice?.textContent).toContain(expected);
    expect(notice?.textContent).toContain(locale === "de"
      ? "Das bestätigt nicht, dass du Premium nicht besitzt"
      : "This does not confirm that you do not own Premium");
    expect(notice?.querySelector("button")?.textContent).toBe(actionLabel);
    expect(document.querySelector("[data-testid='privacy-premium-required']")).toBeNull();
  } finally {
    act(() => root.unmount()); host.remove(); premium.active = true; premium.status = "ready";
    if (previousLocale === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLocale);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it("omits the Android lock notice after Premium is confirmed", () => {
  premium.active = true;
  premium.status = "ready";
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    expect(document.querySelector("[data-testid='privacy-premium-required']")).toBeNull();
  } finally {
    act(() => root.unmount()); host.remove();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it.each([
  ["en", "Online loading of missing part geometry requires Premium", "Buy or restore Premium"],
  ["de", "Das Online-Nachladen fehlender Teilegeometrie erfordert Premium", "Premium kaufen oder wiederherstellen"],
] as const)("clearly marks online geometry loading as Premium-only on Android in %s", (locale, expected, actionLabel) => {
  const previousLocale = localStorage.getItem("brickbuilder-language");
  premium.active = false;
  premium.status = "ready";
  localStorage.setItem("brickbuilder-language", locale);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host), onOpenPremium = vi.fn();
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={onOpenPremium} />));
    const notice = document.querySelector<HTMLElement>("[data-testid='privacy-premium-required']");
    expect(notice).not.toBeNull();
    expect(notice?.getAttribute("role")).toBe("note");
    expect(notice?.textContent).toContain(expected);
    const premiumButton = notice?.querySelector<HTMLButtonElement>("[data-testid='button-open-premium-from-privacy']");
    expect(premiumButton?.textContent).toBe(actionLabel);
    expect(premiumButton?.getAttribute("aria-label")).toBeNull();
    act(() => premiumButton?.click());
    expect(onOpenPremium).toHaveBeenCalledOnce();
    expect(notice?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector<HTMLInputElement>(".privacy-geometry-consent input")?.disabled).toBe(true);
  } finally {
    act(() => root.unmount()); host.remove(); premium.active = true;
    if (previousLocale === null) localStorage.removeItem("brickbuilder-language");
    else localStorage.setItem("brickbuilder-language", previousLocale);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it("shows online loading as off and locked without Premium, even with a saved consent", () => {
  const consentKey = "brickbuilder.remote-geometry.v1";
  const previousConsent = localStorage.getItem(consentKey);
  premium.active = false;
  premium.status = "ready";
  localStorage.setItem(consentKey, "enabled");
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    expect(document.querySelector("[data-testid='privacy-premium-required']")).not.toBeNull();
    const checkbox = document.querySelector<HTMLInputElement>(".privacy-geometry-consent input")!;
    expect(checkbox.checked).toBe(false);
    expect(checkbox.disabled).toBe(true);
  } finally {
    act(() => root.unmount()); host.remove(); premium.active = true; premium.status = "ready";
    if (previousConsent === null) localStorage.removeItem(consentKey);
    else localStorage.setItem(consentKey, previousConsent);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});

it("keeps the title clear of a large, fixed close target", () => {
  const css = readFileSync("src/features/privacy/privacy-dialog.css", "utf8");
  const sharedCss = readFileSync("src/components/mobile/editor.css", "utf8");
  expect(css).toMatch(/\.privacy-dialog-header\s*\{[^}]*padding: 12px 52px 20px 4px/s);
  expect(css).toMatch(/\.privacy-dialog-header h2\s*\{[^}]*font-size:\s*1\.25rem/s);
  expect(sharedCss).toMatch(/\.dialog-close-button\s*\{[^}]*width: 48px;[^}]*height: 48px/s);
  expect(css).toMatch(/\.privacy-geometry-consent\s*\{[^}]*max-height: min\(21dvh, 184px\);[^}]*overflow-y: auto/s);
  expect(css).toMatch(/\.privacy-geometry-consent\s*\{[^}]*scrollbar-width: thin;[^}]*scrollbar-color:/s);
  expect(css).toMatch(/\.privacy-premium-required-star\s*\{[^}]*color: hsl\(var\(--destructive\)\)/s);
});

it("uses the dialog theme for the policy and keeps both sections visibly scrollable", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.documentElement.classList.add("dark");
  document.documentElement.style.setProperty("--background", "224 34% 11%");
  document.documentElement.style.setProperty("--card", "224 34% 11%");
  document.documentElement.style.setProperty("--foreground", "210 35% 93%");
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    const frame = document.querySelector<HTMLIFrameElement>("iframe")!;
    const frameDocument = document.implementation.createHTMLDocument("privacy");
    Object.defineProperty(frame, "contentDocument", { configurable: true, value: frameDocument });
    act(() => frame.dispatchEvent(new Event("load")));
    expect(frameDocument.documentElement.style.getPropertyValue("--background")).toBe("224 34% 11%");
    expect(frameDocument.documentElement.style.getPropertyValue("background-color")).toBe("rgb(19, 24, 38)");
    expect(frameDocument.body.style.getPropertyValue("background-color")).toBe("rgb(19, 24, 38)");
    expect(frameDocument.documentElement.style.getPropertyValue("--card")).toBe("224 34% 11%");
    expect(frameDocument.documentElement.style.getPropertyValue("--foreground")).toBe("210 35% 93%");
    expect(frameDocument.documentElement.classList.contains("dark")).toBe(true);
    const policy = readFileSync("public/privacy.html", "utf8");
    expect(policy).toContain("background:hsl(var(--background,210 38% 96%))");
    expect(policy).toContain("scrollbar-width:thin");
    expect(policy).toContain("::-webkit-scrollbar{width:6px}");
    expect(document.querySelector(".privacy-policy-frame")?.className).toContain("mt-3");
  } finally {
    act(() => root.unmount()); host.remove();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.removeProperty("--background");
    document.documentElement.style.removeProperty("--card");
    document.documentElement.style.removeProperty("--foreground");
    vi.unstubAllGlobals();
  }
});

it("persists Android opt-in and allows withdrawal after reopening", () => {
  premium.active = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  localStorage.clear();
  const host = document.createElement("div"); document.body.appendChild(host);
  let root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain("Privacy settings");
    let checkbox = document.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    const api = [...document.querySelectorAll("[role=dialog] strong")].find(node =>
      node.textContent === "https://brickbuilder.blackfishbox.de/api");
    expect(api).toBeDefined();
    expect(document.querySelector("[data-testid='privacy-premium-required']")).toBeNull();
    expect(checkbox.checked).toBe(false);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("IP address");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("BrickBuilder Premium");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("BrickBuilder does not analyze them");
    expect(document.querySelector("[role=dialog]")?.textContent).not.toMatch(/\b(?:I|me|my|we|our)\b/i);
    expect(document.querySelector(".privacy-geometry-consent")).not.toBeNull();
    expect(document.querySelector("iframe")?.getAttribute("style")).toContain("55dvh");
    act(() => checkbox.click());
    expect(checkbox.checked).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(<PrivacyDialog onClose={() => {}} onOpenPremium={() => {}} />));
    checkbox = document.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(checkbox.checked).toBe(true);
    act(() => checkbox.click());
    expect(checkbox.checked).toBe(false);
  } finally {
    act(() => root.unmount()); host.remove(); localStorage.clear();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});
