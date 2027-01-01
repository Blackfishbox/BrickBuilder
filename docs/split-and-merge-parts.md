# Merging and splitting parts

The menu of the selection (long press or right click in Select mode) offers:

- **Merge**: several selected parts become the one part that has exactly their
  combined shape, for example two `Plate 2 x 2` → `Plate 2 x 4`, or three
  stacked `Plate 2 x 4` → `Brick 2 x 4`.
- **Split**: a part becomes smaller ones: halves along either side (or the two
  most equal existing sizes), plates instead of a brick, bricks instead of a
  tall brick. Several selected parts of the same size are split together.

Every entry names the resulting parts, so there is nothing to guess.

## When it is offered

- Only plain rectangular plates, bricks and tiles take part. They are listed in
  `artifacts/brickbuilder/src/features/editor/rectangular-parts.ts`. Printed,
  round or otherwise modified parts are never replaced.
- The drawn geometry must have the size that belongs to the part number.
- All parts must point in the same upward direction, lie on a common stud grid
  and fill a box completely, without gaps or overlaps (tolerance 0.5 LDU). The
  whole group may be rotated or tilted.
- Merging needs parts of the same color. Plates and bricks can be mixed; tiles
  only fit together with tiles.

The app does not check whether the new part was produced in that color.

## What is kept

Place, direction and color stay the same. New parts take over the group of the
replaced ones and their instruction step; a merged part belongs to the earliest
step. Pieces of an inventory become available again, and saved joints of
replaced parts are removed. Locked groups cannot be changed. Each merge or split
is one undo step.

Missing geometry is loaded like in the parts catalog, offline parts first. The
selection is checked again afterwards, and closing the menu stops the change.
