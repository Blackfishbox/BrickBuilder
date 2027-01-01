import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { translate } from "./messages";

/** The file of a picture, without the version that changes with its content. */
const pictureFile = (image: HTMLImageElement) => image.getAttribute("src")?.replace(/\?v=.*$/, "");

const pages = [
  {
    file: "../../../../landing-page/index.html",
    englishSelector: ".hero h1",
    germanSelector: ".hero h1",
    english: "Your idea.Built in 3D.",
    german: "Deine Idee.Direkt in 3D.",
  },
  {
    file: "../../public/privacy.html",
    englishSelector: "[data-copy=title]",
    germanSelector: "[data-copy=title]",
    english: "Privacy Policy",
    german: "Datenschutzerklärung",
  },
];

it.each(pages)("defaults to English and switches $file to German", ({ file, english, german, englishSelector, germanSelector }) => {
  const dom = new JSDOM(readFileSync(new URL(file, import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/",
  });
  try {
    const { document, localStorage } = dom.window;
    expect(document.documentElement.lang).toBe("en");
    expect(document.querySelector(englishSelector)?.textContent?.replace(/\s+/g, "")).toBe(english.replace(/\s+/g, ""));
    if (file === "../../public/privacy.html") {
       expect(document.querySelector('[data-copy="date"]')?.textContent).toBe("Updated: 23 December 2026");
    }
    const button = document.querySelector<HTMLButtonElement>("#language-toggle")!;
    button.click();
    expect(document.documentElement.lang).toBe("de");
    expect(localStorage.getItem("brickbuilder-language")).toBe("de");
    expect(document.querySelector(germanSelector)?.textContent?.replace(/\s+/g, "")).toBe(german.replace(/\s+/g, ""));
    if (file === "../../public/privacy.html") {
       expect(document.querySelector('[data-copy="date"]')?.textContent).toBe("Stand: 23. Dezember 2026");
    }
    button.click();
    expect(document.documentElement.lang).toBe("en");
  } finally {
    dom.window.close();
  }
});

it("shows all eight localized screenshots in the landing-page gallery", () => {
  const dom = new JSDOM(readFileSync(new URL("../../../../landing-page/index.html", import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/?lang=en",
  });
  try {
    const { document } = dom.window;
    const heroImage = document.querySelector<HTMLImageElement>(".hero-screen")!;
    const processImage = document.querySelector<HTMLImageElement>(".process-image")!;
    const screenshots = [...document.querySelectorAll<HTMLImageElement>(".gallery-item img")];
    expect(screenshots).toHaveLength(8);
    expect(pictureFile(heroImage)).toBe("images/brickbuilder-gallery-en-01.webp");
    expect(pictureFile(processImage)).toBe("images/brickbuilder-gallery-en-03.webp");
    expect(screenshots.map(pictureFile)).toEqual(
      Array.from({ length: 8 }, (_, index) =>
        `images/brickbuilder-gallery-en-${String(index + 1).padStart(2, "0")}.webp`,
      ),
    );
    expect(document.querySelector('[data-copy="gallery.8.title"]')?.textContent).toBe("Work in the dark");
    for (const locale of ["en", "de"]) {
      for (let index = 1; index <= 8; index += 1) {
        const assetPath = `images/brickbuilder-gallery-${locale}-${String(index).padStart(2, "0")}.webp`;
        expect(readFileSync(new URL(`../../../../landing-page/${assetPath}`, import.meta.url)).byteLength).toBeGreaterThan(0);
      }
    }

    document.querySelector<HTMLButtonElement>("#language-toggle")!.click();

    expect(document.documentElement.lang).toBe("de");
    expect(pictureFile(heroImage)).toBe("images/brickbuilder-gallery-de-01.webp");
    expect(pictureFile(processImage)).toBe("images/brickbuilder-gallery-de-03.webp");
    expect(screenshots.map(pictureFile)).toEqual(
      Array.from({ length: 8 }, (_, index) =>
        `images/brickbuilder-gallery-de-${String(index + 1).padStart(2, "0")}.webp`,
      ),
    );
    expect(document.querySelector('[data-copy="gallery.8.title"]')?.textContent).toBe("Dunkles Design");
    expect(screenshots[2].alt).toBe("Ein ausgewähltes LKW-Teil mit zwölf geprüften Verbindungen.");
  } finally {
    dom.window.close();
  }
});

it("defaults the standalone app privacy policy to the browser language", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/",
    beforeParse(window) {
      Object.defineProperty(window.navigator, "language", { configurable: true, value: "de-DE" });
      Object.defineProperty(window.navigator, "languages", { configurable: true, value: ["de-DE", "en-US"] });
    },
  });
  try {
    expect(dom.window.document.documentElement.lang).toBe("de");
    expect(dom.window.document.querySelector('[data-copy="title"]')?.textContent).toBe("Datenschutzerklärung");
  } finally {
    dom.window.close();
  }
});

