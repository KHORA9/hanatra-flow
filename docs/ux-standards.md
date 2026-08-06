# HANATRA Flow — Architecture & UX Standards

Canonical operational docs live in the Folder System (`D:\HANATRA\Folder-System-For-Agents\Agents\HANATRA-Flow\`). This directory mirrors the grading criteria and benchmarks so the repo is self-contained for a clean clone (Phase 6 goal).

See:
- `Folder-System-For-Agents/Agents/HANATRA-Flow/architecture.md`
- `Folder-System-For-Agents/Agents/HANATRA-Flow/ux-standards.md`
- `Folder-System-For-Agents/Agents/HANATRA-Flow/performance-benchmarks.md`

## Quick reference (ux-standards, condensed)

- Native embeds: physically pixel-tight, rAF-coalesced bounds, zero flicker (no 0x0 collapse on transient geometry, no dark rim on summon, no detached HWND during settle).
- Snap: 48px enter / 72px exit; preview visible above panels, pulses on engagement; settle = spring-derived, owner-guarded, geometry-only `onAnimationComplete`.
- Micro-interactions: `:focus-visible` everywhere; resize handle >= 20px hit area + clamp + live WxH; title buttons stop propagation; drag/resize always persists; Siphon close promotes next member.
- Terminal: binary-clean PTY output, ghost gating (no hidden-canvas pump), live member always accepts input, WebGL addon.
- Modes: <=150ms transitions, no pointer-event blocking, Glance no full-window blur at mount, palette render-only open (cached settings).
- Security: session token on every route + WS, secrets write-only, asset scope never `**`, graceful startup failures, session-honest restore.
- Perf budgets: p95 <= 17ms / 0 jank; palette <= 100ms; Glance <= 250ms; embed TTV <= 150ms; settle <= 450ms.
