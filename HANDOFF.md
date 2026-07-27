# HANATRA Flow — Handoff Package

**Date:** 2026-07-25 (runtime perf ticks 1–5 + release rebuild 19:12)  
**Branch:** `codex/hanatra-proof-mvp` (parent `D:\HANATRA`; Flow also restored via `git checkout … -- hanatra-flow`)  
**Canonical product:** `D:\HANATRA\hanatra-flow`  
**Git:** **local only** — no `origin`. Do **not** push.  
**Operator PC:** Windows 11 / ultrawide 3440×1440 / WebView2 DPR=2 / Tauri `scale_factor`=1  

**Product tip (Siphon/Stage):** `fe63322` / HANDOFF-cited `ee1336c` (same feature set; parent commit id may differ by checkout path)  
**Working tree:** Siphon/Stage + **uncommitted runtime perf** (ticks 1–5). Commit when operator asks.

**Release build (2026-07-25 19:12):** `npx tauri build` PASS.  
Artifacts:
- `src-tauri\target\release\hanatra-flow.exe` (~19.7 MB, 19:12:44)
- NSIS `bundle\nsis\HANATRA Flow_0.1.0_x64-setup.exe`
- MSI `bundle\msi\HANATRA Flow_0.1.0_x64_en-US.msi`  

Health: `GET :19473/api/v1/health` → `{"status":"ok","version":"0.1.0"}` (exe PID 16472 post-rebuild).

**Verify pre-build:** `npx tsc --noEmit` clean · `npx vitest run` → **160** PASS.

**AI_OS pointer:** `D:\AI_OS_VERSION_1\agent-reference-notes\2026-07-25-hanatra-flow-release-perf-handoff.md`

---

## 0. Status report (2026-07-25 evening)

| Area | Status |
|------|--------|
| Siphon Quartet / Cascade 2×2 / Stage Mode | SHIPPED (prior tip) |
| Runtime perf (store selectors, drag local geo, blur/atmosphere, xterm/webview coalesce) | IN TREE, uncommitted |
| Release `.exe` / NSIS / MSI | REBUILT 19:12 with perf tree |
| Perf loop | STOPPED (operator) |
| Source wipe risk | **HIGH** — tree wiped ~17:24 and again before rebuild; recover via `git checkout codex/hanatra-proof-mvp -- hanatra-flow` |
| Git durability | Flow historically local-only; parent checkout is recovery path — **commit + backup soon** |

### Runtime perf summary (uncommitted)

1. Fine-grained Zustand selectors (killed bare `useWorkspaceStore()` storms)  
2. Drag/resize `liveGeo` → store commit on mouseup only  
3. `memo(FloatingPanel)` + boolean siphon/veil selectors  
4. Persist skip while `settlingPanelId` set  
5. No glass/Glance blur over HD atmosphere; pause video when hidden  
6. Terminal: rAF ResizeObserver; skip fit when ghosted; blink off when muted  
7. Webview: primitive selectors; rAF-coalesce HWND `pushBounds`  
8. SiphonTabStrip + App dock: string signatures (ignore x/y spam)  
9. Removed root `smoke-*.png` (evidence/ kept)

**Plateau:** remaining `s.panels` only on `WorkspaceCanvas` (list) + `GlanceMode` (mount-only).

### Resume

```powershell
cd D:\HANATRA\hanatra-flow
& 'D:\HANATRA\hanatra-flow\src-tauri\target\release\hanatra-flow.exe'
curl.exe -sS http://127.0.0.1:19473/api/v1/health
# if tree wiped again:
cd D:\HANATRA; git checkout codex/hanatra-proof-mvp -- hanatra-flow
# then re-check perf files (liveGeo / dockSig) still present before rebuild
```

### Next (operator pick)

1. Commit perf tree on proof-mvp (or nest Flow git again) + backup  
2. Run NSIS installer locally if replacing daily driver  
3. Live jank soak with Siphon Quartet + atmosphere MP4  
4. Deferred product: soft restore / named atmosphere profiles (unchanged)

