# Display menu

**Display** (**Anzeige**) at the lower left of the 3D view holds the settings
for what the view shows:

- **Edges** (**Kanten**): off, thin black or thin white edges on the parts. The
  choice is remembered on the device.
- **Collisions** (**Kollisionen**) and **Floating parts** (**Schwebende Teile**):
  the two warnings, see below and [collision checks](collision-diagnostics.md).
- Connections, only in Build and Select mode.
- Rotation handles, only in Select mode and off by default.

On phones held sideways the entries are in two columns.

Undo and redo are next to each other above the 3D view on every screen size and
work in every mode, also in View mode.

# Buttons on the 3D view

Every button carries its name below the symbol:

- **Select** (**Auswählen**), Build mode: select a part right after placing it.
- **Rotate** (**Drehen**), Build mode: turns the part to be placed by 90°
  clockwise. The rotation shows in the preview and stays for the next parts until
  another project is opened.
- **Area** (**Bereich**), Select mode: rectangle or lasso; the button beside it
  replaces, extends or reduces the selection.
- **List** (**Liste**) opens the multi-selection, **Several** (**Mehrere**) adds
  parts by tapping them.
- **Groups** (**Gruppen**): see [groups](submodel-visibility.md).
- **Tap** (**Antippen**), View mode: a tap selects a part.
- **Fit** (**Alles**) shows the selected parts or the whole model.

The buttons stay where they are and keep working while a panel is open. On phones
the multi-selection, the groups and the flex tool end above them; only upright
screens lower than 700 px are too small for that, and there the panel covers them.
The number of verified connections stands in small print above the buttons.

The multi-selection list follows the 3D view: opening it, tapping a part or
selecting an area scrolls to the first newly selected part. Ticking a row does not
move the list. A tap beside the model closes it and keeps the selection.

Notes about placeholders, floating and colliding parts stand below each other at the
upper left of the 3D view and leave the upper right corner to the button for the
viewing direction. **Show** (**Zeigen**) selects an affected part and moves the view to
it; with several, arrows lead to the next one.

Each project opens with the viewing direction, zoom and mode it was left with. This
is kept in the local storage of the device for the 20 projects opened last and is
not part of the project or its exports.

On screens up to 560 px wide, appearance, sound and language are behind the gear in
the top bar, which leaves the room to the project name.

Touch and pen taps that miss every part take the closest one within about 16 px
in Select, Delete, color and tap-to-select mode and in the instructions. Exact
hits always win, and the mouse stays exact.

# Floating-part warnings

Floating-part diagnostics are off by default. Enable them using
**Floating parts** (**Schwebende Teile**) in the **Display** menu. While
enabled, the view outlines possibly floating parts in red and shows their total
count. Switching them off clears warnings and markers and skips the contact
analysis. The toggle is off again after the app is restarted. Markers remain
visible when connection markers are switched off and never intercept gestures.
Changes, deletion, undo and redo recompute support from the committed model.

Support propagates through touching geometric bounds to the visible ground,
including sideways attachments. Entire disconnected assemblies are reported.
Imported models retain their original coordinate system and visible ground.
Spatial buckets keep ordinary large models from requiring all-pairs checks.

This is a conservative contact diagnostic, not a physics simulation or proof
of LEGO connectivity. Rotated or irregular parts can have touching bounding
boxes without actual surface contact; those cases may not be reported.
Missing/unresolved geometry is excluded and remains covered by import warnings.
The warning reflects the committed placement rather than a temporary drag preview.

# Editing LDraw models

The part picker shows only the installed LDraw library. There is no separate
three-brick demonstration palette. Every catalog item can be selected for
placement; its actual licensed geometry must resolve successfully first.
Missing geometry is reported by part number instead of replaced by a fabricated
brick. The bundled packages work offline; other parts need their geometry cached
once before working offline.

## Touch workflow

1. Import an IO, LDR or MPD model, then create the local project.
2. The selection tool is activated automatically. Tap a visible individual part.
   Its LDraw number appears in the selection toolbar and its geometry is
   highlighted. Repeated copies of the same part have distinct selection IDs.
3. Change the color, rotate or tilt, drag horizontally on the construction
   plane, or delete the selected instance. Imported source transforms and pivots
   are preserved; movement snaps to half-stud X/Z increments.
4. Undo and redo apply to imported instances as well as legacy saved bricks.
   Changes are saved automatically to IndexedDB shortly after edits. Use the
   project export action when you need a separate backup file. If saving fails, a
   notice above the model offers to try again or to save a JSON backup.
   Projects that were never named, built on or given a parts list disappear from
   the project list as soon as another project is opened.
5. Open **Parts** (**Teile**), choose a library part, and tap the construction
   surface to place the resolved LDraw geometry in the active color.

