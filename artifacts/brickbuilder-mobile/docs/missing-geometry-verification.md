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

## Verification scope

Synthetic client tests cover recursive compilation, duplicate instances,
primitive fallback, cycles, missing dependencies, unsupported licenses,
malformed data, exact BOM/CRLF hashes, cancellation and retry, quota failure,
saved-model reopening, JSON metadata round trips and cached imports without an
API. They verify supported data paths but do not establish universal Studio
compatibility or complete coverage of every printed variation.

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

```sh
pnpm --filter @workspace/api-server test
pnpm --filter @workspace/brickbuilder-mobile test
pnpm run typecheck
PORT=4173 BASE_PATH=/ pnpm --filter @workspace/brickbuilder-mobile build
```

The editor can be hosted statically without a resolver; use the optional setup in
[the hosting guide](../../../../docs/setup-and-hosting.md#optional-ldraw-resolver)
to resolve new missing files.

Physical Android/GPU acceptance and a full installed-PWA airplane-mode test
are not established by these standalone checks.

## Printed-part evidence

Printed geometry is used only when an explicit reviewed mapping and its
dependencies are available. The resolver does not infer a print mapping by
stripping suffixes or substitute an unverified base shape.

## Persistent resolver source verification

The API defaults to the explicitly pinned official archive in App Storage,
not the bounded live-file source. The archive identity remains the SHA-256
documented above. Its compressed transport bundle has SHA-256:

```text
5cd6248dcad355758dae965eecd3c54af2ca6726b6dbd3d7c9f3580663fedd0b
```

A clean API startup restored the bundle from App Storage without a local
archive override. Automated checks verify that archive-backed responses match
the approved raw files, carry the expected integrity headers, and return an
archive-specific 404 for missing references rather than silently falling back
to a live source.

Eight API tests passed, including atomic restoration, restart reuse without
downloading, interrupted-download recovery, rejection of corrupt/incomplete/
duplicate/traversing/wrong-identity bundles, and per-request rejection of
subsequently changed local bytes. API type checking and production bundling
also passed.

These checks establish the archive-backed development route and restore path;
they do not establish production deployment, physical Android performance,
installed-PWA offline acceptance, or broader Studio compatibility.
