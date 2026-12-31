# Collision diagnostics

The optional collision overlay checks the entire current model when first
enabled. Spatial bounds exclude parts that cannot intersect; every remaining
candidate pair receives the same geometry test it would receive in isolation.
There is no shared model-wide work allowance that makes later pairs silently
uncheckable. Diagnostic shape preparation is not subject to the face/work caps
used by interactive placement. Placement and automatic lifting retain their
separate conservative, bounded behavior.

## Local updates

A checker belongs to one open project and keeps a persistent background worker.
The worker retains completed pair results and uses a spatial cell index to find
neighbors. Identifying changes and maintaining broad-phase bounds are linear
metadata work, not a full repeat of the model's geometric collision queries.

- Adding or restoring a part checks its current overlapping neighbors.
- Moving, rotating or tilting a part invalidates its old pair results and tests
  its new neighbors. The old neighbors retain results involving other parts.
- Deleting a part removes only its pair results. It does not clear unrelated
  warnings or recheck unchanged neighbors against one another.
- Group edits deduplicate pairs with two changed endpoints.
- Color-only changes do not rerun physical geometry tests.
- Geometry dependencies, fallback mappings and IO/LDraw source conventions are
  part of the change signature. Acquiring missing geometry invalidates affected
  occurrences, not every unrelated part.
- A project change disposes the old checker; equal IDs in another project cannot
  inherit stale results.

Clear pairs need no retained graph record: unchanged endpoints cannot produce a
new collision without a changed input signature. The retained sparse graph
contains confirmed collisions and intrinsically ambiguous pairs. Results are also
reused for repeated pairs of the same geometry in the same relative pose.

## Order independence

Every relative pose is first judged on its own. Whole groups of parts are often
displaced together, so pairs that remain open then try the movements that freed
other pairs of the project. The result therefore does not depend on the order in
which pairs are examined, nor on the number of threads.

## Memory and helper threads

The check must also work on phones and tablets with little memory:

- Faces, volume hierarchies and occupied grid cells are stored in compact numeric
  buffers instead of one object per vertex, face or cell.
- Transformed faces are computed for the leaf being compared and not retained.
- Rays, probes and intersections reuse their working objects.

Two helper threads share the first check of a large model only on desktops with
at least four cores and at least 8 GB of reported memory. Each helper prepares
its own geometry, so phones, tablets and devices with little or unknown memory
always use one thread. Helpers start on demand and end with the check; if one
fails, the remaining threads take over its work.

## Stored results

Completed results are stored per project in IndexedDB, so that reopening a project
only has to examine what changed. They contain part IDs, content hashes, bounds and
pair results, but no geometry. They are used only by the same build of the
checking code, which includes the connector data. They are deleted with their
project, count towards its displayed size, and are not part of backups.

## Progress, cancellation and uncertainty

The worker yields between queries and reports preparing/checking progress.
Edits cancel obsolete requests without losing the last completed transaction.
Request IDs prevent stale progress/results from updating the current view.
Project disposal terminates the worker, including any synchronous geometry work.

Uncertainty still exists for missing or malformed source geometry and genuinely
ambiguous open surfaces. It is not evidence of clearance or collision. The UI
shows this limitation even alongside confirmed collisions. Full candidate
coverage does not certify physical LEGO connection validity or simulate flexible
parts, tolerances or continuous motion.

Worker snapshots retain source licensing and review hashes so authoritative
embedded meshes do not receive a library-only coordinate conversion, and
reviewed connector evidence survives transport. Changes to those hashes
invalidate affected pair results even when mesh text is unchanged. Diagnostic
mating frames include any applied IO geometry-origin conversion. Raw archives
and source geometry remain unchanged.

Synthetic tests cover complete initial coverage, local updates, deletion,
restoration, old/new neighborhoods, large spatial entries, cancellation,
worker reuse, stale messages, dependency changes and project isolation.

## Building slack

Real builds and imported models contain small nominal overlaps: rounded
transforms, parts pressed together, or neighbors placed slightly too close. A
confirmed overlap is therefore reported only if it remains when one part is moved
by up to 0.6 mm (1.5 LDU). Deeper intersections are still collisions.

Open surfaces can leave clearance unproven after such a movement. If the evidence
of a collision disappears within the slack, the pair is reported as not clearly
checked instead of colliding.

