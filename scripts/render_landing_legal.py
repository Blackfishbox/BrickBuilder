#!/usr/bin/env python3
"""Render hosted legal pages and update the deployed PWA privacy page."""

from __future__ import annotations

import argparse
from html import escape
import json
import os
from pathlib import Path
import re
import stat
import tempfile


ROOT = Path(__file__).resolve().parents[1]
ANDROID_POLICY = ROOT / "scripts" / "android" / "privacy.html"
IMPRINT_TEMPLATE = ROOT / "landing-page" / "impressum.html"
DEFAULT_CONFIG = Path("/etc/brickbuilder/privacy.json")

PRIVACY_FIELDS = {
    "[Name des Verantwortlichen]": "name",
    "[Straße und Hausnummer]": "street",
    "[Postleitzahl und Ort]": "postal_city",
    "[Land]": "country",
}

PWA_PRIVACY_FIELDS = {
    "[Name des Verantwortlichen]": "name",
    "[c/o Zeile]": "co",
    "[Straße und Hausnummer]": "street",
    "[Postleitzahl und Ort]": "postal_city",
    "[Land]": "country",
}

IMPRINT_FIELDS = {
    "[IMPRINT_NAME_EN]": "name",
    "[IMPRINT_NAME_DE]": "name",
    "[IMPRINT_STREET_EN]": "street",
    "[IMPRINT_STREET_DE]": "street",
    "[IMPRINT_POSTAL_CITY_EN]": "postal_city",
    "[IMPRINT_POSTAL_CITY_DE]": "postal_city",
    "[IMPRINT_COUNTRY_EN]": "country",
    "[IMPRINT_COUNTRY_DE]": "country",
}


