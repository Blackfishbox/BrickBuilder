# Android offline parts distribution

The current default building library contains **383 distinct selectable
entries**: the original 12 entries, 357 physical parts from the previously
approved import snapshot, and 14 physical parts from the official LDraw
2026-11 release. This is not the complete LDraw catalog.

The additive November packages contain six animals, three Constraction parts,
two Duplo parts and three minifigure parts. A wheel root was not added because
its already-approved offline geometry is a shortcut; replacing it with the
newly updated physical geometry would violate the no-replacement policy. The
selection also excludes aliases, flexible geometry, decorated variants and
parts already selectable. Existing package IDs and geometry are unchanged.
The four new packages add **361,398 compressed bytes** and **2,243,303 expanded
bytes**. The shared package catalog means PWA builds also precache these same
assets; they are not duplicated within the Android bundle.

The previous six category packages total **820,127 compressed bytes** and
**5,087,778 expanded bytes**. With the new release packages, those six-plus-four
packages total **1,181,525 compressed bytes**; the original starter packages
remain unchanged. Expanded JSON is not peak JavaScript heap usage or the total
Android installation size. Every package stays independently verifiable and
contains its dependency closure and original legal documents.

Exact IDs, exclusions, per-file hashes, license coverage and the pinned source
archive hashes are in
[`ldraw-2026-11-offline-parts.json`](../artifacts/brickbuilder-mobile/docs/ldraw-2026-11-offline-parts.json).

## Why not install the entire catalog by default?

- The editor currently reads all installed library files during geometry
  resolution. Installing a complete catalog would increase parsing, IndexedDB
  duplication and transient memory pressure even for small models.
- The number of source files is not the number of physical building parts:
  primitives, subparts, aliases, decorated variants and other building systems
  must not inflate selectable coverage.
- Every redistributed file and recursive dependency needs a compatible,
  checked license and unchanged credits. A newly downloaded complete archive
  is not automatically an approved application bundle.
- Having geometry does not establish BrickLink identity, observed colors or
  verified magnetic connections. Unsupported metadata must stay explicit.

A much larger optional offline installation should first resolve dependencies
on demand, search indexed part metadata and install bounded packages. It should
be evaluated on actual lower-memory Android hardware before becoming the
default. The current increase does not download new upstream snapshots or
change the existing geometry-download consent.

## Reproduction and verification

Run `python3 scripts/build-default-parts.py` explicitly to reproduce the pinned
packages. The generator verifies original author/license headers and complete
dependency closures. It does not fetch live upstream files.

The default-library regression installs all packages with asset-only fetches,
checks 383 unique IDs, compiles every root, saves/reopens representative
placements and tests update/rollback protection. Native release checks verify
that every package declared by the manifest is copied with the expected bytes
and SHA-256. See
`artifacts/brickbuilder-mobile/docs/default-parts-coverage.json` for exact
category counts and IDs.

The color-evidence snapshot is versioned separately. Its coverage report was
recalculated for all 383 selectable IDs using the unchanged 2026-11-30
observations. The result has 342 IDs with known displayable colors, without
inferring new mappings or colors.
