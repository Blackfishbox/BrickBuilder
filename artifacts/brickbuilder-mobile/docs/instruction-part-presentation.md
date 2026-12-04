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