## Contact and material evidence

A minimal reproduction uses original licensed 3003/3001 meshes stacked at
24 LDU, rotated together by Euler angles (0.31, 0.22, -0.24), with the resulting
Studio-style affine values rounded to four decimal places. Before the fix,
the direct diagnostic reported `overlap` for this legal connection.
The candidate bounds correctly overlap because they include stud engagement;
excluding that candidate would hide real penetrations too.

The defect was in the open-surface narrow phase. Vertex straddling was tested
against the existing world-space contact tolerance, but the intersection point
was tested against a dimensionless barycentric cutoff (`1e-6`). A long side
triangle could therefore cross that cutoff after rounding a touching underside
by less than the physical contact tolerance. It incorrectly established a
collision despite representing edge contact.

The diagnostic uses a 0.05-LDU serialization/contact tolerance, measured in
world-space distances rather than barycentric fractions. At a shallow crossing,
the edge margin is projected by the sine of the angle between the faces.

An open shell can contain cavity or internal surfaces: a transverse crossing
alone does not prove shared material. A diagnostic witness must be enclosed in
both directions along three independent rays and farther than 0.05 mm from
either body's surfaces. This provides a combined 0.1-mm allowance at nominal
contacts, rather than treating tiny representation slivers as solid collisions.
If material cannot be established, the pair remains uncertain, not certified
clear. Closed-solid tests retain their existing precision.

Actually engaged, compatible connector profiles define local insertion volumes
in which nominal geometry can intentionally intersect. Only those volumes are
exempt: all other material in the counterpart pair, and all third-party
obstacles, remain subject to collision checks. No entire connected pair is
exempted. These diagnostic rules are not selectable settings and do not change
interactive placement's conservative tolerances or work limits.

Regression fixtures cover all combinations of licensed 3001, 3003 and 3022
bricks/plates, straight, tilted and rounded. Each legal case is paired with a
0.02-LDU nominal contact sliver, a 0.5-LDU overlap within the building slack and a
2.5-LDU body penetration that must be reported. Pin, axle, clip and
hinge fixtures are also sent through the real worker message handler with
structured-cloned snapshots. Synthetic solid fixtures verify that penetration
outside a mating volume is still detected. Direct and worker results agree through
cold/warm checks, repeated occurrences, old/new neighborhoods, deletion and
restoration, including the distinct-part count. The canvas status regression
checks legal contact, penetration and return to legal contact.

Open meshes without positive material evidence remain `unknown`, not certified
clear. This correction does not reconstruct missing solids, certify arbitrary
Studio assemblies, simulate interference fits or prove every possible
containment inside a non-watertight mesh. No uploaded model was used as a public
fixture. Automated fixtures and desktop preview are not an on-device
verification of private assemblies on a physical device.

## Clearance for open surfaces

LDraw primitives such as studs and tubes are open where they rest on another
face, so most parts are not watertight. A pair is reported clear if either of
two successive methods can separate it:

1. Closed stand-ins: the planar rims of each open surface component are capped,
   keeping bores and cavities. Non-planar rims fall back to the convex hull.
2. Flooded material test, built only for pairs the first method cannot
   separate: empty grid cells reachable from outside a part are air, so cavities
   stay empty while attached studs count as material. It is refused for parts
   with an open edge at least one cell (normally 1 LDU) away from every other
   face, because the flood could enter a solid there. Engaged connector volumes
   are exempt, as they are for collision evidence.

Neither method can report a collision; that still requires positive evidence.
Parts with real slits or unsupported openings can remain unknown.

## Markings in the model

Affected parts are marked by the outline of their own geometry, not by a bounding
rectangle: orange for collisions, red for possibly floating parts and cyan for the
pair being inspected. While the camera moves, a simplified hull is drawn; exact
contours follow at rest. Rectangles remain only as a fallback for parts whose
geometry is unavailable.

## Inspecting the notice

The notice has the same draggable grip as the fine-position panel. Its pointer
and scroll interactions must not rotate or zoom the construction canvas.
Visible uncertainty buttons contain only the part number, with separate
occurrence IDs and accessible occurrence labels. Activating a button selects
that exact occurrence, clears additional selection and switches to selection
mode without invoking the delete tool. During collision inspection, imported
selection outlines are cyan so they remain distinguishable from orange warnings.
