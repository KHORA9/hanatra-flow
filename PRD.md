# HANATRA Flow — Product Requirements Document

**A unified, AI-workflow-oriented desktop application for Windows 11.**

## 1. Problem & Vision

AI work today is scattered across native tools (Kimi Code, Pi coding agent, Codex,
Cursor, Claude Code, Hermes, Oh My Pi, opencode…), free web chat interfaces
(chat.z.ai, Qwen, DeepSeek…), and a swarm of research/YouTube browser tabs. The
cost is not the tools themselves — it is the **context switching**: alt-tabbing
between windows, hunting for the right tab, losing deep-focus and flow.

HANATRA Flow is **not another chat client**. It is a single native surface — a
"door-frame" workspace — where every one of those tools opens as a movable panel
**in one window**. CLI agents run in embedded terminals, web apps render as real
embedded browsers, research lives beside them, and a Command Deck launches any of
them without leaving the app. The shell is a **frameless immersive overlay** with
optional local video atmosphere and always-on-top.

**Success = the user stops alt-tabbing.** A day of AI work (coding agents + web
chats + research) happens inside one HANATRA window.

## 2. Non-Goals

- Not a replacement for the underlying tools — it **hosts** them, it does not
  reimplement Cursor/Claude/etc.
- Not a cloud service. Everything runs locally on the user's machine.
- The built-in API chat is a *convenience*, not the product. The product is the
  unified launcher + panel workspace.

## 3. Architecture Overview

Native Tauri v2 app: a Rust backend process hosting a WebView2 frontend.

- **Frontend:** React 19 + TypeScript + Vite, Zustand state, Tailwind, framer-motion.
- **Backend:** Rust. Two cooperating surfaces in one process:
  - **Axum HTTP/WS server** on `127.0.0.1:19473` — conversations, models, settings,
    SSE chat streaming, and the terminal PTY WebSocket.
  - **Tauri IPC commands** — native-only capabilities the browser can't do:
    child-webview management (embedding external sites).
- **Persistence:** SQLite (sqlx) in the OS local-data dir. A key-value `settings`
  table holds API keys, bookmarks, notes, and the custom tool deck.

```
┌────────────────── HANATRA window (frameless WebView2) ────────────────────────┐
│ OverlayControls (drag · pin · min · close)                                     │
│ ┌────┐  ┌──────────────── Workspace canvas ────────────────┐  ┌────┐          │
│ │Left│  │  AtmosphereLayer (optional MP4) under panels       │  │Rgt │          │
│ │Rail│  │  floating panels: launcher · terminal · webview   │  │Rail│          │
│ └────┘  │  · chat · research · settings                     │  └────┘          │
│         └───────────────────────────────────────────────────┘                  │
│ Command Palette (Ctrl+K) · Glance · Focus · Theater · Always-on-top (C-S-A)   │
└────────────────────────────────────────────────────────────────────────────────┘
        │                                   │
        │ HTTP/WS 19473                     │ Tauri IPC
   ┌────▼─────────────┐              ┌──────▼───────────────┐
   │ Axum server      │              │ Native webview cmds  │
   │ chat/models/     │              │ open/bounds/navigate │
   │ settings/PTY     │              │ /close child webviews│
   └────┬─────────────┘              └──────────────────────┘
        │ sqlx
   ┌────▼─────┐
   │ SQLite   │  conversations · messages · settings(kv)
   └──────────┘
```

## 4. Backend Features

### 4.1 Unified tool launching
- **PTY terminals** (`portable-pty` over WebSocket `/ws/terminal`). An optional
  `?cmd=` query auto-runs a CLI agent inside `cmd.exe /K` so a tool opens ready to
  use, not as a bare prompt. This is how Kimi/Pi/Codex/opencode/etc. are hosted.
- **Native child webviews** (Tauri v2 `unstable` multiwebview). `add_child` mounts
  a real browser onto the panel's content rect via async IPC commands
  (`cmd_webview_open` / `set_bounds` / `navigate` / `close`). Async is required:
  WebView2 `add_child` deadlocks in synchronous commands on Windows. This is what
  lets chat.z.ai / Qwen / DeepSeek / YouTube / research sites embed — an `<iframe>`
  cannot (they send `X-Frame-Options` / CSP `frame-ancestors`).

### 4.2 API chat (convenience)
- Provider router (`router.rs`) with per-model provider resolution and both
  request/response and SSE streaming paths. Providers: OpenAI, Anthropic, DeepSeek.
- API keys resolve from the `settings` table (`provider-key-{provider}`) with an
  environment-variable fallback; the router itself stays DB-free.
- Endpoints: `/conversations` (CRUD + rename), `/conversations/:id/messages`,
  `/chat/stream` (SSE), `/models`, `/search`.

