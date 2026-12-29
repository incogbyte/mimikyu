# Mimikyu

<p align="center">
  <img src="https://assets.pokemon.com/assets/cms2/img/pokedex/full/778.png" alt="Mimikyu" width="240" />
</p>

<p align="center">
  <strong>Browser TLS and HTTP/2 impersonation for Caido.</strong>
</p>

Mimikyu sends selected Caido requests through a local Node.js agent powered by
**libcurl-impersonate**. It lets you choose a browser profile such as Chrome,
Firefox, Safari, Edge, or Tor and reproduce its TLS ClientHello and HTTP/2
fingerprint.

The project provides the useful behavior of TLS-Fingerprint-Bypass without
Python, a virtual environment, FastAPI, Docker, or Chrome.

> Use Mimikyu only against systems you are authorized to test. Keep the Caido
> Upstream allowlist restricted to the required hosts.

## Table of contents

- [What Mimikyu does](#what-mimikyu-does)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Configuration](#configuration)
- [Settings](#settings)
- [How to verify that impersonation is working](#how-to-verify-that-impersonation-is-working)
- [Transport Activity](#transport-activity)
- [Troubleshooting](#troubleshooting)
- [Privacy and security](#privacy-and-security)
- [Limitations](#limitations)
- [Development](#development)
- [License](#license)

## What Mimikyu does

| Feature | Behavior |
| --- | --- |
| TLS impersonation | Uses the selected browser profile's TLS ClientHello. |
| HTTP/2 impersonation | Uses browser-specific HTTP/2 settings and fingerprint data. |
| Browser profiles | Supports generic and versioned Chrome, Chrome Android, Safari, Safari iOS, Firefox, Edge, and Tor targets. |
| Request methods | Preserves the original method, including empty-body `GET` requests. |
| Request and response bodies | Preserves binary data. |
| Response headers | Preserves duplicate headers, including multiple `Set-Cookie` values. |
| User-Agent | Can replace the original value with the selected profile's value. |
| Redirects | Can follow redirects with a configurable limit. |
| TLS verification | Can be enabled or disabled for controlled test environments. |
| Request execution | Sends exactly one request to the target for each relay operation. |

Mimikyu does **not** reproduce the double-send behavior found in the reference
Burp extension. It never sends one request through the impersonation transport
and another through Caido's original transport.

## How it works

```text
Caido Proxy / Replay / Automate / Workflows
                    │
                    ▼
             Mimikyu backend
                    │
                    │ Authenticated loopback relay
                    ▼
          Local Mimikyu Node.js agent
                    │
                    │ impers + libcurl-impersonate
                    ▼
              Target application
```

When the transport starts, the backend:

1. Starts the packaged agent on an ephemeral loopback port.
2. Creates a random token for that agent process.
3. Resolves and validates libcurl-impersonate.
4. Creates one asynchronous session and connection pool for the agent lifetime.

For every request matched by your Upstream rule, the agent:

1. Reads the selected profile and request settings.
2. Removes internal Mimikyu headers.
3. Sends one request through libcurl-impersonate.
4. Returns the target response to Caido.
5. Records a privacy-limited entry in **Transport Activity**.

If the agent or native library is unavailable, routing fails closed. Mimikyu
does not silently fall back to ordinary libcurl or direct Caido transport.

## Requirements

- **Caido** with plugin support.
- **Node.js 20 or newer**.
- A supported macOS, Linux, or Windows system on x64 or arm64.
- Network access during the first native setup if libcurl-impersonate is not
  already cached.

The plugin package includes Koffi binaries for:

- macOS x64 and arm64;
- Linux x64 and arm64, including glibc and musl;
- Windows x64 and arm64.

No native compilation is required.

### Node.js discovery

Desktop applications do not always inherit the same `PATH` as your terminal.
Mimikyu searches common Node.js locations, including Homebrew, `/usr/local`,
`/usr/bin`, NVM, Volta, asdf, and mise. Real Homebrew and system binaries are
preferred over version-manager shims.

If Node.js is installed somewhere else, set an absolute executable path:

```sh
export MIMIKYU_AGENT_NODE="/absolute/path/to/node"
```

## Installation

### Install a release

1. Download `plugin_package.zip` from
   [GitHub Releases](https://github.com/incogbyte/mimikyu/releases).
2. Open **Plugins → Install Package** in Caido.
3. Select the ZIP file.
4. Open **Mimikyu**.
5. Choose a browser fingerprint and save the settings.
6. Start the transport if it is not already running.
7. Create an Upstream rule as described in
   [Configure the Upstream rule](#configure-the-upstream-rule).

The first start may download the pinned libcurl-impersonate library into the
user cache. Later starts reuse that library.

### Build from source

```sh
pnpm install
pnpm setup:agent
pnpm build
```

- `pnpm setup:agent` installs the locked agent dependencies and preloads the
  native library.
- `pnpm build` creates the installable plugin package.

The generated file is:

```text
dist/plugin_package.zip
```

You can skip `pnpm setup:agent` if you want the native setup to happen on the
first start instead.

### Optional native-library variables

| Variable | Purpose |
| --- | --- |
| `MIMIKYU_AGENT_NODE` | Absolute path to the Node.js executable. |
| `MIMIKYU_AGENT_PATH` | Alternate agent entrypoint for development. |
| `LIBCURL_IMPERSONATE_PATH` | Use a reviewed local libcurl-impersonate library. |
| `IMPER_CACHE_DIR` | Override the native-library cache directory. |
| `IMPER_DOWNLOAD_LIBCURL=0` | Disable downloading and require a local library. |

## Configuration

### Configure the Upstream rule

Mimikyu only processes requests matched by a **Caido Upstream Plugin rule**.

1. Open **Settings → Network → Upstream Plugins** in Caido.
2. Create a rule for **Mimikyu**.
3. Set **Enabled** to true.
4. Add only the required hosts to **Allowlist**.
5. Leave **Denylist** empty unless you need explicit exclusions.
6. Send a new request that matches the rule.

Use exact hostnames for exact targets:

```text
tls.peet.ws
app.example.com
```

A wildcard covers subdomains, but it may not cover the root domain. For example,
use both entries if you need the root domain and its subdomains:

```text
example.com
*.example.com
```

For the fingerprint test service, prefer the exact entry:

```text
tls.peet.ws
```

> Avoid `*` outside local testing. It routes all matching traffic through the
> agent and can expose unrelated requests to a different transport.

> **Important:** uninstalling or reinstalling the plugin may delete its Upstream
> rules. Check **Settings → Network → Upstream Plugins** after every reinstall
> and recreate the rule if necessary.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| Enable routing | Enabled | Enables processing for requests matched by the Upstream rule. |
| Start with plugin | Enabled | Starts the local agent automatically. |
| Browser fingerprint | `chrome` | Selects the native TLS and HTTP/2 browser profile. |
| Timeout | 30 seconds | Maximum time for a target request. |
| Verify TLS certificates | Enabled | Verifies the target certificate. Keep this enabled outside controlled tests. |
| Follow redirects | Enabled | Returns the final response after redirects. |
| Maximum redirects | 10 | Maximum redirect chain length. |
| Automatic User-Agent | Enabled | Removes the original User-Agent and uses the selected profile's value. |
| Maximum upload | 8 MiB | Default request-body limit. The relay also has a 1 GiB safety ceiling. |

### Automatic User-Agent

When **Automatic User-Agent** is enabled:

```text
Original Caido header → removed by the agent
Selected native profile → supplies the browser User-Agent
```

When it is disabled, the original User-Agent is preserved while TLS and HTTP/2
impersonation remain active.

Profile changes are applied to subsequent requests. You do not need to restart
the agent after changing only the fingerprint.

## How to verify that impersonation is working

A `200` response and a profile name in Transport Activity prove that routing
worked. They do not, by themselves, prove which fingerprint the target received.
Use an echo service to inspect the outgoing request.

### Check TLS, HTTP/2, and User-Agent

1. Add this exact host to the Upstream allowlist:

   ```text
   tls.peet.ws
   ```

2. Enable **Automatic User-Agent**.
3. Send this request through Caido:

   ```text
   GET https://tls.peet.ws/api/all
   ```

4. Inspect the JSON response for:
   - `user_agent`;
   - TLS/JA3 and JA4 values;
   - HTTP/2 settings and fingerprint data.
5. Repeat the request with a different profile and compare the values.

Profiles from different browser families, such as `chrome136`, `firefox133`,
and `safari260`, provide a clearer comparison than closely related versions of
the same browser.

Example differences you should see:

- Firefox identifies itself as Firefox and uses its own TLS/HTTP2 fingerprints.
- Chrome identifies itself as Chrome and normally has different JA3/JA4 and
  HTTP/2 values.

### Check headers only

You can also use:

```text
https://httpbin.org/headers
```

Add `httpbin.org` to the allowlist first. This checks User-Agent and other
headers, but it does not validate the TLS fingerprint.

### Why Caido History may show a different User-Agent

Caido History primarily shows the original request received from the client.
Mimikyu creates a separate outgoing connection through its agent. Therefore,
the User-Agent in Caido History may remain the original value even when the
target receives the selected browser's User-Agent.

The reliable evidence is the request observed by the target or echo service,
not only the request displayed in Caido History.

> Do not send cookies, authorization headers, tokens, or authenticated requests
> to public fingerprint and echo services.

## Transport Activity

**Transport Activity** shows privacy-limited evidence for new requests handled
by the current backend process:

- request method;
- scheme, host, and port;
- selected profile;
- routing state;
- target status code;
- protocol and duration.

It does not store request paths, query strings, bodies, cookies, raw headers,
credentials, or tokens.

Activity is kept in memory only. It is cleared when the backend restarts and
does not show old requests retroactively. Click **Refresh** if the table does
not update immediately.

## Troubleshooting

### The plugin stays on “loading” or reports “Internal server error”

Current packages contain a fix for backend initialization and process cleanup.
Reinstall the latest `plugin_package.zip`.

If the problem persists, check that Node.js 20 or newer is installed. You can
also set an absolute executable path:

```sh
export MIMIKYU_AGENT_NODE="/absolute/path/to/node"
```

A missing Node.js runtime should produce a readable Status error instead of
stopping the backend.

### Transport Activity is empty

Check all of the following:

1. **Enable routing** is enabled in Mimikyu.
2. The agent status is `running` and `impersonation: ready`.
3. An Upstream rule exists and is enabled for the current Mimikyu backend.
4. The allowlist contains the **exact host** being requested.
5. You sent a **new** request after creating the rule.
6. Click **Refresh** in Transport Activity.

Remember that reinstalling the plugin may remove the Upstream rule.

### The target returns `405 Not Allowed`

Update to the latest package. An earlier version accidentally converted some
empty-body `GET` requests into `POST` requests through libcurl. The current
transport omits empty request bodies and preserves the original method.

### The fingerprint does not change

1. Save the new profile in Mimikyu.
2. Send a new request after saving.
3. Confirm that the request appears in Transport Activity.
4. Use an exact allowlist entry for the echo host.
5. Compare the echo response, not only Caido History.

If the request does not appear in Transport Activity, it is not being processed
by Mimikyu.

### WebSocket connections fail

This is expected. The current impersonation transport rejects WebSocket
upgrades with `501 Not Implemented`.

## Privacy and security

- The agent listens only on loopback.
- Each agent process uses a random token.
- Internal `X-Mimikyu-*` headers are removed before the target request.
- Ordinary libcurl is rejected as an impersonation fallback.
- Routing fails closed when the selected transport is unavailable.
- Every relay operation sends exactly one target request.
- Activity and normal logs exclude paths, queries, bodies, cookies, raw headers,
  credentials, and tokens.
- TLS certificate verification is enabled by default.

The first native setup may download a pinned libcurl-impersonate release. Use
`pnpm setup:agent` to make that network step explicit, or provide a reviewed
local library through `LIBCURL_IMPERSONATE_PATH`.

Mimikyu is intended for authorized application-security assessment. Users are
responsible for target scope, rate limits, applicable law, and program rules.

## Limitations

- No JavaScript execution or page rendering.
- No WebSocket relay.
- Responses are buffered before being returned through the local relay.
- The local relay serializes responses as HTTP/1.1 even when the upstream
  connection uses HTTP/2.
- The frontend profile list is static; the agent exposes its actual native
  catalog through `/targets`.
- Downloaded libcurl artifacts still need explicit checksum verification for
  additional production hardening.

## Development

### Project layout

```text
packages/backend/       Caido backend, local agent lifecycle, upstream, Activity
packages/frontend/      Impersonation settings and Activity UI
packages/shared/        Shared API and event types
agent/                  Native impersonation transport and loopback relay
tests/e2e/              Local origins and backend/agent/package smoke tests
```

### Useful commands

```sh
pnpm install
pnpm setup:agent
pnpm -r typecheck
pnpm lint
pnpm knip
pnpm test:agent
pnpm test:e2e:impersonation
pnpm build
pnpm test:e2e:backend
unzip -t dist/plugin_package.zip
npm audit --prefix agent
```

The native impersonation smoke test uses a controlled loopback origin and
checks:

- exact-once request forwarding;
- preservation of empty-body `GET` methods;
- binary request and response bodies;
- duplicate `Set-Cookie` headers;
- redirects;
- automatic and explicit User-Agent behavior;
- internal-header stripping;
- native target discovery;
- recalculated response content length.

CI also tests backend startup with a minimal desktop `PATH`, verifies all eight
Koffi native binaries in the package, and runs the smoke test against the agent
extracted from `plugin_package.zip`.

## License

Mimikyu is distributed under the GNU GPL v3.0. See [`LICENSE`](LICENSE).
