from __future__ import annotations

import json
from pathlib import Path
import re
import stat
import tempfile
import unittest

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))

from render_landing_legal import (  # noqa: E402
    ANDROID_POLICY,
    IMPRINT_TEMPLATE,
    PWA_PRIVACY_FIELDS,
    generate,
    load_controller_details,
    render_imprint,
    render_privacy,
    update_pwa_privacy,
)


class LandingLegalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.values = {
            "name": "Example & <script> Person",
            "co": "c/o Studio & Co.",
            "street": "Example Street 1",
            "postal_city": "12345 Example City",
            "country": "Example Country",
        }

    def write_config(self, path: Path, values: dict[str, str]) -> None:
        path.write_text(json.dumps(values), encoding="utf-8")

    def test_reads_controller_details_from_the_existing_server_config(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            config_path = Path(temp_dir) / "privacy.json"
            self.write_config(config_path, self.values)
            values = load_controller_details(config_path)
        self.assertEqual(values, self.values)

    def test_generated_privacy_is_the_android_policy_and_uses_requested_language(self) -> None:
        android_template = ANDROID_POLICY.read_text(encoding="utf-8")
        page = render_privacy(android_template, self.values)
        source_mains = re.findall(r"<main\b[^>]*>[\s\S]*?</main>", android_template)
        output_mains = re.findall(r"<main\b[^>]*>[\s\S]*?</main>", page)
        self.assertEqual(len(output_mains), len(source_mains))
        self.assertNotIn("PWA", page)
        self.assertNotIn("progressive web app", page.lower())
        self.assertIn("Google Play and Premium", page)
        self.assertIn("RevenueCat", page)
        self.assertIn("Example &amp; &lt;script&gt; Person", page)
        self.assertIn("homeLink.href = `index.html?lang=${language}`;", page)
        self.assertIn("imprintLink.href = `impressum.html?lang=${language}`;", page)
        self.assertIn('new URLSearchParams(window.location.search).get("lang")', page)
        self.assertIn("Privacy Policy — BrickBuilder", page)
        self.assertIn("Datenschutzerklärung – BrickBuilder", page)
        self.assertNotIn("[Name des Verantwortlichen]", page)
        self.assertNotIn("[c/o Zeile]", page)
        expected_mains = [
            block.replace("[Name des Verantwortlichen]", "Example &amp; &lt;script&gt; Person")
            .replace("[c/o Zeile]", "c/o Studio &amp; Co.")
            .replace("[Straße und Hausnummer]", "Example Street 1")
            .replace("[Postleitzahl und Ort]", "12345 Example City")
            .replace("[Land]", "Example Country")
            for block in re.findall(
                r"<main\b[^>]*>[\s\S]*?</main>",
                android_template,
            )
        ]
        self.assertEqual(output_mains, expected_mains)

    def test_imprint_fills_both_languages_and_escapes_controller_values(self) -> None:
        template = IMPRINT_TEMPLATE.read_text(encoding="utf-8")
        page = render_imprint(template, self.values)
        self.assertEqual(page.count("Example &amp; &lt;script&gt; Person"), 2)
        self.assertEqual(page.count("c/o Studio &amp; Co."), 2)
        self.assertEqual(page.count("Example Street 1"), 2)
        self.assertEqual(page.count("12345 Example City"), 2)
        self.assertEqual(page.count("Example Country"), 2)
        self.assertNotIn("[IMPRINT_", page)
        self.assertNotIn("[Name", page)
        self.assertIn('index.html?lang=${language}', page)
        self.assertIn('privacy.html?lang=${language}', page)

    def test_updates_pwa_privacy_atomically_and_preserves_file_mode(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            page = Path(temp_dir) / "privacy.html"
            source = Path(__file__).resolve().parents[1] / "artifacts/brickbuilder/public/privacy.html"
            template = source.read_text(encoding="utf-8")
            for placeholder in PWA_PRIVACY_FIELDS:
                self.assertEqual(template.count(placeholder), 1)
            page.write_text(template, encoding="utf-8")
            page.chmod(0o640)
            original_stat = page.stat()
            update_pwa_privacy(page, self.values)
            updated = page.read_text(encoding="utf-8")
            updated_stat = page.stat()
            self.assertEqual(source.read_text(encoding="utf-8"), template)

        self.assertIn("Example &amp; &lt;script&gt; Person", updated)
        self.assertIn("c/o Studio &amp; Co.", updated)
        self.assertIn("Example Street 1", updated)
        self.assertIn("12345 Example City", updated)
        self.assertIn("Example Country", updated)
        for placeholder in PWA_PRIVACY_FIELDS:
            self.assertNotIn(placeholder, updated)
        self.assertEqual(stat.S_IMODE(updated_stat.st_mode), 0o640)
        self.assertEqual(updated_stat.st_uid, original_stat.st_uid)
        self.assertEqual(updated_stat.st_gid, original_stat.st_gid)

    def test_pwa_privacy_rejects_missing_or_duplicate_placeholders_without_changing_file(self) -> None:
        for template in (
            "[Name des Verantwortlichen] [Straße und Hausnummer] [Postleitzahl und Ort] [Land]",
            "[Name des Verantwortlichen] [Name des Verantwortlichen] [c/o Zeile] "
            "[Straße und Hausnummer] [Postleitzahl und Ort] [Land]",
        ):
            with self.subTest(template=template), tempfile.TemporaryDirectory() as temp_dir:
                page = Path(temp_dir) / "privacy.html"
                page.write_text(template, encoding="utf-8")
                with self.assertRaises(ValueError):
                    update_pwa_privacy(page, self.values)
                self.assertEqual(page.read_text(encoding="utf-8"), template)

    def test_missing_or_invalid_config_fields_fail_closed(self) -> None:
        invalid_values = [
            {**self.values, "name": ""},
            {**self.values, "co": ""},
            {**self.values, "street": "[Street]"},
            {**self.values, "country": "Invalid\nCountry"},
            {**self.values, "co": 12},
        ]
        for values in invalid_values:
            with self.subTest(values=values):
                with tempfile.TemporaryDirectory() as temp_dir:
                    config_path = Path(temp_dir) / "privacy.json"
                    self.write_config(config_path, values)  # type: ignore[arg-type]
                    with self.assertRaises(ValueError):
                        load_controller_details(config_path)


if __name__ == "__main__":
    unittest.main()
