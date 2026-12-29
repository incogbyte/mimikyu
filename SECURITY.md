# Security policy

## Reporting

Please use GitHub's private vulnerability reporting feature when it is
available. Do not include live target credentials, session cookies, or
sensitive captured traffic in reports.

## Release boundary

The GitHub Actions build runs typecheck, lint, agent unit tests, native
impersonation smoke tests, package creation, package integrity checks, and a
smoke test against the extracted package. It also verifies that all supported
cross-platform Koffi binaries are present. Dependencies and native artifacts
should remain pinned and reviewed before production releases.

## Runtime boundary

The Caido backend starts the agent only on loopback, using an ephemeral port and
a random per-process token. The agent requires that token, strips internal
routing headers, and refuses requests while libcurl-impersonate is unavailable.
Ordinary libcurl is never accepted as a fallback, and requests are never retried
through Caido's direct transport or another engine.

The first native setup may download a pinned libcurl-impersonate release into
the user cache. Use `pnpm setup:agent` to make that network step explicit, or
provide a reviewed local library through `LIBCURL_IMPERSONATE_PATH`. Production
releases should verify downloaded native artifact checksums.

The native-library cache, agent token, Caido settings, and routed traffic are
sensitive. Activity and normal logs exclude paths, query strings, request
bodies, cookies, credentials, raw headers, and tokens. Native request errors are
sanitized before reaching Activity.

## Authorized use

This project is intended for authorized application-security assessment. Users
are responsible for respecting target scope, rate limits, applicable law, and
program rules.
