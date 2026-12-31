import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "brickbuilder-offline-pwa-"));
const firstBuildDirectory = path.join(temporaryDirectory, "first-build");
const updatedBuildDirectory = path.join(temporaryDirectory, "updated-build");
const profileDirectory = path.join(temporaryDirectory, "chromium-profile");
const environmentKeys = ["PORT", "BASE_PATH", "VITE_NATIVE_ANDROID", "NODE_ENV"];
const previousEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
const basePath = normalizeBasePath(process.env.BASE_PATH || "/");
const mimeTypes = {
  ".css": "text/css",
  ".html": "text/html",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

function normalizeBasePath(value) {
  const leadingSlash = value.startsWith("/") ? value : `/${value}`;
  return leadingSlash.endsWith("/") ? leadingSlash : `${leadingSlash}/`;
}

function sleep(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function waitFor(description, operation, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError}` : ""}`);
}

function injectSmokeEntry(buildRevision) {
  return {
    name: "connection-engine-offline-smoke-entry",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        const entry = `<script type="module" src="${basePath}scripts/connection-engine-production-entry.ts"></script>`;
        const mainEntry = '<script type="module" src="/src/main.tsx"></script>';
        assert.ok(html.includes(mainEntry), "Could not replace the app entry for the offline smoke test");
        return html.replace(mainEntry, entry);
      },
    },
    transform(code, id) {
      const normalizedId = id.replaceAll("\\", "/").split("?", 1)[0];
      if (!normalizedId.endsWith("/src/features/engine/canvas-pointer-controller.ts")) return null;
      const pickingCall = code.indexOf("createCanvasPickingController({");
      const anchorEnd = code.indexOf("});", pickingCall) + 3;
      assert.ok(pickingCall >= 0 && anchorEnd > 2,
        "Could not instrument canvas picking for the offline drag check");
      return `${code.slice(0, anchorEnd)}
    Object.assign(window, {
      __brickBuilderOfflineDragProbe: {
        pick: (x, y) => {
          const hit = findBrick({ x, y });
          return hit ? { id: hit.id, point: hit.point.toArray() } : null;
        },
      },
    });${code.slice(anchorEnd)}`;
    },
    renderChunk(code, chunk) {
      const connectionAsset = Object.keys(chunk.modules || {}).some(moduleId => {
        const normalizedId = moduleId.replaceAll("\\", "/").split("?", 1)[0];
        return normalizedId.includes("/src/features/connections/engine-") ||
          /\/src\/features\/connections\/data\/(hierarchy|shadow)-\d+\.ts$/.test(normalizedId);
      });
      if (!connectionAsset) return null;
      // The smoke build uses this harmless marker to force real content-hash
      // changes in the engine and connector-data assets between generations.
      return `globalThis.__brickBuilderOfflineAssetBuild = ${JSON.stringify(buildRevision)};\n${code}`;
    },
  };
}

function startStaticServer(initialOutputDirectory) {
  let currentOutputDirectory = initialOutputDirectory;
  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || "/", "http://localhost");
      const requestedPath = decodeURIComponent(requestUrl.pathname);
      if (!requestedPath.startsWith(basePath)) {
        response.writeHead(404).end("Not found");
        return;
      }
      const relativePath = requestedPath.slice(basePath.length);
      const safeRelativePath = path.normalize(relativePath || "index.html");
      if (safeRelativePath.startsWith("..") || path.isAbsolute(safeRelativePath)) {
        response.writeHead(400).end("Invalid path");
        return;
      }
      const filePath = path.join(currentOutputDirectory, safeRelativePath);
      let contents;
      try {
        contents = await readFile(filePath);
      } catch {
        if (request.headers.accept?.includes("text/html")) {
          contents = await readFile(path.join(currentOutputDirectory, "index.html"));
        } else {
          response.writeHead(404).end("Not found");
          return;
        }
      }
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      });
      response.end(contents);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      server,
      setOutputDirectory(directory) {
        currentOutputDirectory = directory;
      },
    }));
  });
}

