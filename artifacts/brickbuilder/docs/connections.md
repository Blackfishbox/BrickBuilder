# Offline connection data and active contacts

## Source and licensing

The installed dataset is pinned to **LDCad Shadow Library**
`9b1131fb1991f8c0bfc072325e4e12f6271aba35`:
<https://github.com/RolandMelkert/LDCadShadowLibrary>.
Its README and original LICENSE.md identify **CC BY-SA 4.0**.
The shadow data remains separate from first-party application code. Original
author/history/license lines are preserved, and every original record has a
SHA-256 hash. Adaptations of that dataset remain subject to its attribution
and share-alike terms; this does not relicense the whole application.
The checked upstream `main` ref resolves to this same revision as of
2026-11-22; no newer Shadow Library records were available.

The separately compressed LDraw reference graph retains original authors,
per-file CC BY 4.0 or CC0 declarations, original file hashes and type-1
reference lines. Its archive SHA-256 is
`023083918da2d3697c794fb4267975509584f3611b993095874206a803fa610f`.
This graph is an explicitly documented reference-only extraction, not a
replacement geometry library. Real source geometry must already be installed
or acquired through the existing audited geometry workflow. No Studio assets
are used.

The upstream shadow library has no entry for unofficial part `5844.dat`.
Its exact credited LDraw source (`Rene Rechthaler [Blechtaler]`, CC BY 4.0)
does expose two hollow feet at `[0,56,-60]` and `[0,56,0]`. A first-party
supplement defines only those two female stud sockets and is enabled only when
the imported source hash exactly matches the reviewed file. It does not guess
connections for changed or Studio-authored variants.

Attribution, complete upstream legal texts, integrity manifest and machine
readable coverage are shipped under `public/licenses/connections/` and linked
from the parts library. The original shadow texts and adapted reference graph
are losslessly compressed into source data modules. They are included in the
application installation, not fetched from upstream during a drag. Production
service-worker precaching includes the data-containing JavaScript chunk and
the legal/report files. The 12 MiB precache entry limit is intentional.

Rebuilds are explicit, never silent upstream updates:

```sh
git clone https://github.com/RolandMelkert/LDCadShadowLibrary generated-artifacts/ldcad-shadow
git -C generated-artifacts/ldcad-shadow checkout 9b1131fb1991f8c0bfc072325e4e12f6271aba35
# Obtain the approved complete.zip with the hash above, not an unchecked update.
python3 scripts/build-connection-snapshot.py \
  --shadow generated-artifacts/ldcad-shadow \
  --ldraw-archive generated-artifacts/complete.zip
cd artifacts/brickbuilder
node scripts/audit-connections.mjs
```

The builder requires the pinned shadow revision and checks every redistributed
LDraw file's license/author. Re-audit any deliberate archive replacement.

## What the counts mean

The reproducible coverage report records:

| Measure | Count |
| --- | ---: |
| Original shadow `.dat` records | 4,285 |
| Audited LDraw hierarchy records | 37,150 |
| Examined top-level part references | 25,024 |
| Parts with parsed connector descriptions | 19,138 |
| Expanded, deduplicated connector descriptions | 348,040 |
| Parts containing cylinders | 18,548 |
| Parts containing clips | 1,590 |
| Parts containing generic connections | 1,264 |
| Parts containing finger connections | 898 |

Families overlap: these columns must not be added to obtain a part total.
**None of these counts certifies that every part pair works.** A working
connection also requires supported transforms, compatible profiles, valid
insertion depth and free contacts. New placements must also pass obstruction
checks where geometry is available. The report includes per-part counts and all distinct expansion
diagnostics, rather than labeling a downloaded record as supported.

The snapshot currently reports 852 distinct transform-policy rejections,
62 unsupported/incomplete metadata records and two missing geometry references
(`6177973fc01.dat`, `6177973hc01.dat`). These are not fabricated into ports.
Remaining rejected metadata includes ambiguous generic records without a
matching group/explicit size policy, unsupported extra parameters, and invalid
frames. See `coverage.json` for exact source paths and lines.

## Expansion semantics

- Resolve exact LDraw references with normal `parts/` and `p/` search order.
  Never use BrickLink equivalence or strip variant suffixes.
- Walk actual installed type-1 geometry hierarchies; the pinned graph makes
  audit/metadata expansion possible without downloading geometry. Missing
  installed dependencies are explicitly diagnosed.
- Apply direct shadow metas after inherited geometry information. `SNAP_CLEAR`
  clears all inherited ports or only matching IDs. `SNAP_INCL` imports the
  target's direct shadow instructions with position, orientation, grids and
  scale policies, not the target's implicit geometry hierarchy. Explicit
  shadow include chains are followed with cycle guards (the snapshot itself
  includes `2823 -> 3700 -> connhole` and other such chains).
