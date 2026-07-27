# Loopback session token — P3-A (2026-07-27)

Public-release blocker closed. Verified against a **release build** with CDP.

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
.\src-tauri\target\release\hanatra-flow.exe
npm run smoke:security   # 19/19
```

## Design

1. Startup mints 32 random bytes as hex (`AppState.session_token`).
2. Exposed only via Tauri IPC: `cmd_api_token`.
3. Axum middleware rejects missing/wrong token with **401** on every route
   (including `/api/v1/health` and `/ws/terminal`). OPTIONS preflight skips auth.
4. Frontend attaches `Authorization: Bearer <token>` on HTTP; WebSocket uses
   `?token=` (browsers cannot set WS headers).
5. Origin allow-list still applies on the terminal WS (403 foreign Origin).

## Verification

| Probe | Result |
|-------|--------|
| `GET /api/v1/health` no token | **401** |
| `GET /api/v1/health` wrong Bearer | **401** |
| `GET /api/v1/health` with session token | **200** |
| WS upgrade, app Origin, no token | **401** |
| WS upgrade, token + `Origin: https://evil.example` | **403** |
| App IPC → token → WS open | **open** |
| `npm run smoke:security` | **19/19** |
| `cargo test` | **7** |
| `npm test` | **175** |
| `tsc --noEmit` | clean |

## Files

- `src-tauri/src/main.rs` — mint + `cmd_api_token`
- `src-tauri/src/server.rs` — middleware + CORS `Authorization`
- `src/lib/api.ts` — Bearer on all fetches
- `src/components/panels/TerminalPanel.tsx` — `?token=`
- `scripts/lib/session-token.mjs` + `loopback-api.mjs` — CDP smokes
- `scripts/security-smoke.mjs` — extended probes
- All CDP smokes / perf harness now bind the session before Node-side fetch

## Still open (Phase 3 scraps)

- P3-B startup `expect` chain
- P3-C webview host allow-list
- P3-D Google Fonts CDN (Phase 5)
- Phase 6 OSS packaging
