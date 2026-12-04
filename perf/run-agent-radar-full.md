# Flow perf run — agent-radar-full

- **Mode:** dev
- **Surface:** 1529x639 @DPR 2.25
- **Display:** ~75Hz (budget 13.33ms/frame)
- **Sample:** 6000ms per scenario
- **Pass rule:** p95 <= budget x 1.6 and jank <= 5%
- **Compared against:** baseline-full

| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |
|---|---|---|---|---|---|---|---|---|---|
| idle-empty | PASS | 74.87 | 13.3 | **13.5** | 13.6 | 13.7 | 0% | 0 / 0ms | -3.4 |
| idle-one-terminal | PASS | 74.79 | 13.3 | **13.5** | 13.6 | 13.6 | 0% | 0 / 0ms | -3.4 |
| drag-panel | PASS | 74.74 | 13.3 | **13.5** | 13.6 | 13.7 | 0% | 0 / 0ms | -3.4 |
| quartet-idle | PASS | 74.83 | 13.3 | **13.5** | 13.6 | 13.9 | 0% | 0 / 0ms | -3.4 |
| quartet-cycle | PASS | 74.65 | 13.3 | **13.5** | 13.6 | 26.3 | 0.22% | 0 / 0ms | -3.4 |
| terminal-flood | PASS | 74.93 | 13.3 | **13.5** | 13.6 | 13.6 | 0% | 0 / 0ms | -3.3 |
| drag-during-flood | PASS | 74.76 | 13.3 | **13.5** | 13.5 | 13.6 | 0% | 0 / 0ms | -3.3 |
| resize-panel | PASS | 74.66 | 13.3 | **13.5** | 13.6 | 13.7 | 0% | 0 / 0ms | -3.4 |
| cascade-churn | PASS | 74.85 | 13.3 | **13.5** | 13.6 | 13.6 | 0% | 0 / 0ms | -3.4 |
| palette-churn | PASS | 73.36 | 13.3 | **13.5** | 26.7 | 26.8 | 2.03% | 0 / 0ms | -3.4 |
| glance-churn | PASS | 74.87 | 13.3 | **13.5** | 13.5 | 13.8 | 0% | 0 / 0ms | -3.3 |
| webviews-idle | PASS | 74.87 | 13.3 | **13.5** | 13.6 | 13.8 | 0% | 0 / 0ms | -3.3 |
| drag-with-webviews | PASS | 74.77 | 13.3 | **13.5** | 13.5 | 13.5 | 0% | 0 / 0ms | -3.4 |
| resize-with-webviews | PASS | 74.56 | 13.3 | **13.5** | 13.5 | 13.5 | 0% | 0 / 0ms | -3.4 |
| ttv-palette-open | PASS | 71.06 | 13.3 | **13.6** | 26.7 | 26.7 | 4.11% | 0 / 0ms | — |
| ttv-glance-open | PASS | 73.34 | 13.3 | **13.5** | 13.5 | 13.5 | 0% | 0 / 0ms | — |
| ttv-embed-create | PASS | 74.29 | 13.3 | **13.4** | 13.5 | 13.6 | 0% | 0 / 0ms | — |
| idle-atmosphere | PASS | 74.8 | 13.3 | **13.5** | 13.6 | 13.8 | 0% | 0 / 0ms | -3.4 |
| drag-over-atmosphere | PASS | 74.7 | 13.3 | **13.5** | 13.6 | 16.9 | 0% | 0 / 0ms | -3.3 |
| quartet-atmosphere-stage | PASS | 74.84 | 13.3 | **13.5** | 13.5 | 13.6 | 0% | 0 / 0ms | -3.4 |
| webviews-over-atmosphere | PASS | 74.8 | 13.3 | **13.5** | 13.6 | 13.7 | 0% | 0 / 0ms | -3.3 |
| drag-webviews-over-atmosphere | PASS | 74.76 | 13.3 | **13.5** | 13.5 | 13.6 | 0% | 0 / 0ms | -3.3 |

## Responsiveness (long animation frames + input latency)

