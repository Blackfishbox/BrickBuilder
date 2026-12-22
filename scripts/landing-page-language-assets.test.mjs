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
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
    click() {
      this.listeners.click?.();
    },
  };
}

function extractGalleryImages() {
  const galleryStart = html.indexOf('<ul class="screenshot-grid"');
  assert.notEqual(galleryStart, -1, "landing page must contain its screenshot gallery");
  const galleryEnd = html.indexOf("</ul>", galleryStart);
  assert.notEqual(galleryEnd, -1, "screenshot gallery must be closed");

  return [...html.slice(galleryStart, galleryEnd).matchAll(/<img\b[^>]*>/g)].map(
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
  throwOnStorageRead = false,
  throwOnStorageWrite = false,
} = {}) {
  const galleryImages = extractGalleryImages();
  const imagesBySelector = {
    ".phone img": createElement(),
    ".screen-card img": createElement(),
    ".promo-art img": createElement(),
  };
  const button = createElement();
  const elementsBySelector = new Map([
    ...Object.entries(imagesBySelector),
    [".screenshot-grid", createElement()],
    ['meta[name="description"]', createElement()],
    [".nav-right", createElement()],
    [".hero-visual", createElement()],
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
      if (selector === ".screenshot-grid img") return galleryImages;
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
  });

  return {
    button,
    document,
    galleryImages,
    imagesBySelector,
    language: () => document.documentElement.lang,
    storage,
    switchLanguage: () => button.click(),
  };
}

function expectedImagePaths(language) {
  return {
    hero: `images/brickbuilder-showcase-${language}-01.webp`,
    showcase: `images/brickbuilder-showcase-${language}-03.webp`,
    gallery: Array.from(
      { length: 6 },
      (_, index) => `images/brickbuilder-showcase-${language}-${String(index + 1).padStart(2, "0")}.webp`,
    ),
    playStore: `images/brickbuilder-play-store-${language}.webp`,
  };
}

function assertLocalizedImages(page, language) {
  const expected = expectedImagePaths(language);
  assert.equal(page.imagesBySelector[".phone img"].src, expected.hero);
  assert.equal(page.imagesBySelector[".screen-card img"].src, expected.showcase);
  assert.equal(page.imagesBySelector[".promo-art img"].src, expected.playStore);
  assert.deepEqual(
    page.galleryImages.map(image => image.src),
    expected.gallery,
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
  const english = expectedImagePaths("en");
  const german = expectedImagePaths("de");
  const staticImagePaths = [...html.matchAll(/(images\/[\w.-]+\.(?:webp|png|jpe?g|svg))/g)]
    .map(([, imagePath]) => imagePath);

  const assertSelectedImages = async (targetPage, language, expected) => {
    assert.equal(targetPage.language(), language);
    assert.equal(targetPage.imagesBySelector[".phone img"].src, expected.hero);
    assert.equal(targetPage.imagesBySelector[".screen-card img"].src, expected.showcase);
    assert.equal(targetPage.imagesBySelector[".promo-art img"].src, expected.playStore);
    assert.deepEqual(
      targetPage.galleryImages.map(image => image.src),
      expected.gallery,
    );
    await assertImagesExist([
      expected.hero,
      expected.showcase,
      ...expected.gallery,
      expected.playStore,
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
  assert.equal(reloadedPage.document.title, "BrickBuilder – Deine 3D-Bauwerkstatt");
  assert.equal(
    reloadedPage.document.querySelector(".hero h1").innerHTML,
    "Deine Ideen.<br>Direkt in 3D.",
  );
  await assertSelectedImages(reloadedPage, "de", german);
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
