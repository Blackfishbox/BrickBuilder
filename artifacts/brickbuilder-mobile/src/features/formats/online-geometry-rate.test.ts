// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { hashBytes, OnlineGeometry } from "./online-geometry";
afterEach(() => vi.unstubAllGlobals());
it("continues loading after a short resolver-busy cooldown", async () => {
  const encoder = new TextEncoder();
  const partBytes = encoder.encode(
    "0 Synthetic fixture\n0 Author: Test Author\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n3 16 0 0 0 20 0 0 0 20 0\n",
  );
  const legalBytes = encoder.encode("Creative Commons Legal Code\n" + "Original legal fixture. ".repeat(12));
  const sourceResponse = async (bytes: Uint8Array) => new Response(bytes, { headers: {
    "X-LDraw-SHA256": await hashBytes(bytes),
    "X-LDraw-Snapshot": "official-live-v1",
  } });
  let firstPartAttempts = 0;
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input)).searchParams.get("path");
    if (path === "parts/rate-first.dat") {
      firstPartAttempts++;
      return new Response("", { status: 429, headers: { "Retry-After": "1" } });
    }
    if (path === "parts/rate-next.dat") return sourceResponse(partBytes);
    return sourceResponse(legalBytes);
  });
  vi.stubGlobal("fetch", fetcher);

  await expect(new OnlineGeometry({}).get("parts/rate-first.dat")).rejects.toThrow(/429/);
  await expect(new OnlineGeometry({}).get("parts/rate-next.dat")).resolves.toMatchObject({
    path: "parts/rate-next.dat",
  });
  expect(firstPartAttempts).toBe(2);
});

it("reports validated bytes before license requests finish", async () => {
  const encoder = new TextEncoder();
  const partBytes = encoder.encode(
    "0 Synthetic fixture\n0 Author: Test Author\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n3 16 0 0 0 20 0 0 0 20 0\n",
  );
  const legalBytes = encoder.encode("Creative Commons Legal Code\n" + "Original legal fixture. ".repeat(12));
  const sourceResponse = async (bytes: Uint8Array) => new Response(bytes, { headers: {
    "X-LDraw-SHA256": await hashBytes(bytes),
    "X-LDraw-Snapshot": "official-live-v1",
  } });
  let releaseLegal!: () => void;
  const legalGate = new Promise<void>(resolve => { releaseLegal = resolve; });
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input)).searchParams.get("path");
    if (path === "parts/progress-fixture.dat") return sourceResponse(partBytes);
    await legalGate;
    return sourceResponse(legalBytes);
  });
  vi.stubGlobal("fetch", fetcher);
  let releaseProgress!: (value: { files: number; bytes: number; reference?: string }) => void;
  const firstProgress = new Promise<{ files: number; bytes: number; reference?: string }>(resolve => {
    releaseProgress = resolve;
  });
  const geometry = new OnlineGeometry({ onProgress: releaseProgress });
  const request = geometry.get("parts/progress-fixture.dat", "progress-fixture.dat");

  await expect(firstProgress).resolves.toMatchObject({
    files: 1,
    bytes: partBytes.length,
    reference: "progress-fixture.dat",
  });
  releaseLegal();
  await expect(request).resolves.toMatchObject({ path: "parts/progress-fixture.dat" });
});

it("honors 429 Retry-After even for explicit retries", async () => {
  const fetcher = vi.fn(async () => new Response("", { status: 429, headers: { "Retry-After": "60" } }));
  vi.stubGlobal("fetch", fetcher);
  await expect(new OnlineGeometry({}).get("parts/rate-fixture.dat")).rejects.toThrow(/429/);
  await expect(new OnlineGeometry({ retry: true }).get("parts/rate-fixture.dat")).rejects.toThrow(/429/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