### One-line

> Flow release 19:12 ships Siphon/Stage + runtime perf; health ok; commit/backup urgently after double wipe today.

---

## 1. Session intent (prior — Stage Mode ship)

Ship **Cinematic Stage Mode** (operator green light after panel-tabbing fix). Preserve Siphon Quartet / Cascade / stacking / Ctrl+Tab. Leave cold-agent handoff with rebuild note for release `.exe`.

---

## 2. What shipped this session (committed `ee1336c`)

| Batch | Summary |
|-------|---------|
| **Siphon Quartet** | `ensureSiphonQuartet` / `siphonTo` / `cycleSiphon`; `meta.siphonGroup=quartet`; staircase (step 36); live-only `SiphonTabStrip`; palette `siphon-quartet`; `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| **Cascade ≠ Siphon** | `cascadePanels` → 2×2 quadrants LT/LB/RT/RB (first 4 visible); palette hint `2×2 quadrants` |
| **Ghost duck** | Quartet ghosts: transparent shell + hidden xterm; PTY kept alive |
| **Robustness (P0/P1)** | Ghost stdin guard + blur/`disableStdin`/focus; restore minimized before mint; cap all tagged; Ctrl+Tab gated on palette/glance; Quartet members skip theater dim; ghost content `pointer-events:none` |

### 2a. UI regression fix (2026-07-25, post-release operator report)

| Issue | Root cause | Fix |
|-------|------------|-----|
| Siphon / Theater “missing” | Palette `z-[100]` lost to unbounded `panel.zIndex` (`nextZ`); Ctrl+K buried under panels so Siphon/Theater could not be reached | `WorkspaceCanvas` `z-10 isolate` traps panel z; palette `z-[9999]`, Glance `z-[9998]` |
| See-through duck weak / gone | Ducked web shells kept opaque glass parent (content transparent alone does not punch through); Siphon strip gated on `isActive` so strip vanished when focus left Quartet | FloatingPanel shell transparent when `shouldPaintEmbedVeil`; strip uses `liveSiphonId` |
| Ctrl+K behind panels | Same stacking bug | Same overlay z + canvas isolate |

**Verify:** `npx tsc --noEmit` clean; vitest store+atmosphere+lens **65** PASS.

### 2b. Panel tabbing fix (2026-07-25)

| Issue | Root cause | Fix |
|-------|------------|-----|
| Ctrl+Tab skips / feels janky | Key-repeat fired multiple `cycleSiphon`; bubble-phase lost to xterm | Capture-phase handler; ignore `e.repeat`; `stopPropagation` |
| Strip highlight wrong when focus left Quartet | Strip used `activePanelId === id` not `liveSiphonId` | `SiphonTabStrip` selects via `liveSiphonId`; `tabIndex={-1}` |
| Fallback-live xterm stole keys | Non-ghost paint slot still `term.focus()` / stdin while chat etc. active | `stdinMuted` when siphon member && !isActive |
| Ghost shells ate clicks / wrong focus | Only content had `pointer-events:none`; shell still hit-tested | Full ghost shell `pointerEvents: none` |
| Click / re-siphon z thrash | `focusPanel` always bumped `nextZ` | No-op when already active + on top |

**Verify:** `npx tsc --noEmit`; vitest store+atmosphere+lens **67** PASS. **Rebuild `.exe`** to pick up.

### 2c. Cinematic Stage Mode (2026-07-25)

| Piece | Behavior |
|-------|----------|
| Session flag | `stageMode` + latch `stageTheaterPrior` (no settings kv) |
| Islands | Inactive !minimized → CSS `scale(0.72)` + opacity `0.42`; active → 1/1; **no** geometry writes |
| Theater | Enter Stage forces theater on; exit restores prior; `toggleTheaterMode` while Stage → `exitStageMode` only; `setTheaterMode(false)` while Stage → no-op |
| Letterbox | Soft bars ~6% vh top+bottom @ `z-[70]` iff `stageMode && atmosphereVideoActive` |
| Surfaces | Palette `stage-mode` (Clapperboard); `Ctrl+Shift+S`; Esc: Glance → Palette → **Stage** → Theater → Minimize |
| Siphon | Quartet members keep opacity 1 (see-through); Stage scale still applies to inactive shells |
| Out (not built) | Curtain; Glance rewrite; HWND island bounds; auto-theater-on-Focus |

**Verify:** `npx tsc --noEmit` clean; store+motion+lens+atmosphere vitest **81** PASS.

**Specs / missions:**
- Spec: `docs/superpowers/specs/2026-07-24-hanatra-flow-stage-mode-design.md`
- Plan: `docs/superpowers/plans/2026-07-24-hanatra-flow-stage-mode.md`
- Mission: `00_OS/missions/hanatra-flow-stage-mode.md`
- Menu: `00_OS/missions/hanatra-flow-next.md`

### Key files (Stage Mode)

```
src/stores/workspace-store.ts (+ .test.ts)
src/lib/motion.ts (+ .test.ts)
src/components/FloatingPanel.tsx
src/App.tsx
src/components/CommandPalette.tsx
src/lib/workspace-lens.ts (+ .test.ts)
```

### Key files (Siphon session — prior)

```
src/stores/workspace-store.ts (+ .test.ts)
src/components/FloatingPanel.tsx
src/components/SiphonTabStrip.tsx
src/components/panels/TerminalPanel.tsx
src/components/CommandPalette.tsx
src/App.tsx
src/lib/workspace-lens.ts
src/lib/workspace-scenes.ts
scripts/playwright-perf-snap-cascade-smoke.mjs
```

---

## 3. How to resume

### Release app (preferred daily use)

```powershell
# After Stage Mode: rebuild first, then:
cd D:\HANATRA\hanatra-flow
npx tauri build

