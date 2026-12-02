# Missing geometry resolver verification

## Sources and exact-byte transport

The approved source is the official LDraw library, with separately checked
CC BY 4.0/dual CC BY 2.0 and 4.0 headers (choosing 4.0), or CC0 headers.
Authors, original comments and source bytes remain unchanged. Required legal
texts are included. No Studio private resource archive, catalog-picture mesh
or inferred BrickLink equivalence is used.

The explicitly downloaded official complete archive used for this verification
had SHA-256:

```text
023083918da2d3697c794fb4267975509584f3611b993095874206a803fa610f
```

It supplied 37,153 selected geometry/legal files, about 500 MiB expanded on the
server. None of this archive is committed or sent wholesale to a phone.
This is a source snapshot identity, not an upstream cryptographic signature.

An actual request through the HTTPS development preview to
`/api/ldraw/file?path=parts%2F3004.dat` returned **670 bytes** without a
`Content-Encoding` transformation. Both response bytes and approved raw file
had SHA-256:

```text
e1caee3b32175393c9d6ea176a47f8869173a01d03a451e1cfe10d09167c0203
```

Traversal returned HTTP 400; a cross-site browser request returned HTTP 403.
Standalone provider tests additionally verify bounded concurrency, negative
caching, 404/429/Retry-After, oversized data, timeouts, rejected licenses and
changed archive bytes. Client tests cover recursive compilation, normalized
duplicate instances, primitive fallback, cycles, missing dependencies,
unsupported licenses, malformed data, exact BOM/CRLF hashes, cancellation and
retry, quota failure, saved-model reopening, JSON metadata roundtrip and reuse
on later imports without an API.

## Private encrypted reference measurement

The local optional regression uses the private original upload only when
present; it never ships that file. It uses the approved archive's actual raw
bytes through the same client response-validation contract. Actual proxy-byte
transport was checked separately above.

| Measurement | Result |
| --- | ---: |
| External type-1 instances parsed | 8,590 |
| Distinct external references | 517 |
| References covered by bundled snapshot alone | 54 |
| References with complete compilable graphs after resolution | 487 |
| Renderable instances after resolution | 8,536 |
| Remaining distinct references | 30 |
| Remaining instances | 54 |
| Geometry resources retained in the model | 1,313 |

The test verifies the exact original upload SHA-256 is unchanged and saves/
reopens the result with networking disabled. Availability is measured after
recursive graph collection and compilation for effective colors, not by file
existence or successful HTTP status.

The 30 unavailable original references and instance counts:

```text
bl_85984pb176.dat (1)   85984pb127.dat (1)      93592.dat (1)
973pb3863.dat (1)      bl_3626cpb2914.dat (1)  4079b.dat (10)
25269pb003.dat (4)     bl_14718pb059.dat (1)   bl_69729pb067.dat (2)
bl_14769pb570.dat (1)  3626cpb1567.dat (1)     3626cpb0852.dat (1)
25379.dat (1)         2436c.dat (3)           14769pb244.dat (1)
bl_973pb4540.dat (1)   973pb3540.dat (1)       bl_3626cpb1966.dat (1)
36036pb05.dat (1)     973pb0322.dat (1)       bl_3626cpb2537.dat (1)
29685pb01.dat (1)     bl_69729pb065.dat (1)   bl_69729pb066.dat (1)
bl_973pb4947.dat (1)   62821b.dat (1)          731c03.dat (2)
41837-1.dat (2)       softaxleendtip.dat (8)  98138pb085.dat (1)
```

These names are preserved **model references**, not asserted BrickLink catalog
IDs. An unavailable alias or printed variation is not replaced with a guessed
base part. Other approved libraries or explicit mapping evidence could be
considered separately; this measurement does not claim universal compatibility.
Inline triangle-only flexible submodels remain source-only and out of scope.

## Reproduce

The mobile browser pass used a small self-authored fixture with `6111.dat`
and a nonexistent reference. It confirmed visible real geometry, German
missing-reference counts, cancellation/retry and closing during a delayed
request, preservation of the original saved builder project, no resolver calls
when reopening a saved import with the API blocked, and no API calls on a
subsequent cached-only import. Portrait 402×874 and landscape 874×402 had no
horizontal overflow. Quota rollback is covered by the standalone suite rather
than fault injection in the browser. Whole-app installed offline operation was
not tested by this development-workflow pass.

Verification passed: 51 frontend tests, five provider tests, workspace type
checking and the production PWA build. The existing approximately 536 kB
uncompressed Three.js chunk still produces Vite's size advisory.

```sh
pnpm --filter @workspace/api-server test
pnpm --filter @workspace/brickbuilder-mobile test
pnpm run typecheck
PORT=4173 BASE_PATH=/ pnpm --filter @workspace/brickbuilder-mobile build
```

