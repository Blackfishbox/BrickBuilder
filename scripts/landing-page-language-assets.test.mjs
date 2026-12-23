import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const landingPagePath = path.join(projectRoot, "landing-page", "index.html");
const html = readFileSync(landingPagePath, "utf8");

function parseAttributes(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/([:\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]),
  );
}

function createElement(attributes = {}) {
  const dataset = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("data-")) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      dataset[key] = value;
    }
  }

  return {
    ...attributes,
    dataset,
    attributes: {},
    listeners: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
      this[name] = value;
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
    click() {
      this.listeners.click?.();
    },
  };
}

function extractLocalizedImages() {
  return [...html.matchAll(/<img\b[^>]*data-en-src="[^"]+"[^>]*>/g)].map(
    ([tag]) => createElement(parseAttributes(tag)),
  );
}

function extractInlineScript() {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length, "landing page must contain its language-switching script");
  return scripts.at(-1)[1];
}

function createPage({
  storedLanguage,
  storage = new Map(),
  browserLanguages = [],
  browserLanguage = "en-US",
  requestedLanguage,
  throwOnStorageRead = false,
  throwOnStorageWrite = false,
} = {}) {
  const localizedImages = extractLocalizedImages();
  const button = createElement();
  const legalLinks = {
    imprint: createElement({ href: "impressum.html", "data-legal": "imprint" }),
    privacy: createElement({ href: "privacy.html", "data-legal": "privacy" }),
  };
  const dataCopyElements = [...html.matchAll(/<[a-z][^>]*data-copy="[^"]+"[^>]*>/gi)]
    .map(([tag]) => createElement(parseAttributes(tag)));
  const elementsBySelector = new Map([
    ['meta[name="description"]', createElement()],
    [".nav-tools", createElement()],
    ['[data-legal="imprint"]', legalLinks.imprint],
    ['[data-legal="privacy"]', legalLinks.privacy],
  ]);
  const document = {
    documentElement: { lang: "" },
    title: "",
    querySelector(selector) {
      if (!elementsBySelector.has(selector)) {
        elementsBySelector.set(selector, createElement());
      }
      return elementsBySelector.get(selector);
    },
    querySelectorAll(selector) {
      if (selector === "img[data-en-src]") return localizedImages;
      if (selector === "[data-copy]") return dataCopyElements;
      return [];
    },
    getElementById(id) {
      assert.equal(id, "language-toggle");
      return button;
    },
  };
  if (storedLanguage !== undefined) storage.set("brickbuilder-language", storedLanguage);
  const localStorage = {
    getItem(key) {
      if (throwOnStorageRead) throw new Error("Storage reads are unavailable");
      return storage.get(key) ?? null;
    },
    setItem(key, value) {
      if (throwOnStorageWrite) throw new Error("Storage writes are unavailable");
      storage.set(key, value);
    },
  };

  vm.runInNewContext(extractInlineScript(), {
    document,
    localStorage,
    navigator: { languages: browserLanguages, language: browserLanguage },
    URLSearchParams,
    window: { location: { search: requestedLanguage ? `?lang=${requestedLanguage}` : "" } },
  });

  return {
    button,
    document,
    localizedImages,
    legalLinks,
    language: () => document.documentElement.lang,
    storage,
    switchLanguage: () => button.click(),
  };
}

function expectedImagePaths(language) {
  return [
    `images/brickbuilder-showcase-${language}-01.webp`,
    `images/brickbuilder-showcase-${language}-03.webp`,
    `images/brickbuilder-showcase-${language}-04.webp`,
    `images/brickbuilder-showcase-${language}-05.webp`,
    `images/brickbuilder-showcase-${language}-06.webp`,
    `images/brickbuilder-play-store-${language}.webp`,
  ];
}

function assertLocalizedImages(page, language) {
  const expected = expectedImagePaths(language);
  assert.deepEqual(page.localizedImages.map(image => image.src), expected);
  assert.equal(
    page.localizedImages.at(-1).alt,
    language === "de"
      ? "BrickBuilder-Werbegrafik mit einem farbenfrohen 3D-Bauwerk."
      : "BrickBuilder promotional artwork with a colorful 3D brick tower.",
  );
}

async function assertImagesExist(paths) {
  for (const imagePath of new Set(paths)) {
    await access(path.join(projectRoot, "landing-page", imagePath));
  }
}

test("landing-page images follow the selected language and all referenced files exist", async () => {
  const storage = new Map();
  const page = createPage({ storage });
  assert.equal(
    [...html.matchAll(/href="https:\/\/play\.google\.com\/store\/apps\/details\?id=brickbuilder\.blackfishbox\.de"/g)].length,
    1,
    "the landing page should have one Google Play destination",
  );
  const english = expectedImagePaths("en");
  const german = expectedImagePaths("de");
  const staticImagePaths = [...html.matchAll(/(images\/[\w.-]+\.(?:webp|png|jpe?g|svg))/g)]
    .map(([, imagePath]) => imagePath);

  const assertSelectedImages = async (targetPage, language, expected) => {
    assert.equal(targetPage.language(), language);
    assert.deepEqual(targetPage.localizedImages.map(image => image.src), expected);
    assert.equal(targetPage.legalLinks.imprint.href, `impressum.html?lang=${language}`);
    assert.equal(targetPage.legalLinks.privacy.href, `privacy.html?lang=${language}`);
    await assertImagesExist([
      ...expected,
      ...staticImagePaths,
    ]);
  };

  assert.equal(page.language(), "en", "English should be the default language");
  await assertSelectedImages(page, "en", english);

  page.switchLanguage();
  assert.equal(page.language(), "de");
  await assertSelectedImages(page, "de", german);

  page.switchLanguage();
  assert.equal(page.language(), "en");
  await assertSelectedImages(page, "en", english);

  page.switchLanguage();
  assert.equal(storage.get("brickbuilder-language"), "de");

  const reloadedPage = createPage({ storage });
  assert.equal(reloadedPage.language(), "de", "German should be restored in a new page instance");
  assert.equal(reloadedPage.document.title, "BrickBuilder – Deine 3D-Bauumgebung");
  await assertSelectedImages(reloadedPage, "de", german);
});

test("landing-page section surfaces stay dark", () => {
  assert.match(html, /color-scheme:\s*dark/);
  assert.match(html, /background:\s*var\(--night\)/);
  assert.doesNotMatch(html, /#f7f6f0|#fffefa|#e5faff|#f2e9fc|#fff0de/i);
  assert.match(html, /\.feature:first-child\s*\{\s*background:\s*#10253d/i);
  assert.match(html, /\.feature:nth-child\(2\)\s*\{\s*background:\s*#211b3b/i);
  assert.match(html, /\.feature:nth-child\(3\)\s*\{\s*background:\s*#2d211c/i);
});

test("the primary browser language sets the default unless a saved choice exists", () => {
  const germanBrowser = createPage({
    browserLanguages: ["de-DE", "en-US"],
    browserLanguage: "de-DE",
  });
  assert.equal(germanBrowser.language(), "de");
  assertLocalizedImages(germanBrowser, "de");

  const englishBrowser = createPage({
    browserLanguages: ["en-US", "de-DE"],
    browserLanguage: "en-US",
  });
  assert.equal(englishBrowser.language(), "en");
  assertLocalizedImages(englishBrowser, "en");

  const languageFallback = createPage({ browserLanguage: "de-AT" });
  assert.equal(languageFallback.language(), "de");
  assertLocalizedImages(languageFallback, "de");

  const savedEnglish = createPage({
    storedLanguage: "en",
    browserLanguages: ["de-DE"],
    browserLanguage: "de-DE",
  });
  assert.equal(savedEnglish.language(), "en");
  assertLocalizedImages(savedEnglish, "en");

  const savedGerman = createPage({
    storedLanguage: "de",
    browserLanguages: ["en-US"],
    browserLanguage: "en-US",
  });
  assert.equal(savedGerman.language(), "de");
  assertLocalizedImages(savedGerman, "de");

  const invalidSavedPreference = createPage({
    storedLanguage: "fr",
    browserLanguages: ["de-DE", "en-US"],
    browserLanguage: "de-DE",
  });
  assert.equal(invalidSavedPreference.language(), "de");
  assertLocalizedImages(invalidSavedPreference, "de");
});

test("a requested language keeps legal-page links and return navigation aligned", () => {
  const forcedGerman = createPage({
    requestedLanguage: "de",
    storedLanguage: "en",
    browserLanguage: "en-US",
  });
  assert.equal(forcedGerman.language(), "de");
  assert.equal(forcedGerman.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(forcedGerman.legalLinks.privacy.href, "privacy.html?lang=de");

  const forcedEnglish = createPage({
    requestedLanguage: "en",
    storedLanguage: "de",
    browserLanguage: "de-DE",
  });
  assert.equal(forcedEnglish.language(), "en");
  assert.equal(forcedEnglish.legalLinks.imprint.href, "impressum.html?lang=en");
  assert.equal(forcedEnglish.legalLinks.privacy.href, "privacy.html?lang=en");
});

test("language selection and localized images work when browser storage throws", () => {
  const unreadablePage = createPage({
    browserLanguages: ["de-DE"],
    browserLanguage: "de-DE",
    throwOnStorageRead: true,
  });
  assert.equal(unreadablePage.language(), "de", "browser language should be used when storage reads fail");
  assertLocalizedImages(unreadablePage, "de");

  const unwritablePage = createPage({ throwOnStorageWrite: true });
  assert.equal(unwritablePage.language(), "en");

  unwritablePage.switchLanguage();
  assert.equal(unwritablePage.language(), "de", "the page should switch even when storage writes fail");
  assertLocalizedImages(unwritablePage, "de");

  unwritablePage.switchLanguage();
  assert.equal(unwritablePage.language(), "en");
  assertLocalizedImages(unwritablePage, "en");
});