### 4.3 Persistence & settings
- `GET /settings/:key`, `POST /settings` over the `settings` kv-table.
- Stores: provider keys, `research-bookmarks`, `workspace-notes`, `workspace-tools`.

### 4.4 Shell exec
- `POST /exec` runs a one-shot command and returns stdout/stderr/code (used for
  lightweight, non-interactive actions).

## 5. Frontend Design (UI/UX)

### 5.1 The door-frame paradigm
A calm, dark, glassmorphic canvas. Chrome (rails, top bar) recedes; the work
(panels) is the focus. Nothing steals attention until summoned.

### 5.2 Panels
Draggable, resizable, minimizable floating panels. Types: `launcher`, `terminal`,
`chat`, `webview`, `research`, `settings`. Each carries `meta` (cmd / url / model /
title). Minimized panels collapse to pills; z-order tracks focus.

### 5.3 Command Deck (`launcher`) — the anti-tab hub
The first panel on launch. Groups the user's real toolset:
- **CLI Agents** → open a terminal with the launch command auto-run.
- **Web Chat** (chat.z.ai, Qwen, DeepSeek) → open an embedded webview.
- **Research** (YouTube, Google, custom) → open an embedded webview.
Custom tools are add/removable and persist in `workspace-tools`. One click, no tab.

### 5.4 Rails & modes
- **Left rail:** quick tool launchers (Command Deck first).
- **Right rail:** persistent Quick Note (debounced save), live research bookmark
  count, live open-panel context list, and session clipboard history.
- **Command Palette (Ctrl+K):** fuzzy-launch any tool/command.
- **Glance (Ctrl+G):** proportional overview of every panel; click to restore+focus.
- **Focus (Ctrl+Shift+F):** hide all chrome for deep work.
- **Escape:** unwinds glance → palette → active panel.

### 5.5 Webview panel
Address bar + reload + open-external + quick links. In the native build the content
region is backed by a real child webview kept in sync with the panel's bounds; in
browser/dev it falls back to an `<iframe>` with a graceful "blocks embedding" notice.

## 6. Requirements Traceability (brief → build)

| Brief requirement | Where it lives |
|---|---|
| Run natively on Windows 11 | Tauri v2 desktop app |
| Host CLI agents (kimi/pi/codex/cursor/claude/hermes/ohmypi/opencode) | Command Deck → PTY terminal with `?cmd=` auto-run |
| Host web chat (chat.z.ai/qwen/deepseek) | Command Deck → native child webviews |
| Many research tabs + YouTube in one place | Research group + webview panels + Research panel bookmarks |
| Kill context-switching / protect deep focus | One window, Glance, Focus mode, Command Palette |
| Full-stack PRD spec | This document |

## 7. Open Items / Roadmap

- **Runtime hardening:** child-webview z-order vs overlapping panels —
  mitigated 2026-07-22 (collapse HWND when overlapped / Glance/palette open;
  cascade uses half-canvas sizes). **Embed focus among non-overlapping tiled
  browsers:** ✅ `cmd_webview_focus` when active panel is surface (2026-07-22
  daily-ops). HiDPI already verified.
- **CLI command accuracy:** ✅ shared `tool-overrides` resolver (Deck + Palette);
  Settings PATH probe via `where.exe` / `cmd_which` (soft found/missing badges).
  Edit overrides still live in Command Deck.
- **Chat ↔ conversation bind:** ✅ `meta.conversationId` + `patchPanelMeta`;
  chat panels reload messages on layout restore.
- **Session persistence:** ✅ restore open panels/layout across restarts
  (`workspace-layout` settings kv + typed pills + palette cascade/tile).
- **Cinematic curation (thin polish):** ✅ motion presets (`summon`/`dismiss`/
  `pill`/`chrome`/`glance`) + Syne/Outfit type pair; brand-first empty canvas;
  workspace lenses (`workspace-lens` kv: all/code/research/chat) filter Deck +
  Palette; Enter / palette soft-start packs (idempotent, not on boot)
  (2026-07-22).
- **Ambient session theater:** ✅ session-only `theaterMode` — active panel
  spotlighted, inactive visible shells dimmed (~0.42 opacity via `theater`
  motion preset); inactive native webviews ducked through existing surface /
  obscure gate (same as Glance); palette + `Ctrl+Shift+T`; Esc unwinds before
  minimize-active (2026-07-22).
- **Named scenes (save / recall):** ✅ settings kv `workspace-scenes` (max 24);
  snapshot = `LayoutSnapshot` + essential meta (`cmd`/`url`/`model`/
  `conversationId`/`title`); recall **replaces** live panels via
  `hydrateLayout` then persists as `workspace-layout`; palette Save/Recall/
  Delete + Settings list; lenses / soft-start unchanged (2026-07-22).
