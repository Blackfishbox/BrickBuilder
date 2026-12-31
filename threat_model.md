# Threat Model

## Project Overview

BrickBuilder is a local-first 3D brick editor and installable PWA (English and German UI),
built with pnpm workspaces, TypeScript, React, Vite, and Three.js. Project data lives in the
browser via Dexie/IndexedDB; there is no server-side user account system. An optional,
read-only Express API (`artifacts/api-server`, mounted at `/api`) resolves public LDraw
part files and catalog snapshots. PostgreSQL/Drizzle support is optional and not a
frontend requirement.

## Assets

- **Local project data** — user models stored in the browser's IndexedDB. Never leaves
  the device unless the user explicitly exports. No server-side copy.
- **Pinned LDraw archive & catalog snapshots** — public, verified, integrity-checked
  content served by the optional API. Public data, not confidential.
- **Replit-managed GCS credentials** — the API reads snapshots from object storage using
  Replit workload identity (external_account via loopback token URL); no long-lived key
  in source.

There are no user credentials, sessions, passwords, PII stores, or payment data held by
the server. RevenueCat integration uses a *public* Android SDK key (safe to ship client-side).

## Trust Boundaries

- **Browser ↔ optional API (`/api`)** — the only server trust boundary. The API is
  unauthenticated by design and strictly read-only (no writes, no uploads, no user data).
- **API ↔ Google Cloud Storage** — server downloads integrity-pinned snapshots only.
- **API ↔ LDraw upstream** — live fetch is disabled in favor of a pinned approved archive;
  when used, the source URL is fixed and redirects are rejected.

## Scan Anchors

- Production server entry points: `artifacts/api-server/src/routes/{ldraw,catalog,health}.ts`.
- Highest-risk code: path handling in `lib/ldraw-source/src/index.ts` (`normalizeReference`/
  `normalizePath`), archive restore `artifacts/api-server/src/lib/ldraw-archive.ts`, and
  `ldraw-provider.ts`.
- Public surfaces: all `/api` routes (unauthenticated, read-only public data).
- Dev-only / ignore unless proven reachable: `artifacts/mockup-sandbox` (design canvas,
  `/__mockup`), `*.test.ts` / `*.test.mjs` files.

## Threat Categories

### Tampering / Information Disclosure (path traversal, SSRF)

LDraw path inputs are validated by `normalizeReference` with a strict allowlist regex
(`^[a-z0-9_-]+(?:/[a-z0-9_-]+)*\.dat$`), making `..` traversal impossible. The archive
provider additionally requires the path to be a key in a signed manifest, resolves the
real path and checks it stays under the archive root, and verifies the file's SHA-256.
Archive restore defends against zip-slip (normalized path must equal the record path,
`flag:"wx"` exclusive writes, size/record budgets). Live upstream fetch uses a fixed
source URL with `redirect:"error"` and byte/time limits, preventing SSRF. These paths are
strongly defended and were not found exploitable.

### Spoofing / Elevation of Privilege

The API holds no authenticated state and performs no privileged mutations, so there is no
auth boundary to bypass and no role escalation surface. CORS is permissive (`cors()`) but
only on public read-only endpoints that carry no credentials; the `/ldraw/file` route
further restricts cross-site access to an explicit origin allowlist.

### Denial of Service

Resolver concurrency caps, negative-result caching, live-request budgets, cooldowns, and
strict size/record limits on archive restore and uploads bound resource usage.
