# NIGHT SHIFT PLAN — what HANATRA Flow becomes next

Status: PLAN — approved direction by the director 2026-12-08 ("proceed"); nothing built yet. Each phase still needs his word before building, and each ends with a "try it".
Source: 3-agent debate (Conductor vs Organism + judge) on 2026-12-08; the Conductor's plan won, with the judge's "ask only at points of no return" change.

## 0. One sentence

Flow becomes the director's night shift: before bed he gives it jobs, AI tools work on them while he sleeps inside a setup Flow owns, and in the morning he approves the results in one sitting.

## 1. Director's decisions (2026-12-08) — the laws of this plan

1. **No pay-per-use AI APIs.** Cloud AI only through subscriptions he already pays for. Start with **one Claude Pro account**. Extra spend: **$0**.
2. **A second AI company's subscription is a later add-on**, added only if Claude Pro runs out before day 5 of a week. So every engine must plug into one generic slot: adding one is a setting, not a rebuild.
3. **The PC layers** (rules, tiny models, local model) do narrow and simple work. **They never make important decisions**; those stay with the director and Claude.
4. **The setup around an agent matters as much as the model.** Flow's product is the environment: what the agent sees, its own workspace, automatic checks, memory of failures, job size.
5. **Never without his word:** merging into a project's main line, pushing, publishing, spending, messaging people, deleting his work, changing a project's direction.
6. Plain-English Boardroom cards only; he never reads code.

## 2. Verified facts this plan builds on (checked on disk 2026-12-08)

| Fact | Where |
|---|---|
| One git worktree + branch `flow/task/<slug>` per task already exists | `src-tauri/src/worktrees.rs` (1,576 lines) |
| Review room shows a task's changes | `src-tauri/src/review.rs` |
| Boardroom slides + answers; max 3 presenting projects | `src-tauri/src/boardroom.rs`, `scripts/present.mjs` |
| Flow already launches `claude`, `opencode`, `freebuff`, `agy` (Antigravity) through its own launchers | `src-tauri/src/gate.rs`, `scripts/gate.mjs` |
| **The gate does NOT stop spending or pushing**; it only routes changes to the Boardroom | judge check, `gate.rs` |
| **New task folders get the project's `.env` files copied in** | `worktrees.rs` `copy_env_files` |
| Local models via an OpenAI-compatible address (LM Studio / Ollama, default 127.0.0.1:1234) exist | `src-tauri/src/router.rs` (models.rs only holds chat data types) |
| **router.rs also ships pay-per-use providers (OpenAI, DeepSeek) that read API keys** | `router.rs` lines 9-105 |
| The tablet link and task removal depend on `claude_chat.rs` | `remote.rs`, `server.rs`, `worktrees.rs` (checker, 2026-12-08) |
| `sessions.log` counts sessions, not hours — today's "work per minute of attention" is unmeasured | `agent-os/logs/sessions.log` |
| PC: AMD Radeon RX 9070 XT (16 GB class card, UNVERIFIED that it is the 16 GB model), 32 GB memory | Windows hardware query |

## 3. The layers — each job goes to the lowest layer that can do it

| Layer | Runs on | Does | Never |
|---|---|---|---|
| 1. Rules | PC | Anything with one right answer (tests pass? diff inside its folder?) | Guess |
| 2. Tiny models | PC | Messy input, narrow answer, every answer checked by a rule | Decide anything important |
| 3. Local model | PC (LM Studio/Ollama) | Simple, low-knowledge work: tidy, test, draft cards | Decide anything important |
| 4. Claude Pro | Subscription, via Claude Code | Real thinking: features, hard bugs | Run past its night share |
| (5. Second subscription) | Later | Overflow, only if trigger in law 2 fires | — |

Tiny-model rule: write a plain rule first. Build a tiny model for a job only when, on real inputs, the rule is wrong more than 1 time in 10.

## 4. Phases

### Phase 0 — Night lock (before anything runs unattended)
**Status 2026-12-08: BUILT, escape test passed (11/11 blocked), branch `night/phase0-lock`, uncommitted.** Scripts: `scripts/night/` (setup, night-loopback WFP filters, runner, escape-test, run-escape-test, undo). Learned while building: Windows Firewall does not cover traffic inside the computer (127.0.0.1); the night user reached Flow's port and a browser debugging port (9222) until per-user WFP filters were added. Not yet verified: the allowed local-model path (LM Studio was off), the LAN-address attempt (added after the run), DNS lookups, named pipes, C:\ProgramData / machine-wide settings, a real job doing useful work under the lock.

**He sees:** a "Night lock: on" badge on every night job.

A per-folder setting is NOT enough (checker, 2026-12-08): task folders share the parent repo's settings, the agent can add its own push address, and his Windows account holds git/GitHub logins, `~/.claude` credentials and home-folder files. So the lock is a **wall at the computer level**:
- Night jobs run as a **separate Windows user** (e.g. `flow-night`) with **no git/GitHub/npm logins**, no access to his home folder, and only the Claude Pro sign-in it needs.
- A **firewall rule** for that user: only Claude's own service and the local model (127.0.0.1) are reachable. No other internet.
- Night task folders get **no `.env` files, no inherited secret environment variables**, and their own `node_modules` (no shared link to the parent).
- **Pay-per-use providers switched off** in `router.rs` (law 1), so no engine entry can reach a paid API.
- A night job's only way out is a Boardroom card.
**Try it:** a test night job tries 5 escapes: push, add a new push address, publish a package, fetch a web page, read a `.env` file → all 5 fail and a card lists them.
**Kill:** any night job reaches the outside world once → stop the night shift until fixed.

