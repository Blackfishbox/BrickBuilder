# Groups and submodels

Large Studio/MPD models are built from placed submodels. The app calls them
**groups** (**Gruppen**) everywhere; this page uses the file format term. The **Groups** button
(inside the 3D view in the same row as connection, collision and floating warnings, also available
without a selection) lets you temporarily hide placed
submodels to reach parts inside the model.

## Availability
- On Android, the menu and its preview, selection, visibility and isolation
  functions require the existing one-time Premium entitlement. Without it, the
  same button is marked Premium and opens purchase/restore instead of the list.
  The PWA stays free. Models still import with their original submodel structure,
  and existing project/instruction content is never removed or flattened.
- Access is rechecked in selection and visibility handlers. If ownership is lost,
  the panel closes and all parts become visible. Confirmed purchase/restoration
  returns to the menu when the purchase dialog is closed.
- Shown in the main editor in View, Build and Select modes as soon as the project
  has parts or groups. Imported placed submodels appear as groups (nested placements
  included; the root model and `.dat` part geometry are never listed).
- Not shown in Delete mode or while instructions are open.
- The toggle stays in that 3D-view overlay row at every screen width, never in the
  canvas header, sidebar or fine-adjustment row. In View mode it sits beside the
  tap-to-select toggle, since diagnostic warnings are not shown there.

## Panel
- Uses the fine-positioning panel style: draggable, touch-scrollable, closes with the
  close button, a tap outside, or Android back. The buttons for selecting an area,
  tapping several parts and fitting the view keep it open.
- Close and drag controls occupy separate 44-pixel columns in the fixed header.
  The summary and bulk actions, including **Show all**, also stay fixed; only the
  submodel list scrolls.
- The panel is portaled outside the canvas at every screen width to avoid clipping
  beneath the app toolbar. On phones it ends above the buttons of the 3D view.
- Each row shows a real software-rendered preview of exactly that placement's parts
  (rendered lazily for visible rows only through the shared bounded thumbnail queue,
  cancelled on close/unmount; explicit "Rendering" and retryable failure states),
  the submodel name, "Placement n of m" for repeated submodels, the parent submodel
  for nested placements, the part count and, if it applies, that it is hidden. The
  eye button always stays visible.
- A tap on the text opens the buttons **Only this**, **Lock** and **Edit** for that
  placement and closes those of the other rows. A single group shows them right away.
- **Hide** and **Show** toggle one placement in every supported mode. **Show all** restores
  everything. A badge on the toggle counts hidden placements.
- **Only this** shows only that exact placement and its descendants.
  All other parts, including root-level parts and locally added bricks, are hidden.
  It replaces previous visibility choices; **Show all** clears both isolation and
  ordinary hidden states. Geometry, camera and saved project data stay unchanged.
- Long names are ellipsized (full name available as a tooltip); parent names wrap.
  The panel is width-constrained and horizontal scrolling is disabled.
- Preview images have transparent backgrounds so the shared light/dark panel
  surface remains visible without recoloring the model. Instruction previews and
  exports keep their existing opaque backgrounds.
- Checkboxes and bulk visibility buttons appear only in Select mode. Checking a row
  adds every part in that placement (including nested parts) to the actual editor
  selection; unchecking removes those parts and preserves unrelated selections.
  Partial selections show an indeterminate checkbox. Checking a hidden placement
  reveals it and any hidden ancestors so the selection is visible. Checkbox states
  also follow selections made in the canvas or other selection menus.

## Own submodels, renaming, nesting and locks
- Selected parts can be turned into a new submodel, in built and imported projects.
  Fully selected submodels become children of the new one.
- Submodels can be renamed, moved into another one (no cycles, 48 levels at most),
  extended or reduced by the selection, and ungrouped without deleting parts.
- A locked submodel and its descendants reject moving, rotating, recoloring,
  deleting and structural changes. Unlocking is required first. Undo and redo
  remain available. Locks are not enforced without access to this menu.
- Groups are stored in the project and JSON backups and are undoable. Until the
  first change, imported submodels are derived from the source. Duplicated or newly
  added parts are not members automatically after that.
- MPD and IO exports write own or changed submodels, with parts at their current
  positions and instruction steps at root level. A submodel split across steps
  becomes one section per step. IO then gets a newly generated instruction
  layout (the original is kept as a backup). Empty submodels and locks are not
  exported; LDR stays flat. Unchanged structures keep the previous export path.

## Semantics
- View-local only: never saved, reset on project switch, preserved across mode changes.
- Hidden parts stay in the source, project, instructions and model exports.
  View-image exports reflect the currently displayed model.
- Hiding a parent also hides its nested placements. Their eye controls remain
  disabled until the parent is shown again; **Show all** clears all hidden states.
- The canvas receives `hiddenIds` (part occurrence IDs). WebGL collapses each hidden
  instance's face and edge slots (`InstanceIndex.hide`) without touching record
  bounds, so placement, floor centering and the camera never change. The software
  renderer skips hidden triangles and edge records. Hidden parts are excluded from
  picking, and selection/collision/floating overlays for them are suppressed.
  Diagnostics still compute over the whole model.
- Selected parts that become hidden are deselected and removed from multi-selection;
  the multi-selection list omits hidden parts.
