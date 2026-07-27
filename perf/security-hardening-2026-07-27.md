# Security hardening — 2026-07-27

Phase 3 of the v1 production pass. Everything below was verified against a
**release build** in a live window, not reasoned about. Reproduce with:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
.\src-tauri\target\release\hanatra-flow.exe
npm run smoke:security
```

## What was open

| # | Hole | Reachable by |
|---|------|--------------|
| 1 | `POST /api/v1/exec` — unauthenticated `cmd /C` with a caller-chosen cwd | any local process, and any web page (CORS was `permissive`) |
| 2 | `GET /api/v1/settings/provider-key-*` returned stored provider API keys in plaintext | same |
| 3 | `ws://127.0.0.1:19473/ws/terminal` — a real shell, no origin check. WebSocket upgrades are exempt from CORS | **any web page the operator visited** |
| 4 | `csp: null` — no policy at all; injected script would run | anything that achieved injection |
| 5 | `assetProtocol.scope: ["**"]` — read access to every file on the disk through the webview | anything running in the webview |
| 6 | Child webviews accepted any URL scheme (`file:`, `data:`, …) | a crafted panel URL |
| 7 | Port 19473 in use → `expect()` panicked the server task while the window stayed open | second instance |
| 8 | No React error boundary — one panel throw unmounted the whole workspace | any render bug |

Hole 3 was the worst of these and was not on the original list: a shell is a
larger prize than `/exec` and a browser can reach a WebSocket that CORS would
have blocked for `fetch`.

## What changed

- **`/api/v1/exec` deleted** (`server.rs`). No frontend caller ever existed; the
  PTY WebSocket covers real command needs and belongs to a visible panel.
- **Credentials are write-only.** `is_secret_setting_key` covers
  `provider-key-*`, `*-api-key`, `*-secret`, `*-token`. The HTTP route answers
  `{ value: null, secret: true, is_set }`; the Tauri IPC command refuses
  outright. Settings now shows "stored ✓ / Replace" and clears the input after a
  save, so the plaintext stops living in the DOM.
- **CORS is an allow-list**, not `permissive`: `tauri.localhost`,
  `tauri://localhost`, `localhost:1420`.
- **Terminal WebSocket checks `Origin`** against the same list and answers 403
  otherwise.
- **Real CSP** (`csp` + `devCsp`): `default-src 'self'`, `object-src 'none'`,
  `frame-src 'none'`, `connect-src` limited to the loopback API, `media-src`/
  `img-src` limited to the asset protocol. `style-src` keeps `'unsafe-inline'`
  because xterm injects a `<style>` element at runtime, and Google Fonts is
  still allowed until the fonts are self-hosted in Phase 5.
- **Asset scope narrowed** from `**` to `$VIDEO`, `$PICTURE`, `$APPDATA`, plus
  `cmd_allow_media_file` (`media.rs`) which grants one operator-picked video file
  per session after an extension check. The atmosphere layer waits for the grant
  before mounting `<video>`.
- **Child webviews accept http/https only** (`parse_web_url`).
- **Capability scoped by webview label** (`webviews: ["main"]` instead of
  `windows: ["main"]`), so the embedded third-party webviews in the same window
  inherit nothing. Tauri's ACL already denied remote origins; this makes it
  explicit.
- **Port 19473 degrades instead of panicking** — logs what happened and which
  features are unavailable in that window.
- **`ErrorBoundary`** at the app root and around every panel body, with a retry
  that remounts only the failed panel.

## Verification

Outside the app (`curl`):

| Probe | Result |
|-------|--------|
| WS upgrade, `Origin: https://evil.example` | **403 Forbidden** |
| WS upgrade, `Origin: http://tauri.localhost` | 101 Switching Protocols |
| `POST /api/v1/exec` | 404 |
| CORS preflight from `https://evil.example` | 200 with **no `access-control-allow-origin`** → browser blocks the request |

In the app (`npm run smoke:security`, 13/13):

- CSP header served; `default-src 'self'` + `object-src 'none'` present
- runtime-injected inline script **does not execute**
- `fetch("https://example.com")` **blocked** by `connect-src`
- `/exec` gone; `provider-key-openai` returns `value: null, secret: true`;
  non-secret settings still read back
- terminal WebSocket still opens from the app origin
- **atmosphere video still plays** (`readyState=4`, frames advancing) from a path
  outside the default scope — the runtime grant is what makes this work, which
  also proves IPC survived the capability change
- no CSP violations during startup; only the two deliberate probes recorded

Other runtime checks: a second instance stays alive and logs
`API server could not bind 127.0.0.1:19473 … unavailable in this window` while
the first keeps serving. Settings screenshots (stored vs empty key states) are
in `evidence/security-2026-07-27/`.

Tests: 5 Rust unit tests (the repo's first) + 4 `ErrorBoundary` tests;
`cargo test` green, 175 vitest green, `tsc` clean.

## Still open — must land before the repo goes public

1. **The loopback plane has no authentication.** Origin checks stop a browser,
   not another process on the machine: anything running as the operator can
   still read conversations, write settings and open a PTY. The fix is a
   per-session token minted at startup, handed to the frontend over IPC and
   required on every route and the WebSocket. This is the largest remaining item.
2. **`main.rs` startup `expect` chain** (data dir, log file, DB, migrations) —
   still panics before the window exists.
3. **Webview navigation policy** is scheme-only; there is no host allow-list, so
   a compromised embed can navigate anywhere.
4. **Google Fonts CDN** remains a network dependency in a local-first app; CSP
   permits it until Phase 5 self-hosts the fonts.
5. **`SECURITY.md`**, disclosure policy and CI (Phase 6).
