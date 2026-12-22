import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { translate } from "./messages";

const pages = [
  {
    file: "../../../../landing-page/index.html",
    englishSelector: ".hero h1",
    germanSelector: ".hero h1",
    english: "Your ideas.Built in 3D.",
    german: "Deine Ideen.Direkt in 3D.",
  },
  {
    file: "../../public/privacy.html",
    englishSelector: "[data-copy=title]",
    germanSelector: "[data-copy=title]",
    english: "Privacy Policy",
    german: "Datenschutzerklärung",
  },
  {
    file: "../../../../landing-page/privacy.html",
    englishSelector: 'main[data-language="en"] h1',
    germanSelector: 'main[data-language="de"] h1',
    english: "Privacy information",
    german: "Datenschutzhinweise",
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
      expect(document.querySelector('[data-copy="date"]')?.textContent).toBe("Updated: 12 December 2026");
    }
    const button = document.querySelector<HTMLButtonElement>("#language-toggle")!;
    button.click();
    expect(document.documentElement.lang).toBe("de");
    expect(localStorage.getItem("brickbuilder-language")).toBe("de");
    expect(document.querySelector(germanSelector)?.textContent?.replace(/\s+/g, "")).toBe(german.replace(/\s+/g, ""));
    if (file === "../../public/privacy.html") {
      expect(document.querySelector('[data-copy="date"]')?.textContent).toBe("Stand: 12. Dezember 2026");
    }
    button.click();
    expect(document.documentElement.lang).toBe("en");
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

it("includes Android privacy details in the PWA policy without confusing platform-specific behavior", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const { document } = dom.window;
    const english = document.querySelector("main[data-locale='en']")!.textContent!;
    const german = document.querySelector("main[data-locale='de']")!.textContent!;

    expect(english).toContain("the PWA automatically requests them");
    expect(english).toContain("There is no setting in the PWA to turn off these requests");
    expect(english).toContain("The PWA does not impose a page limit");
    expect(english).toContain("On Android, online geometry loading is available only with Premium and is off by default");
    expect(english).toContain("Google Play Billing");
    expect(english).toContain("RevenueCat");
    expect(english).toContain("10 content pages");

    expect(german).toContain("fordert die PWA sie automatisch");
    expect(german).toContain("In der PWA gibt es keine Einstellung, um diese Anfragen zu deaktivieren");
    expect(german).toContain("Die PWA begrenzt den Export von Bauanleitungs-PDFs nicht");
    expect(german).toContain("Unter Android ist das Online-Nachladen nur mit freigeschaltetem Premium verfügbar und standardmäßig ausgeschaltet");
    expect(german).toContain("Google Play Billing");
    expect(german).toContain("RevenueCat");
    expect(german).toContain("10 Inhaltsseiten");
  } finally {
    dom.window.close();
  }
});

it("removes PWA-only privacy copy from the Android policy in both languages", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    runScripts: "dangerously",
    url: "https://brickbuilder.test/privacy.html?platform=android",
  });
  try {
    const { document } = dom.window;
    const policyText = () => [...document.querySelectorAll("main")].map(main => main.textContent).join(" ");
    expect(document.querySelectorAll('[data-platform="pwa"]')).toHaveLength(0);
    expect(policyText()).not.toMatch(/\bpwa\b/i);
    expect(document.querySelector("main[data-locale='en']")?.textContent).toContain(
      "On Android, instruction PDF exports without Premium are limited to 10 content pages",
    );
    expect(document.querySelector("main[data-locale='de']")?.textContent).toContain(
      "Unter Android sind Anleitungs-PDFs ohne Premium auf insgesamt 10 Inhaltsseiten begrenzt",
    );

    document.querySelector<HTMLButtonElement>("#language-toggle")!.click();
    expect(document.documentElement.lang).toBe("de");
    expect(policyText()).not.toMatch(/\bpwa\b/i);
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
    expect(document.querySelector('meta[name="description"]')?.content).toBe("Datenschutzerklärung für BrickBuilder.");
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

it("describes both PWA automatic and Android opt-in missing-geometry requests", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const english = dom.window.document.querySelector('main[data-locale="en"]')!.textContent!;
    const german = dom.window.document.querySelector('main[data-locale="de"]')!.textContent!;
    for (const [policy, terms] of [
      [english, ["automatically requests them", "There is no setting in the PWA", "30 days", "Android does not send geometry requests", "turn it off"]],
      [german, ["fordert die PWA sie automatisch", "keine Einstellung, um diese Anfragen zu deaktivieren", "30 Tage", "Ohne Premium oder diese Freigabe sendet Android keine Geometrieanfragen", "wieder ausschalten"]],
    ] as const) {
      for (const term of terms) expect(policy).toContain(term);
    }
  } finally {
    dom.window.close();
  }
});

it("links to the Android Play listing in both privacy-policy languages", () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/privacy.html", import.meta.url), "utf8"), {
    url: "https://brickbuilder.test/",
  });
  try {
    const { document } = dom.window;
    for (const locale of ["en", "de"]) {
      const section = [...document.querySelectorAll(`main[data-locale="${locale}"] section`)]
        .find(candidate => candidate.querySelector("h2")?.textContent?.includes("Android, Google Play"));
      const link = section?.querySelector<HTMLAnchorElement>(
        'a[href="https://play.google.com/store/apps/details?id=brickbuilder.blackfishbox.de"]',
      );
      expect(link?.textContent).toBe("Google Play");
      expect(link?.target).toBe("_blank");
      expect(link?.rel).toContain("noopener");
    }
  } finally {
    dom.window.close();
  }
});
