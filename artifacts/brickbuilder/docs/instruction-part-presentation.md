# Instruction part presentation

Part images in the instruction view, ordinary PDFs and Studio-layout PDFs share
an isolated presentation pose. This pose never edits the model's placed parts
or its source data.

## Side studs

The thumbnail observer looks from positive X and Z. External LDraw stud and
stud-group reference axes are inspected recursively, including their parent
transforms. If horizontal studs predominantly face away from that observer,
the isolated part is turned 180 degrees around the vertical Y axis. Vertical
studs stay upright: this is not an X-axis flip.

Underside tube primitives are not counted as outward-facing studs. Balanced
opposing studs do not trigger a turn. Traversal is bounded and cycle-safe.
Reviewed fallbacks for flattened geometry cover 22885, 32952, 11211, 87087,
4070, 99207 and 99781. Other parts with retained source stud references are
detected automatically, rather than requiring another part-number exception.
Full-inventory physical sizing uses the same presentation rotation as rendering.

## Underside lookalikes

The following reviewed mold families have matching top silhouettes but different
underside connections:

| Family | Underside distinction |
| --- | --- |
| 3794b / 15573 | Center understud present / absent |
| 2444 / 10247 | Split / complete underside ribs |
| 3044a / 3044b / 3044c | Hollow bottom / intermediate mold / bottom stud holder |
| 3245a / 3245b / 3245c | Original underside / inside axle holder / no understud |
| 6061a / 6061b | Reinforced / ordinary understuds |

Evidence: part descriptions and geometry in the approved official LDraw
snapshot, available from <https://library.ldraw.org/>. The list is deliberately
reviewed, not inferred from an `a`, `b` or `c` suffix alone; suffixes can describe
visible changes on other parts.

If two different members of a family occur in the same color anywhere in a
document, their step boxes show an exclamation mark, the part number and
“Unterseite prüfen” / “Check underside”. This includes conflicts in different
steps or subassemblies. Complete inventories also mark the relevant numbers.
Quantities and distinct part identities are preserved. A single variant,
repeated copies or variants in different colors do not trigger the warning.

Regression coverage includes synthetic rear/front/top stud references, nested
transforms, cyclic data, upright rotations, unchanged source occurrences,
cross-step conflicts, recoloring, ordinary and Studio PDF warning text, and
complete inventory labels. A local-only additional check reads the approved
LDraw sources when available; public synthetic coverage does not require them.

## Studio part-coordinate alignment

IO placement matrices use Studio's part-local origins. These are not guaranteed
to match the origin of a same-numbered official LDraw definition.

For 70681, Studio uses the center of the three-stud footprint, whereas the
reviewed official LDraw part uses the stud-bearing end as its local Z origin.
When official library geometry is used in an IO project, BrickBuilder translates
that compiled geometry by +20 LDraw units along local Z. Each occurrence's
original rotation then places the geometry at the correct position. Opposed
arches are actually farther apart; no edges, surfaces or overlaps are hidden.

The conversion is an entry in a small table of reviewed frames
(`REVIEWED_FRAMES`) and is guarded by the IO format, official part identity and
reviewed geometry extents. Embedded project meshes, already-centered definitions and
ordinary LDraw/MPD projects are not offset. Acquired geometry files, provenance,
source matrices and original archive bytes remain unchanged.

The reviewed entry also applies where the model gives no evidence, for example to
a single arch without neighbors. Other parts with a different origin, or drawn a
quarter turn apart, are recognized from the model itself. Both use the same frame
for geometry and connection data. An IO project is compared once, after import or
when an older project is opened. A part is converted only if all of the following hold:

- It uses library geometry and has studs or stud sockets.
- None of its occurrences is connected, yet the occurrences collide with others.
- One quarter turn around the vertical axis and/or a displacement of at most
  26 LDraw units connects every occurrence and leaves no collision. At most eight
  occurrences are tested for collisions.
- No equally good alternative exists.

Otherwise the library origin is kept, so real collisions stay visible. The
result is stored in the project as `geometryFrames`, a conversion per part
reference. Geometry, edges, normals and connectors all use it. Flexible parts
are not compared.

The shared compiler applies this alignment to both interactive and PDF
rendering, including the background geometry worker and software fallback.
Compiled geometry cannot be reused across incompatible source conventions.
Existing IO projects saved as JSON receive the correction when compiled again.
Regression tests use synthetic geometry and verify actual positions, retained
edges, rotations, cache isolation and worker propagation.