it("follows the system language in the Android privacy policy", () => {
  for (const [system, title] of [["de-DE", "Datenschutzerklärung"], ["fr-FR", "Privacy Policy"]]) {
    const dom = new JSDOM(readFileSync(new URL("../../../../scripts/android/privacy.html", import.meta.url), "utf8"), {
      runScripts: "dangerously",
      url: "https://brickbuilder.test/",
      beforeParse(window) {
        Object.defineProperty(window.navigator, "language", { configurable: true, value: system });
      },
    });
    try {
      expect(dom.window.document.querySelector('[data-copy="title"]')?.textContent).toBe(title);
    } finally {
      dom.window.close();
    }
  }
});

it("keeps the privacy contact email visible after switching languages", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/",
  });
  try {
    const { document } = dom.window;
    const contact = document.querySelector("main > section")!;
    const email = contact.querySelector<HTMLAnchorElement>('a[href="mailto:support@blackfishbox.de"]')!;
    expect(email.textContent).toBe("support@blackfishbox.de");
    expect(contact.querySelector('[data-copy="contactText"]')?.contains(email)).toBe(false);

    document.querySelector<HTMLButtonElement>("#language-toggle")!.click();

    expect(document.documentElement.lang).toBe("de");
    expect(email.isConnected).toBe(true);
    expect(email.textContent).toBe("support@blackfishbox.de");
  } finally {
    dom.window.close();
  }
});

it("keeps the PWA privacy policy scoped to this PWA in both languages", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const { document } = dom.window;
    const english = document.querySelector("main[data-locale='en']")!.textContent!;
    const german = document.querySelector("main[data-locale='de']")!.textContent!;

    expect(english).toContain("This policy applies to the BrickBuilder PWA in which it is opened");
    expect(english).toContain("There is no setting in this PWA to disable these requests");
    expect(english).not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
    expect(english).not.toMatch(/standard deployment|standard service|self-hosted|other instances/i);

    expect(german).toContain("Diese Erklärung gilt für die BrickBuilder-PWA, in der sie geöffnet wird");
    expect(german).toContain("In dieser PWA gibt es keine Einstellung, um diese Anfragen zu deaktivieren");
    expect(german).not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
    expect(german).not.toMatch(/Standardinstallation|Standardangebot|selbst gehostet|andere Instanzen/i);
  } finally {
    dom.window.close();
  }
});

it("keeps the PWA policy PWA-only regardless of a platform query parameter", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/privacy.html?platform=android",
  });
  try {
    const { document } = dom.window;
    const policyText = () => [...document.querySelectorAll("main")].map(main => main.textContent).join(" ");
    expect(document.querySelectorAll("[data-platform]")).toHaveLength(0);
    expect(policyText()).not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
    expect(document.querySelector("main[data-locale='en']")?.textContent).toContain("This policy applies to the BrickBuilder PWA");
    expect(document.querySelector("main[data-locale='de']")?.textContent).toContain("Diese Erklärung gilt für die BrickBuilder-PWA");

    document.querySelector<HTMLButtonElement>("#language-toggle")!.click();
    expect(document.documentElement.lang).toBe("de");
    expect(policyText()).not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
  } finally {
    dom.window.close();
  }
});

it("keeps Android-visible shared help and PDF-limit text free of PWA references", () => {
  const keys = [
    "premium.pdfLimit",
    "premium.pdfLimitNotice",
    "help.menu.export.description",
    "help.menu.instructions.description",
    "help.button.submodels.description",
  ] as const;
  for (const locale of ["en", "de"] as const) {
    const copy = keys.map(key => translate(locale, key)).join(" ");
    expect(copy).not.toMatch(/\bpwa\b/i);
  }
});

