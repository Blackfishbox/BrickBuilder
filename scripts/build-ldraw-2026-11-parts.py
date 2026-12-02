#!/usr/bin/env python3
"""Build additive offline packages from the explicitly approved LDraw 2026-11 archive."""
import gzip
import hashlib
import json
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
APP = ROOT / "artifacts/brickbuilder-mobile"
VERSION = "2026-11-29"
SOURCE_SHA256 = "5aa29ab0e89f8956922eb3ccee8bdc98b99c1b51f2766ca3419315b9ad210241"
UPDATE_ZIP_SHA256 = "e2a6e9dd675f8eba5909e183c7a0abcdbbf0f83c173ab4eac60d7b3c871e53e0"
PREVIEW_SHA256 = "006a40151f33cbcad0e32b9294ea552c5bb9e038f15ef20fe1c169db7c8996d3"
OFFICIAL = "https://library.ldraw.org/library/official/"
UNOFFICIAL = "https://library.ldraw.org/library/unofficial/"
UPDATE_PAGE = "https://library.ldraw.org/updates/view2611"

GROUPS = {
    "animals": ("Tiere", [
        ("69962", "Animal Dog Labrador/Golden Retriever"),
        ("15695", "Animal Lamb Friends"),
        ("14518", "Animal Shark Body with Gills"),
        ("67229", "Animal Shark Hammerhead Head"),
        ("20512", "Animal Shark Head with Rounded Nose"),
        ("80513", "Animal Toucan"),
    ]),
    "constraction": ("Constraction", [
        ("87788", "Constraction Mask Hau Elongated with Axle"),
        ("32505", "Constraction Mask Kanohi Hau (Toa Mata)"),
        ("24189", "Constraction Torso 5 x 2 Pelvis with Connector"),
    ]),
    "duplo": ("Duplo", [
        ("6440", "Duplo Flatbed Wagon 2 x 8 x 1 with Open Sides"),
        ("5557", "Duplo Tunnel Entrance 4 x 10 x 7"),
    ]),
    "minifigs": ("Minifiguren", [
        ("119129", "Minifig Hair with Side Part and Bun with Servant's Cap with Folded Brim"),
        ("75714", "Minifig Head Looney Tunes Porky Pig"),
        ("76700", "Minifig Lifeguard Float with Hollow Back"),
    ]),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


source_dir_value = os.environ.get("LDRAW_APPROVED_DIR")
if not source_dir_value:
    raise SystemExit(
        "Set LDRAW_APPROVED_DIR to an explicitly approved 2026-11 archive. "
        "See docs/default-offline-parts.md."
    )
source_dir = pathlib.Path(source_dir_value).resolve()
source_manifest = json.loads((source_dir / "manifest.json").read_text(encoding="utf-8"))
if source_manifest.get("source") != "https://library.ldraw.org/library/updates/complete.zip" or \
        source_manifest.get("sha256") != SOURCE_SHA256:
    raise SystemExit("The approved complete.zip does not match the reviewed 2026-11 snapshot.")

source_hashes = source_manifest["files"]
archive_file_cache = {}


def read_source(path):
    if path in archive_file_cache:
        return archive_file_cache[path]
    if path not in source_hashes:
        raise AssertionError(f"Missing from approved archive manifest: {path}")
    data = (source_dir / path).read_bytes()
    if sha(data) != source_hashes[path]:
        raise AssertionError(f"Approved archive file checksum mismatch: {path}")
    archive_file_cache[path] = data
    return data


def official_file(path):
    data = read_source(path)
    text = data.decode("utf-8")
    author = next((line.removeprefix("0 Author: ") for line in text.splitlines()
                   if line.startswith("0 Author: ")), "")
    license_id = "CC0-1.0" if any(
        line == "0 !LICENSE Licensed under CC0 : see CAreadme.txt" for line in text.splitlines()
    ) else "CC-BY-4.0" if any(line in (
        "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
        "0 !LICENSE Licensed under CC BY 2.0 and CC BY 4.0 : see CAreadme.txt",
    ) for line in text.splitlines()) else ""
    if not author or not license_id:
        raise AssertionError(f"Missing author or accepted license header: {path}")
    return {
        "path": path,
        "sourceUrl": OFFICIAL + path,
        "author": author,
        "license": license_id,
        "content": text,
    }


app_catalog_path = APP / "src/features/parts/catalog.json"
catalog = json.loads(app_catalog_path.read_text(encoding="utf-8"))
snapshot_raw = (APP / "public/parts/import-geometry-2026-10-31.bin").read_bytes()
if sha(snapshot_raw) != "32911d11322d15d1db02dac54aab541a3c8def0ef11de1152a2313520c5894cf":
    raise SystemExit("The pinned import geometry snapshot changed; review it before rebuilding.")
snapshot = json.loads(gzip.decompress(snapshot_raw))

# Preserve the existing source ordering: the approved import snapshot, then
# the original starter packages, then the previously reviewed default packages.
files = {item["path"]: item for item in snapshot["files"]}
existing_parts = set()
existing_package_ids = set()
for manifest in catalog:
    if manifest["id"].startswith("ldraw-update-2026-11-"):
        continue
    existing_package_ids.add(manifest["id"])
    raw = (APP / "public" / manifest["url"]).read_bytes()
    payload = json.loads(gzip.decompress(raw) if manifest.get("compression") == "gzip" else raw)
    existing_parts.update(part["ldrawId"] for part in payload["parts"])
    files.update({item["path"]: item for item in payload["files"]})


def references(content):
    for line in content.splitlines():
        if re.match(r"^1\s", line):
            ref = " ".join(line.split()[14:]).replace("\\", "/").lower()
            if ".." in ref:
                raise AssertionError(f"Unsafe LDraw reference: {ref}")
            yield ref


def closure(path, collected=None, chain=()):
    collected = collected if collected is not None else set()
    if path in chain or len(chain) >= 48:
        raise AssertionError(f"Cyclic or overly deep LDraw dependency: {path}")
    if path in collected:
        return collected
    if path not in files:
        files[path] = official_file(path)
    file = files[path]
    if file["sourceUrl"] not in (OFFICIAL + path, UNOFFICIAL + path):
        raise AssertionError(f"Unapproved source: {path}")
    if not file["author"] or file["license"] not in ("CC-BY-4.0", "CC0-1.0"):
        raise AssertionError(f"Unsupported license or missing author: {path}")
    lines = file["content"].splitlines()
    if f"0 Author: {file['author']}" not in lines:
        raise AssertionError(f"Author attribution differs from original header: {path}")
    license_name = "CC0" if file["license"] == "CC0-1.0" else "CC BY 4.0"
    if not any(line in (
        f"0 !LICENSE Licensed under {license_name} : see CAreadme.txt",
        "0 !LICENSE Licensed under CC BY 2.0 and CC BY 4.0 : see CAreadme.txt",
    ) for line in lines):
        raise AssertionError(f"License differs from original header: {path}")
    for ref in references(file["content"]):
        dependency = next((prefix + ref for prefix in ("parts/", "p/")
                           if prefix + ref in files or prefix + ref in source_hashes), None)
        if not dependency:
            raise AssertionError(f"Missing dependency {ref} from {path}")
        closure(dependency, collected, (*chain, path))
    collected.add(path)
    return collected


legal_documents = {
    (doc["name"], doc["sourceUrl"]): doc for doc in snapshot["legalDocuments"]
}
for name in ("CAreadme.txt", "CAlicense4.txt"):
    official_data = read_source(name).decode("utf-8")
    legal_documents[(name, OFFICIAL + name)] = {
        "name": name, "sourceUrl": OFFICIAL + name, "content": official_data,
    }
if "CC0-1.0.txt" in source_hashes:
    cc0_data = read_source("CC0-1.0.txt").decode("utf-8")
    cc0_legal_document = {
        "name": "CC0-1.0.txt",
        "sourceUrl": "https://creativecommons.org/publicdomain/zero/1.0/legalcode.txt",
        "content": cc0_data,
    }
else:
    cc0_legal_document = None

new_manifests = []
coverage = {
    "source": {
        "release": "2026-11",
        "releaseNotes": "https://library.ldraw.org/library/official/models/Note2611CA.txt",
        "preview": UPDATE_PAGE,
        "previewSha256": PREVIEW_SHA256,
        "incrementalArchive": "https://library.ldraw.org/library/updates/lcad2611.zip",
        "incrementalArchiveSha256": UPDATE_ZIP_SHA256,
        "completeArchive": source_manifest["source"],
        "completeArchiveSha256": SOURCE_SHA256,
        "releaseParts": 250,
    },
    "addedPhysicalParts": 0,
    "excludedFromPreview": {
        "aliasesMovedOrNonParts": 13,
        "patternedStickerOrDecoratedVariants": 209,
        "alreadySelectable": ["5924", "5853", "7791", "5794", "8491", "6683"],
        "colorSpecificVariantsOrFlexibleGeometry": ["119129p01", "116980p01", "93229"],
        "shortcuts": ["69060", "24190c01", "6440c01", "6683c01"],
        "existingSnapshotShortcut": ["116980"],
    },
    "addedBundleBytes": 0,
    "expandedPackageBytes": 0,
    "packages": {},
}

for key, (category, selected) in GROUPS.items():
    package_id = f"ldraw-update-2026-11-{key}"
    if package_id in existing_package_ids:
        raise SystemExit(f"Package ID already exists outside this update: {package_id}")
    paths = set()
    parts = []
    for part_id, expected_name in selected:
        if part_id in existing_parts:
            raise AssertionError(f"Selected LDraw ID is already selectable: {part_id}")
        source_path = f"parts/{part_id}.dat"
        current_file = official_file(source_path)
        name = re.sub(r"\s+", " ", current_file["content"].splitlines()[0][2:]).strip()
        if name != expected_name:
            raise AssertionError(f"Official release name changed for {part_id}: {name!r}")
        if not re.search(r"^0 !LDRAW_ORG Part(?: UPDATE 2026-11)?\r?$",
                         current_file["content"], re.M):
            raise AssertionError(f"Not a physical LDraw part: {part_id}")
        if re.search(r"Pattern|Sticker|Flexible|Printed|Print", name, re.I):
            raise AssertionError(f"Decorated or flexible root selected: {part_id}")
        if any(line.startswith("0 !HISTORY ") and "Official Update 2026-11" in line
               for line in current_file["content"].splitlines()) is False:
            raise AssertionError(f"Part is not in the 2026-11 official update: {part_id}")
        # Existing approved geometry takes precedence over the refreshed archive.
        if source_path not in files:
            files[source_path] = current_file
        if not re.search(r"^0 !LDRAW_ORG (?:Unofficial_)?Part(?: UPDATE[^\r\n]*)?\r?$",
                         files[source_path]["content"], re.M):
            raise AssertionError(f"Approved root is not a physical part: {part_id}")
        closure(source_path, paths)
        parts.append({
            "id": f"{package_id}:{part_id}",
            "packageId": package_id,
            "ldrawId": part_id,
            "name": expected_name,
            "category": category,
            "keywords": [category, *expected_name.lower().split()],
            "file": source_path,
        })

    package_files = []
    for path in sorted(paths):
        file = files[path].copy()
        content = file["content"].encode("utf-8")
        file.update(sha256=sha(content), byteLength=len(content))
        package_files.append(file)
    legal = list(legal_documents.values())
    if any(file["license"] == "CC0-1.0" for file in package_files):
        if cc0_legal_document:
            legal.append(cc0_legal_document)
        if not any("CC0" in doc["name"] and "Creative Commons" in doc["content"] for doc in legal):
            raise AssertionError(f"Missing CC0 legal text for {package_id}")
    legal = sorted(legal, key=lambda doc: (doc["name"], doc["sourceUrl"]))
    if any(file["sourceUrl"].startswith(UNOFFICIAL) for file in package_files):
        for name in ("CAreadme.txt", "CAlicense4.txt"):
            if not any(doc["name"] == name and doc["sourceUrl"] == UNOFFICIAL + name for doc in legal):
                raise AssertionError(f"Missing unofficial legal text {name} for {package_id}")

    payload = {
        "id": package_id, "version": VERSION,
        "parts": parts, "files": package_files, "legalDocuments": legal,
    }
    encoded = encode(payload)
    compressed = gzip.compress(encoded, mtime=0)
    url = f"parts/{package_id}-{VERSION}.bin"
    (APP / "public" / url).write_bytes(compressed)
    authors = sorted({file["author"] for file in package_files})
    licenses = sorted({file["license"] for file in package_files})
    manifest = {
        "id": package_id, "version": VERSION,
        "title": f"LDraw · {category} · November 2026",
        "description": f"{len(parts)} zusätzliche, geprüfte Bauteile. Automatisch offline verfügbar.",
        "url": url, "sha256": sha(compressed), "bytes": len(compressed),
        "partCount": len(parts), "fileCount": len(package_files),
        "sourceUrl": UPDATE_PAGE,
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "licenses": licenses, "attribution": "; ".join(authors),
        "changes": "Originaldateien unverändert aus dem geprüften LDraw-Snapshot; Auswahl, Paketierung und Suchmetadaten durch BrickBuilder.",
        "compression": "gzip", "bundled": True,
    }
    new_manifests.append(manifest)
    coverage["packages"][key] = {
        "id": package_id,
        "partCount": len(parts),
        "fileCount": len(package_files),
        "bytes": len(compressed),
        "expandedBytes": len(encoded),
        "sha256": sha(compressed),
        "licenses": licenses,
        "ids": [part["ldrawId"] for part in parts],
    }

coverage["addedPhysicalParts"] = sum(item["partCount"] for item in new_manifests)
coverage["addedBundleBytes"] = sum(item["bytes"] for item in new_manifests)
coverage["expandedPackageBytes"] = sum(item["expandedBytes"] for item in coverage["packages"].values())
active_assets = {pathlib.Path(item["url"]).name for item in new_manifests}
for stale_asset in (APP / "public/parts").glob("ldraw-update-2026-11-*.bin"):
    if stale_asset.name not in active_assets:
        stale_asset.unlink()
catalog = [item for item in catalog if not item["id"].startswith("ldraw-update-2026-11-")]
catalog.extend(new_manifests)
app_catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
(APP / "docs/ldraw-2026-11-offline-parts.json").write_text(
    json.dumps(coverage, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
)
print(json.dumps(coverage, ensure_ascii=False, indent=2))
