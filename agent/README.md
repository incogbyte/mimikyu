# Mimikyu Agent

The agent is a local HTTP relay for TLS/HTTP2 impersonation. It uses the Node
`impers` binding and a pooled libcurl-impersonate session to send each target
request exactly once. It does not execute page JavaScript or provide a DOM.

## Setup and startup

Install the pinned dependencies and resolve the native library before starting:

```sh
npm ci
npm run setup
MIMIKYU_TOKEN=dev-token npm start
```

If `MIMIKYU_TOKEN` is omitted, the agent generates a random 256-bit token. The
`ready` JSON event contains the selected ephemeral port and the token needed by
the local plugin. Startup emits `impersonation`, `ready`, `request`, and
`shutdown` events as JSON lines. Request events contain only trace metadata,
outcome, status, and timing; request contents and credentials are not logged.

The relay listens on `127.0.0.1` by default. `MIMIKYU_AGENT_HOST` and
`MIMIKYU_AGENT_PORT` can override the bind address and port; only use a trusted
local or private-network address. Keep the token secret and do not expose the
relay to an untrusted network.

Setup and startup fail closed unless the resolved native library is confirmed
to be libcurl-impersonate. There is no fallback to ordinary libcurl or direct
transport. `IMPER_CACHE_DIR` selects a writable download cache, and
`LIBCURL_IMPERSONATE_PATH` can select an existing native library.

## Relay API

`GET /health` reports the native session state. It returns HTTP `200` while the
session is ready and `503` otherwise. `GET /targets` returns the supported
impersonation targets and categories. Both endpoints are intended for local
health and discovery consumers.

Proxy requests require `x-mimikyu-token` plus target metadata in
`x-mimikyu-scheme`, `x-mimikyu-host`, and `x-mimikyu-port`. Internal
`x-mimikyu-*` headers are removed before forwarding. The request body limit is
8 MiB by default and can be lowered with `x-mimikyu-max-body-bytes`.
`x-mimikyu-reject: true` returns `503` without sending a target request.

Optional impersonation headers and their defaults are:

| Header | Default | Purpose |
| --- | --- | --- |
| `x-mimikyu-impersonate-target` | `chrome` | Native fingerprint target or alias |
| `x-mimikyu-timeout-seconds` | `30` | Request timeout, up to 3600 seconds |
| `x-mimikyu-verify-tls` | `true` | Verify upstream TLS certificates |
| `x-mimikyu-follow-redirects` | `true` | Follow upstream redirects |
| `x-mimikyu-max-redirects` | `10` | Maximum redirect count |
| `x-mimikyu-auto-user-agent` | `true` | Use the fingerprint's User-Agent |

Responses preserve binary bodies and duplicate fields such as `Set-Cookie`.
The local relay serializes responses as HTTP/1.1 even when the upstream native
session used HTTP/2. WebSocket upgrades are not supported and return `501`
after token validation.

## Docker image

The Dockerfile installs production dependencies, preloads the native library
as the unprivileged `node` user, and starts the same relay entrypoint:

```sh
docker build -t mimikyu-agent .
```

## Validation

```sh
node --check server.mjs
node --check relay.mjs
npm test
npm audit
```