The reference case skips if either private model or locally approved archive
is absent. Independent synthetic cases always run. The editor can be hosted
statically without a resolver; use the optional setup in
[the hosting guide](../../../../docs/setup-and-hosting.md#optional-ldraw-resolver)
to resolve new missing files.

Physical Android/GPU acceptance and a full installed-PWA airplane-mode test
are not established by these standalone checks.

## Additional exact printed-part evidence

The reviewed model references were checked against the same pinned official
LDraw archive and Rebrickable catalog snapshot; IDs were not derived by
stripping print suffixes. One additional exact printed geometry is supported:

| BrickLink reference | Official LDraw geometry | Rebrickable catalog evidence |
| --- | --- | --- |
| `973pb0322` | `parts/973p9y.dat` | `973pb0322,BL,973pb0322,True,True` |

The LDraw file's original keyword is
`0 !KEYWORDS Bricklink 973pb0322, Set 10158`. The pinned catalog maps that
BrickLink ID to the single Rebrickable part `973pb0322`; this snapshot has no
`LD` row for it, so the association is retained specifically as the
LDraw-keyword-to-BrickLink-to-Rebrickable evidence chain, not misreported as
an LDraw catalog row. The official file is by Evert-Jan Boer [ejboer], licensed
under CC BY 4.0, at
https://library.ldraw.org/library/official/parts/973p9y.dat. Its SHA-256 is
`8d57bf33e0874d936590e4d7a41b8decc765d367c8c0b25fb36d65bd2e2e57ff`.

The recursive geometry closure contains 12 official files, all present in the
pinned archive and individually licensed CC BY 4.0. Each listed SHA-256 is
covered by that archive's file manifest; each file retains its own author and
license header:

```text
parts/973p9y.dat       8d57bf33e0874d936590e4d7a41b8decc765d367c8c0b25fb36d65bd2e2e57ff
parts/s/973s01.dat     691c745be6e434210109e13fc2877c847a90a3c1bd767a6e8b77cd5a9a67754b
p/1-4cyli.dat          5a7168952a5a3570327873b9a5802fa7b3be40967ab78c03b6a2bfd4419a1f10
p/3-4cyli.dat          4a54732476cf4eaad2c9f7b40a3cef24db025132004328e4e84c0666cd217533
p/4-4cyli.dat          4a742c2765b6ebf98245baaf8a160a4ff587fc93d36c8ee2b9074712a2f968c4
p/4-4cylo.dat          d6ca97ee2e75918b3309a5c88aafcd2455b3a316f7cef8963517c19f1d86b38f
p/4-4disc.dat          a00b5547776f61a7389d303616987c76b3c4de86ad8ec32f22857e1bd5e5e40f
p/4-4edge.dat          54a52196e421fd1717d291ff52ea57553b1fb238907c1678cc1f1a84c698b1da
p/4-4ndis.dat          21202dc15823f4336bc2544244d0b539b76745c89f7a59ad18cdd03ad45cc543
p/rect.dat             ffeb2dd3d9b83c38841f18f1f74800fbba9e90c5fb6badfff2a795f08a96cb71
p/rect2p.dat           faac2b36241a9de0c0108471e59c45734df6c79813332d9cacf97f6391886acc
p/tri3a4.dat           8c1cf47d85e2d2b429c0ac404108a9e91048fe7c9501b527dda55e75ad11bc4e
```

Other print-like references were not inferred from a shared base shape. For
example, the official `14718p01.dat` and `69729p00.dat` identify different
BrickLink prints than `14718pb059` and `69729pb067`; the snapshot therefore
does not justify substituting those files. The exact printed-geometry lookup
uses six explicit reviewed entries. When an entry is available it is attempted
before any separate generic base-shape fallback.

## Persistent resolver source verification

The API defaults to the explicitly pinned official archive in App Storage,
not the bounded live-file source. The archive identity remains the SHA-256
documented above. Its compressed transport bundle has SHA-256:

```text
5cd6248dcad355758dae965eecd3c54af2ca6726b6dbd3d7c9f3580663fedd0b
```

A clean API startup restored the bundle from App Storage without a local
archive override. The API reported archive mode ready. Through the HTTPS
development preview, **130 distinct licensed part requests** then returned
HTTP 200: 1,228,012 bytes in total, with every response identical to the
approved raw file, matching `X-LDraw-SHA256` and the pinned archive
`X-LDraw-Snapshot`. This exceeds the live provider's 120-request hourly budget
without contacting the live source. A deliberately absent reference returned
HTTP 404 with an archive-specific message, not a live fallback.

Eight API tests passed, including atomic restoration, restart reuse without
downloading, interrupted-download recovery, rejection of corrupt/incomplete/
duplicate/traversing/wrong-identity bundles, and per-request rejection of
subsequently changed local bytes. API type checking and production bundling
also passed.

These checks establish the archive-backed development route and restore path;
they do not establish production deployment, physical Android performance,
installed-PWA offline acceptance, or broader Studio compatibility.
