# Flow perf run — after-flood-opt

- **Mode:** dev
- **Surface:** 1529x639 @DPR 2.25
- **Display:** ~75Hz (budget 13.33ms/frame)
- **Sample:** 6000ms per scenario
- **Pass rule:** p95 <= budget x 1.6 and jank <= 5%
- **Compared against:** baseline-full

| scenario | verdict | fps | p50 | p95 | p99 | max | jank | long tasks | p95 Δ |
|---|---|---|---|---|---|---|---|---|---|
| terminal-flood | PASS | 74.85 | 13.3 | **13.5** | 13.6 | 13.7 | 0% | 0 / 0ms | -3.3 |
| drag-during-flood | PASS | 74.66 | 13.3 | **13.5** | 13.5 | 13.6 | 0% | 0 / 0ms | -3.3 |

## Responsiveness (long animation frames + input latency)

| scenario | LoAF | max ms | max blocking | style+layout ms | slow events | p95 ms | max ms | slowest |
|---|---|---|---|---|---|---|---|---|
| terminal-flood | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| drag-during-flood | 0 | 0 | 0 | 0 | 545 | 64 | 64 | pointerout |

## Time-to-visible (Phase 1)

| scenario | interaction | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|---|
| — | — | 0 | — | — | — |

## Event rates

| scenario | rates |
|---|---|
| terminal-flood | pty.frameLive 5619.7/s |
| drag-during-flood | pty.frameLive 9779.3/s, store.workspaceCommit 29.1/s |

## What each scenario is for

- **terminal-flood** — PTY -> WebSocket -> term.write pump under sustained output.
- **drag-during-flood** — Layout animation competing with terminal output.