- Expand centered/un-centered X/Z grids and the X/Y/Z grid form actually used
  by the pinned library. Preserve connector-local coordinate frames.
- Apply scale policies in the connector's axes; reject meaningful shear and
  disallowed scaling. Respect `mirror=none`, `cor` and `corZ`. Normalize rounded
  rotation coefficients within 0.001, without rescaling the source model.
- Accept `SNAP_CLP [gender=F]` only as a redundant assertion (clips are always
  female), and `SNAP_FGR [gender=...]` only when it repeats `genderofs`.
  `SNAP_INCL [slide=true]` is accepted only if every included connector already
  declares sliding; it never overrides the referenced metadata.
- The older online metadata table predates some snapshot conventions. The
  audited finger data uses a centered default and radius 6 (explicit
  `center=false` records and `h1`/`h2`/`clh*` source geometry distinguish this
  from cylinder defaults). The implementation preserves the explicit
  `match=size`/`placement=free` generic extensions. It rejects ambiguous generic
  defaults rather than matching every group-less object.
- Expansion has cycle/depth/visit/grid/connector budgets. Exceeding a budget
  produces a diagnostic, not a working connector.

## Additional offline evidence

- Use pinned stud-logo and resolution variants of known primitives. An installed
  replacement must match the pinned revision to qualify for this mapping.
- Studio archives ship the primitives and subparts their parts use. The import
  stores them under `parts/bbio/`, so that they never replace library files. They
  keep the connection data of their original name. Primitives use the complete
  pinned hierarchy, because Studio often flattens them to triangles.
- If the official library only refers from an outdated number to its successor
  (`3023` to `3023b`), a part shipped by Studio under the old number uses the
  successor's connection data.
- For unannotated installed variants, compare geometry lines (including winding,
  transforms and surfaces, excluding colors) with installed, hash-matched Shadow
  donors. Ambiguous donors do not qualify. The index lives with the resource map.
- A rearranged hierarchy with the same transformed primitive leaves can recover
  missing canonical profiles of all families, not just stud sockets.
- For unannotated parts and subparts, look for matching pairs of counterbores
  with a complete central bore, or full cylinders with matching caps for studs
  and bars. Respect parent clears. Mesh-only custom parts can supply a regular
  cap fan with a complete wall (12–48 segments, at most 4096 faces and 512 kB).
  This is deliberately not general shape recognition. Uncertain geometry such
  as arbitrary holes, generic balls or a single disc is insufficient.
- Geometry-derived contacts identify their profile template and `inferredFrom`
  path. The coverage audit counts inferred connectors, not positive diagnostic
  messages as rejections. Project-local examples are not in the snapshot.

## Matching and collision limits

The bounds below apply to interactive snapping/placement. The optional
[whole-model collision diagnostic](collision-diagnostics.md) does not use a
shared work allowance and retains results for unchanged neighborhoods.

Enabled families are cylindrical R/A/S and flexible `_L`/`L_` sections,
female clips against cylindrical bars, interlocking finger sequences, and
generic group/explicit-size connectors. Genuine examples cover ordinary
studs/anti-studs, `2780`/`3700` pin/hole, `3705`/`32064` axle/hole,
`30374`/`4085a` bar/clip, `p/h1.dat`/`p/h2.dat` fingers, and
`14417`/`30396` free spherical generic joints.
The asymmetric, non-centered `p/confric5.dat` friction-pin profile is also
inserted at a nonzero depth into `3700`; its committed matrix and recomputed
contacts are checked after an internal JSON round trip. Candidate offsets and
applied translations both use the moving origin in the target's positive local
Y frame, so opposite insertion depths cannot be silently interchanged.

Matching aligns actual frames, not just upright Y-axis quarter-turns.
Axle/square fits retain fourfold roll alignment; round profiles retain
continuous roll freedom. Free spherical generic joints preserve current
orientation. Sliding candidates include the closest axial position and
section-boundary alignments. Profile overlap must engage a matching size:
clearance alone does not make a smaller bar connected inside a larger hole.
Caps block penetration through closed ends. Non-sliding capped stud/socket
pairs seat at their entry planes; partially inserted studs do not turn an
uneven bridge into a verified connection.

Occupied contacts are checked against real current transforms. Separate
non-overlapping regions of a long sliding connector may be used independently.
Existing neighbors on one shaft stay connected if they overlap by at most 1 LDU
or a quarter of the shorter one; placing a new part requires a free region.
Selection checks current connector pairs independently of whole-body placement:
a third-party collision does not erase the part's established contacts. The
internal `diagnoseConnectionPair(model, id, other)` reports local and transformed
counts, expansion diagnostics, rejection categories and accepted contacts without
persisting or uploading model data. Alignment allows 0.08 LDU for stud seating,
0.06 for standard pin bores (0.25 sideways, because Studio rounds hole circles), 0.10 for clips and 0.05 otherwise. Axis deviation
limits for studs and clips are 0.016 and 0.018 radians respectively. Neither
profile dimensions nor capture/release distances use this allowance.