Use **Fine positioning** (**Feinjustierung**) in the selection controls for six
world-axis adjustments (X−/X+, Z−/Z+, Y−/Y+). The step is chosen above the arrows
and remembered on the device: **Fine** (1 LDU, 0.4 mm, without grid rounding),
**½ stud** (up and down by one plate) or **1 stud** (up and down by one brick).
Holding an arrow keeps moving the part; the whole movement is one undo step. There
is no magnetic snapping. The existing height buttons move by one plate height. Manual movement is limited by the part's
transformed bottom surface at the visible construction ground, including rotated
parts and models with negative original LDraw coordinates.

**Rotate** (**Drehen**) opens rotation and tilt. The two 90° buttons turn the part
further to the left or right from its current angle; the slider sets any angle.

**Copy** (**Kopieren**) duplicates the selected parts and selects the copies.

## Groups

The row of buttons in the 3D view offers a **Groups** (**Gruppen**) panel as soon as the
project has parts or groups. It hides or shows placements in the view only; see [submodel-visibility.md](submodel-visibility.md).

## Standard camera views

The compass control appears only in **View** (**Ansicht**) mode. Open it to use the top,
front, side or isometric view, or tap the X/Y/Z axis indicator to align the
camera. The camera-view panel can be moved by its drag handle, like the fine
positioning panel. Changing a standard view changes only the camera direction;
it preserves the current target and zoom and does not modify model geometry.

Hardware-accelerated views raycast the original instance IDs. The reduced
software compatibility view picks the actual sampled triangles and highlights
the selected part's visible triangles. Software detail reduction remains
explicit: geometry not displayed in that preview cannot be picked by touching
an invisible surface.

## Data safety and export boundaries

- Edits use immutable instance snapshots. Original uploaded bytes, source text,
  sections and unknown source metadata remain unchanged inside the project.
- Late geometry acquisition enriches each historical snapshot independently.
  It cannot restore a deleted instance or replace its edited color/transform.
- Internal JSON preserves effective edits, original sources and the edited flag.
  Use it as the complete application project backup.
- LDR export writes current instance transforms and colors as a flat list;
  it does not embed custom geometry. An unchanged MPD retains its original text.
- Edited MPD and IO retain the source hierarchy and all embedded LDraw
  sections (including inline surfaces, custom geometry, comments and licenses).
  Reference-line occurrence paths distinguish repeated submodels. Only changed
  occurrences need new submodel variants; identical variants are shared.
  Effective colors and world transforms are converted back to local coordinates.
  Deletions affect only the selected occurrence. Added parts are written at root.
  Singular or unsafe inverse transforms (or otherwise unrepresentable inherited
  main colors) lift affected edited leaves to root
  instead of inventing a local transform; ancestor inline geometry stays intact.
  External library files are still library dependencies, not bundled snapshots.
- Old JSON projects without occurrence paths can export unambiguous source paths.
  Ambiguous repeated paths fail explicitly rather than guessing which occurrence
  was edited or deleted. Keep the JSON backup in that case.
- Unknown LDraw metadata is retained as text, **not semantically rewritten**.
  Commands tied to old indices, submodel names, textures or proprietary extensions
  may no longer apply after edits. IO now preserves unknown archive resources;
  superseded Studio model variants are retained as backups rather than active
  models. Edited instructions partition occurrence-specific submodel variants
  into explicit root steps, retaining world transforms, BFC and inline geometry
  once per source occurrence. Geometry without editable part IDs follows the
  earliest surviving descendant's step (or its parent's geometry owner).
  Singular-parent edits lift only affected leaves into their assigned root step.
  IO pages are regenerated, not a reproduction of Studio's original layout.
  Original bytes remain untouched in internal JSON. This is not a lossless
  Studio round trip; keep both backups. See
  [building instructions](../../../docs/building-instructions.md) for exact limits.
- Section/size limits and invalid occurrence identifiers fail explicitly.
  Synthetic regressions verify the export algorithm, not general Studio
  compatibility. Real-fixture checks only establish the specifically tested
  LDraw round trip; no claim is made that Studio opens these generated archives.
- Synthetic IO and MPD fixtures check occurrence-specific edits, effective
  transforms and reachable inline geometry after export. They do not establish
  compatibility with arbitrary Studio files or Studio itself.
- No proprietary Studio resources or source code are used.

## Verification

Automated regression tests cover individual-instance changes, source fidelity,
four-turn transform stability, undo/redo, IndexedDB and internal JSON round trips,
effective LDR/MPD/IO exports, repeated and nested submodels, occurrence-specific
variants, embedded geometry and metadata retention, late geometry enrichment, library placement,
geometry-buffer sharing, hardware instance bounds and software triangle picking.

Browser verification uses a small original arrangement referencing official
LDraw parts. Mobile browser emulation is not a physical Android-device test.
Real Android GPU and touch-device certification remain outstanding.
