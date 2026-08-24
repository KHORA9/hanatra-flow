# SOVEREIGN BUILD PLAN — HANATRA Flow v0.2 → cinematic shell

Status: DRAFT — awaiting operator sign-off
Date: 2026-08-24
Anchor artifact: `D:\HANATRA\hanatra-flow-concepts\v5.html` (the approved look — every value below is read FROM it, none invented)
Target repo: `D:\HANATRA\hanatra-flow` (public, main @ v0.2.0)

---

## 0. The laws (non-negotiable, operator-signed 2026-08-24)

1. **Palette LAW**: peach `#FFC49B/#FF9E6D` · burgundy `#4A0E24/#6E1836` · cyan `#53E0EA` (**alive-signals ONLY**: live dots, cursor, LIVE tags) · lavender `#C7B8E8/#A894BE/#7E6A99` structure/muted · ink `#F7F0EA` on `#0B030E`. Brass era is OVER — no amber/brass hex survives the regrade.
2. **Cinema-when-idle**: effects breathe when idle; they calm (pause/dim) the moment real work happens (`data-state="working"`).
3. **Readability sacred**: solid `.90` slabs under content; light kisses edges only, never over text.
4. **No decorative text**: every string functional. Nothing added beyond the approved anchor.
5. **Slow-drift motion only**: durations in seconds (9s–140s), transform/opacity only, `prefers-reduced-motion` kills all of it.
6. **One voice**: her presence speaks in exactly ONE place — the capsule.
7. **Security unchanged**: session-token auth, asset scope, keys — untouched. Grain/kisses are inline CSS/SVG data-URIs (no new fs scope).

## 1. What exists today (verified on disk 2026-08-24)

| Fact | Where |
|---|---|
| Single token source, brass/graphite | `src/index.css` `:root` (+ ~30 hardcoded brass `rgba()` in component classes below it) |
| Tailwind brass scale 50–700 + graphite | `tailwind.config.js` |
| Brass class usage outside CSS | `App.tsx` ×1, `CommandPalette.tsx` ×1, `LauncherPanel.tsx` ×2, `ui/index.tsx` (btn-brass/badge variants), `FloatingPanel.tsx` (`glow-brass`) |
| Motion presets + reduced-motion helper | `src/lib/motion.ts` |
| Modes: focus / glance / theater / stage, letterbox 6% flat black | `src/stores/workspace-store.ts`, `App.tsx` |
| Atmosphere = video layer + scrim; dot-grid fallback | `AtmosphereLayer.tsx`, `App.tsx` |
| Left rail = hover-triggered 280px slide-out (Tools/Active/Projects) | `LeftRail.tsx` |
| Fonts already self-hosted: Syne / Outfit / JetBrains Mono | `src/index.css` — same three families v5 uses ✓ |
| Narrator status-line engine exists | `src/lib/narrator.ts` (capsule voice source candidate) |

## 2. Phase plan

### Phase 1 — Token regrade + Spine shell *(this is the foundation everything else sits on)*
**You will see:** the whole app recolored from brass-on-graphite to peach/burgundy/lavender on the near-black plum `#0B030E`; a slim permanent 86px spine down the left edge (aperture mark, vertical HANA**TRA** FLOW wordmark, mode nav, clock) replacing the "hidden until hover" rail as the primary chrome.

Work items:
1. **Regrade `src/index.css` `:root`** to the v5 vocabulary: `--peach/--peach-hot/--burgundy/--burg-rich/--cyan-alive/--lav/--lav-mut/--lav-faint/--ink/--bg0/--slab/--edge/--edge-hi` + gradients/shadows rebuilt on peach (v5 §:root values verbatim).
2. **Sweep hardcoded brass** `rgba(240,196,101,*)` / `rgba(217,169,78,*)` in index.css component classes (hairlines, glows, btn-brass, scrollbars, selection, keyframes) → tokenized peach equivalents.
3. **Regrade `tailwind.config.js`**: `brass` scale → `peach` scale (v5-mapped steps); add `burgundy`/`lavender`/`alive` scales; remap `graphite` to the plum ramp. Update the ~6 component usages (`App.tsx`, `CommandPalette.tsx`, `LauncherPanel.tsx`, `ui/index.tsx`, `FloatingPanel.tsx`) + any test fixtures.
4. **SpineShell component** (`src/components/SpineShell.tsx`): aperture mark (conic peach/burgundy), living-thread rail (static gradient in P1 — pulse animates in P2), vertical wordmark, nav wired to EXISTING modes (FOCUS→focusMode, GLANCE→glanceMode, DEEP WORK→theater/stage), clock (existing `Clock.tsx` logic reused). Core node renders static in P1.
5. **LeftRail becomes the spine flyout**: same content (Tools/Active/Projects), opened from a spine affordance; edge-hover trigger retained so nothing regresses.
6. **Panel surface regrade** (`FloatingPanel.tsx` + glass classes): graphite glass → burgundy slab `rgba(33,10,27,.90)` with lavender `--edge`; active panel gets the peach edge-kiss hairline (`.hot`). NO backdrop-blur on panels (readability + perf); blur stays capsule-only (P2).

