import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("uses dark warning colors for both floating and embedded import warnings", () => {
  const css = readFileSync("src/features/formats/import-part-notification.css", "utf8");
  expect(css).toMatch(/\.dark \.import-part-notification\s*\{[^}]*color: hsl\(204 48% 88%\);[^}]*background: hsl\(222 40% 13%\);[^}]*border-color: hsl\(216 35% 30%\)/s);
  expect(css).toContain(".dark .import-part-notification li { border-top-color: hsl(216 35% 30% / .65); }");
  expect(css).toContain(".dark .import-part-notification-toggle > svg:first-child { color: hsl(var(--primary)); }");
  expect(css).toContain("outline-color: hsl(var(--primary))");
  expect(css).not.toMatch(/\.dark \.import-part-notification[^{]*\{[^}]*#[0-9a-f]{3,8}/i);
});

it("keeps the floating import warning below the main menu", () => {
  const notificationCss = readFileSync("src/features/formats/import-part-notification.css", "utf8");
  const editorCss = readFileSync("src/components/mobile/editor.css", "utf8");
  const notificationZ = Number(notificationCss.match(/\.import-part-notification-floating\s*\{[^}]*z-index:\s*(\d+)/s)?.[1]);
  const menuZ = Number(editorCss.match(/\.topbar\s*\{\s*z-index:\s*(\d+)/)?.[1]);
  expect(Number.isFinite(notificationZ) && Number.isFinite(menuZ)).toBe(true);
  expect(notificationZ).toBeLessThan(menuZ);
});
