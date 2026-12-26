# Architecture

fleetdeck is a local orchestrator for coding-agent CLIs. One `fleetdeck run` creates an isolated git worktree for every named agent, launches them on the same task, snapshots whatever each one leaves behind, judges the snapshots with your checks, and hands you a ranked table. You inspect the diff and explicitly merge one candidate.

The implementation is pure TypeScript on Node.js 20+ with **zero runtime npm dependencies**. `git` is the only external runtime tool; every agent is another child process. State is JSON on disk, logs are JSONL, diffs are unified patches.

## 1. Design principles

- **One task, identical starting line.** Every candidate worktree is created from the exact same base commit, not from whatever happens to be in the main checkout.
- **Immutable evidence.** When an agent finishes, its worktree is committed as a snapshot on its own branch. Judging and merging operate on that commit, not on a moving working directory.
- **Deterministic judging.** Tests and lint decide eligibility. Speed and diff size break ties. No model grades another model by default.
- **Explicit integration.** fleetdeck never merges automatically. A human runs `fleetdeck merge` on a specific candidate.
- **Local-first and inspectable.** No daemon, database, hosted service, or account. Every artifact lives under `.fleetdeck/` in the repository and can be read with ordinary tools.
- **Worktrees, not sandboxes.** Git isolation keeps agents from overwriting each other's branches. It does not contain malicious processes or protect secrets. See [SECURITY.md](../SECURITY.md).

## 2. Component map

```
src/
├─ cli.ts                 command parsing and terminal output
├─ runner.ts              run lifecycle: worktrees -> agents -> snapshots -> auto-judge
├─ worktree.ts            git worktree + branch creation and removal
├─ git.ts                 git subprocess helpers, snapshots, diff stats, exclusions, merge
├─ agents/
│  ├─ index.ts            agent-spec resolution and adapter factory
│  ├─ adapters.ts         built-in CLI adapters and custom shell-template adapter
│  ├─ sim.ts              deterministic `sim` and `echo` stand-ins
│  ├─ process.ts          spawn, line streaming, timeout, process-tree termination
│  └─ logger.ts           per-agent append-only JSONL event log
├─ judge.ts               verify/lint detection, patch hygiene, scoring, ranking
├─ merge.ts               pick-the-winner merge and merged-candidate cleanup
├─ clean.ts               worktree/branch cleanup and optional artifact purge
├─ state.ts               `.fleetdeck/state.json` load/save, run-id resolution, summaries
├─ format.ts              tables and run-detail rendering for the CLI
├─ args.ts, util.ts, errors.ts, version.ts
└─ ui/
   ├─ server.ts           local HTTP server, JSON API, SSE stream, dashboard merge endpoint
   └─ page.ts             embedded HTML/CSS/JS dashboard (no CDN, no build step)
```

A run moves through this pipeline:

```
CLI run
  │
  ├─ resolve repo, base commit, agent specs
  ├─ write initial run record to .fleetdeck/state.json
  ├─ create worktree + branch per agent (sequential; git locks)
  ├─ launch all agents in parallel (built-in / custom / sim / echo)
  │     └─ stdout + stderr lines -> logs/<agent>.jsonl
  ├─ on each agent exit/timeout: snapshot commit, diffstat, diffs/<agent>.patch
  ├─ close run: completed (at least one agent exited 0) or failed
  └─ auto-judge (unless disabled):
        verify + lint + patch hygiene in every candidate worktree
        -> score, rank, winner -> results in state.json

CLI merge   -> git merge --no-ff chosen branch -> remove its worktree + branch -> status merged
CLI clean   -> remove remaining worktrees + fleet branches -> status cleaned (--purge removes logs/patches)
CLI status  -> read state.json, render runs or one run
Dashboard   -> HTTP + SSE over state.json, logs, and patches
```

## 3. Worktree manager

`WorktreeManager` (`src/worktree.ts`) owns everything under `.fleetdeck/runs/`.

### Preflight

Before creating any directory, the runner:

1. Verifies the target directory exists and is a directory.
2. Asks git whether it is inside a working tree (`git rev-parse --is-inside-work-tree`) and resolves the top-level root. Running from a subdirectory works; `--dir <path>` selects another repository.
3. Verifies `HEAD^{commit}` resolves, so an empty repository with no commits is rejected with a clear error.
4. Resolves the base ref (`--base`, default `HEAD`) to a full commit SHA and records the currently checked-out branch as `baseBranch`.
5. Ensures `.fleetdeck/` is listed in the repository's local exclude file (`<git-common-dir>/info/exclude`), appending it once if missing. This keeps state, logs, patches, and nested worktrees out of `git status` without editing your tracked `.gitignore`.

### Layout and creation

For each agent, fleetdeck creates a real git worktree from the base commit:

```
path:   <repo>/.fleetdeck/runs/<runId>/<agentId>
branch: fleet/<runId>/<agentId>
command: git worktree add -b fleet/<runId>/<agentId> <path> <baseCommit>
```

- Run ids are UTC-sortable: `YYYYMMDD-HHMMSS-xxxx` (for example `20261225-143012-a1b2`).
- Agent ids must match `^[a-z0-9][a-z0-9_-]{0,39}$`. Duplicate ids, empty agent lists, and unknown agent names fail before work starts.
- Worktrees are created **sequentially** because git takes repository locks; agents are launched **in parallel** after creation completes.
- If worktree creation fails for one agent (for example, a stale file or invalid branch), only that candidate is marked `failed`, with the error stored and logged. Other candidates continue.
- Partial failures are rolled back with `git worktree prune` and deletion of the half-created fleet branch. Your main checkout is never modified.

