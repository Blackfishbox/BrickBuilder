import { describe, expect, it } from "vitest";
import { PartPackageFetchError } from "./library";
import { formatPartPackageFetchError } from "./package-error";

describe("part package fetch messages", () => {
  it("uses the selected language and keeps the diagnostics", () => {
    const error = new PartPackageFetchError({
      packageId: "ldraw-bricks",
      reason: "Failed to fetch",
      url: "https://example.test/parts/ldraw-bricks.json",
      origin: "https://example.test",
      frame: "top-level",
      serviceWorker: "none",
    });

    expect(formatPartPackageFetchError(error, "en")).toBe(
      "Could not load part package ldraw-bricks: Failed to fetch. Package URL: https://example.test/parts/ldraw-bricks.json; app origin: https://example.test; frame: top-level page; service worker: none.",
    );
    expect(formatPartPackageFetchError(error, "de")).toBe(
      "Teilepaket ldraw-bricks konnte nicht geladen werden: Failed to fetch. Paket-URL: https://example.test/parts/ldraw-bricks.json; App-Ursprung: https://example.test; Frame: Hauptseite; Service Worker: keiner.",
    );
    expect(formatPartPackageFetchError(new Error("other"), "en")).toBeNull();
  });
});