Acceptance: vitest + tsc + `npm run build` green; grep proves zero brass hex remain; side-by-side screenshot vs v5 palette; security smoke still 13/13; no behavior change beyond chrome layout.

### Phase 2 — Presence engine (her, alive) + Director
**You will see:** the thread-pulse rising up the spine; her capsule top-right (spinning ring, heartbeat heart, radar halo, cycling voice line — the ONLY place she speaks); the IDLE↔WORKING director switch that calms every effect while you work.

Work items:
1. **Thread pulse** (CSS `rise` keyframe, 9s, pauses in working state).
2. **Core node + capsule node**: conic spin ring (`@property --ang`, 22s), heartbeat (6s), halo ping (7s) — v5 values verbatim.
3. **PresenceCapsule component**: voice line cycles from `narrator.ts` state (12s cadence, 1.1s crossfade); falls back to quiet when no lines. One instance app-wide.
4. **Director state**: `presenceState: "idle" | "working"` in `workspace-store` (derived: any terminal active or typing → working; manual override pill too), driving `body[data-state]`.
5. **Cyan discipline audit**: existing live/emerald dots across panels → cyan alive-tokens ONLY where they mean "live".

Acceptance: reduced-motion kills all presence animation; working-state pauses thread/rings/halo/kisses; exactly one voice surface; vitest green.

### Phase 3 — Deep-field parallax + Cinematic cut upgrade
**You will see:** three slow color fields drifting behind everything (burgundy/lavender/cyan), leaning subtly with your mouse (≤16px); the CINEMATIC button cutting letterbox bars with peach hairlines, vignette, scene stamp, and every non-active panel dimming while the active one keeps its warm edge.

Work items:
1. **DeepField component**: 3 blurred radial blobs (blur 110px, mix-blend screen, drift 96/118/140s alternate) behind chrome; rAF lerp parallax (factor .035, deep ≤16px, capsule ≤6px); hidden when atmosphere video paints (video wins, zero decoder cost — pure CSS/divs).
2. **Cinematic cut**: upgrade the EXISTING theater/stage path — letterbox 7% with peach hairline edges, vignette `.22→1`, stamp wipe-reveal, non-active panels `.55 opacity / saturate(.7)`, active panel keeps `--edge-hi`. No parallel mode system added.
3. **Perf guards**: transform/opacity-only, `will-change` on the two parallax layers only, everything pauses under reduced-motion + working state.

Acceptance: CDP perf harness — 60fps idle pan, 0 long tasks during cine cut; smokes green; transparent-window compositing verified (mix-blend fallback: plain alpha stacking if WebView2 disagrees).

### Phase 4 — Friction fixes + measurement
**You will see:** dock pills, scrollbars, selection, focus rings all speaking the new language; film grain at 5%; numbers proving nothing regressed.

Work items: dock pills → v5 pill language (cinepill peach gradient for CINEMATIC); grain overlay (inline SVG data-URI, opacity .05); full CDP perf pass vs the 60fps budget (palette/glance/embed gates must stay green); edge-snap-feel smoke re-run on a properly-sized window (pre-existing nit); `ux-standards.md` updated to SOVEREIGN laws.

## 3. Guardrails (every phase)

- Work happens on a branch in `D:\HANATRA\hanatra-flow`. **No commit/push without your recorded word.**
- No Rust/backend changes expected; if one surfaces, it comes back to you first.
- Native webview embeds never get CSS painted over their shells (kiss/grain layers stay z-index 0 inside panels).
- Every phase ends green: vitest + tsc + build (+ cargo check untouched-or-green) before anything is shown.
- Ratchet gate applies when a phase lands: spec → evidence → `release.json`.

## 4. Risks (honest)

| Risk | Mitigation |
|---|---|
| Token rename touches tests/fixtures | Surface is small (~8 files, grepped); sweep + full suite before showing |
| `mix-blend-mode: screen` over a transparent Tauri window | Verify early in P3 on the real window; fallback = plain alpha stacking (looks 95% same) |
| Blur/glow cost on WebView2 | Panels stay solid slabs (no blur); blur only on capsule; kisses are pre-blurred radials, cheap |
| Brand-empty smoke expects old mark behavior | Spine keeps the aperture mark; smoke re-run in P1 acceptance |

## 5. Sign-off

Approve to start Phase 1 (token regrade + spine shell). Each phase lands separately with evidence before the next begins.