async function launchChromium() {
  const executable = process.env.CHROMIUM_PATH || "/repl/tools/bin/chromium";
  const child = spawn(executable, [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    // The editor needs WebGL; render it in software on machines without a GPU.
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-allow-origins=*",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDirectory}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-8000); });
  child.once("error", error => { stderr = `${stderr}\n${error}`; });

  const debuggerPort = await waitFor("Chromium DevTools to start", async () => {
    try {
      const [portText] = (await readFile(path.join(profileDirectory, "DevToolsActivePort"), "utf8")).split("\n");
      const port = Number(portText);
      const version = await fetch(`http://127.0.0.1:${port}/json/version`);
      return version.ok ? port : undefined;
    } catch {
      if (child.exitCode !== null) throw new Error(`Chromium exited early: ${stderr}`);
      return undefined;
    }
  }, 20_000).catch(error => {
    child.kill("SIGKILL");
    throw new Error(`${error.message}\n${stderr}`);
  });

  return {
    child,
    debuggerUrl: `http://127.0.0.1:${debuggerPort}`,
  };
}

async function stopChromium(browser) {
  if (!browser || browser.child.exitCode !== null) return;
  browser.child.kill("SIGTERM");
  await new Promise(resolve => {
    const timeout = setTimeout(() => {
      browser.child.kill("SIGKILL");
      resolve();
    }, 10_000);
    browser.child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function openPage(browser) {
  const response = await fetch(`${browser.debuggerUrl}/json/new?about%3Ablank`, { method: "PUT" });
  if (!response.ok) throw new Error(`Could not create a Chromium page: ${await response.text()}`);
  const target = await response.json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const events = [];
  const requestUrls = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (!message.id) {
      if (message.method === "Network.requestWillBeSent") {
        requestUrls.set(message.params.requestId, {
          url: message.params.request.url,
          type: message.params.type,
        });
      }
      if (message.method === "Network.loadingFailed") {
        events.push({
          ...message,
          params: {
            ...message.params,
            request: requestUrls.get(message.params.requestId),
          },
        });
      } else if (["Runtime.exceptionThrown", "Log.entryAdded"].includes(message.method)) {
        events.push(message);
      }
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Chromium command timed out: ${method}`));
    }, 30_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setBypassServiceWorker", { bypass: false });
  return { socket, send, evaluate, events };
}

async function waitForSmokeResult(page, phase) {
  try {
    return await waitFor(`${phase} connector snap`, async () => {
      const result = await page.evaluate("window.__connectionOfflineSmoke || null");
      if (!result) return undefined;
      assert.equal(result.status, "passed", `${phase} snap failed: ${result.error || "no detail"}`);
      assert.ok(result.hierarchyRecords > 0, `${phase} run loaded no hierarchy connector records`);
      assert.ok(result.shadowRecords > 0, `${phase} run loaded no shadow connector records`);
      assert.ok(result.contacts > 0, `${phase} run found no connector contacts`);
      return result;
    }, 90_000);
  } catch (error) {
    const state = await page.evaluate(`(async () => ({
      readyState: document.readyState,
      smoke: window.__connectionOfflineSmoke || null,
      scripts: [...document.scripts].map(script => script.src),
      workers: navigator.serviceWorker ? [...(await navigator.serviceWorker.getRegistrations())].map(reg => ({
        scope: reg.scope, active: reg.active?.state, waiting: reg.waiting?.state
      })) : []
    }))()`);
    throw new Error(`${error.message}; page state=${JSON.stringify(state)}; browser events=${
      JSON.stringify(page.events.slice(-12))
    }`);
  }
}

async function waitForEditorModel(page, modelId, instanceIds) {
  try {
    return await waitFor("the saved offline model and both visible canvas parts", async () => {
      const state = await page.evaluate(`(async () => {
        const editor = document.querySelector('[data-testid="editor-workspace"]');
        const canvas = document.querySelector('[data-testid="canvas-3d"]');
        const model = await window.__brickBuilderOfflineDragReadModel?.(${JSON.stringify(modelId)});
        const hits = await window.__brickBuilderOfflineDragScan?.(${JSON.stringify(instanceIds)});
        return { editorReady: Boolean(editor), canvasReady: Boolean(canvas), online: navigator.onLine, model, hits };
      })()`);
      if (!state.editorReady || !state.canvasReady || !state.model ||
          !Array.isArray(state.hits) || state.hits.length !== instanceIds.length) return undefined;
      return state;
    }, 90_000);
  } catch (error) {
    const state = await page.evaluate(`({
      title: document.title,
      editor: Boolean(document.querySelector('[data-testid="editor-workspace"]')),
      loading: document.querySelector('[data-testid="status-loading-project"]')?.textContent,
      canvas: Boolean(document.querySelector('[data-testid="canvas-3d"]')),
      modelId: window.__brickBuilderOfflineDragModelId || null,
      ids: window.__brickBuilderOfflineDragInstanceIds || null,
      smoke: window.__connectionOfflineSmoke || null,
      probe: Boolean(window.__brickBuilderOfflineDragProbe),
      body: document.body.innerText.slice(0, 500),
    })`);
    throw new Error(`${error.message}; editor state=${JSON.stringify(state)}; browser events=${
      JSON.stringify(page.events.slice(-12))
    }`);
  }
}

async function dragPart(page, source, target) {
  const start = source.start;
  const end = target.highest;
  await page.evaluate(`document.querySelector('[data-testid="mobile-button-select"]')?.click()`);
  await waitFor("select mode to become active", async () =>
    page.evaluate(`document.querySelector('[data-testid="mobile-button-select"]')?.getAttribute("aria-pressed") === "true"`),
  );
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y });
  await page.send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: start.x, y: start.y, button: "left", buttons: 1, clickCount: 1,
  });
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: start.x + (end.x - start.x) * fraction,
      y: start.y + (end.y - start.y) * fraction,
      button: "left",
      buttons: 1,
    });
    await sleep(50);
  }
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: end.x, y: end.y, button: "left", buttons: 0, clickCount: 1,
  });
}

async function getPrecachedPaths(page) {
  return page.evaluate(`(async () => {
    const paths = [];
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return [...new Set(paths)];
  })()`);
}

function getRequiredAssets(buildResult) {
  return [...new Set([
    buildResult.smokeEntry.fileName,
    ...buildResult.engineChunks.map(item => item.fileName),
    ...buildResult.connectorChunks.map(item => item.fileName),
  ])];
}

async function buildProduction(outputDirectory, buildRevision) {
  const output = await build({
    configFile: path.join(projectRoot, "vite.config.ts"),
    mode: "production",
    logLevel: "warn",
    plugins: [injectSmokeEntry(buildRevision)],
    build: { outDir: outputDirectory, emptyOutDir: true },
  });
  const outputs = Array.isArray(output) ? output : [output];
  const chunks = outputs.flatMap(result => result.output).filter(item => item.type === "chunk");
  // Vite folds scripts injected into index.html into the HTML entry chunk.
  // That chunk now runs both the app and the browser smoke entry.
  const smokeEntry = chunks.find(item => item.facadeModuleId?.endsWith("/index.html"));
  assert.ok(smokeEntry, "Vite did not emit the PWA HTML entry chunk");
  const engineChunks = chunks.filter(item =>
    Object.keys(item.modules || {}).some(moduleId =>
      moduleId.replaceAll("\\", "/").includes("/src/features/connections/engine-"),
    ),
  );
  assert.ok(engineChunks.length > 0, "Vite did not emit any connection-engine implementation modules");
  const connectorChunks = chunks.filter(item =>
    item.name.startsWith("connection-hierarchy-") || item.name.startsWith("connection-shadow-"),
  );
  const hierarchyChunks = connectorChunks.filter(item => item.name.startsWith("connection-hierarchy-"));
  assert.ok(hierarchyChunks.length > 0, "Vite did not split out the hierarchy connector data");
  assert.ok(connectorChunks.some(item => item.name.startsWith("connection-shadow-")),
    "Vite did not split out the shadow connector data");
  return { smokeEntry, engineChunks, connectorChunks };
}

/** The workers are bundled on their own but must load the same data files. */
async function checkDataIsShippedOnce() {
  const outputDirectory = path.join(temporaryDirectory, "plain-build");
  await build({
    configFile: path.join(projectRoot, "vite.config.ts"),
    mode: "production",
    logLevel: "warn",
    build: { outDir: outputDirectory, emptyOutDir: true },
  });
  const assetDirectory = path.join(outputDirectory, "assets");
  const assets = await readdir(assetDirectory);
  const blocks = assets.filter(name => /^connection-(hierarchy|shadow)-\d+-/.test(name));
  assert.ok(blocks.length > 0, "Vite did not split out the connector data");
  const names = blocks.map(name => /^connection-\w+-\d+/.exec(name)[0]);
  assert.equal(new Set(names).size, names.length, `Connector data is shipped more than once: ${blocks.join(", ")}`);
  for (const name of assets.filter(name => name.includes(".worker-"))) {
    const { size } = await stat(path.join(assetDirectory, name));
    assert.ok(size < 2_000_000, `${name} contains shared data (${size} bytes)`);
  }
}

async function main() {
  let staticServer;
  let browser;
  let restartedBrowser;
  try {
    for (const [key, value] of Object.entries({
      PORT: process.env.PORT || "4173",
      BASE_PATH: basePath,
      VITE_NATIVE_ANDROID: "false",
      NODE_ENV: "production",
    })) process.env[key] = value;

    await checkDataIsShippedOnce();
    const firstBuild = await buildProduction(firstBuildDirectory, "first-build");
    staticServer = await startStaticServer(firstBuildDirectory);
    const address = staticServer.server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    const appUrl = `${origin}${basePath}`;

    browser = await launchChromium();
    const onlinePage = await openPage(browser);
    await onlinePage.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await onlinePage.send("Page.navigate", { url: appUrl });
    const firstOnlineResult = await waitForSmokeResult(onlinePage, "Initial online build");
    const modelId = await waitFor("the online sample model to be prepared", async () =>
      onlinePage.evaluate("window.__brickBuilderOfflineDragModelId || null"),
    );
    const instanceIds = await waitFor("the online sample part IDs to be prepared", async () =>
      onlinePage.evaluate("window.__brickBuilderOfflineDragInstanceIds || null"),
    );
    const onlineModel = await waitForEditorModel(onlinePage, modelId, instanceIds);
    await waitFor("the service worker to control the online app", async () =>
      onlinePage.evaluate("Boolean(navigator.serviceWorker.controller)"),
    );
    await waitFor("the complete precache to be installed", async () => {
      const paths = await getPrecachedPaths(onlinePage);
      return paths.includes(`${basePath}index.html`) ? paths : undefined;
    }, 90_000);

    const firstRequiredAssets = getRequiredAssets(firstBuild);
    const onlineCachedPaths = await getPrecachedPaths(onlinePage);
    for (const asset of firstRequiredAssets) {
      assert.ok(
        onlineCachedPaths.includes(`${basePath}${asset}`),
        `Initial service-worker precache did not include ${asset}`,
      );
    }

    const updatedBuild = await buildProduction(updatedBuildDirectory, "updated-build");
    const updatedRequiredAssets = getRequiredAssets(updatedBuild);
    assert.notDeepEqual(
      firstBuild.engineChunks.map(item => item.fileName).sort(),
      updatedBuild.engineChunks.map(item => item.fileName).sort(),
      "The updated build did not change any hashed connection-engine assets",
    );
    assert.notDeepEqual(
      firstBuild.connectorChunks.map(item => item.fileName).sort(),
      updatedBuild.connectorChunks.map(item => item.fileName).sort(),
      "The updated build did not change any hashed connector-data assets",
    );
    staticServer.setOutputDirectory(updatedBuildDirectory);
    await onlinePage.evaluate(`(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("The initial service-worker registration is missing");
      await registration.update();
      return true;
    })()`);
    await waitFor("the updated service worker to activate and precache its engine and connector data", async () => {
      const state = await onlinePage.evaluate(`(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        const paths = [];
        for (const cacheName of await caches.keys()) {
          const cache = await caches.open(cacheName);
          for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
        }
        return {
          controlled: Boolean(navigator.serviceWorker.controller),
          active: registration?.active?.state,
          waiting: registration?.waiting?.state ?? null,
          paths: [...new Set(paths)],
        };
      })()`);
      if (state.controlled && state.active === "activated" && state.waiting === null &&
          updatedRequiredAssets.every(asset => state.paths.includes(`${basePath}${asset}`))) {
        return state;
      }
      return undefined;
    }, 120_000);

    await onlinePage.send("Page.reload", { ignoreCache: true });
    const updatedOnlineResult = await waitForSmokeResult(onlinePage, "Updated online build");
    assert.equal(
      await onlinePage.evaluate("globalThis.__brickBuilderOfflineAssetBuild || null"),
      "updated-build",
      "The online page did not load the updated connection-engine assets",
    );
    assert.ok(updatedOnlineResult.connectorCounts.every(count => count > 0),
      "Updated online run did not load real connector descriptions");
    onlinePage.socket.close();
    await stopChromium(browser);
    browser = undefined;

    restartedBrowser = await launchChromium();
    const offlinePage = await openPage(restartedBrowser);
    await offlinePage.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await offlinePage.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
      connectionType: "none",
    });
    await offlinePage.send("Page.navigate", { url: appUrl });
    const offlineResult = await waitForSmokeResult(offlinePage, "Offline restart");
    assert.equal(await offlinePage.evaluate("navigator.onLine"), false,
      "Chromium did not report the restarted page as offline");
    assert.ok(onlineModel, "The online editor did not load its prepared sample model and render both parts");
    const offlineState = await waitForEditorModel(offlinePage, modelId, instanceIds);
    assert.equal(offlineState.online, false, "The editor did not reopen in offline mode");
    const target = offlineState.hits.find(part => part.id === instanceIds[0]);
    const moving = offlineState.hits.find(part => part.id === instanceIds[1]);
    assert.ok(target?.hits > 0 && moving?.hits > 0,
      "The offline canvas could not pick both matching parts");
    await dragPart(offlinePage, moving, target);
    const savedDrag = await waitFor("the offline drag to save a visible connector joint", async () => {
      const saved = await offlinePage.evaluate(`window.__brickBuilderOfflineDragReadModel(${JSON.stringify(modelId)})`);
      if (!saved || saved.connections.length === 0) return undefined;
      return saved;
    }, 30_000);
    assert.ok(savedDrag.connections.some(connection => connection.id === instanceIds[1] &&
      connection.targetId === instanceIds[0]),
    "The saved offline model did not contain the dragged connector connection");
    const originalMovingMatrix = onlineModel.model.instances.find(instance => instance.id === instanceIds[1])?.matrix;
    const savedMovingMatrix = savedDrag.instances.find(instance => instance.id === instanceIds[1])?.matrix;
    assert.ok(originalMovingMatrix && savedMovingMatrix &&
      originalMovingMatrix.some((value, index) => Math.abs(value - savedMovingMatrix[index]) > 1e-6),
    "The saved offline model did not retain the dragged part's new connected transform");
    const requiredOfflineFailures = offlinePage.events.filter(event =>
      event.method === "Network.loadingFailed" &&
      event.params.request?.url.startsWith(origin) &&
      ["Document", "Script", "Stylesheet", "Font"].includes(event.params.request.type),
    );
    assert.deepEqual(requiredOfflineFailures, [],
      `The offline editor required an unavailable app resource: ${JSON.stringify(requiredOfflineFailures)}`);
    const offlineCachedPaths = await getPrecachedPaths(offlinePage);
    for (const asset of updatedRequiredAssets) {
      assert.ok(
        offlineCachedPaths.includes(`${basePath}${asset}`),
        `Offline restart is missing the updated precached asset ${asset}`,
      );
    }
    assert.equal(
      await offlinePage.evaluate("globalThis.__brickBuilderOfflineAssetBuild || null"),
      "updated-build",
      "The offline restart did not load the updated connection-engine assets",
    );

    console.log(
      `Offline PWA update passed: initial snap contacts=${firstOnlineResult.contacts}; ` +
      `updated online snap contacts=${updatedOnlineResult.contacts}; ` +
      `updated offline snap contacts=${offlineResult.contacts}; ` +
      `cached updated engine/data chunks=${updatedRequiredAssets.length}; ` +
      `hierarchy records=${offlineResult.hierarchyRecords}; shadow records=${offlineResult.shadowRecords}; ` +
      `editor drag saved ${savedDrag.connections.length} connector contact(s) offline.`,
    );
    offlinePage.socket.close();
  } finally {
    await stopChromium(browser);
    await stopChromium(restartedBrowser);
    if (staticServer) await new Promise(resolve => staticServer.server.close(resolve));
    for (const key of environmentKeys) {
      const previous = previousEnvironment.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

await main();
