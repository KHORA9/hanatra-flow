# Flow perf run — baseline-full

- **Mode:** release
- **Surface:** 1720x719 @DPR 2
- **Display:** ~60Hz (budget 16.67ms/frame)
- **Sample:** 6000ms per scenario
- **Pass rule:** p95 <= budget x 1.6 and jank <= 5%
- **Compared against:** baseline-pre-phase1

| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |
|---|---|---|---|---|---|---|---|---|---|
| idle-empty | PASS | 59.9 | 16.7 | **16.9** | 17.1 | 17.2 | 0% | 0 / 0ms | 0 |
| idle-one-terminal | PASS | 59.8 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | 0 |
| drag-panel | PASS | 59.68 | 16.7 | **16.9** | 17 | 17.2 | 0% | 0 / 0ms | -0.1 |
| quartet-idle | PASS | 59.81 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | -0.1 |
| quartet-cycle | PASS | 59.88 | 16.7 | **16.9** | 17 | 17.2 | 0% | 0 / 0ms | -0.1 |
| terminal-flood | PASS | 59.9 | 16.7 | **16.8** | 17 | 17.1 | 0% | 0 / 0ms | -0.2 |
| drag-during-flood | PASS | 59.27 | 16.7 | **16.8** | 16.9 | 16.9 | 0% | 0 / 0ms | -0.1 |
| resize-panel | PASS | 59.95 | 16.7 | **16.9** | 17 | 17.2 | 0% | 0 / 0ms | — |
| cascade-churn | PASS | 59.7 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | — |
| palette-churn | PASS | 59.77 | 16.7 | **16.9** | 17 | 17.1 | 0% | 0 / 0ms | — |
| glance-churn | PASS | 59.93 | 16.7 | **16.8** | 16.9 | 17 | 0% | 0 / 0ms | — |
| webviews-idle | PASS | 59.95 | 16.7 | **16.8** | 17 | 18.7 | 0% | 0 / 0ms | — |
| drag-with-webviews | PASS | 59.85 | 16.7 | **16.9** | 17 | 18.7 | 0% | 0 / 0ms | — |
| resize-with-webviews | PASS | 60.06 | 16.7 | **16.9** | 16.9 | 18.9 | 0% | 0 / 0ms | — |
| idle-atmosphere | PASS | 59.93 | 16.7 | **16.9** | 17 | 17.2 | 0% | 0 / 0ms | — |
| drag-over-atmosphere | PASS | 59.81 | 16.7 | **16.8** | 16.9 | 17.1 | 0% | 0 / 0ms | — |
| quartet-atmosphere-stage | PASS | 59.89 | 16.7 | **16.9** | 16.9 | 17.1 | 0% | 0 / 0ms | — |
| webviews-over-atmosphere | PASS | 60.11 | 16.7 | **16.8** | 17 | 17.1 | 0% | 0 / 0ms | — |
| drag-webviews-over-atmosphere | PASS | 59.89 | 16.7 | **16.8** | 16.9 | 16.9 | 0% | 0 / 0ms | — |

## Event rates

| scenario | rates |
|---|---|
| idle-empty | — |
| idle-one-terminal | — |
| drag-panel | store.workspaceCommit 24.2/s |
| quartet-idle | — |
| quartet-cycle | store.workspaceCommit 2.9/s |
| terminal-flood | pty.frameLive 5531.3/s |
| drag-during-flood | pty.frameLive 8757.8/s, store.workspaceCommit 40.3/s |
| resize-panel | store.workspaceCommit 1.6/s |
| cascade-churn | store.workspaceCommit 1.1/s |
| palette-churn | store.workspaceCommit 3.7/s |
| glance-churn | store.workspaceCommit 1.4/s |
| webviews-idle | — |
| drag-with-webviews | store.workspaceCommit 27.2/s, ipc.webviewSetBounds 1.9/s |
| resize-with-webviews | store.workspaceCommit 1.6/s, ipc.webviewSetBounds 1.3/s |
| idle-atmosphere | — |
| drag-over-atmosphere | store.workspaceCommit 26.4/s |
| quartet-atmosphere-stage | — |
| webviews-over-atmosphere | — |
| drag-webviews-over-atmosphere | store.workspaceCommit 27/s, ipc.webviewSetBounds 1.7/s |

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