| scenario | LoAF | max ms | max blocking | style+layout ms | slow events | p95 ms | max ms | slowest |
|---|---|---|---|---|---|---|---|---|
| idle-empty | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| idle-one-terminal | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-panel | 0 | 0 | 0 | 0 | 542 | 56 | 56 | pointerout |
| quartet-idle | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| quartet-cycle | 0 | 0 | 0 | 0 | 54 | 40 | 40 | pointerout |
| terminal-flood | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-during-flood | 0 | 0 | 0 | 0 | 545 | 48 | 56 | pointerdown |
| resize-panel | 0 | 0 | 0 | 0 | 414 | 56 | 56 | pointerout |
| cascade-churn | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| palette-churn | 0 | 0 | 0 | 0 | 117 | 40 | 40 | pointerover |
| glance-churn | 0 | 0 | 0 | 0 | 51 | 40 | 40 | pointerover |
| webviews-idle | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-with-webviews | 0 | 0 | 0 | 0 | 1417 | 48 | 56 | pointerout |
| resize-with-webviews | 0 | 0 | 0 | 0 | 1127 | 48 | 56 | pointerout |
| ttv-palette-open | 0 | 0 | 0 | 0 | 110 | 40 | 40 | pointerover |
| ttv-glance-open | 0 | 0 | 0 | 0 | 88 | 40 | 40 | pointerout |
| ttv-embed-create | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| idle-atmosphere | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-over-atmosphere | 0 | 0 | 0 | 0 | 554 | 48 | 56 | pointerout |
| quartet-atmosphere-stage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| webviews-over-atmosphere | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-webviews-over-atmosphere | 0 | 0 | 0 | 0 | 1473 | 64 | 64 | pointerout |

## Time-to-visible (Phase 1)

| scenario | interaction | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|---|
| ttv-palette-open | palette.open | 10 | **18.7** | **43** | 43 |
| ttv-glance-open | glance.open | 8 | **13.3** | **15** | 15 |
| ttv-embed-create | embed.create | 6 | **18.8** | **24** | 24 |

## Event rates

| scenario | rates |
|---|---|
| idle-empty | — |
| idle-one-terminal | — |
| drag-panel | store.workspaceCommit 21.6/s |
| quartet-idle | — |
| quartet-cycle | store.workspaceCommit 2.9/s |
| terminal-flood | pty.frameLive 5572.9/s |
| drag-during-flood | pty.frameLive 10049.4/s, store.workspaceCommit 29.2/s |
| resize-panel | store.workspaceCommit 1.5/s |
| cascade-churn | store.workspaceCommit 1.1/s |
| palette-churn | store.workspaceCommit 3.5/s |
| glance-churn | store.workspaceCommit 1.4/s |
| webviews-idle | — |
| drag-with-webviews | ipc.webviewSetBounds 66.9/s, store.workspaceCommit 56.7/s |
| resize-with-webviews | ipc.webviewSetBounds 51.8/s, store.workspaceCommit 1.8/s |
| ttv-palette-open | store.workspaceCommit 29.2/s |
| ttv-glance-open | store.workspaceCommit 18.3/s |
| ttv-embed-create | store.workspaceCommit 8/s, ipc.webviewSetBounds 8/s, ipc.webviewOpen 2.8/s |
| idle-atmosphere | — |
| drag-over-atmosphere | store.workspaceCommit 25.9/s |
| quartet-atmosphere-stage | — |
| webviews-over-atmosphere | — |
| drag-webviews-over-atmosphere | ipc.webviewSetBounds 66/s, store.workspaceCommit 56.7/s |

## What each scenario is for

- **idle-empty** — Floor. Anything above budget here is pure chrome cost.
- **idle-one-terminal** — One live PTY + xterm, nothing moving.
- **drag-panel** — The hot path: liveGeo per mousemove, snapPreview store commits, layout-animated left/top.
- **quartet-idle** — Four live PTYs with three ghosted terminals still consuming output.
- **quartet-cycle** — Ctrl+Tab churn: ghost/live swaps, xterm refit, focus moves.
- **terminal-flood** — PTY -> WebSocket -> term.write pump under sustained output.
- **drag-during-flood** — Layout animation competing with terminal output.
- **resize-panel** — Resize animates width/height and refits xterm every frame.
- **cascade-churn** — Four simultaneous geometry springs — the multi-panel layout transition.
- **palette-churn** — Command palette open/close: overlay mount plus full-canvas restack.
- **glance-churn** — Glance overview mounts a card per panel with layout animation.
- **webviews-idle** — Two native WebView2 child HWNDs sitting still.
- **drag-with-webviews** — Dragging while native HWND bounds are pushed over IPC each frame.
- **resize-with-webviews** — Resize plus HWND bounds sync — the worst IPC amplification path.
- **ttv-palette-open** — Command palette store flip → overlay DOM visible.
- **ttv-glance-open** — Glance toggle → overlay DOM visible.
- **ttv-embed-create** — Hydrate a webview panel → native open IPC (was ~470ms deferred).
- **idle-atmosphere** — Video decode under a transparent window, nothing else running.
- **drag-over-atmosphere** — Layout-animated geometry composited over decoding video.
- **quartet-atmosphere-stage** — Video, four PTYs, Stage scaling and letterbox together.
- **webviews-over-atmosphere** — Native embeds veiled over video — the configuration the operator actually runs.
- **drag-webviews-over-atmosphere** — Full worst case: drag + HWND sync + veil + video decode.