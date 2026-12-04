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
contains confirmed collisions and intrinsically ambiguous pairs.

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

Worker snapshots retain source licensing so authoritative embedded meshes do not
receive a library-only coordinate conversion. Raw archives and source geometry
remain unchanged.

Synthetic tests cover complete initial coverage, local updates, deletion,
restoration, old/new neighborhoods, large spatial entries, cancellation,
worker reuse, stale messages, dependency changes and project isolation.
