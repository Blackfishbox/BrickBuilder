// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import PrivacyDialog from "./PrivacyDialog";
const premium = vi.hoisted(() => ({ active: true }));
vi.mock("../premium/usePremium", () => ({ usePremium: () => premium }));

it("opens the bundled policy without leaving the editor and allows closing", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host), onClose = vi.fn();
  try {
    act(() => root.render(<PrivacyDialog onClose={onClose} />));
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.classList.contains("privacy-dialog")).toBe(true);
    expect(dialog.querySelector(".privacy-dialog-header h2")).not.toBeNull();
    expect(dialog.querySelector("h2")?.textContent).toMatch(/^(Datenschutz|Privacy)$/);
    expect(dialog.textContent).not.toMatch(/Datenschutzeinstellungen|Privacy settings/);
    expect(dialog.querySelector("iframe")?.getAttribute("src")).toBe(`${import.meta.env.BASE_URL}privacy.html`);
    act(() => dialog.querySelector<HTMLButtonElement>("button")!.click());
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

it("loads the Android-only privacy view without naming the PWA", () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} />));
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.querySelector("iframe")?.getAttribute("src"))
      .toBe(`${import.meta.env.BASE_URL}privacy.html?platform=android`);
  } finally {
    act(() => root.unmount()); host.remove();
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
    act(() => root.render(<PrivacyDialog onClose={() => {}} />));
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
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  localStorage.clear();
  const host = document.createElement("div"); document.body.appendChild(host);
  let root = createRoot(host);
  try {
    act(() => root.render(<PrivacyDialog onClose={() => {}} />));
    expect(document.querySelector("[role='dialog']")?.textContent).toContain("Privacy settings");
    let checkbox = document.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    const api = [...document.querySelectorAll("[role=dialog] strong")].find(node =>
      node.textContent === "https://brickbuilder.blackfishbox.de/api");
    expect(api).toBeDefined();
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
    act(() => root.render(<PrivacyDialog onClose={() => {}} />));
    checkbox = document.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(checkbox.checked).toBe(true);
    act(() => checkbox.click());
    expect(checkbox.checked).toBe(false);
  } finally {
    act(() => root.unmount()); host.remove(); localStorage.clear();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  }
});
