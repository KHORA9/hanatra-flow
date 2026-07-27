# Flow perf run — loaf-probe

- **Mode:** release
- **Surface:** 1720x719 @DPR 2
- **Display:** ~60Hz (budget 16.67ms/frame)
- **Sample:** 6000ms per scenario
- **Pass rule:** p95 <= budget x 1.6 and jank <= 5%
- **Compared against:** baseline-full

| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |
|---|---|---|---|---|---|---|---|---|---|
| idle-empty | PASS | 59.96 | 16.7 | **16.9** | 17.1 | 17.2 | 0% | 0 / 0ms | 0 |
| idle-one-terminal | PASS | 59.77 | 16.7 | **17** | 17.1 | 17.2 | 0% | 0 / 0ms | +0.1 |
| drag-panel | PASS | 59.64 | 16.7 | **17** | 17.1 | 17.1 | 0% | 0 / 0ms | +0.1 |
| quartet-idle | PASS | 59.93 | 16.7 | **16.9** | 17.1 | 17.2 | 0% | 0 / 0ms | 0 |
| quartet-cycle | PASS | 59.81 | 16.7 | **17** | 17.1 | 17.1 | 0% | 0 / 0ms | +0.1 |
| terminal-flood | PASS | 59.83 | 16.7 | **16.9** | 17 | 17 | 0% | 0 / 0ms | +0.1 |
| drag-during-flood | PASS | 59.6 | 16.7 | **16.8** | 16.9 | 16.9 | 0% | 0 / 0ms | 0 |
| resize-panel | PASS | 59.74 | 16.7 | **17** | 17.1 | 17.3 | 0% | 0 / 0ms | +0.1 |
| cascade-churn | PASS | 59.84 | 16.7 | **16.9** | 17 | 17 | 0% | 0 / 0ms | 0 |
| palette-churn | PASS | 59.83 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | 0 |
| glance-churn | PASS | 59.97 | 16.7 | **17** | 17.1 | 17.3 | 0% | 0 / 0ms | +0.2 |
| webviews-idle | PASS | 59.92 | 16.7 | **17** | 17.2 | 18.8 | 0% | 0 / 0ms | +0.2 |
| drag-with-webviews | PASS | 59.98 | 16.7 | **17.1** | 17.2 | 18.5 | 0% | 0 / 0ms | +0.2 |
| resize-with-webviews | PASS | 59.95 | 16.7 | **17** | 17.2 | 18.5 | 0% | 0 / 0ms | +0.1 |
| idle-atmosphere | PASS | 59.93 | 16.7 | **17** | 17.1 | 17.1 | 0% | 0 / 0ms | +0.1 |
| drag-over-atmosphere | PASS | 59.73 | 16.7 | **17** | 17.1 | 17.3 | 0% | 0 / 0ms | +0.2 |
| quartet-atmosphere-stage | PASS | 59.9 | 16.7 | **17** | 17.1 | 17.2 | 0% | 0 / 0ms | +0.1 |
| webviews-over-atmosphere | PASS | 60.01 | 16.7 | **16.9** | 17 | 17 | 0% | 0 / 0ms | +0.1 |
| drag-webviews-over-atmosphere | PASS | 59.75 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | +0.1 |

## Responsiveness (long animation frames + input latency)

| scenario | LoAF | max ms | max blocking | style+layout ms | slow events | p95 ms | max ms | slowest |
|---|---|---|---|---|---|---|---|---|
| idle-empty | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| idle-one-terminal | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-panel | 0 | 0 | 0 | 0 | 11 | 32 | 32 | pointerup |
| quartet-idle | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| quartet-cycle | 0 | 0 | 0 | 0 | 36 | 16 | 16 | pointerout |
| terminal-flood | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-during-flood | 0 | 0 | 0 | 0 | 5 | 32 | 32 | pointerdown |
| resize-panel | 0 | 0 | 0 | 0 | 110 | 24 | 32 | pointerout |
| cascade-churn | 0 | 0 | 0 | 0 | 22 | 16 | 16 | pointerout |
| palette-churn | 0 | 0 | 0 | 0 | 277 | 136 | 136 | pointerover |
| glance-churn | 0 | 0 | 0 | 0 | 109 | 1336 | 1336 | pointerover |
| webviews-idle | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-with-webviews | 0 | 0 | 0 | 0 | 15 | 24 | 24 | pointerover |
| resize-with-webviews | 0 | 0 | 0 | 0 | 55 | 24 | 24 | pointerout |
| idle-atmosphere | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-over-atmosphere | 0 | 0 | 0 | 0 | 11 | 32 | 32 | pointerup |
| quartet-atmosphere-stage | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| webviews-over-atmosphere | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-webviews-over-atmosphere | 0 | 0 | 0 | 0 | 15 | 32 | 32 | pointerup |

## Event rates

| scenario | rates |
|---|---|
| idle-empty | — |
| idle-one-terminal | — |
| drag-panel | store.workspaceCommit 24.5/s |
| quartet-idle | — |
| quartet-cycle | store.workspaceCommit 2.9/s |
| terminal-flood | pty.frameLive 5252.5/s |
| drag-during-flood | pty.frameLive 11613.6/s, store.workspaceCommit 39.2/s |
| resize-panel | store.workspaceCommit 1.6/s |
| cascade-churn | store.workspaceCommit 1.1/s |
| palette-churn | store.workspaceCommit 3.6/s |
| glance-churn | store.workspaceCommit 1.4/s |
| webviews-idle | — |
| drag-with-webviews | store.workspaceCommit 23.3/s, ipc.webviewSetBounds 1.7/s |
| resize-with-webviews | store.workspaceCommit 1.5/s, ipc.webviewSetBounds 1.2/s |
| idle-atmosphere | — |
| drag-over-atmosphere | store.workspaceCommit 23.1/s |
| quartet-atmosphere-stage | — |
| webviews-over-atmosphere | — |
| drag-webviews-over-atmosphere | store.workspaceCommit 27.4/s, ipc.webviewSetBounds 1.7/s |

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
- **idle-atmosphere** — Video decode under a transparent window, nothing else running.
- **drag-over-atmosphere** — Layout-animated geometry composited over decoding video.
- **quartet-atmosphere-stage** — Video, four PTYs, Stage scaling and letterbox together.
- **webviews-over-atmosphere** — Native embeds veiled over video — the configuration the operator actually runs.
- **drag-webviews-over-atmosphere** — Full worst case: drag + HWND sync + veil + video decode.