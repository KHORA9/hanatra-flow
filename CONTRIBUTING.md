# Contributing

Thanks for wanting to improve HANATRA Flow.

## Development setup

1. `npm install`
2. `npm run tauri dev` (requires Rust toolchain + WebView2 on Windows 11)
3. Frontend-only: `npm run dev` (Vite on :1420; API defaults to the clone port)

## Testing

- `npm test` — vitest (unit + component)
- `cd src-tauri && cargo test` — Rust unit tests
- `npm run build` — typecheck + production bundle
- E2E (needs a running app with CDP):

  ```powershell
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"
  .\src-tauri\target\release\hanatra-flow.exe
  npm run smoke:settings-open
  $env:FLOW_API_URL="http://127.0.0.1:19474/api/v1"; node scripts/perf-harness.mjs --only ttv-palette-open,ttv-glance-open,ttv-embed-create
  ```

## Pull request checklist

- [ ] `npm test` green, `cargo test` green, `tsc --noEmit` clean
- [ ] No new hardcoded ports — use `cmd_api_port` / `FLOW_API_URL`
- [ ] No security regressions (see SECURITY.md)
- [ ] CHANGELOG entry for user-visible changes

## Code style

- TypeScript: strict, named exports, no unused imports (tsc enforces)
- Rust: `cargo check` clean; no `.expect` in startup paths
- Commits: conventional (`feat:`, `fix:`, `test:`, `docs:`)

