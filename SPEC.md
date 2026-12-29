# Mimikyu — Implementation Specification

**Status:** Single-engine MVP
**Version:** `0.1.0`

## Goal

Mimikyu routes selected Caido requests through local browser TLS/HTTP2
impersonation. Its only execution engine is Node.js `impers` backed by
libcurl-impersonate. Chrome, CDP, Docker-managed browsers, and alternate
execution modes are intentionally outside the product architecture.

Caido Upstream Plugin rules are the routing allowlist. Only explicitly selected,
authorized targets should be routed through Mimikyu.

## Architecture

```text
Caido upstream hook
        │ authenticated loopback relay
        ▼
Mimikyu Node.js agent
        │ impers Session / libcurl-impersonate
        ▼
Target service
```

The backend starts the packaged agent on an ephemeral loopback port with a
random per-process token. The agent sends exactly one request to the target. It
does not send a copy from Caido and then replace its response.

A global asynchronous session provides connection pooling and cookie state for
the agent lifetime. The native library is resolved during startup; ordinary
libcurl is never accepted as an impersonation fallback.

## Components

| Component | Responsibility |
| --- | --- |
| `packages/backend` | Caido API, local agent lifecycle, upstream routing, settings, Activity, and fail-closed rejection. |
| `packages/frontend` | Fingerprint/request options, lifecycle, and Activity UI. |
| `packages/shared` | Settings, status, Activity, API, and event types. |
| `agent` | Native impersonation session, target catalog, relay authentication, and response forwarding. |
| `tests/e2e` | Controlled origin and native source/package smoke tests. |

## Lifecycle

1. Start the packaged local agent on an ephemeral loopback port.
2. Resolve or download the pinned libcurl-impersonate release into the user
   cache. `pnpm setup:agent` can perform this step explicitly.
3. Refuse readiness if only ordinary libcurl is available.
4. Create one asynchronous `impers.Session` for the agent lifetime.
5. Emit `ready` only after native initialization succeeds.
6. For each request, validate and strip internal headers and apply the selected
   browser profile and request options.
7. Send one target request and return its status, duplicate-safe headers, and
   binary body.
8. Close the session during agent shutdown.

Impersonation does not execute JavaScript or render pages. WebSocket upgrades
are rejected with `501`. Responses are buffered and returned through the local
HTTP/1.1 relay even when the upstream connection uses HTTP/2.

## Relay contract

The Caido backend connects to the agent over loopback and sends these internal
headers:

```text
X-Mimikyu-Token
X-Mimikyu-Scheme
X-Mimikyu-Host
X-Mimikyu-Port
X-Mimikyu-Trace
X-Mimikyu-Max-Body-Bytes
X-Mimikyu-Impersonate-Target
X-Mimikyu-Timeout-Seconds
X-Mimikyu-Verify-Tls
X-Mimikyu-Follow-Redirects
X-Mimikyu-Max-Redirects
X-Mimikyu-Auto-User-Agent
```

The agent authenticates and validates the metadata and removes all internal
headers before sending the target request. Invalid or unavailable routing fails
closed rather than falling back to Caido's direct transport.

`GET /health` reports native session readiness. `GET /targets` returns the real
native target catalog and categories. All target requests require the relay
token.

## Settings

```ts
type Settings = {
  enabled: boolean;
  autoStart: boolean;
  impersonateTarget: string;
  requestTimeoutSeconds: number;
  verifyTls: boolean;
  followRedirects: boolean;
  maxRedirects: number;
  autoUserAgent: boolean;
  maximumUploadMiB: number;
};
```

Defaults are `chrome`, 30 seconds, TLS verification enabled, redirects enabled
with a maximum of 10, automatic User-Agent, and an 8 MiB upload default. Settings
files from the former multi-engine version are read only for these compatible
fields; Browser/CDP/agent-external fields are discarded when settings are saved.

## Privacy and failure behavior

Activity and normal logs must not contain request paths, query strings, bodies,
cookies, raw headers, credentials, or tokens. Native request failures use
sanitized messages.

The agent remains on loopback and requires its random token on relay requests.
An unavailable native library or agent never authorizes direct fallback. No
request is retried through another transport.

## Native packaging

The single cross-platform Caido ZIP explicitly includes Koffi binaries for:

- macOS x64 and arm64;
- Linux x64 and arm64, including glibc and musl binaries;
- Windows x64 and arm64.

The pinned libcurl-impersonate artifact is resolved into the user cache during
setup or first start. `LIBCURL_IMPERSONATE_PATH` supports a reviewed local
library. Production hardening should add explicit checksum verification for the
downloaded libcurl artifact.

## Implemented scope

- Caido settings, Activity, Upstream integration, and fail-closed rejection.
- Local-only agent lifecycle with random token and ephemeral port.
- Browser TLS/HTTP2 impersonation with Chrome, Safari, Firefox, Edge, and Tor
  targets supported by the pinned native library.
- Binary request/response bodies and duplicate response headers.
- Configurable timeout, redirects, TLS verification, and User-Agent behavior.
- Native setup, cross-platform Koffi packaging, and real target discovery.
- Unit tests plus native source and extracted-package E2E smoke tests in CI.

## Follow-up work

- Streaming/backpressure and complete cancellation semantics.
- Authenticated upstream proxy support within the impersonation session.
- Explicit checksum verification for downloaded libcurl artifacts.
- Automated HTTPS fingerprint comparison against controlled JA3/JA4 and HTTP/2
  observers.
- Dynamic frontend target discovery instead of the static compatibility list.
