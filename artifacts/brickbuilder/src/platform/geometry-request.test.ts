// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { requestGeometry } from "./geometry-request";
import { GEOMETRY_API } from "../features/privacy/geometry-consent";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("uses CORS for the preview API while keeping the request on the app origin", async () => {
  const response = new Response("geometry");
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);

  await expect(requestGeometry("18591.dat")).resolves.toBe(response);
  const expected = new URL("/api/ldraw/file?path=18591.dat", window.location.href).href;
  expect(fetchMock).toHaveBeenCalledWith(expected, expect.objectContaining({
    mode: "cors",
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
  }));
});

it("uses the approved first-party API from Android with CORS", async () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  const response = new Response("geometry");
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);

  await expect(requestGeometry("parts/18591.dat")).resolves.toBe(response);
  expect(fetchMock).toHaveBeenCalledWith(
    `${GEOMETRY_API}/ldraw/file?path=parts%2F18591.dat`,
    expect.objectContaining({ mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" }),
  );
});

it("does not use a credentialed fallback when PWA fetch is blocked", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  const xhr = vi.fn();
  vi.stubGlobal("XMLHttpRequest", xhr);
  const endpoint = new URL("/api/ldraw/file?path=18591.dat", window.location.href);
  const frame = window.top === window.self ? "top-level" : "embedded";
  const serviceWorker = navigator.serviceWorker?.controller?.scriptURL ?? "none";

  await expect(requestGeometry("18591.dat")).rejects.toThrow(
    `Failed to fetch. API-Ziel: ${endpoint.origin}${endpoint.pathname}${endpoint.search}; App-Origin: ${window.location.origin}; Frame: ${frame}; Service Worker: ${serviceWorker}`,
  );
  expect(xhr).not.toHaveBeenCalled();
});

it("keeps the credential-free XHR fallback for Android", async () => {
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  class MockXhr {
    static instance: MockXhr;
    response = new TextEncoder().encode("geometry").buffer;
    status = 200;
    statusText = "OK";
    responseType = "";
    timeout = 0;
    withCredentials = false;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    open = vi.fn();
    send = vi.fn(() => queueMicrotask(() => this.onload?.()));
    getAllResponseHeaders = vi.fn(() => "X-LDraw-SHA256: abc\r\n");
    constructor() { MockXhr.instance = this; }
  }
  vi.stubGlobal("XMLHttpRequest", MockXhr as unknown as typeof XMLHttpRequest);

  await expect(requestGeometry("parts/18591.dat")).resolves.toMatchObject({ status: 200 });
  expect(MockXhr.instance.withCredentials).toBe(false);
});
