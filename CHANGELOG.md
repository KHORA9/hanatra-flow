# Changelog

All notable changes to HANATRA Flow are recorded here.

## [0.1.0] — 2026-08-06

### Added
- Workspace recipes: scenes/presets/rituals unified into one concept with boot migration
- Cinematic mode naming (Stage + Theater merge)
- Scored fuzzy palette routing (exact > prefix > subsequence)
- Universal FTS5 search in the palette (`>term`)
- Local model provider (LM Studio / llama.cpp / Ollama, OpenAI-compatible)
- Project switcher (registry + terminal-cwd inheritance)
- Window geometry persistence
- Git pulse statusline (branch + dirty count)
- Durable clipboard history
- Help overlay (Ctrl+/)
- Session honesty (restored vs fresh boot indicator)
- Amber/brass brand pass: tokens, self-hosted fonts, aperture mark, About panel

### Fixed
- Settings panel first-open freeze (async cmd_which + parallel loads) — 5s+ to ~600ms
- Palette settings cache staleness against external writes (5s TTL)
- Clone/original WebView2 profile collision (0x8007139F) — separate identifier
- Vitest under React 19.2 (dev-React act env)

### Security
- Session token on loopback plane (P3-A, earlier)
- Child-webview host allow-list (P3-C)
- Self-hosted fonts, tightened CSP (P3-D)

