import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import path from "node:path";
import brickPackageFallbackPlugin from "./scripts/vite-plugin-brick-package-fallback.mjs";

export default defineConfig({
  plugins: [react(), brickPackageFallbackPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src"),
    },
  },
  test: {
    // The licensed archive audit and connector snapshots are CPU/memory heavy.
    // Bound parallel decoding so unrelated interaction tests do not time out
    // when the full suite runs on a small development worker.
    maxWorkers: 2,
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["src/features/engine/photo-occlusion.webgl.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
