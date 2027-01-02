# BrickBuilder

An independent, local-first, installable building PWA with an LDraw-only parts
picker and individually editable imported model instances. This is
not a BrickLink Studio clone and does not use proprietary Studio resources.
The application interface is available in English and German and follows the
device language until you choose one (English is the fallback);
repository-facing material is English.

For installation, tested tool versions, required variables and deployment,
see the [root README](../../README.md) and
[setup and hosting guide](../../docs/setup-and-hosting.md).

The [complete published mapping catalog](docs/complete-catalog.md) adds all
65,097 source parts, 275 colors, 183,039 part mappings and 846 color mappings
with offline worker processing, directional evidence and explicit unknowns.

## Available foundation

- Responsive portrait/landscape UI with touch toolbar, brick selection,
  local search and color selection.
- Interactive Three.js scene with baseplate, grid, half-unit snapping and
  licensed LDraw geometry. Previously saved procedural bricks remain editable.
- Place (turned beforehand if needed), select (individually, by connected assembly
  or by part number), drag, rotate, tilt, recolor, duplicate, delete, undo and redo.
- Merge plain plates, bricks or tiles that form a complete block into one fitting
  part, or split a part into smaller ones (right-click or long-press menu).
- Joint controls for hinges, clips, pins and ball joints, and a tool for flexible
  hoses, ropes and axles.
- Magnetic snapping to evidenced connections, a collision check and an optional
  floating-part warning that outline the affected parts. Both are in the
  **Display** menu of the 3D view, together with the part edges (off, black or
  white); see [editing](docs/editing.md).
- Groups (the submodels of imported models or own ones) with previews, visibility
  and isolation.
- Building instructions with editable or generated steps and PDF export.
- PNG, photographic PNG and SVG exports of the current view.
- One-finger camera rotation; two-finger zoom, rotation and panning; movable
  standard top, front, side and isometric views in view mode.
- InstancedMesh grouping by type/color in WebGL2 mode.
- 2D Canvas projection fallback when WebGL2 is unavailable.
- Local IndexedDB projects, autosave, recovery and project switching.
- Project menu with a preview, size and date of every saved project, the open
  one marked; other projects can be backed up and deleted there.
  Missing pictures, and missing previews of recently used and favorite parts,
  are made one at a time while the app is not being used, without downloading
  anything: part previews only from bundled geometry. Projects that would
  need too much memory next to the open one get theirs when they are opened.
- Keyboard shortcuts for undo/redo, moving, duplicating, deleting and clearing
  the selection; they are listed in the in-app help.
- Changelog of all published versions in the project menu.
- Manifest and generated service worker for the bundled app after initial load;
  a model-analysis worker keeps metrics/overlap analysis off the UI thread.
- No accounts, required application server, external fonts or paid services. The
  Android app offers an optional one-time [Premium purchase](../../docs/android-premium.md).

## Verification and limits

```sh
pnpm --filter @workspace/brickbuilder run typecheck
pnpm --filter @workspace/brickbuilder run test
PORT=4173 BASE_PATH=/ pnpm --filter @workspace/brickbuilder run build
```

Tests cover grid/snapping, rotations, history, IndexedDB, parts installation,
format handling and import failures. Private-reference cases skip when their
local uploads are absent; synthetic regressions still run. The production
build generates `manifest.webmanifest` and `sw.js`; Three.js is a separate,
lazy-loaded chunk. Historical foundation measurements put that chunk near
536 kB uncompressed / 132 kB gzip; measure the current build for deployment.

Earlier previews were checked at 402×874 and 844×402. The preview environment
did not expose WebGL2, so it showed the Canvas fallback. No physical Android
device, physical WebGL2 acceptance or installed-browser airplane-mode test
has been completed. Generated offline assets/cache contents were checked,
not a full offline browser acceptance run.

## Model import and file formats

Open the project menu and choose **Import file** (the label follows the
selected language) to select a local IO, LDR, MPD or JSON file. The preview
shows instance, part and color counts and issues. Only **Create project from
import** saves/opens a new project; the previous model is retained. Read/save
failures do not replace existing projects. The part count above the 3D view
opens the project info of imported projects: parts, storage space, import notes,
mapped parts and colors, and licenses.

Synthetic import regressions cover submodels, effective colors and affine
transforms. They verify the supported data paths without claiming general Studio
compatibility.

LDraw and BrickLink color IDs/names are separate. Studio IDs and unconfirmed
BrickLink part IDs are not guessed. Missing geometry is reported by reference
and count; unknown colors use warning magenta. No silent substitute bricks.
The offline import palette covers 320 standard LDraw appearances, independently
of the explicitly reviewed BrickLink color mappings. Older local projects refresh
derived color metadata on opening; source codes and original files remain
unchanged. See [import colors and attribution](docs/import-colors.md) for the
reviewed source, regression coverage and unsupported Studio-specific codes.

