# Submodel visibility

Large Studio/MPD models are built from placed submodels. The **Submodels** button
(next to the edge toggle in the canvas header) lets you temporarily hide placed
submodels to reach parts inside the model.

## Availability
- Shown in the main editor in View, Build and Select modes, only when the imported
  model contains at least one placed submodel (nested placements included; the root
  model and `.dat` part geometry are never listed).
- Not shown in Delete mode or while instructions are open.

## Panel
- Uses the fine-positioning panel style: draggable, touch-scrollable, closes with the
  close button, a tap outside, or Android back.
- Each row shows a real software-rendered preview of exactly that placement's parts
  (rendered lazily for visible rows only through the shared bounded thumbnail queue,
  cancelled on close/unmount; explicit "Rendering" and retryable failure states),
  the submodel name, "Placement n of m" for repeated submodels, the parent submodel
  for nested placements, part count and a Visible/Hidden state.
- Eye buttons toggle one placement in every supported mode. **Show all** restores
  everything. A badge on the toggle counts hidden placements.
- Checkboxes and bulk visibility buttons appear only in Select mode. Checking a row
  adds every part in that placement (including nested parts) to the actual editor
  selection; unchecking removes those parts and preserves unrelated selections.
  Partial selections show an indeterminate checkbox. Checking a hidden placement
  reveals it and any hidden ancestors so the selection is visible. Checkbox states
  also follow selections made in the canvas or other selection menus.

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
