"""Offline generator verification, including the complete downloaded sources."""
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("builder", Path(__file__).with_name("build-mapping-catalog.py"))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)

class CatalogBuildTests(unittest.TestCase):
    def test_pinned_snapshot_is_exact_and_source_drift_is_reviewable(self):
        source = Path("generated-artifacts/catalog-sources")
        if not (source / "parts.csv.gz").exists():
            self.skipTest("Explicit complete source downloads not available")
        app = Path("artifacts/brickbuilder-mobile")
        pinned = json.loads((app / "src/features/catalog/manifest.json").read_text())
        api = json.loads(Path("artifacts/api-server/src/lib/catalog-manifest.json").read_text())
        self.assertEqual(api, pinned)
        snapshot = app / "snapshots" / f"catalog-{pinned['sha256']}.bin"
        raw = snapshot.read_bytes()
        self.assertEqual(len(raw), pinned["bytes"])
        self.assertEqual(hashlib.sha256(raw).hexdigest(), pinned["sha256"])
        approved_data = json.loads(gzip.decompress(raw))
        self.assertEqual(approved_data["sources"], pinned["sources"])

        candidate = builder.build(source, pinned["version"])
        candidate_data = json.loads(gzip.decompress((source / "catalog.bin").read_bytes()))
        for name in builder.FILES:
            self.assertGreater(candidate["sources"][name]["rows"], 0)
        for name in ("parts", "part_mappings", "color_mappings"):
            self.assertEqual(candidate_data[name], approved_data[name])
        approved_colors = {row[0]: row for row in approved_data["colors"]}
        candidate_colors = {row[0]: row for row in candidate_data["colors"]}
        self.assertEqual(approved_colors.keys(), candidate_colors.keys())
        self.assertEqual(
            {key: row[:4] + row[6:] for key, row in approved_colors.items()},
            {key: row[:4] + row[6:] for key, row in candidate_colors.items()},
        )
        changed_counts = {
            key for key in approved_colors if approved_colors[key][4:6] != candidate_colors[key][4:6]
        }
        self.assertIn(changed_counts, (set(), {"71", "179"}))
        if changed_counts:
            self.assertNotEqual(candidate["sha256"], pinned["sha256"])

    def test_unexpected_schema_is_rejected_not_silently_truncated(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "parts.csv.gz").write_bytes(gzip.compress(b"wrong,columns\n1,test\n", mtime=0))
            with self.assertRaisesRegex(ValueError, "Unexpected CSV schema"):
                builder.build(root, "test")

    def test_bad_mapping_flag_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            records = {
                "parts": "p,Test,1,Plastic\n", "colors": "0,Black,000000,False,1,1,2000,2026\n",
                "part_mappings": "p,LD,part,yes,True\n", "color_mappings": "0,LD,0,[],True,True\n",
            }
            for name, columns in builder.FILES.items():
                (root / (name + ".csv.gz")).write_bytes(gzip.compress((",".join(columns) + "\n" + records[name]).encode(), mtime=0))
            with self.assertRaisesRegex(ValueError, "Invalid mapping direction"):
                builder.build(root, "test")

if __name__ == "__main__":
    unittest.main()