### Dirty working tree and ignored files

A new worktree is a clean checkout of a commit. It does **not** contain:

- uncommitted edits or untracked files from your main checkout;
- gitignored files such as `node_modules/`, build caches, or `.env`.

fleetdeck does not stash, commit, or reset your main checkout during `run`. If local work should be part of the race, commit it first or point `--base` at a commit/ref that contains it. Because dependencies are not copied, a verify command that needs installed packages must install them inside the worktree or use a repository that runs without preinstalled dependencies.

### Snapshot commit and diff

When an agent exits — whether it completed, failed, or timed out — the runner tries to turn its worktree into an immutable candidate:

1. Read `git status --porcelain`.
2. If the tree is clean, the branch tip is already a commit; nothing new is created (`snapshotCommit: false`).
3. If dirty, run `git add -A` (gitignore rules apply, so ignored artifacts are not staged) and commit with `--no-verify` and a message like `fleetdeck(codex): <task summary>`. If the repository has no `user.name` / `user.email`, the commit falls back to `Fleetdeck <fleetdeck@localhost>` for that command only. `snapshotCommit: true`.
4. If staging produces no staged diff (only ignored files changed), keep the current branch tip.
5. Diff `<baseCommit>..<snapshotCommit>` with `git diff --name-only -z`, `--numstat -z`, and a no-color, no-ext-diff patch. Store totals in `agent.diff` and write the patch to `.fleetdeck/runs/<runId>/diffs/<agentId>.patch`.

Agents that commit their own work keep their commits; the snapshot step does nothing. If snapshotting fails (for example, git rejects the index), the candidate is marked `failed` with the combined error and its patch is cleared.

### Merge

`fleetdeck merge` invokes `mergeRun` (`src/merge.ts`). It checks, in order:

- the run has no agents still pending/running and is not `cleaned`;
- the run has not already merged a candidate — **one candidate per run**;
- the chosen agent exists, is not already merged or cleaned, and its branch still exists;
- the branch has at least one commit beyond `baseCommit` and is not already contained in `HEAD`;
- the main worktree is clean (`git status --porcelain --untracked-files=normal` is empty). If not, merge is refused and the dirty lines are printed. Nothing is changed.

It then runs:

```
git merge --no-ff --no-edit -m "fleetdeck: merge <agentId> from run <runId>" fleet/<runId>/<agentId>
```

- **Success:** a real merge commit is created on the currently checked-out branch. fleetdeck removes the merged candidate's worktree and deletes its branch (unless cleanup fails, which is recorded as a warning), sets `run.status = "merged"`, records `run.merged`, and marks the candidate `merged` (and `cleaned` if removal succeeded). Losing candidates and all logs/patches remain for review.
- **Conflict or other merge failure:** fleetdeck collects unmerged paths with `git diff --name-only --diff-filter=U`, runs `git merge --abort`, and returns an error. If the abort succeeds, the main worktree is unchanged and no `merged` state is recorded, so you can inspect, resolve manually, or merge a different candidate. If the abort itself fails, the error says so explicitly and you must inspect `git status`.