it("keeps the contact details close to section two", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const { document, getComputedStyle } = dom.window;
    const contact = document.querySelector("body > main")!;
    const englishPolicy = document.querySelector("main[data-locale='en']")!;
    const germanPolicy = document.querySelector("main[data-locale='de']")!;

    expect(getComputedStyle(contact).paddingBottom).toBe("0px");
    expect(getComputedStyle(englishPolicy).paddingTop).toBe("0px");
    expect(getComputedStyle(germanPolicy).paddingTop).toBe("0px");
  } finally {
    dom.window.close();
  }
});

it("uses the requested privacy labels and emphasizes the API URL", () => {
  const html = readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: "https://brickbuilder.test/" });
  try {
    const { document } = dom.window;
    expect(document.querySelector('meta[name="description"]')?.content).toBe("Privacy policy for the BrickBuilder PWA displayed here.");
    const address = document.querySelector("address")?.innerHTML ?? "";
    const nameIndex = address.indexOf("[Name des Verantwortlichen]");
    const careOfIndex = address.indexOf("[c/o Zeile]");
    const streetIndex = address.indexOf("[Straße und Hausnummer]");
    expect(careOfIndex).toBeGreaterThan(nameIndex);
    expect(careOfIndex).toBeLessThan(streetIndex);
    const api = [...document.querySelectorAll("strong")].find(node =>
      node.textContent === "https://brickbuilder.blackfishbox.de/api");
    expect(api).toBeDefined();
    expect(document.querySelector('[data-copy="app-name"]')).toBeNull();
    expect(document.querySelector('[data-copy="title"]')?.textContent).toBe("Privacy Policy");
    expect(document.querySelector('main[data-locale="en"]')?.textContent).toContain(
      "BrickBuilder does not perform such analysis.",
    );
    expect(document.querySelector('main[data-locale="de"]')?.textContent).toContain(
      "BrickBuilder führt solche Auswertungen nicht durch.",
    );
  } finally {
    dom.window.close();
  }
});

it("does not claim a page limit for instruction PDF exports", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const english = dom.window.document.querySelector('main[data-locale="en"]')!.textContent!;
    const german = dom.window.document.querySelector('main[data-locale="de"]')!.textContent!;
    expect(english).not.toContain("This PWA does not impose a page limit on instruction PDF exports");
    expect(german).not.toContain("Diese PWA begrenzt den Export von Bauanleitungs-PDFs nicht auf eine bestimmte Seitenzahl");
  } finally {
    dom.window.close();
  }
});

it("describes only this PWA's automatic missing-file requests", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const english = dom.window.document.querySelector('main[data-locale="en"]')!.textContent!;
    const german = dom.window.document.querySelector('main[data-locale="de"]')!.textContent!;
    for (const [policy, terms] of [
      [english, ["requests them over HTTPS", "There is no setting in this PWA", "30 days", "public IP address", "complete parts lists"]],
      [german, ["fordert diese PWA sie über HTTPS von", "In dieser PWA gibt es keine Einstellung", "30 Tage", "öffentliche IP-Adresse", "vollständigen Teilelisten"]],
    ] as const) {
      for (const term of terms) expect(policy).toContain(term);
      expect(policy).not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
    }
  } finally {
    dom.window.close();
  }
});

it("does not display Android purchase disclosures in the PWA policy", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const { document } = dom.window;
    expect(document.querySelectorAll('a[href*="play.google.com"], a[href*="revenuecat.com"]')).toHaveLength(0);
    for (const locale of ["en", "de"]) {
      expect(document.querySelector(`main[data-locale="${locale}"]`)?.textContent)
        .not.toMatch(/Android|Google Play|RevenueCat|Premium/i);
    }
  } finally {
    dom.window.close();
  }
});

it("identifies the PWA server operator and excludes host-provider access", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const english = dom.window.document.querySelector('main[data-locale="en"]')!.textContent!;
    const german = dom.window.document.querySelector('main[data-locale="de"]')!.textContent!;
    expect(english).toContain("fully administered by BrickBuilder. Ultahost has no access to the server.");
    expect(german).toContain("vollständig von BrickBuilder verwaltet. Ultahost hat keinen Zugriff auf den Server.");
    expect(english).not.toContain("its hosting provider receive the technical request data");
    expect(german).not.toContain("ihr Hosting-Anbieter erhalten die in Abschnitt 5 beschriebenen technischen Anfragedaten");
  } finally {
    dom.window.close();
  }
});