Original upload bytes, submodel source, additional IO archive data, LDraw files,
credits and license texts remain in the local project. After successful
import, reopening needs no network. The extra reviewed geometry snapshot is
loaded on demand during import, not at startup, without changing the package
catalog system. Imported instances support individual selection, movement,
rotation, recoloring and deletion, including undo/redo and local
persistence. See the [editing guide](docs/editing.md) for touch controls and
the explicit limits of edited MPD/IO exports.

The earlier mobile browser flow with the real reference checked a visible
assembled car, persistence/reload, reopening without geometry downloads and an
unchanged previous project after import errors. Physical Android/airplane-mode
acceptance and comparison against Studio remain outstanding.

| Format | Import | Export / actual verification |
| --- | --- | --- |
| Internal JSON v1 | Structure validation; existing v1 projects remain valid | Full local backup including import data; roundtrip tested |
| LDR | Type-1 references and full matrices; missing resources reported | Resolved flat model; reference matrices/colors roundtrip tested |
| MPD | FILE submodels, names with spaces, color inheritance | Unchanged source for import-only models; edited models keep their submodel hierarchy with occurrence-specific variants |
| IO | Unencrypted ZIP32 and older Studio ZIP32 encryption with documented fixed format key; selected model.ldr read | Original bytes for untouched imports; edited models update the effective model and keep other archive resources. Tested only in our importer, not claimed Studio export compatibility |

Container limits: 32 MiB upload, 256 MiB declared uncompressed size, 32 MiB per
actually read ZIP entry, 4,096 entries, 1,024 submodels, 48 hierarchy levels and
10,000 instances; see the [complete list](../../docs/io-import.md#current-safety-budgets).
Multipart, AES/other encryption and ZIP64 are rejected.
Structure/path bounds are checked for every entry; actual decompressed sizes
and CRCs are checked for read payloads. Extra IO resources stay in the original
archive without decompression. Nothing is extracted into a filesystem.

Details: [Studio IO import and archive limits](../../docs/io-import.md) and
[geometry licensing](docs/import-geometry-licensing.md).

### Automatic missing geometry

Import exhausts model resources, installed packages, the verified IndexedDB cache
and the bundled snapshot before using the optional same-origin LDraw resolver.
The dialog shows progress, cancellation and retry. An open partial import can
be re-resolved without losing editable bricks or original source data. Only
complete, compiled dependency graphs are cached atomically, with original
headers, exact-byte SHA-256, source identity and legal texts. No automatic
snapshot updates or guessed BrickLink IDs are involved.

See [verification](docs/missing-geometry-verification.md) and
[free self-hosted resolver setup](../../docs/setup-and-hosting.md#optional-ldraw-resolver).
Without that optional service the offline editor and cached geometry still work.

## Not included

- Geometry for every catalog entry: parts without available, licensed LDraw
  geometry cannot be placed. BrickLink prices and availability are not included.
- General Studio compatibility, Studio's page designer or TEXMAP textures.
- Simulation of clutch strength, gravity or building stability.
- Accounts or cloud sync.
- Physical Android acceptance.

The internal JSON model is versioned (`schemaVersion: 1`) and supports metadata
for importers. LDraw/BrickLink numbers are not internal brick IDs.
See [architecture](docs/architecture.md) for format boundaries and historical
foundation decisions.

## Local parts library

The parts drawer's LDraw library uses twelve bundled packages with 383 selectable
entries plus their subparts/primitives. The app installs them automatically from
its own local files; see [default offline parts](../../docs/default-offline-parts.md).
Original files, search data, authors and license texts remain in IndexedDB.
Name, category and LDraw number can be searched offline. **Source and license**
(**Herkunft und Lizenz**) shows source/author/change information and installed legal documents.

These are unchanged, reviewed CC-BY-4.0 files from the official LDraw library;
see [parts licensing](docs/parts-licensing.md). This is a technical provenance/
license review, not legal advice. Network, checksum and storage errors are
shown; incomplete downloads never replace an installation. Database upgrades
preserve existing projects.

Tests cover snapshot hashes, recursive completeness, independent package
installation, offline search after reopening, cancellation/failure,
transaction rollback and existing-project migration.

## Build from your parts list

The drawer's **My parts list** (**Meine Teileliste**) tab imports BrickLink inventory/wanted-list
XML and the documented CSV template with an explicit preview. Quantities limit
only parts placed from that tab; the **LDraw catalog** stays unrestricted.
List allocations survive editing, undo/redo, local saves and internal JSON
backups. LDR/MPD/IO do not carry inventory allocations.
See [build from inventory](docs/build-from-inventory.md) for exact formats,
limits, mapping rules, safe replacement and offline behavior.

## Development commands

```sh
# Replit supplies PORT and BASE_PATH through the managed workflow.
# For a local checkout:
PORT=4173 BASE_PATH=/ pnpm --filter @workspace/brickbuilder run dev
pnpm --filter @workspace/brickbuilder run typecheck
pnpm --filter @workspace/brickbuilder run test
```