For placement, third-party bounds remain conservative obstacles. For mating counterparts,
overlap is allowed only in the insertion slab/radial envelope; if a whole-part
AABB is inconclusive, bounded source-triangle crossing tests check actual
surfaces outside the declared mating region. Generic bounds define the
allowed local matching region, not an exemption for an entire part.

This is not a physics, stability, deformation or articulation simulator.
Narrow-phase tests are limited to 20,000 triangles per part and 100,000
candidate triangle pairs; exceeding them rejects that snap. A bounded,
three-direction parity check also rejects enclosed/coincident solids outside
the mating region without treating one ray through an open seam as proof.
Open/non-manifold
geometry and unusual multi-profile interference remain limitations; the
fallback samples at most 32 face midpoints per body. A conservative fallback may
refuse valid configurations. No collision check here certifies physical
manufacturing tolerances, friction, strength or flexible motion.

## Editor, visualization and persistence

Drag preview, release, catalog placement and inventory placement all use the
same full 12-coefficient LDraw transform. Release carries that exact matrix to
the editor without dividing/multiplying the saved LDU translation through UI
units. A drag previews only the moving instance, at most once per animation
frame, and commits one inventory-aware document transaction on release.
Original source bytes, hierarchy, legal metadata, allocation and instance ID
are unchanged. History, autosave and internal JSON store the complete matrix.
Explicit height controls bypass connection/stacking resolution.
Magnetic capture covers 15 LDU (0.75 studs), including diagonal midpoints
between studs. During dragging, a per-gesture latch holds the exact validated
transform until the raw pointer moves more than 19 LDU (0.95 studs) from its
snapped X/Z origin or changes height by that distance from the acquisition
plane. This hysteresis prevents jitter between adjacent sockets. The next
search may acquire another connection; otherwise grid/stacking fallback
resumes. The latch is never persisted and cannot survive a model change.
Collision lifting searches the complete raised connector envelope, not just
the moving part's origin, so wide and tall parts retain nearby candidates.
Imported models retain their existing display-floor offset when an oriented
snap changes a part's vertical bounds; rotation is not constrained to the
moving part's old upright lower face.

Contact descriptors carry stable instance/connector IDs, location, orientation,
family, candidate/verified state and source evidence. Green committed markers
are recomputed from current transforms after edits/history, never from a saved
last-snap flag. Amber markers are only placement candidates during dragging.
The selected counterpart receives a thin projected outline. A touch-sized
toggle shows/hides the shared, non-interactive overlay in both GPU
instancing and the reduced software renderer.

Placement candidates retain at most 64 contacts; existing contacts are not
truncated at the preview limit. At most 32 marker locations are drawn.
Cancellation, pointer loss, camera takeover, selection/project changes and
unmount clear temporary markers. The last valid scene stays visible while a
replacement prepares; markers are withheld until that scene matches the
current model.

## Verification

Standard plate regressions explicitly cover 3023/3023b on 3795 (1 x 2 on
2 x 6), both stud rows, adjacent positions, all four quarter-turns, different
drag heights and a rotated off-grid support. Other bundled standard plates
are checked against the same support. The expected result is the complete
matrix and actual socket contact count, not merely a non-null candidate.
The 5844 supplement checks its two socket mouths against the source triangles
and verifies a two-stud magnetic placement onto real 3001 geometry. Altered or
unidentified source hashes receive no added sockets.

Some older installed or embedded geometries inline references that the pinned
LDraw hierarchy moved into subparts or stud groups. Such a version mismatch
previously discarded inherited underside sockets. Missing ordinary stud sockets
can now be recovered from the pinned metadata only when the installed part's
transformed primitive-reference multiset exactly matches the pinned hierarchy.
This is bounded, cached with the description, and fails closed on changed,
incomplete or cyclic hierarchies. It is not a suffix alias or bounding-box
inference, and does not modify project geometry or original source bytes.
The fixture provenance is documented beside the regression source file.

Automatic tests use genuine licensed source fixtures for every enabled family
and verify source hashes/legal files, inheritance, clears/includes, grids,
scale/mirror handling, incompatibility, occupied contacts, oriented insertion,
off-grid matrices, release-before-frame, cancellation, marker bounds/lifecycle,
stock accounting, history and persistence. Existing large-model geometry-cache
regressions remain active. Mobile browser evidence and measurements are
recorded separately in `performance.md`; they are not physical Android results.
