import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import brickPackageFallbackPlugin from "./scripts/vite-plugin-brick-package-fallback.mjs";

const chromiumPath = process.env.CHROMIUM_PATH;

export default defineConfig({
  plugins: [react(), brickPackageFallbackPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src"),
    },
  },
  // Found only while a test is running, they would reload the page in the middle of it.
  optimizeDeps: { include: ["@capacitor/core", "three/addons/utils/BufferGeometryUtils.js"] },
  test: {
    include: ["src/**/*.webgl.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          ...(chromiumPath ? { executablePath: chromiumPath } : {}),
          args: [
            "--enable-webgl",
            "--ignore-gpu-blocklist",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
          ],
        },
      }),
      instances: [{ browser: "chromium" }],
    },
  },
});
