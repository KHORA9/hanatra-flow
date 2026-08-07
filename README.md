# HANATRA Flow

A local-first, frameless, always-on-top desktop overlay for Windows 11 —
terminals, webviews, chat and agent workspaces in one surface. No more
alt-tabbing.

![aperture mark](src-tauri/icons/aperture-mark.svg)

## Highlights

- **Siphon Quartet** — up to 4 bonded terminals, one live, ghost members buffered
- **Native web embeds** — WebView2 child views (chat.z.ai, Qwen, DeepSeek, YouTube)
- **Command palette (Ctrl+K)** — scored fuzzy launch, universal `>search`
- **Workspace recipes** — save a layout + tool list, run as one
- **Local models** — LM Studio / llama.cpp / Ollama via OpenAI-compatible base URL
- **Modes** — Focus / Glance / Ambient Theater / Cinematic
- **Git pulse** — branch + dirty count for the active project
- **Self-hosted fonts, amber/brass identity, About panel**

## Stack

Tauri 2 (Rust) + WebView2 · React 19 + TypeScript + Vite · Zustand ·
Axum loopback API + WebSocket on 127.0.0.1 · SQLite (sqlx) · xterm.js

## Getting started

```powershell
npm install
npm run tauri dev
```

The release build runs standalone; the API binds 127.0.0.1 (see SECURITY.md
for the auth model).

## Documentation

- `PRD.md` — product + architecture
- `RUNNING.md` — operations
- `HANDOFF.md` — agent handoff / session state
- `docs/ux-standards.md` — grading criteria
- `CONTRIBUTING.md` — dev setup + PR checklist
- `SECURITY.md` — threat model + reporting

## License

MIT — see [LICENSE](LICENSE).

