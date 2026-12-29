# Mimikyu Implementation State

**Last updated:** 2026-12-29
**Owner:** OpenCode session
**Purpose:** Handoff state for future agents continuing the implementation.

## Product decision

Mimikyu is a Caido plugin with exactly one execution engine: local Node.js
browser TLS/HTTP2 impersonation through `impers` and libcurl-impersonate. It
implements the useful behavior of TLS-Fingerprint-Bypass without Python,
FastAPI, a virtual environment, Docker, or Chrome.

The former persistent Browser engine and its Docker-managed/external-CDP modes
were removed by operator decision on 2026-12-29. Do not reintroduce alternate
browser transports. Each impersonated request is sent exactly once; the
reference Burp handler's double-send/cache response-replacement design is
explicitly rejected.

New and migrated settings contain only impersonation and upload fields. The
Caido backend always starts a local agent on an ephemeral loopback port with a
random per-process token. No external agent host, port, token, CDP endpoint, or
Chrome cookie mode is configurable.

## Current architecture

```text
Caido Upstream rule
  -> backend upstream hook
  -> authenticated loopback HTTP relay
  -> global asynchronous impers.Session
  -> libcurl-impersonate
  -> target
```

The native library is validated during startup. The agent emits no `ready`
event and exits unsuccessfully if only ordinary libcurl is available. Requests
never fall back to Caido's direct transport.

The session remains alive for the agent lifetime and closes during shutdown.
Responses are buffered and serialized through the local HTTP/1.1 relay. Request
and response bytes and duplicate response headers are preserved; decoded
content-length is recalculated. WebSocket upgrades return `501`.

## Implemented components

- `packages/backend`: local agent lifecycle, settings persistence, fail-closed
  Upstream routing, response completion, and privacy-limited Activity. Node.js
  discovery handles minimal desktop `PATH` values and common version-manager /
  Homebrew locations. Spawn/cleanup failures are contained so backend init and
  the settings UI remain available.
- `packages/frontend`: fingerprint, timeout, redirects, TLS verification,
  automatic User-Agent, upload limit, lifecycle, and Activity UI only.
- `packages/shared`: single-engine settings/status/Activity contracts.
- `agent/impersonation-transport.mjs`: validated native initialization, global
  asynchronous session and pool, target aliases/catalog, request execution,
  sanitized errors, binary bodies, and duplicate-safe response headers.
- `agent/impersonation-options.mjs`: defaults and internal/hop-by-hop header
  filtering.
- `agent/relay.mjs`: token authentication, target metadata validation, body
  limits, `/health`, `/targets`, exact-once forwarding, and WebSocket rejection.
- `agent/server.mjs`: native readiness, JSON events, and graceful shutdown.
- `agent/setup.mjs`: explicit native resolution/download and validation.
- `tests/e2e/impersonation-smoke.mjs`: controlled local-origin source/package
  acceptance test.

## Settings and relay options

Defaults:

- target `chrome`;
- timeout 30 seconds;
- TLS verification enabled;
- redirects enabled, maximum 10;
- automatic User-Agent enabled;
- upload default 8 MiB with a 1 GiB relay ceiling.

The UI exposes the compatibility target list from TLS-Fingerprint-Bypass. The
agent `/targets` endpoint reports the actual native catalog. Caido Upstream
rules are the only target allowlist/filter mechanism.

## Packaging

The single Caido ZIP contains the flattened agent assets and explicit Koffi
3.5.1 binaries for:

- macOS x64/arm64;
- Linux x64/arm64 with glibc and musl binaries;
- Windows x64/arm64.

`impers` is pinned to 0.1.6. The pinned libcurl-impersonate library is downloaded
to the user cache during explicit setup or first start unless supplied through
`LIBCURL_IMPERSONATE_PATH`. The packaged local entrypoint is
`mimikyu-backend/assets/server.mjs`; the backend resolves it through
`sdk.meta.assetsPath()`.

The obsolete Chrome image, Xpra, Compose stacks, CDP tests, browser hooks,
`chrome-remote-interface`, and direct `ws` dependency were removed. Agent audit
reports zero vulnerabilities.

## Validation completed

- Backend/frontend/shared typecheck and repository lint pass.
- Agent unit suite passes: 15 tests.
- Native local-origin E2E passes for exact-once forwarding, binary bodies,
  duplicate Set-Cookie, redirects, automatic/explicit User-Agent, internal
  header stripping, target discovery, and content-length recalculation.
- Fixed empty-body method fidelity: impers receives no `content` for an empty
  body because libcurl POSTFIELDS was changing outgoing GET requests to POST,
  producing target-side 405 responses while Activity showed the original GET.
  Unit and native E2E assertions now prevent this regression.
- The same E2E passes using the agent extracted from `dist/plugin_package.zip`.
- Backend startup smoke passes with a minimal macOS-like `PATH` and with an
  invalid Node executable. The latter returns a readable Status error without
  rejecting plugin initialization or repeating the former SIGKILL cleanup error.
- Package integrity and eight native Koffi binary checks pass.
- GitHub Actions runs native source and extracted-package smokes.
- `npm audit --prefix agent` reports zero vulnerabilities.

The `pnpm knip` repository hygiene check also passes after removing obsolete
Browser entrypoints and exports.

## Current limitations

1. Responses are buffered; full streaming, backpressure, and cancellation
   semantics remain follow-up work.
2. JavaScript execution and WebSocket relay are not provided. WebSocket upgrades
   fail with `501` by design.
3. The local relay returns HTTP/1.1 responses even when upstream uses HTTP/2.
4. Downloaded libcurl artifacts need explicit checksum verification for
   production hardening.
5. Automated JA3/JA4/HTTP2 comparison against a controlled HTTPS observer is
   still pending; target support is not fingerprint-parity certification.
6. The frontend target selector is static rather than populated dynamically
   from `/targets`.
7. Authenticated upstream HTTP/SOCKS proxy settings are not exposed.

## Recommended next steps

1. Add checksum verification for downloaded libcurl artifacts.
2. Add controlled HTTPS JA3/JA4/HTTP2 parity tests.
3. Populate the frontend target selector from the native catalog.
4. Add streaming/cancellation coverage and an authenticated upstream proxy
   option if required by operators.

## Validation commands

From `mimikyu/`:

```sh
pnpm -r typecheck
pnpm lint
pnpm test:agent
pnpm test:e2e:impersonation
pnpm build
pnpm test:e2e:backend
unzip -t dist/plugin_package.zip
npm audit --prefix agent
```

After asset changes, extract the ZIP and run
`tests/e2e/impersonation-smoke.mjs` with `MIMIKYU_E2E_AGENT_PATH=server.mjs` and
`MIMIKYU_E2E_AGENT_CWD` pointing to `mimikyu-backend/assets`.

## Handoff rules

- Read this file before changing architecture.
- Keep impersonation as the only execution engine.
- Send exactly one target request per relay operation.
- Keep the agent on loopback and fail closed on native/agent failure.
- Keep request paths, queries, bodies, cookies, headers, and tokens out of
  Activity and normal logs.
- Preserve cross-platform native package checks and update this file after
  meaningful architectural or implementation changes.