Merging uses a real merge commit even when a fast-forward would be possible, so the integration point is explicit and easy to revert. fleetdeck does **not** run tests after merging and does **not** pre-check mergeability during judging; see [Failure modes](#8-failure-modes).

### Cleanup

`fleetdeck clean <runId>` removes every candidate worktree and every `fleet/<runId>/*` branch for the run using `WorktreeManager.remove`:

- Removal is restricted to paths inside `<repo>/.fleetdeck/runs/`; any other path is refused.
- `git worktree remove --force --force` is attempted first; if git refuses while the directory still exists, fleetdeck removes the directory itself, then runs `git worktree prune`.
- Branches are deleted with `git branch -D` only for that run's branches.
- Logs, patches, and the state entry are kept by default for audit; `--purge` deletes `.fleetdeck/runs/<runId>/` and marks `purged: true`.
- If the run looks active, clean refuses while the recorded owner PID is alive. If the owner process is gone, the run is treated as stale and cleaned automatically; `--force` overrides the in-progress guard.
- Clean is idempotent and sets `run.status = "cleaned"` and `cleanedAt`.

## 4. Agent adapters

Every candidate is resolved to an `AgentSpec` and run through an `AgentAdapter` (`src/agents/types.ts`):

```ts
interface AgentContext {
  runId: string; agentId: string; adapter: string; task: string;
  worktree: string; branch: string; timeoutMs: number;
  env: NodeJS.ProcessEnv; log: AgentLogger; onPid?: (pid: number) => void;
}

interface AgentAdapter {
  readonly kind: 'builtin' | 'sim' | 'custom';
  run(ctx: AgentContext): Promise<AdapterOutcome>;
}
```

### Built-in adapters

| Agent id | Kind | Invocation (POSIX argv) | Notes |
| --- | --- | --- | --- |
| `claude` | built-in CLI | `claude -p <task> --dangerously-skip-permissions` | Skips Claude Code permission prompts so the run is unattended. |
| `codex` | built-in CLI | `codex exec --full-auto <task>` | Non-interactive exec with workspace-write sandbox defaults. |
| `opencode` | built-in CLI | `opencode run <task>` | Sends one message and exits. |
| `gemini` | built-in CLI | `gemini -p <task> --yolo` | Auto-approves tool use. |
| `sim` | deterministic stand-in | in-process | Applies scripted edits without a model, network, or key. |
| `echo` | deterministic stand-in | in-process | Writes a note and intentionally does not solve the task. |

- **Default fleet:** `sim,echo`. No credentials, network, or agent CLIs are required to try the full workflow offline.
- **Windows:** built-in CLIs are routed through the system shell so npm-installed `.cmd` shims (`claude.cmd`, `codex.cmd`, `opencode.cmd`, `gemini.cmd`) resolve from `PATH`. On POSIX they are spawned directly with an argv array, never through a shell.
- **Overrides:** defining a custom command with a built-in's id replaces that built-in for the run — for example `--agent claude="claude -p {prompt} --permission-mode acceptEdits"` uses narrower permissions.
- **Optional presets:** `extras/agent-presets/*.json` documents flags, Windows executable names, prompt modes, and environment needs for these CLIs plus Aider and a custom template. Core never loads preset files automatically; they are copy-paste starting points.

### Custom command agents

Any other CLI joins through a shell template:

```
fleetdeck run "<task>" --agents claude,codex,aider \
  --agent aider="aider --message {prompt} --yes --no-auto-commits"
```

Templates are executed with the system shell (`/bin/sh` on POSIX, `cmd.exe` on Windows), with `cwd` set to the candidate worktree. Placeholders are replaced with shell-quoted values:

| Placeholder | Value |
| --- | --- |
| `{prompt}` or `{task}` | The task text |
| `{agent}` | Agent id |
| `{worktree}` | Absolute path of this candidate's worktree |
| `{run}` | Run id |

If a template contains neither `{prompt}` nor `{task}`, the task is appended as the final shell-quoted argument. Every character outside the placeholders runs exactly as written.

Each agent also receives these environment variables, merged over fleetdeck's own environment:

`FLEETDECK_RUN_ID`, `FLEETDECK_AGENT_ID`, `FLEETDECK_TASK`, `FLEETDECK_PROMPT`, `FLEETDECK_WORKTREE`, `FLEETDECK_REPO_ROOT`, `FLEETDECK_BASE_REF`, `FLEETDECK_BASE_COMMIT`.

### Deterministic `sim` and `echo` adapters

`SimAdapter` (`src/agents/sim.ts`) makes fleetdeck testable and demoable without spending tokens:

- Reads `fleetdeck.sim.json` from the worktree, if present. Top-level keys `common` and the variant name (`sim` or `echo`) hold arrays of actions. Each action either writes `content` to a relative `file` or applies a `find`/`replace` string replacement (CRLF/LF is adapted automatically). Paths must stay inside the worktree and may not target `.git` or `.fleetdeck`.
- With no recipe, `sim` writes `FLEETDECK_SIM.md`, and for Node projects (a `package.json` without an existing `test/fleetdeck.sim.test.mjs`) also adds a small `node:test` probe. `echo` writes `FLEETDECK_ECHO.md`.
- `FLEETDECK_SIM_DELAY_MS` (default 40 ms) controls the delay between simulated steps, which is useful for watching the dashboard animate.
- Failures (missing file, no match, invalid recipe, timeout) become `failed` or `timed_out` outcomes like real adapters; they never crash the runner.

### Process supervision and outcomes

`runProcess` (`src/agents/process.ts`) is shared by built-in CLI adapters and custom templates, and `runShellCommand` reuses it for verify/lint commands.

- `spawn` runs with `cwd` = worktree, stdin closed immediately, stdout/stderr piped with UTF-8 decoding, and line splitting that handles `\r\n` and caps an unterminated line at 64 KiB before flushing it.
- On POSIX, the child is detached into its own process group. On timeout, the group gets `SIGTERM`; if it is still alive 1.5 seconds later, `SIGKILL`.
- On Windows, timeout runs `taskkill /PID <pid> /T /F` to terminate the whole tree, then falls back to `child.kill('SIGKILL')`. `windowsHide: true` prevents console flashes.
- The PID is reported through `onPid` and stored in `state.json`.
- Defaults: **15 minutes per agent** (`fleetdeck run --timeout <seconds>`, default 900), **5 minutes per verify or lint command** during judging (`fleetdeck judge --timeout <seconds>`, default 300).

Outcomes map to candidate status:

| Outcome | Condition |
| --- | --- |
| `completed` | Process exited with code 0. |
| `failed` | Spawn error, non-zero exit, signal termination, snapshot error, or adapter exception. The error includes an install hint for built-ins. |
| `timed_out` | Per-agent timeout fired and the process tree was terminated. |

An agent process exiting 0 does not mean its solution is correct — that is the judge's job.

### Logs

Each agent writes an append-only JSONL file at `.fleetdeck/runs/<runId>/logs/<agentId>.jsonl`. The file is reset when that agent starts. Every line is one complete event with a monotonic per-agent sequence number:

```json
{"seq":4,"ts":"2026-12-25T14:31:02.411Z","runId":"20261225-143012-a1b2","agentId":"codex","type":"stdout","line":"Running billing tests"}
```

Event types include `meta` (adapter, command, task, branch, worktree, timeout), `stdout`, `stderr`, `edit` (from `sim`), `error`, and `status` (running / final status with exit code, elapsed time, commit, diff counts, error). Output lines are truncated to 16,000 characters per event. Logs may contain anything an agent printed, including secrets; treat them like shell history.

## 5. Judge and scoring

`judgeRun` (`src/judge.ts`) runs automatically at the end of a run when at least one agent finished `completed` (the run status becomes `completed` and auto-judging is on by default). If no agent completes, the run is marked `failed` and no automatic judging occurs. Judging can also be run or re-run explicitly with `fleetdeck judge <runId>` as long as the run is not in progress, merged, or cleaned.

### Command detection

| Gate | Priority | Rule |
| --- | --- | --- |
| **Verify** (tests/checks) | 1. `--verify "<cmd>"` | Explicit override; persisted to `run.options.verifyCommand`. |
| | 2. Stored override | Earlier `judge --verify` value on the run. |
| | 3. Auto-detect | Node package with a `test` script (not "no test specified"): `npm test`, or `pnpm test` / `yarn test` / `bun run test` based on lockfile. Otherwise `cargo test` for `Cargo.toml`, `go test ./...` for `go.mod`, `python -m pytest -q` (Windows) or `python3 -m pytest -q` for detected pytest projects, or `make test` for a Makefile target. |
| | 4. Skipped | No command found: no test gate; verification earns partial credit and is flagged `skipped`. |
| **Lint** | 1. `--lint "<cmd>"` | Explicit override; persisted to `run.options.lintCommand`. |
| | 2. Stored override | Earlier `judge --lint` value. |
| | 3. Auto-detect | `scripts.lint` in `package.json` → `npm run lint` (or pnpm/yarn/bun equivalent). |
| | 4. Skipped | Lint command is `null`, but **patch hygiene still runs**. |

Commands execute through the shell with `cwd` set to the candidate worktree, after the snapshot commit exists. Per-command timeout defaults to 5 minutes (override with `fleetdeck judge <runId> --timeout <seconds>`). Exit code 0 means `pass`; timeout or any other exit code means `fail`. For each check, fleetdeck records `status`, `command`, `exitCode`, `durationMs`, `timedOut`, and the last 4,000 characters of combined output.

### Patch hygiene

Even with no lint command, fleetdeck scans added lines in the candidate's saved patch:

- **Issues (force lint to `fail`):** leftover merge conflict markers (`<<<<<<<`, `=======`, `>>>>>>>` at line start).
- **Warnings (reported, do not fail lint or change the score):** leftover debug statements (`debugger`, `console.log(`, `dbg!(`, `print("DEBUG`).

### Score (0–100, one decimal)

```
verification:  pass +60   | skipped +30 | fail 0
lint:          pass +10   | skipped +5  | fail 0
execution:     completed 0 | failed or timed_out -25
speed:         +5 × (fastest candidate elapsedMs / this candidate elapsedMs), rounded to 0.1
diff size:     -min(15, 1.5 × log2(1 + changedLines)), rounded to 0.1
file spread:   -min(10, 2 × max(0, filesChanged - 1))

score = clamp(verification + lint + execution + speed + diffPenalty + filesPenalty, 0, 100), rounded to 0.1
```

`diffPenalty` and `filesPenalty` are stored as positive magnitudes in `breakdown` even though they subtract. `changedLines = added + deleted`; binary files count toward `filesChanged` but not changed lines. Elapsed time is floored at 1 ms for the speed ratio.

### Ranking and winner

Candidates are sorted by:

1. **Verification tier:** `pass` (0) before `skipped` (1) before `fail` (2). This dominates the numeric score.
2. **Score:** higher first.
3. **Smaller diff:** fewer changed lines first.
4. **Fewer files:** smaller `filesChanged` first.
5. **Faster:** smaller `elapsedMs` first.
6. **Agent id:** lexicographic, for a deterministic result.

`winner` is the rank-1 candidate if its verification status is not `fail`; otherwise `winner` is `null`. Two consequences matter in practice:

- A failing candidate can still have a non-zero score (for example, it passed lint and was fastest), but it can never outrank a passing or skipped candidate. If **every** candidate fails verification, no winner is named.
- If no verification command was detected and tests were not run, a `skipped` candidate can win. Treat that as an unverified recommendation and review the patch by hand.

### Worked example (same run as [SHOWCASE.md](SHOWCASE.md))

Verify: `npm test`; lint: `npm run lint`. Fastest agent: gemini at 175 s.

| Agent | Verify | Lint | Execution | Speed | Diff (lines) | Diff pen. | Files | Files pen. | Score | Rank |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | pass | pass | 0 | 3.5 | 124 | −10.4 | 3 | −4 | **59.1** | 1 |
| claude | pass | pass | 0 | 3.8 | 149 | −10.8 | 4 | −6 | 57.0 | 2 |
| opencode | pass | pass | 0 | 2.9 | 240 | −11.9 | 7 | −10 | 51.0 | 3 |
| gemini | fail | pass | 0 | 5.0 | 93 | −9.8 | 3 | −4 | 1.2 | 4 |
| custom | fail | pass | −25 | 1.0 | 48 | −8.4 | 2 | −2 | 0.0 | 5 |

Custom's raw score is below zero and clamps to 0.0. Gemini ranks fourth despite scoring 1.2 because its verification tier is `fail`; all three passing candidates rank above it. Scores are evidence for a decision, not a proof of correctness.

### What judging does not do

- It does not check mergeability against a moved target branch.
- It does not require a non-empty diff. If the base commit already passes verify, a no-op agent can score highest; `fleetdeck merge` will then refuse because the branch has no commits beyond base.
- It does not call another model to review code quality; lint, patch hygiene, tests, and diff economics are the whole rubric.
- It does not use hidden tests. If the bug's regression test is not in the base commit or in `--verify`, nothing forces agents to cover it.

## 6. SSE dashboard

The web dashboard is a single-process HTTP server in `src/ui/server.ts` with one embedded page (`src/ui/page.ts` — inline CSS and JS, no CDN, no external fonts, no build step). It reads the same `.fleetdeck/state.json`, log files, and patches as the CLI. There is no separate daemon: `fleetdeck ui [--port <n>] [--host <addr>] [--dir <repo>]` starts the server in the foreground, prints its URL, and stops on Ctrl+C.

### Server defaults and routes

- Default bind address: `127.0.0.1`, default port `4173` (port `0` picks an ephemeral port). `--port` and `--host` override them. The CLI prints the dashboard URL when the server starts.
- The page is served at `GET /` and `GET /index.html` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a restrictive Content-Security-Policy (`default-src 'none'`, inline styles/scripts only, `connect-src 'self'`, no forms, no base URI).
- JSON responses use `no-store` and no CORS headers. Errors are JSON `{ "ok": false, "error": "..." }` for `/api/merge`, or `{ "error": "..." }` for other endpoints.

| Route | Purpose |
| --- | --- |
| `GET /`, `GET /index.html` | Embedded dashboard page. |
| `GET /api/state` | Immediate `UiSnapshot`: `{ generatedAt, repoRoot, runs: RunRecord[] }`, newest run first. |
| `GET /api/events` | Server-Sent Events stream of `UiSnapshot` updates (see below). |
| `GET /api/runs/:runId/logs/:agentId?offset=N&limit=N` | Incremental JSONL log reader for the logs drawer. |
| `GET /api/runs/:runId/diff/:agentId` | Patch text, truncation flag, and diffstat for the diff drawer. |
| `POST /api/merge` | Merge one candidate via the shared `mergeRun`; body `{ "runId": "...", "agentId": "..." }`. |

`runId` accepts any unique prefix, resolved with the same `resolveRunId` helper as the CLI. The dashboard is read-mostly: it can view runs, logs, diffs, and trigger a merge, but it cannot start runs, run the judge, or clean up.

### SSE flow

`GET /api/events` responds with `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no`. It then:

1. Sends `retry: 1500` so reconnecting browsers wait 1.5 seconds.
2. Immediately sends one `state` event whose `data` is the full `UiSnapshot` JSON.
3. While at least one client is connected, runs a 300 ms timer. Each tick computes a SHA-1 fingerprint over the bytes of `.fleetdeck/state.json` plus the names, sizes, and modification times of files under each run's `logs/` and `diffs/` directories (worktree churn is ignored). When the fingerprint changes, a new `state` frame is broadcast to every connected client.
4. Sends a `: ping` SSE comment every 15 seconds to keep proxies and browsers from timing out the connection.
5. When the last client disconnects, both timers are cleared. The timers are `unref()`'d so an idle dashboard does not keep the process alive by itself.

The browser uses `new EventSource('/api/events')` for snapshots and fetches `/api/state` once at boot as a fallback. It does not use `Last-Event-ID` replay; every `state` frame is a complete snapshot, so a reconnecting client simply resumes with the latest state. If the file cannot be loaded (for example, it is corrupt or mid-replacement), the server keeps serving the last good `runs` array rather than breaking the stream.

### Log and diff streaming

- **Logs** are not pushed through SSE. When the logs drawer is open, the page polls `GET /api/runs/:runId/logs/:agentId` every 650 ms. The first request uses `?limit=300`; later requests send the byte `offset` returned previously.
  - The server reads `<agentId>.jsonl` as bytes and only consumes up to the last newline, so a partially appended line is retried on the next poll rather than parsed or skipped.
  - Response shape: `{ events: LogEvent[], offset: committedByteLength, reset: boolean, missing: boolean }`. If the client's offset is larger than the file (the log was reset by a new attempt), `reset: true` and events start from byte 0. Lines that are blank or incomplete JSON are ignored by the JSONL parser.
  - `limit` is accepted on initial reads and must be 1–2000 (default 300). Unknown run or agent ids return 404; purged runs return empty events with `missing: true`.
  - The Page renders `meta`, `stdout`, `stderr`, `edit`, `error`, and `status` events as log lines, keeps at most 2,500 lines in the drawer, and sticks to the bottom while the user has not scrolled up.
- **Diffs** are fetched once when the diff drawer opens: `GET /api/runs/:runId/diff/:agentId` returns `{ runId, agentId, patch, truncated, missing, diffStat }`. The patch is read from `diffs/<agentId>.patch`; if it exceeds 250,000 characters it is cut and `truncated: true` with a notice pointing to the full patch. Purged runs return an empty patch and `missing: true`. The page colors added, removed, hunk, meta, and file-header lines and shows `+added / −deleted across N files`.

### Dashboard merge action

- Candidate cards show a merge button once an agent is in a terminal state and the run is neither merged nor cleaned. The winner card reads **Merge winner**; other candidates read **Merge** (or **Merge anyway** if verification failed). The UI requires a second click within four seconds — the button changes to **Confirm merge?** — before sending `POST /api/merge`.
- The request body is JSON `{ "runId": "...", "agentId": "..." }`, capped at 64 KiB. The server refuses a second merge while one is already in flight (`409`). `mergeRun` failures (dirty checkout, conflict, unknown agent, already merged) are returned as `409` with the error message; unexpected errors return `500`.
- On success the response is `{ ok: true, runId, agentId, mergeCommit, cleanup: { worktreeRemoved, branchDeleted }, cleanupWarning }`, and the server immediately broadcasts a fresh `state` snapshot to every connected dashboard client. The next snapshot shows the merged styling and updated winner banner.

### What the page shows

- **Sidebar:** every recorded run, newest first, with status pill, run id, task text, agent count, winner if any, and creation time.
- **Run header:** status, run id, base ref and short SHA, full task, repository path, creation time, and per-agent timeout.
- **Status banner:** winner summary (winner, rank, score, verification status, diff size, files) with **Merge winner**, **Winner logs**, and **View diff** actions; "No passing candidate" when verification failed for everyone; in-flight spinner; not-yet-judged prompt; merged or cleaned notices.
- **Stats:** candidates done/total, verification pass count, top score, fastest agent.
- **Candidate cards:** ordered by judge rank after judging (otherwise execution order). Each card shows rank badge, agent id, adapter label, score, status/winner/merged/verify/lint pills, diff bar and file chips, verify output tail and lint issues/warnings, branch and worktree paths, and Logs / Diff / Merge buttons.

### Security boundary

The dashboard has **no authentication or CSRF token**, and `fleetdeck ui` binds to `127.0.0.1` by default. Any local process that can reach the port can read state, logs, and patches and can call `POST /api/merge`. The server sends no CORS headers and does not answer preflight requests, so a cross-origin browser page cannot read API responses or submit the JSON merge body, but that is not an access-control layer. Passing `--host` to bind a non-loopback interface removes the loopback boundary entirely; put an authenticated proxy in front of it if you do that. The page escapes data before inserting HTML, its CSP blocks external resources, and it sends no telemetry.

## 7. State, logs, and artifacts

### Directory layout

```
<repo>/
├─ .git/
│  └─ info/exclude                    # ".fleetdeck/" appended on first run
├─ .fleetdeck/
│  ├─ state.json                      # version 1: all runs, results, status
│  └─ runs/
│     └─ 20261225-143012-a1b2/
│        ├─ claude/                   # worktree checkout for candidate claude
│        ├─ codex/                    # removed after merge
│        ├─ opencode/
│        ├─ gemini/
│        ├─ custom/
│        ├─ logs/
│        │  ├─ claude.jsonl
│        │  ├─ codex.jsonl
│        │  └─ …
│        └─ diffs/
│           ├─ claude.patch
│           ├─ codex.patch
│           └─ …
└─ …your tracked files…
```

Losing worktrees and all logs/patches stay until `fleetdeck clean` (with `--purge` to delete logs and patches). The state record survives clean with `status: "cleaned"` and `purged: true` when artifacts were deleted; remove `.fleetdeck/state.json` manually only after cleaning if you want the history gone.

### `state.json`

- Root shape: `{ "version": 1, "updatedAt": ISO-8601, "runs": { "<runId>": RunRecord } }`.
- Writes are atomic: temp file in the same directory, `fsync`, then rename, with up to eight retries on Windows `EPERM` / `EBUSY` / `EACCES` sharing violations. Readers never see a half-written file.
- Loads validate the version and `runs` object. A corrupt file raises an error suggesting you move it aside; run artifacts are left in place.
- Run ids may be abbreviated to any unique prefix in commands (`resolveRunId`); ambiguous prefixes list the matching ids.
- Run statuses: `running`, `completed` (agents done, before/without judging), `judged`, `merged`, `cleaned`, `failed`.
- Agent statuses: `pending`, `running`, `completed`, `failed`, `timed_out`.

Key `RunRecord` fields:

| Field | Meaning |
| --- | --- |
| `id`, `task`, `repoRoot`, `repoName` | Run identity and repository. |
| `baseRef`, `baseCommit`, `baseBranch` | What candidates started from and the branch checked out at run time. |
| `createdAt`, `updatedAt`, `status`, `ownerPid` | Lifecycle and the process that owns the run. |
| `options` | `agents`, `timeoutMs`, and any explicit `verifyCommand` / `lintCommand` overrides. |
| `agentOrder`, `agents` | Display order and an `AgentRun` record keyed by agent id. |
| `results` | `JudgeResult`: `judgedAt`, `winner`, effective verify/lint commands, and ranked `entries`. |
| `winner` | Winning agent id or `null`. |
| `merged` | Merge metadata when a candidate was merged: `agentId`, merge `commit`, `branch`, `mergedAt`, cleanup flags, optional warning. |
| `cleanedAt`, `purged`, `error` | Cleanup and failure details. |

Key `AgentRun` fields: `adapter`, `kind`, `command`, `status`, `branch`, `worktree`, `logFile`, `patchFile`, `pid`, `exitCode`, `signal`, `error`, timestamps and `elapsedMs`, snapshot `commit`, `snapshotCommit`, `diff`, and `merged` / `cleaned` flags.

Each `results.entries[]` item contains `rank`, `agentId`, `adapter`, `agentStatus`, `score`, `breakdown` (`verification`, `lint`, `speed`, `execution`, `diffPenalty`, `filesPenalty`), full `verification` and `lint` check records, `diff`, `elapsedMs`, `branch`, `commit`, and optional `error`.

### Abridged example

Only one candidate and one result entry are shown; the real state file contains every candidate. The JSON is valid in this abridged form.

```json
{
  "version": 1,
  "updatedAt": "2026-12-25T14:45:28.600Z",
  "runs": {
    "20261225-143012-a1b2": {
      "id": "20261225-143012-a1b2",
      "task": "Fix the duplicate-charge retry race in the billing worker and add a regression test.",
      "repoRoot": "C:\\src\\checkout-worker",
      "repoName": "checkout-worker",
      "baseRef": "HEAD",
      "baseCommit": "4c1e9a2f0b7d9c1e5a3b2d4f6c8e0a1b3d5f7c9e",
      "baseBranch": "main",
      "createdAt": "2026-12-25T14:30:12.000Z",
      "updatedAt": "2026-12-25T14:45:28.600Z",
      "status": "judged",
      "options": {
        "agents": ["claude", "codex", "opencode", "gemini", "custom"],
        "timeoutMs": 900000,
        "verifyCommand": "npm test",
        "lintCommand": "npm run lint"
      },
      "ownerPid": 18420,
      "agentOrder": ["claude", "codex", "opencode", "gemini", "custom"],
      "agents": {
        "codex": {
          "id": "codex",
          "adapter": "codex",
          "kind": "builtin",
          "command": "codex exec --full-auto <task>",
          "status": "completed",
          "branch": "fleet/20261225-143012-a1b2/codex",
          "worktree": "C:\\src\\checkout-worker\\.fleetdeck\\runs\\20261225-143012-a1b2\\codex",
          "logFile": "C:\\src\\checkout-worker\\.fleetdeck\\runs\\20261225-143012-a1b2\\logs\\codex.jsonl",
          "patchFile": "C:\\src\\checkout-worker\\.fleetdeck\\runs\\20261225-143012-a1b2\\diffs\\codex.patch",
          "pid": 22844,
          "exitCode": 0,
          "signal": null,
          "startedAt": "2026-12-25T14:30:13.120Z",
          "finishedAt": "2026-12-25T14:34:25.120Z",
          "elapsedMs": 252000,
          "commit": "9b2f4d1c3e5a7b9d1f2c4e6a8b0d2f4c6e8a0b1d",
          "snapshotCommit": true,
          "diff": {
            "files": ["src/billing/retry.js", "src/billing/ledger.js", "test/billing/retry.unit.test.js"],
            "filesChanged": 3,
            "added": 96,
            "deleted": 28,
            "changedLines": 124,
            "binaryFiles": 0
          }
        }
      },
      "results": {
        "judgedAt": "2026-12-25T14:45:28.600Z",
        "winner": "codex",
        "verifyCommand": "npm test",
        "lintCommand": "npm run lint",
        "entries": [
          {
            "rank": 1,
            "agentId": "codex",
            "adapter": "codex",
            "agentStatus": "completed",
            "score": 59.1,
            "breakdown": {
              "verification": 60,
              "lint": 10,
              "speed": 3.5,
              "execution": 0,
              "diffPenalty": 10.4,
              "filesPenalty": 4
            },
            "verification": {
              "status": "pass",
              "command": "npm test",
              "exitCode": 0,
              "durationMs": 2840,
              "timedOut": false,
              "outputTail": "ok 14 - billing retry race\\n# pass 14\\n# fail 0"
            },
            "lint": {
              "status": "pass",
              "command": "npm run lint",
              "exitCode": 0,
              "durationMs": 690,
              "issues": [],
              "warnings": [],
              "outputTail": "lint ok"
            },
            "diff": {
              "files": ["src/billing/retry.js", "src/billing/ledger.js", "test/billing/retry.unit.test.js"],
              "filesChanged": 3,
              "added": 96,
              "deleted": 28,
              "changedLines": 124,
              "binaryFiles": 0
            },
            "elapsedMs": 252000,
            "branch": "fleet/20261225-143012-a1b2/codex",
            "commit": "9b2f4d1c3e5a7b9d1f2c4e6a8b0d2f4c6e8a0b1d"
          }
        ]
      },
      "winner": "codex"
    }
  }
}
```

## 8. Failure modes

### Agent hang

- **Detection:** a per-agent wall-clock timer (15 minutes by default, one value for all candidates). There is no output-idle detector: an agent that prints forever still hits the wall-clock timeout.
- **Behavior:** fleetdeck marks the timeout, terminates the entire process tree (POSIX process group `SIGTERM`, then `SIGKILL` after 1.5 s; Windows `taskkill /T /F`), records status `timed_out` with exit code/signal and an error, and still attempts a snapshot of whatever the agent left. Other agents are unaffected. The judge subtracts 25 points for non-completion; partial work usually fails verification as well.
- **Recovery:** inspect the candidate's log and patch before cleaning. If the CLI orphaned a child that escaped the process group, find it via the logged PID and stop it manually. After a fleetdeck process is killed, `clean` treats a run whose owner PID is gone as stale and removes its worktrees.
- **Prevention:** choose a timeout that fits the slowest agent you intentionally run; prefer narrower, non-interactive agent flags. Built-in agents run unattended, so a CLI waiting for interactive input will fail or time out rather than pause for a prompt (stdin is closed immediately).

### Non-git directory (or empty repository)

- **Detection:** preflight in `resolveRepo` checks the directory exists, `git rev-parse --is-inside-work-tree` returns `true`, and `HEAD^{commit}` resolves.
- **Behavior:** fleetdeck exits with a `FleetError` before creating `.fleetdeck/`, worktrees, or a run record. Messages distinguish "Not a git repository" (suggesting `git init` and a first commit, or `--dir <repo>`) from "Repository has no commits yet."
- **Recovery:** run `git init` and commit something, or run fleetdeck from inside the repository or with `--dir`. A bare repository is not a working tree and is rejected.

### Merge conflict

- **Detection:** `git merge --no-ff` exits non-zero during `fleetdeck merge`. The judge does **not** pre-check mergeability, so a candidate can rank first yet conflict with the current target branch. Conflicts become possible whenever the checked-out branch has moved since the run's base commit or the merge touches overlapping lines.
- **Behavior:** fleetdeck lists the conflicting files from `git diff --name-only --diff-filter=U`, runs `git merge --abort`, and reports the failure. On a clean abort, your main worktree is untouched and no `merged` state is written. The candidate's worktree, branch, patch, and logs remain.
- **Recovery:** (a) inspect the conflicting branch manually in its worktree, resolve, and merge yourself; (b) merge a different candidate from the same run if that branch applies cleanly — only a successful merge locks the run to one winner; or (c) start a fresh run on the updated base.
- **Guardrail:** merge refuses to start if the main worktree has any uncommitted or untracked changes, so a failed merge never mixes with local edits.

### Other failure modes

| Failure | Detection | Behavior / recovery |
| --- | --- | --- |
| Agent CLI missing or not executable | `spawn` error in the built-in or custom adapter | Candidate `failed` with an install/path hint; other agents continue. Install the CLI or override the command. |
| One worktree cannot be created | `git worktree add` non-zero | That candidate `failed` with stderr; partial branch pruned; others continue. Check for stale directories or branch-name collisions. |
| Every candidate fails verification | Judge sees top verification tier `fail` | Run is `judged` with `winner: null`; top-ranked candidate is printed with a warning. Read the diffs, fix the verify command, or rerun with `fleetdeck judge` after overriding it. |
| Verify or lint command hangs | Per-command 5-minute judge timeout | Check is `fail` with `timedOut: true` and its output tail. Re-run judging with a faster command or a longer timeout where supported. |
| Verify passes on the base commit (no-op candidate) | Snapshot diff is empty but judge still scores it | A no-op or overly fast candidate can win; `merge` then refuses ("no commits beyond the base"). Make the base fail your regression check, and read diffs before merging. |
| Orchestrator dies mid-run | `state.json` still shows `running`; recorded `ownerPid` no longer alive | `fleetdeck status <runId>` shows the last state and log paths. Run `fleetdeck clean <runId>` to remove worktrees/branches (stale runs are recovered automatically), then start a new run. |
| Dashboard reads during writes | Atomic state replacement and append-only JSONL | Readers always see a complete state file; a crash may leave one partial final JSONL line, which the JSONL parser ignores. |
| Corrupt `state.json` | JSON parse or shape check fails on load | fleetdeck stops with the file path and suggests moving the file aside. Worktrees and run artifacts are not deleted; clean them with git commands if needed. |
| Two fleetdeck processes write the same repo | `wx` lock files under `.fleetdeck/` (`state.lock`, `merge.lock`, `worktree.lock`) | Mutating commands serialize on the lock instead of last-writer-winning: state read-modify-write cycles run under `state.lock`, merges under `merge.lock`, worktree create/remove under `worktree.lock`. A contender waits (up to 30 s for state and merge, 60 s for worktrees), then fails with a clean timeout naming the holder pid; a lock left by a dead local process is reclaimed. Other tools and the agents themselves are not locked. |
| Unverified win (no test command) | Verification status `skipped` for top candidate | Winner is named from partial credit. Add `--verify` or a test script, then re-judge before merging. |

## 9. Tradeoffs and operational limits

- **No built-in setup hooks.** fleetdeck does not install dependencies, copy `.env`, or symlink caches into worktrees. Put installation in `--verify` or make the tested command self-contained. Gitignored directories are never shared or copied.
- **No concurrency limit.** Every named agent launches at once after worktree creation. Disk, CPU, provider rate limits, and review attention are the real limits.
- **No auto-merge and no post-merge test run.** Merge is always explicit; the merged result is not re-judged automatically.
- **Locks cover fleetdeck, not git or the agents.** `.fleetdeck/state.lock`, `merge.lock` and `worktree.lock` serialize fleetdeck's own state updates, merges and worktree create/remove calls across processes; they do not stop other git commands, editors or agent processes from touching the same repository, and the dashboard's read endpoints take no lock.
- **No built-in sandbox.** Built-in adapters run unattended with broad permissions, custom templates are arbitrary shell, verify/lint commands are arbitrary shell, and the full environment is inherited.
- **Presets drift.** `extras/agent-presets/` tracks third-party CLIs on a best-effort basis and is not loaded by core; check flags against your installed CLI versions.
- **The score is intentionally simple.** It rewards passing checks, lint cleanliness, speed, and small focused diffs. It cannot judge architecture taste, hidden requirements, or semantic conflicts with a moved target branch. Human diff review remains part of the workflow.
