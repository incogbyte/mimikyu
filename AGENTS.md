# Mimikyu Repository Guidelines

## Handoff state

Read [`IMPLEMENTATION_STATE.md`](IMPLEMENTATION_STATE.md) before changing the
architecture. Update it after meaningful implementation work so another agent
can continue without reconstructing decisions from chat history.

## Architecture constraints

- Mimikyu has exactly one execution engine: local Node.js impersonation through
  `impers` and libcurl-impersonate. Do not reintroduce Chrome/CDP browser modes.
- Keep the agent relay on loopback and start it with a random token and an
  ephemeral port from the Caido backend.
- Preserve fail-closed behavior when the agent or native libcurl-impersonate
  transport is unavailable; never fall back to direct Caido transport or
  ordinary libcurl.
- Send exactly one target request per relay operation. Do not reproduce the
  TLS-Fingerprint-Bypass handler's double-send behavior.
- Do not put request paths, query strings, bodies, cookies, raw headers,
  credentials, or tokens in Activity or normal logs.
- Keep the asynchronous session alive for the agent lifetime and close it during
  shutdown. WebSocket upgrades remain rejected in this transport.
- Preserve the cross-platform Koffi optional dependencies in the Caido package.

## Validation

From the repository root, run:

```sh
pnpm -r typecheck
pnpm lint
pnpm test:agent
pnpm test:e2e:impersonation
pnpm build
unzip -t dist/plugin_package.zip
```

The agent has its own `npm ci` and syntax checks under `agent/`. Also smoke-test
the packaged agent after changes to assets or native dependencies.