def load_controller_details(config_file: Path) -> dict[str, str]:
    try:
        config = json.loads(config_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise ValueError("The server privacy configuration could not be read.") from None
    if not isinstance(config, dict):
        raise ValueError("The server privacy configuration is invalid.")

    values = {
        "name": config.get("name", ""),
        "co": config.get("co", ""),
        "street": config.get("street", ""),
        "postal_city": config.get("postal_city", ""),
        "country": config.get("country", ""),
    }
    for key, value in values.items():
        if not isinstance(value, str):
            raise ValueError("The server privacy configuration is invalid.")
        values[key] = value.strip()
    for key in ("name", "co", "street", "postal_city", "country"):
        value = values[key]
        if (
            not value
            or len(value) > 300
            or re.search(r"[\x00-\x1f\x7f]", value)
            or re.fullmatch(r"\[.*\]", value)
        ):
            raise ValueError("The server privacy configuration is incomplete or invalid.")
    return values


def replace_once(template: str, placeholder: str, value: str) -> str:
    if template.count(placeholder) != 1:
        raise ValueError("A legal-page template placeholder is missing or duplicated.")
    return template.replace(placeholder, escape(value, quote=True))


def render_web_privacy(template: str) -> str:
    toolbar = (
        '<div class="toolbar"><button id="language-toggle" type="button" '
        'aria-label="Switch language to German">Deutsch</button></div>'
    )
    web_toolbar = (
        '<nav class="toolbar" aria-label="Page navigation">'
        '<div class="toolbar-links">'
        '<a data-nav-home href="index.html?lang=en">BrickBuilder</a>'
        '<a data-nav-imprint href="impressum.html?lang=en">Legal notice</a>'
        "</div>"
        '<button id="language-toggle" type="button" '
        'aria-label="Switch language to German">Deutsch</button></nav>'
    )
    if template.count(toolbar) != 1:
        raise ValueError("Android privacy template toolbar changed unexpectedly.")
    result = template.replace(toolbar, web_toolbar)
    result = result.replace(
        ".toolbar{max-width:820px;margin:auto;padding:16px 22px 0;display:flex;justify-content:flex-end}",
        ".toolbar{max-width:820px;margin:auto;padding:16px 22px 0;display:flex;"
        "justify-content:space-between;align-items:center;gap:16px}"
        ".toolbar-links{display:flex;align-items:center;gap:18px}"
        ".toolbar a{color:inherit;text-underline-offset:3px}",
    )
    result = result.replace(
        "document.title = language === \"en\" ? \"Privacy Policy — BrickBuilder Android\" : \"Datenschutzerklärung – BrickBuilder Android\";",
        "document.title = language === \"en\" ? \"Privacy Policy — BrickBuilder\" : \"Datenschutzerklärung – BrickBuilder\";",
    )
    result, description_replacements = re.subn(
        r'(\? )"Privacy policy for the BrickBuilder Android app\."\n'
        r'(\s*: )"Datenschutzerklärung für die BrickBuilder-Android-App\.";?',
        r'\1"Privacy policy for BrickBuilder."\n'
        r'\2"Datenschutzerklärung für BrickBuilder."; ',
        result,
        count=1,
    )
    if description_replacements != 1:
        raise ValueError("Android privacy template description changed unexpectedly.")
    result = result.replace(
        '      const button = document.getElementById("language-toggle");\n'
        "      const setLanguage = language => {",
        '      const button = document.getElementById("language-toggle");\n'
        '      const homeLink = document.querySelector("[data-nav-home]");\n'
        '      const imprintLink = document.querySelector("[data-nav-imprint]");\n'
        "      const setLanguage = language => {",
    )
    result = result.replace(
        '        button.setAttribute("aria-label", language === "en" ? "Switch language to German" : "Sprache auf Englisch umstellen");\n'
        "      };",
        '        button.setAttribute("aria-label", language === "en" ? "Switch language to German" : "Sprache auf Englisch umstellen");\n'
        '        homeLink.href = `index.html?lang=${language}`;\n'
        '        homeLink.textContent = "BrickBuilder";\n'
        '        imprintLink.href = `impressum.html?lang=${language}`;\n'
        '        imprintLink.textContent = language === "en" ? "Legal notice" : "Impressum";\n'
        '        document.querySelector(".toolbar").setAttribute("aria-label", language === "en" ? "Page navigation" : "Seitennavigation");\n'
        "      };",
    )
    android_language_block = (
        '      let language = "en";\n'
        "      try {\n"
        '        const preferred = navigator.language || navigator.languages?.[0] || "";\n'
        '        language = preferred.trim().replaceAll("_", "-").split("-", 1)[0].toLowerCase() === "de" ? "de" : "en";\n'
        "      } catch {}\n"
        '      try { const stored = localStorage.getItem(key); if (stored === "de" || stored === "en") language = stored; } catch {}'
    )
    if result.count(android_language_block) != 1:
        raise ValueError("Android privacy template language selection changed unexpectedly.")
    result = result.replace(
        android_language_block,
        '      const requestedLanguage = new URLSearchParams(window.location.search).get("lang");\n'
        '      const browserLanguage = navigator.language || navigator.languages?.[0] || "";\n'
        '      let language = requestedLanguage === "de" || requestedLanguage === "en"\n'
        '        ? requestedLanguage\n'
        '        : (/^de(?:-|$)/i.test(browserLanguage.trim().replaceAll("_", "-")) ? "de" : "en");\n'
        '      if (requestedLanguage !== "de" && requestedLanguage !== "en") {\n'
        '        try { const stored = localStorage.getItem(key); if (stored === "de" || stored === "en") language = stored; } catch {}\n'
        "      }",
    )
    required_fragments = (
        'homeLink.href = `index.html?lang=${language}`;',
        'imprintLink.href = `impressum.html?lang=${language}`;',
        'new URLSearchParams(window.location.search).get("lang")',
    )
    if any(fragment not in result for fragment in required_fragments):
        raise ValueError("Could not add localized navigation to the Android privacy page.")
    return result


def render_privacy(template: str, values: dict[str, str]) -> str:
    result = render_web_privacy(template)
    for placeholder, key in PRIVACY_FIELDS.items():
        result = replace_once(result, placeholder, values[key])

    optional_line = '<span data-privacy-controller-co>[c/o Zeile]</span><br>'
    if result.count(optional_line) != 1:
        raise ValueError("Android privacy template optional address line changed unexpectedly.")
    if values["co"]:
        result = result.replace(optional_line, f'<span data-privacy-controller-co>{escape(values["co"], quote=True)}</span><br>')
    else:
        result = result.replace(optional_line, "")
    return result


def render_imprint(template: str, values: dict[str, str]) -> str:
    result = template
    for placeholder, key in IMPRINT_FIELDS.items():
        result = replace_once(result, placeholder, values[key])

    co_lines = (
        '<span data-imprint-co-en>[IMPRINT_CO_EN]</span><br>',
        '<span data-imprint-co-de>[IMPRINT_CO_DE]</span><br>',
    )
    for placeholder, line in zip(("[IMPRINT_CO_EN]", "[IMPRINT_CO_DE]"), co_lines, strict=True):
        if result.count(line) != 1:
            raise ValueError("Imprint template optional address line changed unexpectedly.")
        if values["co"]:
            result = result.replace(line, f'<span>{escape(values["co"], quote=True)}</span><br>')
        else:
            result = result.replace(line, "")

    if re.search(r"\[(?:IMPRINT_|Name of the responsible|Name der verantwortlichen|Street and number|Straße und Hausnummer|Postal code and city|PLZ und Ort|Country|Land|c/o Zeile)", result):
        raise ValueError("The rendered imprint still contains a legal placeholder.")
    return result


def update_pwa_privacy(page: Path, values: dict[str, str]) -> None:
    try:
        text = page.read_text(encoding="utf-8")
        original_stat = page.stat()
    except OSError:
        raise ValueError("The deployed PWA privacy page could not be read.") from None

    for placeholder, key in PWA_PRIVACY_FIELDS.items():
        value = values[key]
        if not value:
            raise ValueError("The server privacy configuration is incomplete.")
        if text.count(placeholder) != 1:
            raise ValueError("A deployed PWA privacy placeholder is missing or duplicated.")
        text = text.replace(placeholder, escape(value, quote=True), 1)

    fd, temporary = tempfile.mkstemp(prefix=".privacy-", dir=page.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            output.write(text)
            output.flush()
            os.fsync(output.fileno())
        os.chown(temporary, original_stat.st_uid, original_stat.st_gid)
        os.chmod(temporary, stat.S_IMODE(original_stat.st_mode))
        os.replace(temporary, page)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def generate(output_dir: Path, config_file: Path, pwa_page: Path | None = None) -> None:
    try:
        values = load_controller_details(config_file)
        android_template = ANDROID_POLICY.read_text(encoding="utf-8")
        imprint_template = IMPRINT_TEMPLATE.read_text(encoding="utf-8")
        privacy = render_privacy(android_template, values)
        imprint = render_imprint(imprint_template, values)
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "privacy.html").write_text(privacy, encoding="utf-8")
        (output_dir / "impressum.html").write_text(imprint, encoding="utf-8")
        if pwa_page is not None:
            update_pwa_privacy(pwa_page, values)
    except (OSError, ValueError) as error:
        raise SystemExit(f"Legal pages not updated: {error}") from None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--pwa-page", type=Path)
    args = parser.parse_args()
    generate(args.output_dir, args.config, args.pwa_page)


if __name__ == "__main__":
    main()
