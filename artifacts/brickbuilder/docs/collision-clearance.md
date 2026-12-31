# Collision clearance for imported geometry

LDraw models are not generally watertight CAD solids. Studs, underside tubes
and reinforcing ribs can be separate open primitives attached to a closed
body. A failure to establish watertight topology must not automatically turn
every ordinary connection into an inconclusive result.

## Diagnostic certificates

- Weld numerical primitive seams and match subdivided geometric edges for
  topology analysis only. Do not modify the original render geometry.
- Independently closed components retain their actual solid geometry,
  including cavities.
- An open component with planar, supporting boundary loops may use a convex
  outer cover to establish clearance. The cover may fill holes, so an
  intersection with it is **never** positive collision evidence.
- An unsupported component retains an uncertain bounding region. It prevents
  clearance where that region overlaps the other part, not at unrelated
  components elsewhere on the same part.
- Confirmed collisions still require evidence of shared material outside
  verified connector regions. Missing geometry and genuinely ambiguous
  intersections remain explicitly inconclusive.
- Contact tolerance must not merge distinct entry and exit ray hits.
- An overlap that disappears when one part moves by at most 0.6 mm (1.5 LDU) is
  building slack or an interference fit, not a reported collision.

Initial diagnostics cover the complete model in the worker. Subsequent edits
retain the existing local-neighborhood invalidation. Interactive placement
keeps its strict legacy topology and separate work allowance.

## Verification

The licensed contact tests cover bricks and plates, rigid rotations, rounded
Studio transforms, actual penetration, worker snapshots and incremental edits.
Synthetic tests cover cavities, containment, disconnected sheets, seam
subdivision, duplicates, missing faces and non-manifold junctions.

For an optional private model audit, set `BRICKBUILDER_COLLISION_IO` to an
explicit local path and run `collision-model-audit.test.ts`. The test skips
without that input. `BRICKBUILDER_BENCH_URL` may point to the development
preview to resolve additional official geometry. Set
`BRICKBUILDER_COLLISION_MAX_UNCERTAIN` for an explicit acceptance limit.
Source text and model names are never logged or included in public fixtures.
