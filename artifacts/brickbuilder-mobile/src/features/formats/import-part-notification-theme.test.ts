import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("uses dark warning colors for both floating and embedded import warnings", () => {
  const css = readFileSync("src/features/formats/import-part-notification.css", "utf8");
  expect(css).toMatch(/\.dark \.import-part-notification\s*\{[^}]*color: #f3dfb3;[^}]*background: #3a3020;[^}]*border-color: #946b34/s);
  expect(css).toContain(".dark .import-part-notification li { border-top-color: #946b3480; }");
  expect(css).toContain("outline-color: #f0b759");
});