- **Named Ritual packs:** ✅ settings kv `workspace-rituals` (max 12);
  `{ id, name, sceneId, presetId }`; Run = confirm → sync hydrate scene →
  stagger missing preset tools only (cmd/url match after catalog resolve);
  Palette Run/Save/Delete + Settings create dropdowns; lens `ritual-` prefix
  (`6792900`, 2026-07-23).
- **Ultrawide edge snap:** ✅ canvas magnets — left/right half + left/center/
  right third; top strip → thirds, side edges → halves; threshold 28 CSS px
  baseline (`6b4cbf1`); polish in tree raises enter **48** / exit **72**
  hysteresis + spring settle (uncommitted; feel PASS 2026-07-23); preview on
  drag; snap via `setPanelGeometry` (webview `set_bounds` follows); palette
  toggle default on; kv `workspace-edge-snap` (2026-07-22).
- **Immersive overlay + video atmosphere:** ✅ frameless transparent window
  (`decorations: false`, `transparent: true`); TopBar removed; OverlayControls
  (drag / pin / min / close, Focus-hide); local MP4 via `tauri-plugin-dialog` +
  `convertFileSrc` / asset protocol; kv `workspace-atmosphere`
  `{ enabled, path, opacity, volume, muted, veilEmbeds }`; panel glass ~0.58
  when video active; always-on-top (`Ctrl+Shift+A`, pin, kv
  `workspace-always-on-top`). Ceilings: no desktop click-through; no video
  through native HWND embeds (2026-07-22).
- **Cinema veil (C1) + see-through duck:** ✅ `veilEmbeds` (default true) ducks
  inactive webview HWNDs; ducked panel content is **transparent** over single
  `AtmosphereLayer` decoder (no per-panel canvas/video; `PanelAtmosphereVeil`
  / `atmosphere-clock` removed in tree); Settings + palette `atmosphere-veil`;
  at most one live HWND while veil on. Smoke PASS 17/17 at `404cb70`;
  see-through CDP re-smoke pending (2026-07-23).
- **Perf / snap HWND / cascade:** ✅ `layoutEpoch` + `settlingPanelId` +
  double-rAF HWND sync after snap spring; ultrawide cascade step 36; no
  `backdrop-filter` over HD atmosphere video. In tree uncommitted; evidence
  PASS `evidence/perf-snap-cascade-2026-07-23/` (2026-07-23).
- **Out of scope for now:** RAG over local files, plugin system, cloud sync,
  named atmosphere profile library.

## 8. Verification Status

Verified (build & test pass on Windows 11, rustc 1.88.0, x86_64-pc-windows-msvc):

| Check | Command | Result |
|---|---|---|
| Rust type-check | `cargo check` | ✅ pass (45.6s) |
| TypeScript type-check | `tsc --noEmit` | ✅ pass (no errors) |
| Frontend production build | `vite build` | ✅ pass — 1999 modules, 14.3s |
| Frontend unit tests | `vitest run` | ✅ pass — 127 tests (2026-07-23) |
| Rust unit tests | `cargo test` | ✅ pass — 0 tests defined (compiles & runs) |
| Tauri release build | `cargo tauri build` | ✅ pass — 4m 42s |

Release build artifacts produced:
- `src-tauri/target/release/hanatra-flow.exe` (19.4 MB)
- `src-tauri/target/release/bundle/msi/HANATRA Flow_0.1.0_x64_en-US.msi` (7.2 MB)
- `src-tauri/target/release/bundle/nsis/HANATRA Flow_0.1.0_x64-setup.exe` (4.7 MB)

Interactive smoke (2026-07-22, `cargo tauri dev` + current uncommitted tree):

| Check | Result | Evidence |
|---|---|---|
| App window + Axum health | ✅ | `GET /api/v1/health` → `ok` / `0.1.0`; window title `HANATRA Flow` |
| Native child webview open | ✅ | log `OPEN(create) wv-panel-2..4`; YouTube content rendered in overlay (`smoke-05-window.png`) |
| Webview bounds sync on drag | ✅ | continuous `SET_BOUNDS` for `wv-panel-4` in `%LOCALAPPDATA%\hanatra-flow\hanatra-flow.log` |
| PTY terminal + `?cwd=` | ✅ | WS `/ws/terminal?cwd=D:\HANATRA` → prompt `D:\HANATRA>` + `FLOW_PTY_SMOKE` echo |
| Settings `terminal-cwd` | ✅ | POST/GET `/api/v1/settings` → `D:\HANATRA` |
| Webview HiDPI / DPR scale | ✅ | CSS×`devicePixelRatio` → physical `set_bounds`; Playwright CDP PASS (`1240×517` child in `1400×900` client) |

Mission log: `00_OS/missions/hanatra-flow-smoke.md`. Screenshots: `smoke-01`…`smoke-10` under `hanatra-flow/`.
Scale check: `node scripts/playwright-webview-scale.mjs` (requires `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`).
