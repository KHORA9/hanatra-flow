# Flow perf run — before-flood-opt

- **Mode:** dev
- **Surface:** 1529x639 @DPR 2.25
- **Display:** ~75Hz (budget 13.33ms/frame)
- **Sample:** 6000ms per scenario
- **Pass rule:** p95 <= budget x 1.6 and jank <= 5%
- **Compared against:** baseline-full

| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |
|---|---|---|---|---|---|---|---|---|---|
| terminal-flood | FAIL | 15.47 | 93.3 | **106.8** | 106.9 | 106.9 | 61.29% | 0 / 0ms | +90 |
| drag-during-flood | FAIL | 46.72 | 13.3 | **106.6** | 106.8 | 106.8 | 9.18% | 0 / 0ms | +89.8 |

## Responsiveness (long animation frames + input latency)

| scenario | LoAF | max ms | max blocking | style+layout ms | slow events | p95 ms | max ms | slowest |
|---|---|---|---|---|---|---|---|---|
| terminal-flood | 64 | 102.6 | 0 | 48.4 | 15 | 80 | 80 | pointerover |
| drag-during-flood | 13 | 101.4 | 0 | 7.9 | 555 | 48 | 48 | pointerout |

## Time-to-visible (Phase 1)

| scenario | interaction | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|---|
| — | — | 0 | — | — | — |

## Event rates

| scenario | rates |
|---|---|
| terminal-flood | pty.frameLive 7712/s |
| drag-during-flood | pty.frameLive 6245.4/s, store.workspaceCommit 21.9/s |

## What each scenario is for

- **terminal-flood** — PTY -> WebSocket -> term.write pump under sustained output.
- **drag-during-flood** — Layout animation competing with terminal output.