# Portable release binary (no installer):
& 'D:\HANATRA\hanatra-flow\src-tauri\target\release\hanatra-flow.exe'

# Or run NSIS setup once, then Start Menu → HANATRA Flow:
& 'D:\HANATRA\hanatra-flow\src-tauri\target\release\bundle\nsis\HANATRA Flow_0.1.0_x64-setup.exe'

curl.exe -sS http://127.0.0.1:19473/api/v1/health
# expect: {"status":"ok","version":"0.1.0"}
```

| Artifact | Path |
|----------|------|
| Release `.exe` | `src-tauri\target\release\hanatra-flow.exe` (~18.8 MB) |
| NSIS setup | `src-tauri\target\release\bundle\nsis\HANATRA Flow_0.1.0_x64-setup.exe` (~4.6 MB) |
| MSI | `src-tauri\target\release\bundle\msi\HANATRA Flow_0.1.0_x64_en-US.msi` (~6.9 MB) |

Rebuild after Stage/Siphon/product changes: `cd D:\HANATRA\hanatra-flow; npx tauri build`

### Dev (CDP / iterate)

```powershell
cd D:\HANATRA\hanatra-flow

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222 --remote-allow-origins=*"
npx tauri dev

curl.exe -sS http://127.0.0.1:19473/api/v1/health
npx vitest run src/stores/workspace-store.test.ts src/lib/motion.test.ts src/lib/workspace-lens.test.ts src/lib/workspace-atmosphere.test.ts
npx tsc --noEmit
```

Manual feel:
- **Ctrl+K → Stage Mode** / **Ctrl+Shift+S** — inactive panels island-scale; theater forced; Esc exits Stage (restores prior theater)
- **Ctrl+K → Siphon Quartet** — 4 staircase terminals; only live shows `[1][2][3][4]`; ghosts see through atmosphere
- **Ctrl+Tab** cycles (skipped while palette/glance open); ghost must not eat keys
- **Ctrl+K → Cascade panels** — 2×2 desk (not staircase)
- Letterbox only with atmosphere video + Stage on

**Git:** Tip `ee1336c` committed locally. **Do not push.**

---

## 4. Known ceilings

| Item | Notes |
|------|-------|
| Siphon Quartet | Terminal-only; Summon opens bare shells (no auto Claude/Codex quartet); true single-window tabs = Out |
| Cascade 2×2 | First **4 non-minimized any type** — can mix siphon + chat/webview |
| Ghost PTY | Stdin guarded; sessions stay mounted |
| Stage Mode | CSS scale does not shrink hit-test box or HWND; mitigated by forced theater duck. Letterbox cosmetic only. |
| Dev vs release | Daily use: release `hanatra-flow.exe` or NSIS (see §3). Dev still `npx tauri dev` for CDP. **Rebuild required** for Stage in `.exe`. |
| Bundle / signing | Unsigned — SmartScreen may warn on NSIS. Code-signing Out unless operator buys cert. |

---

## 5. Next feature menu (operator-ranked)

See [`00_OS/missions/hanatra-flow-next.md`](../00_OS/missions/hanatra-flow-next.md).

| Rank | Item | Size | Status |
|------|------|------|--------|
| **Done** | **True Windows `.exe` / NSIS** | M | SHIPPED 2026-07-25 — release + bundles; health OK |
| **Done** | **Cinematic Stage Mode** | M | SHIPPED `ee1336c` |
| Done | Siphon Quartet + Cascade 2×2 + robustness | M | SHIPPED `ee1336c` |
| **Next** | Rebuild `.exe` for Stage · pick deferred menu item | — | Awaiting |

### Done — True `.exe` application experience (2026-07-25)

**Thin mission:** `D:\HANATRA\00_OS\missions\hanatra-flow-windows-exe.md`

**Done metric:** `npx tauri build` PASS; portable `hanatra-flow.exe` launches UI; `GET :19473/api/v1/health` → ok; NSIS + MSI produced. Paths in §3.

**Operator optional next:** run NSIS setup once for Start Menu + uninstall (unsigned — SmartScreen may warn).

**Out (still):** code-signing purchase; auto-update; Start-with-Windows; frameless chrome changes.

### Done — Cinematic Stage Mode (2026-07-25)

**Thin mission:** `D:\HANATRA\00_OS\missions\hanatra-flow-stage-mode.md`

**Surfaces:** Ctrl+K → Stage Mode · `Ctrl+Shift+S` · Esc Stage-before-theater

**Out (still):** curtain; Glance rewrite; HWND island bounds; auto-theater-on-Focus.

---

## 6. Package index

```
hanatra-flow/HANDOFF.md                                              - this file (canonical)
00_OS/missions/hanatra-flow-next.md                                  - ranked menu
00_OS/missions/hanatra-flow-siphon-quartet.md                        - Siphon (SHIPPED in tree)
00_OS/missions/hanatra-flow-windows-exe.md                           - exe thin mission (SHIPPED)
00_OS/missions/hanatra-flow-stage-mode.md                            - Stage Mode (SHIPPED in tree)
docs/superpowers/specs/2026-07-24-hanatra-flow-stage-mode-design.md
docs/superpowers/plans/2026-07-24-hanatra-flow-stage-mode.md
docs/superpowers/specs/2026-07-24-hanatra-flow-siphon-quartet-design.md
D:\AI_OS_VERSION_1\agent-reference-notes\2026-07-25-hanatra-flow-handoff.md
```

---

## 7. One-line resume prompt

> Siphon Quartet + Cascade + Stage Mode **in tree uncommitted**. Release `.exe` needs **rebuild** for Stage. Canonical: `D:\HANATRA\hanatra-flow\HANDOFF.md` (local-only; no push).
