import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const landingPagePath = path.join(projectRoot, "landing-page", "index.html");
const html = readFileSync(landingPagePath, "utf8");

const withoutVersion = url => url.replace(/\?v=.*$/, "");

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

function extractCopyCatalogs() {
  const script = extractInlineScript();
  const declaration = script.match(/\bconst copy\s*=\s*/);
  assert.ok(declaration, "landing page must define its language copy catalogs");

  const objectStart = declaration.index + declaration[0].length;
  const openingBrace = script.indexOf("{", objectStart);
  assert.notEqual(openingBrace, -1, "language copy catalogs must start with an object");

  let depth = 0;
  let quote;
  let escaped = false;
  for (let index = openingBrace; index < script.length; index += 1) {
    const character = script[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = undefined;
      continue;
    }

    if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return vm.runInNewContext(`(${script.slice(openingBrace, index + 1)})`);
      }
    }
  }

  assert.fail("language copy catalogs must have a closing brace");
}

function extractDataCopyKeys() {
  return new Set(
    [...html.matchAll(/\bdata-copy="([^"]+)"/g)].map(([, key]) => key),
  );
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
  const navigation = createElement();
  const dataCopyElements = [...html.matchAll(/<[a-z][^>]*data-copy="[^"]+"[^>]*>/gi)]
    .map(([tag]) => createElement(parseAttributes(tag)));
  const elementsBySelector = new Map([
    ['meta[name="description"]', createElement()],
    [".nav-tools", navigation],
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
    navigation,
    localizedImages,
    dataCopyElements,
    legalLinks,
    language: () => document.documentElement.lang,
    storage,
    switchLanguage: () => button.click(),
    copyText: (key) => dataCopyElements.find((element) => element["data-copy"] === key)?.textContent,
  };
}

function renderLandingPrivacyPage() {
  const values = {
    name: "Example Person",
    co: "Example Studio",
    street: "Example Street 1",
    postal_city: "12345 Example City",
    country: "Example Country",
  };
  const script = [
    "import json, sys",
    "from pathlib import Path",
    "from scripts.render_landing_legal import render_privacy",
    "template = Path('scripts/android/privacy.html').read_text(encoding='utf-8')",
    "print(render_privacy(template, json.loads(sys.argv[1])))",
  ].join("\n");
  const result = spawnSync("python3", ["-c", script, JSON.stringify(values)], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `could not render landing privacy page: ${result.stderr}`);
  return result.stdout;
}

function createLegalPage(pageHtml, {
  requestedLanguage,
  storedLanguage,
  browserLanguage = "en-US",
  throwOnStorageRead = false,
  throwOnStorageWrite = false,
} = {}) {
  const mains = [...pageHtml.matchAll(/<main\b[^>]*>/gi)].map(([tag]) =>
    createElement(parseAttributes(tag)),
  );
  const copyElements = [...pageHtml.matchAll(/<[a-z][^>]*data-copy="[^"]+"[^>]*>/gi)]
    .map(([tag]) => createElement(parseAttributes(tag)));
  const localizedElements = [...pageHtml.matchAll(/<[a-z][^>]*data-locale="[^"]+"[^>]*>/gi)]
    .map(([tag]) => createElement(parseAttributes(tag)));
  const description = createElement();
  const navigation = createElement({ "aria-label": "Page navigation" });
  const button = createElement();
  const links = {
    home: createElement({ href: "index.html" }),
    privacy: createElement({ href: "privacy.html" }),
    imprint: createElement({ href: "impressum.html" }),
  };
  const selectors = new Map([
    ['meta[name="description"]', description],
    ['nav[aria-label]', navigation],
    [".toolbar", navigation],
    ['[data-copy="home"]', copyElements.find(element => element["data-copy"] === "home")],
    ['[data-copy="privacy"]', copyElements.find(element => element["data-copy"] === "privacy")],
    ["[data-nav-home]", links.home],
    ["[data-nav-imprint]", links.imprint],
  ]);
  const document = {
    documentElement: { lang: "" },
    title: "",
    querySelector(selector) {
      assert.ok(selectors.has(selector), `unexpected legal-page selector: ${selector}`);
      return selectors.get(selector);
    },
    querySelectorAll(selector) {
      if (selector === "main[data-language]") return mains;
      if (selector === "[data-locale]") return localizedElements;
      if (selector === "[data-copy]") return copyElements;
      return [];
    },
    getElementById(id) {
      assert.equal(id, "language-toggle");
      return button;
    },
  };
  const localStorage = {
    getItem() {
      if (throwOnStorageRead) throw new Error("Storage reads are unavailable");
      return storedLanguage ?? null;
    },
    setItem() {
      storageWriteAttempts += 1;
      if (throwOnStorageWrite) throw new Error("Storage writes are unavailable");
    },
  };
  let storageWriteAttempts = 0;
  const scripts = [...pageHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length, "legal page must contain its language script");
  vm.runInNewContext(scripts.at(-1)[1], {
    document,
    localStorage,
    navigator: { language: browserLanguage },
    URLSearchParams,
    window: {
      location: { search: `?lang=${requestedLanguage}` },
      addEventListener() {},
    },
  });

  return {
    document,
    mains,
    localizedElements,
    copyElements,
    button,
    links,
    navigation,
    storageWriteAttempts: () => storageWriteAttempts,
    switchLanguage: () => button.click(),
  };
}

function assertLegalPageLanguage(page, pageName, mainLanguageAttribute, language) {
  assert.equal(page.document.documentElement.lang, language, `${pageName} document language`);
  const shown = mainLanguageAttribute === "data-language"
    ? page.mains.filter(main => !main.hidden).map(main => main.dataset.language)
    : page.localizedElements.filter(main => !main.hidden).map(main => main.dataset.locale);
  assert.deepEqual(shown, [language], `${pageName} should show only the ${language} content`);
  assert.match(
    page.document.title,
    language === "de" ? /Impressum|Datenschutzerklärung/ : /Legal notice|Privacy Policy/,
    `${pageName} title should match ${language} content`,
  );
  assert.equal(
    pageName === "impressum"
      ? page.copyElements.find(element => element["data-copy"] === "home").href
      : page.links.home.href,
    `index.html?lang=${language}`,
    `${pageName} home link should preserve the selected language`,
  );
  assert.equal(
    pageName === "impressum"
      ? page.copyElements.find(element => element["data-copy"] === "privacy").href
      : page.links.imprint.href,
    `${pageName === "impressum" ? "privacy.html" : "impressum.html"}?lang=${language}`,
    `${pageName} legal link should preserve the selected language`,
  );
}

test("every landing-page copy key exists in both language catalogs", () => {
  const copy = extractCopyCatalogs();
  const dataCopyKeys = extractDataCopyKeys();

  for (const language of ["en", "de"]) {
    assert.ok(copy[language], `missing ${language} landing-page copy catalog`);
    for (const key of dataCopyKeys) {
      assert.ok(
        Object.hasOwn(copy[language], key),
        `missing ${language} translation for landing-page copy key "${key}"`,
      );
    }
  }
});

function expectedImagePaths(language) {
  return [
    `images/brickbuilder-gallery-${language}-01.webp`,
    `images/brickbuilder-gallery-${language}-03.webp`,
    ...Array.from({ length: 8 }, (_, index) =>
      `images/brickbuilder-gallery-${language}-${String(index + 1).padStart(2, "0")}.webp`,
    ),
    `images/brickbuilder-play-store-${language}.webp`,
  ];
}

function assertLocalizedImages(page, language) {
  const expected = expectedImagePaths(language);
  assert.deepEqual(page.localizedImages.map(image => withoutVersion(image.src)), expected);
  assert.equal(
    page.localizedImages.at(-1).alt,
    language === "de"
      ? "BrickBuilder-Werbegrafik mit einem farbenfrohen 3D-Bauwerk."
      : "BrickBuilder promotional artwork with a colorful 3D brick tower.",
  );
}

function assertLanguageAccessibility(page, language) {
  assert.equal(page.button.textContent, language === "en" ? "Deutsch" : "English");
  assert.equal(
    page.button.attributes["aria-label"],
    language === "en" ? "Switch language to German" : "Sprache auf Englisch umstellen",
  );
  assert.equal(
    page.navigation.attributes["aria-label"],
    language === "en" ? "Main navigation" : "Hauptnavigation",
  );
}

async function assertImagesExist(paths) {
  for (const imagePath of new Set(paths)) {
    await access(path.join(projectRoot, "landing-page", imagePath));
  }
}

test("hero and process screenshots stay clipped inside their frames", () => {
  assert.match(html, /<div class="hero-screen-frame">\s*<img class="hero-screen"/);
  assert.match(html, /<div class="process-image-frame">\s*<img class="process-image"/);
  assert.match(html, /\.hero-screen-frame, \.process-image-frame, \.gallery-frame\s*\{[^}]*overflow:\s*hidden/s);
  assert.doesNotMatch(html, /class="art-index"|BUILDER\s*\/\s*01[—-]06/);
});

test("landing-page images follow the selected language and all referenced files exist", async () => {
  const storage = new Map();
  const page = createPage({ storage });
  assert.equal(
    [...html.matchAll(/href="https:\/\/play\.google\.com\/store\/apps\/details\?id=brickbuilder\.blackfishbox\.de"/g)].length,
    1,
    "the landing page should have one Google Play destination",
  );
  const playStoreButton = html.match(/<a class="button"[\s\S]*?<\/a>/)?.[0];
  assert.ok(playStoreButton, "the landing page should include its Google Play button");
  assert.match(playStoreButton, /<img class="google-play-logo" src="images\/google-play-logo\.svg\?v=/);
  assert.doesNotMatch(playStoreButton, /<svg\b/);
  const english = expectedImagePaths("en");
  const german = expectedImagePaths("de");
  const staticImagePaths = [...html.matchAll(/(images\/[\w.-]+\.(?:webp|png|jpe?g|svg))/g)]
    .map(([, imagePath]) => imagePath);

  const assertSelectedImages = async (targetPage, language, expected) => {
    assert.equal(targetPage.language(), language);
    assert.deepEqual(targetPage.localizedImages.map(image => withoutVersion(image.src)), expected);
    assert.equal(targetPage.legalLinks.imprint.href, `impressum.html?lang=${language}`);
    assert.equal(targetPage.legalLinks.privacy.href, `privacy.html?lang=${language}`);
    await assertImagesExist([
      ...expected,
      ...staticImagePaths,
    ]);
  };

  assert.equal(page.language(), "en", "English should be the default language");
  assert.deepEqual(
    ["feature.index.1", "feature.index.2", "feature.index.3"].map(page.copyText),
    ["01 — SHAPE", "02 — FIND", "03 — SHARE"],
  );
  assertLanguageAccessibility(page, "en");
  await assertSelectedImages(page, "en", english);

  page.switchLanguage();
  assert.equal(page.language(), "de");
  assert.deepEqual(
    ["feature.index.1", "feature.index.2", "feature.index.3"].map(page.copyText),
    ["01 — FORMEN", "02 — FINDEN", "03 — TEILEN"],
  );
  assertLanguageAccessibility(page, "de");
  await assertSelectedImages(page, "de", german);

  page.switchLanguage();
  assert.equal(page.language(), "en");
  assertLanguageAccessibility(page, "en");
  await assertSelectedImages(page, "en", english);

  page.switchLanguage();
  assert.equal(storage.get("brickbuilder-language"), "de");

  const reloadedPage = createPage({ storage });
  assert.equal(reloadedPage.language(), "de", "German should be restored in a new page instance");
  assert.equal(reloadedPage.document.title, "BrickBuilder – Deine 3D-Bauumgebung");
  await assertSelectedImages(reloadedPage, "de", german);
});

test("landing page shares the orange-to-blue design of the store pictures", () => {
  assert.match(html, /color-scheme:\s*light/);
  assert.match(html, /\.hero\s*\{[^}]*linear-gradient\([^}]*#ffbd70[^}]*#62a3ee/s);
  assert.match(html, /url\("images\/brickbuilder-brick-chain\.webp\?v=[0-9a-f]{8}"\)/);

  // Every section starts in the color the one above ends in.
  const surface = name => html.match(new RegExp(`\\.${name} \\{[^}]*?background: linear-gradient\\(180deg,([^)]*)\\)`))?.[1]
    .match(/#[0-9a-f]{6}\b|var\(--night/g);
  const sections = ["intro", "process", "gallery"].map(surface);
  assert.equal(sections[0][0], "#fff6ea");
  for (let index = 1; index < sections.length; index += 1) {
    assert.equal(sections[index][0], sections[index - 1].at(-1));
  }
  assert.equal(surface("install")[0], sections.at(-1).at(-1));
});

test("a replaced picture gets a new address, so that browsers do not keep showing the old one", () => {
  const addresses = [...html.matchAll(/(images\/[\w.-]+\.(?:webp|svg))(?:\?v=([0-9a-f]*))?/g)];
  assert.ok(addresses.length > 0);
  for (const [, file, version] of addresses) {
    const expected = createHash("sha256").update(readFileSync(path.join(projectRoot, "landing-page", file))).digest("hex").slice(0, 8);
    assert.equal(version, expected, `${file} must be referenced as ${file}?v=${expected}`);
  }
});

test("every icon on the page is defined once", () => {
  const used = new Set([...html.matchAll(/<use href="#(icon-[a-z]+)"/g)].map(([, id]) => id));
  const defined = [...html.matchAll(/<symbol id="(icon-[a-z]+)"/g)].map(([, id]) => id);
  assert.ok(used.size > 0);
  assert.deepEqual([...defined].sort(), [...used].sort());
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
});

test("an unsupported saved language starts in English and can still switch to German", () => {
  const page = createPage({
    storedLanguage: "fr",
    browserLanguages: ["de-DE", "en-US"],
    browserLanguage: "de-DE",
  });

  assert.equal(page.language(), "en");
  assert.equal(page.copyText("hero.title1"), "Your idea.");
  assert.equal(page.copyText("hero.title2"), "Built in 3D.");
  assertLocalizedImages(page, "en");

  page.switchLanguage();
  assert.equal(page.language(), "de");
  assert.equal(page.copyText("hero.title1"), "Deine Idee.");
  assertLocalizedImages(page, "de");
});

test("a requested language keeps landing controls and legal-page links aligned", () => {
  const forcedGerman = createPage({
    requestedLanguage: "de",
    storedLanguage: "en",
    browserLanguage: "en-US",
  });
  assert.equal(forcedGerman.language(), "de");
  assertLanguageAccessibility(forcedGerman, "de");
  assert.equal(forcedGerman.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(forcedGerman.legalLinks.privacy.href, "privacy.html?lang=de");

  const forcedEnglish = createPage({
    requestedLanguage: "en",
    storedLanguage: "de",
    browserLanguage: "de-DE",
  });
  assert.equal(forcedEnglish.language(), "en");
  assertLanguageAccessibility(forcedEnglish, "en");
  assert.equal(forcedEnglish.legalLinks.imprint.href, "impressum.html?lang=en");
  assert.equal(forcedEnglish.legalLinks.privacy.href, "privacy.html?lang=en");
});

test("an unsupported URL language preserves a valid saved choice", () => {
  const page = createPage({
    requestedLanguage: "fr",
    storedLanguage: "de",
    browserLanguages: ["en-US"],
    browserLanguage: "en-US",
  });

  assert.equal(page.language(), "de");
  assertLanguageAccessibility(page, "de");
  assertLocalizedImages(page, "de");
  assert.equal(page.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(page.legalLinks.privacy.href, "privacy.html?lang=de");
});

test("an unsupported URL language falls back to the browser without a saved choice", () => {
  const page = createPage({
    requestedLanguage: "fr",
    browserLanguages: ["de-DE", "en-US"],
    browserLanguage: "de-DE",
  });

  assert.equal(page.language(), "de");
  assertLanguageAccessibility(page, "de");
  assertLocalizedImages(page, "de");
  assert.equal(page.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(page.legalLinks.privacy.href, "privacy.html?lang=de");
});

test("a malformed URL language falls back to the browser without a saved choice", () => {
  const page = createPage({
    requestedLanguage: "%E0%A4%A",
    browserLanguages: ["de-DE", "en-US"],
    browserLanguage: "de-DE",
  });

  assert.equal(page.language(), "de");
  assertLanguageAccessibility(page, "de");
  assertLocalizedImages(page, "de");
  assert.equal(page.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(page.legalLinks.privacy.href, "privacy.html?lang=de");
});

test("language selection and localized images work when browser storage throws", () => {
  const unreadablePage = createPage({
    browserLanguages: ["de-DE"],
    browserLanguage: "de-DE",
    throwOnStorageRead: true,
  });
  assert.equal(unreadablePage.language(), "de", "browser language should be used when storage reads fail");
  assert.equal(unreadablePage.copyText("hero.title1"), "Deine Idee.");
  assertLocalizedImages(unreadablePage, "de");

  const unwritablePage = createPage({ throwOnStorageWrite: true });
  assert.equal(unwritablePage.language(), "en");
  assert.equal(unwritablePage.copyText("hero.title1"), "Your idea.");
  assertLanguageAccessibility(unwritablePage, "en");

  unwritablePage.switchLanguage();
  assert.equal(unwritablePage.language(), "de", "the page should switch even when storage writes fail");
  assert.equal(unwritablePage.copyText("hero.title1"), "Deine Idee.");
  assertLocalizedImages(unwritablePage, "de");
  assertLanguageAccessibility(unwritablePage, "de");
  assert.equal(unwritablePage.legalLinks.imprint.href, "impressum.html?lang=de");
  assert.equal(unwritablePage.legalLinks.privacy.href, "privacy.html?lang=de");

  unwritablePage.switchLanguage();
  assert.equal(unwritablePage.language(), "en");
  assert.equal(unwritablePage.copyText("hero.title1"), "Your idea.");
  assertLocalizedImages(unwritablePage, "en");
  assertLanguageAccessibility(unwritablePage, "en");
  assert.equal(unwritablePage.legalLinks.imprint.href, "impressum.html?lang=en");
  assert.equal(unwritablePage.legalLinks.privacy.href, "privacy.html?lang=en");
});

test("legal pages honor the requested language without relying on browser storage", () => {
  const imprintHtml = readFileSync(path.join(projectRoot, "landing-page", "impressum.html"), "utf8");
  const privacyHtml = renderLandingPrivacyPage();

  for (const [name, pageHtml, mainLanguageAttribute] of [
    ["impressum", imprintHtml, "data-language"],
    ["privacy", privacyHtml, "data-locale"],
  ]) {
    for (const language of ["de", "en"]) {
      const page = createLegalPage(pageHtml, {
        requestedLanguage: language,
        throwOnStorageRead: true,
      });
      assert.equal(page.document.documentElement.lang, language, `${name} should honor ?lang=${language}`);

      const shown = mainLanguageAttribute === "data-language"
        ? page.mains.filter(main => !main.hidden).map(main => main.dataset.language)
        : page.localizedElements.filter(main => !main.hidden).map(main => main.dataset.locale);
      assert.deepEqual(shown, [language], `${name} should show only the ${language} content`);
      assert.match(page.document.title, language === "de" ? /Impressum|Datenschutzerklärung/ : /Legal notice|Privacy Policy/);
    }
  }
});

test("legal pages keep unsupported URL languages on valid localized content", () => {
  const legalPages = [
    ["impressum", readFileSync(path.join(projectRoot, "landing-page", "impressum.html"), "utf8"), "data-language"],
    ["generated web privacy", renderLandingPrivacyPage(), "data-locale"],
  ];
  const fallbackCases = [
    {
      name: "valid saved choice takes precedence",
      options: { storedLanguage: "de", browserLanguage: "en-US" },
      expectedLanguage: "de",
    },
    {
      name: "browser language is used when storage has no choice",
      options: { browserLanguage: "de-AT" },
      expectedLanguage: "de",
    },
    {
      name: "browser language is used when storage is unavailable",
      options: { browserLanguage: "de-AT", throwOnStorageRead: true },
      expectedLanguage: "de",
    },
    {
      name: "English browser language is used when storage is unavailable",
      options: { browserLanguage: "en-US", throwOnStorageRead: true },
      expectedLanguage: "en",
    },
  ];

  for (const [pageName, pageHtml, mainLanguageAttribute] of legalPages) {
    for (const requestedLanguage of ["fr", "german", "%E0%A4%A"]) {
      for (const fallbackCase of fallbackCases) {
        const page = createLegalPage(pageHtml, {
          requestedLanguage,
          ...fallbackCase.options,
        });
        assertLegalPageLanguage(page, pageName, mainLanguageAttribute, fallbackCase.expectedLanguage);
      }
    }
  }
});

test("standalone legal pages keep accessible language controls when storage writes fail", () => {
  const legalPages = [
    ["impressum", readFileSync(path.join(projectRoot, "landing-page", "impressum.html"), "utf8")],
    ["generated web privacy", renderLandingPrivacyPage()],
  ];
  const expectedAccessibility = {
    en: {
      buttonText: "Deutsch",
      buttonLabel: "Switch language to German",
      navigationLabel: "Page navigation",
    },
    de: {
      buttonText: "English",
      buttonLabel: "Sprache auf Englisch umstellen",
      navigationLabel: "Seitennavigation",
    },
  };

  for (const [pageName, pageHtml] of legalPages) {
    for (const initialLanguage of ["en", "de"]) {
      const page = createLegalPage(pageHtml, {
        requestedLanguage: initialLanguage,
        throwOnStorageWrite: true,
      });
      let language = initialLanguage;
      const assertAccessibleLabels = () => {
        const expected = expectedAccessibility[language];
        assert.equal(page.button.textContent, expected.buttonText, `${pageName} toggle text in ${language}`);
        assert.equal(
          page.button.attributes["aria-label"],
          expected.buttonLabel,
          `${pageName} toggle aria-label in ${language}`,
        );
        assert.equal(
          page.navigation.attributes["aria-label"],
          expected.navigationLabel,
          `${pageName} navigation aria-label in ${language}`,
        );
      };

      assertAccessibleLabels();
      page.switchLanguage();
      language = language === "en" ? "de" : "en";
      assert.equal(page.document.documentElement.lang, language, `${pageName} should switch to ${language}`);
      assertAccessibleLabels();
      assert.equal(page.storageWriteAttempts(), 1, `${pageName} should attempt to save the selected language`);

      page.switchLanguage();
      language = language === "en" ? "de" : "en";
      assert.equal(page.document.documentElement.lang, language, `${pageName} should switch back to ${language}`);
      assertAccessibleLabels();
      assert.equal(page.storageWriteAttempts(), 2, `${pageName} should remain switchable after failed saves`);
    }
  }
});