### Phase 1 — Measure (runs from day 1, alongside everything)
**Status 2026-12-08: BUILT (uncommitted, same branch).** `src-tauri/src/measure.rs` + left-bar "This week" section. Agent hours = Claude Code logs (all homes, subagents included; gaps over 5 min and waits for a person excluded; lines without an id ignored). Hands-on time = key/mouse within 60 s in any program, saved in `<boardroom>/measure/attention.json`. First reading: ~96 Claude Code agent-hours in the last 7 days. Limits: other agents (opencode, Codex, Antigravity) not counted; games/videos count as hands-on; two Flow copies running at once overwrite each other's hands-on file; the screen itself not yet seen running (installed 0.4.0 holds the port).

**He sees:** a small weekly number: hours of finished agent work per minute he spent in the Boardroom.
- Stamp start/finish on every job; time his Boardroom minutes; count Claude Pro night runs.
- UNVERIFIED: whether Flow can read Claude Pro's remaining weekly allowance. Fallback: count night Claude hours and cap them.

### Phase 2 — The night queue
**Status 2026-12-08: BUILT (uncommitted, same branch).** Desktop "Tonight" panel (left bar card + Ctrl+K "Tonight") and a TONIGHT form on the tablet head page. `src-tauri/src/night.rs` queues jobs at 01:00 or on Start now: it clones the project's last saved version into `D:\FlowNight\jobs\<id>epo` (no push address), loads the night model in LM Studio (`flow-night` = gpt-oss-20b, unloads after 3 idle hours), and the locked runner (every 5 minutes) runs Flow's own agent `scripts/night/night-agent.mjs` (no packages; tools confined to the copy). Finished work comes back as branch `flow/night/<id>` (never merged) with a Boardroom card: Keep it / Throw it away (or Try again / Drop it). Learned: node needs `--preserve-symlinks-main` under the drive lock (it can't look at D:\ itself).

**He sees:** a "Tonight" list on desktop and tablet; he types up to 3 jobs: project, what "done" looks like.
- Each job runs in its own worktree (existing `worktrees.rs`).
- **One generic engine slot:** claude / opencode / agy / local model are all entries in one list.
- Order is a fixed sort he can read: his decisions first, then jobs blocking others, then oldest.
- **Week 1 (tail option): no Claude at night** — PC layers only, Claude Pro stays his for the day. Kill: fewer than 3 of 10 night jobs usable → switch Claude on at night.
- After week 1: Claude gets a fixed night share (start 40% of the week, tuned from Phase 1 numbers).

### Phase 3 — The setup (Flow's real product)
**He sees:** fewer failed jobs each week.
- **What the agent sees:** his per-project goals file (he writes it; Flow never edits it) + the job + only the files it needs.
- **Automatic checks:** each job carries its "done" check; pass/fail is a rule, not an opinion.
- **Memory of failures:** "failed last time because X" goes into the next attempt's context.
- **Job size:** big jobs are cut into pieces small enough for the lowest capable layer.
- **Local first, Claude second (behind a switch):** try the local model inside the full setup; only if checks fail does it go to Claude. Kill: if more than half of local first tries fail for a job type, send that type straight to Claude.
- Claude keeps Claude Code as its own setup; Flow only hands it the goals file and workspace.

### Phase 4 — The morning batch
**He sees:** one Boardroom list: each job, its proof (checks passed, before/after picture where possible), one tap: ✅ release · ❌ reject · ⏳ later.
- The summary is written by the engine that did the job (no extra summary AI).
- ✅ **is** his word for merging that one job locally (law 5); nothing merges without the tap. **Pushing stays a separate step that needs his word.**
**Kill (whole plan):** after 14 days, fewer than 6 of 10 night jobs arrive decision-ready with checks passing and no re-prompt, or his Boardroom minutes per decision don't fall.

### Phase 5 — Cut (needs its own word: it deletes things)
Remove what the night shift makes unnecessary: chat panels (ChatPanel, ClaudeChatPanel), atmosphere/video (`AtmosphereLayer`, `DeepField`, `VideoControls`, `media.rs`), research + webview panels, MissionControl + narrator **together with** PresenceCapsule and the narrator commands in `main.rs`, Cinematic and Ambient modes (a wide change: App.tsx, CommandPalette, FloatingPanel, HelpOverlay, workspace store).
**Keep:** `router.rs` local-model support (the PC layers depend on it) and the parts of `claude_chat.rs` the tablet link and task removal use; only its chat screen goes. Cut in small steps, each with its own test run.

## 5. Deliberately not built
- Self-governing JARVIS that acts on its own (breaks law 5).
- Flow-owned memory that writes its own rules ("Organism"); may be added later as Keep/Drop cards if he keeps repeating the same taste corrections.
- Voice approval (a misheard "yes" breaks law 5).
- Copies of other AI tools' features.

## 6. Open items for the builder (technical; settle and get checked, don't ask him)
- How to disable push per worktree robustly on Windows (and prove it with a test).
- Which local model fits the RX 9070 XT for coding chores; benchmark 3 on real night jobs.
- Whether Claude Pro's remaining allowance is readable; else use the hour-count fallback.
