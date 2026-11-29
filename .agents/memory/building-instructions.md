---
name: Building instruction compatibility
description: Data-preservation boundaries for editable IO instructions and generated Studio pages.
---

Construction-step membership belongs to individual part occurrences, not catalog
part numbers or shared submodel definitions.

**Why:** Moving a shared definition into another step would also move every
other occurrence of that submodel. Instruction editing must not duplicate or
remove model parts.

**How to apply:** Keep occurrence-specific assignments through local history,
autosave and JSON ID remapping. Preserve deliberate empty steps and warn when
Studio page indices cannot be matched to the resolved construction sequence.

An untouched IO remains byte-exact. Reordered instruction exports currently use
a flattened assembly root and simple regenerated pages. Superseded Studio
variants/layouts must be kept as backups, not left active beside an edited model.
Refuse hierarchy rewrites containing inline primitive surfaces instead of
silently dropping those surfaces.

**Why:** Studio archives can contain several different model representations.
Keeping stale active variants can reopen the old model, while flattening inline
geometry without an explicit transform-aware implementation loses geometry.

**How to apply:** Distinguish source preservation from editable compatibility.
Parser round trips do not establish that Studio reopens regenerated page layouts
correctly. Do not claim full Studio page-designer compatibility without actual
Studio validation.

Instruction PDF fallbacks must use complete real source triangles, not the
interactive viewer's sampled compatibility geometry.

**Why:** Sampling useful for touch interaction can remove visible surfaces from
a permanent building diagram. A valid PDF with incomplete images is misleading.

**How to apply:** Use explicit rendering budgets and fail visibly when exceeded.
Keep PDF verification separate from an injected-image unit test: verify at least
one actual downloaded PDF with embedded images and readable quantities.

Do not add a color legend to the instruction view or its PDF unless requested.

**Why:** The user explicitly objected to the unsolicited turquoise/grey legend
and asked for its complete removal.

**How to apply:** Keep the highlight control, but do not replace the removed
legend with another explanatory color legend while changing presentation.

Instruction PDF headings show only the step number without punctuation or names.
Offer the Studio-layout PDF export when an imported IO has at least one
instruction step on a Studio page, including one-step-per-page layouts.

**Why:** The user asked to omit step names from both PDF exports and hide the
Studio export for files with no usable Studio steps. Single-step pages are still
valid Studio instructions and must not hide the export.

**How to apply:** Keep the normal and Studio PDF headings numeric-only and omit
step names from the editor UI. Base Studio export visibility on whether any
imported Studio page contains at least one step.

Instruction model images must preserve small LDraw details at their printed size:
use the same elevated default angle as the interactive instruction view, visible
print-scale edge widths, and lossless image encoding.

**Why:** The generated PDF used a lower camera angle, one-pixel same-color edge
strips, and lossy JPEG; studs and part contours became indistinct on paper and
mobile previews despite a large embedded image.

**How to apply:** Keep camera defaults synchronized with the instruction viewer,
test print-scale edge widths, and retain PNG output for model images in both PDF
export modes.

Keep the original edge appearance in the builder, instructions and PDFs.
Do not automatically switch black and very dark parts to white edges.

**Why:** The user explicitly rejected the white-edge appearance and requested
its selective removal while preserving automatic axle measuring references.

**How to apply:** Preserve solid part colors and opacity; edge styling must not
make surfaces transparent or turn the thick-edge option into selection outlines.

Studio page coordinates labelled “Pixels” use 72 units per inch, not CSS's 96.
Source camera orbits must preserve their continuous up vector through poles;
the source and local rendering conventions also differ in handedness.

**Why:** A paired Studio PDF and IO fixture demonstrated a 25% page-size error
and upside-down underside views when the orbit used a fixed positive-Y up.

**How to apply:** Compare both ordinary and underside source views whenever
changing Studio camera conversion. Apply the same transformation to highlights
and diagram arrows. Do not infer main-step numbering from serialized indices:
callout steps belong to their own numbering sequence.

Studio serializes a reused submodel definition only once, while BrickBuilder
must retain separate build assignments for every placed occurrence.

**Why:** Treating Studio's serialized indices as positions in the expanded
occurrence list shifts later pages after a reused submodel. An isolated assembly
also looks wrong if it inherits previously built siblings or its mounting tilt.

**How to apply:** Match native page steps to definition-level source indices,
but retain occurrence-specific membership. Render an assembly's steps in that
assembly's coordinate frame and include only its already-built descendants;
switch back to the parent frame when the assembly is mounted. Verify pages
after repeated submodels as well as early pages.

Studio's instruction numbering describes the original model definitions, not
every section added to make render geometry self-contained. Do not split a
parent step merely because it mixes direct parts with a submodel.

**Why:** Private paired exports showed two independent sources of index drift:
invented parent boundaries and expanded CustomParts assemblies being counted
as instructional submodels. Correct geometry alone did not prevent late pages
from showing an unrelated small assembly. Callout-only steps are also part of
the serialized sequence even when absent from the main page slots.

**How to apply:** Treat the original archive's model definitions as the authority
for source-step identity, including when repairing untouched saved projects.
Keep imported compound-part descendants in their parent's source step. Compare
a late full-model page, not only early isolated steps, after numbering changes.

Studio annotations use several coordinate systems within the same page.

**Why:** Paired native exports established that standalone arrows are centered
with Y upwards; text uses normalized anchors but millimeter box dimensions.
Model-space annotations left in LDU could make an otherwise complete step
nearly invisible when included in automatic model framing.

**How to apply:** Convert annotations independently from geometry, frame visible
surfaces rather than stale off-frame arrows, and retain source text such as
assembly multipliers and both-side instructions. Check placement against a
native PDF rather than assuming all Rect and PointList values use page units.

Saved buffer-exchange arrows belong to an exploded part state, not to the
assembled model diagram. A callout leader must follow the fitted assembly, not
an unchanged source-screen position.

**Why:** Native Studio omitted cached displacement arrows that appeared as
isolated red/black lines in BrickBuilder. Source callout endpoints also pointed
into empty space after the model was fitted and mirrored.

**How to apply:** Do not draw a targeted displacement arrow without applying
its corresponding exploded state. Project callout targets through the actual
rendered geometry and preserve right-angle leaders. Size-guide anchors are
relative to the printable page even when nested under a slot; their dimensions
remain millimeters. Length/name labels are a valid fallback, but never label a
fitted thumbnail as a physical 1:1 reference.

Axle measuring references must be automatic even when the original Studio
layout contains none. Keep a nominal Technic length distinct from a real
physical outline, especially for stops and half-lengths.

**Why:** The user explicitly requested measuring aids for all axles after
finding a missing guide in both BrickBuilder's PDF and the native Studio PDF.
Native Studio's lack of a guide is not a reason to omit one.

**How to apply:** Preserve the existing fixed Studio page layout and numbering;
use an appendix for additional physical references when the layout has no safe
space. Retain page/step associations and print/control-measurement instructions.
