# fleetdeck

[![Node](https://img.shields.io/badge/node-%3E%3D20-3c873a?style=flat-square)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square)](tsconfig.json)
[![Runtime deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square)](package.json)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-node%3Atest-7c6cff?style=flat-square)](test)
[![PRs](https://img.shields.io/badge/PRs-welcome-ff69b4?style=flat-square)](CONTRIBUTING.md)

> **One task. Five agents. One winner.**

Run a fleet of coding agents on one task. Pick the winner.

`fleetdeck` launches Claude Code, Codex, OpenCode, Gemini CLI — or any custom command — on the same prompt in parallel, each in its own git worktree and branch. It snapshots every candidate's diff, runs your tests and lint in each worktree, ranks the results with a transparent heuristic, and merges the one you choose.

No desktop app. No cloud account. No SDK lock-in. No runtime dependencies.

```bash
fleetdeck run "Fix cartTotal and add edge-case tests" --agents sim,echo
```

```text
fleetdeck: run 20261225-040238-48d6 - launching 2 agent(s): sim, echo
  echo: completed in 1.1s
  sim: completed in 1.1s
fleetdeck: judging candidates (verification + lint)...

Run:      20261225-040238-48d6
Task:     Fix cartTotal so prices are added, not subtracted, and add edge-case tests.
Status:   judged
Winner:   sim

Ranked results (verify: npm test; lint: npm run lint):
RANK  AGENT  SCORE  VERIFY  LINT  DIFF    FILES  TIME  STATUS
1     sim     66.8  pass    pass  +14 -2      2  1.1s  completed
2     echo    10.5  fail    pass  +7 -0       1  1.1s  completed

Winner: sim (score 66.8, verify pass, +14 -2 across 2 files)

Next:
  fleetdeck diff 20261225-040238-48d6 sim
  fleetdeck merge 20261225-040238-48d6 sim
```

Real fleetdeck output from the quickstart below, trimmed to the run header and ranked table (the `sim` candidate fixed the demo bug and added tests; `echo` only wrote a plan and failed verification). Scores and timings vary slightly by machine. The demo runs entirely offline: no API keys, models or network.

## Why fleetdeck

- **Parallel, isolated, from one commit.** Every agent gets `.fleetdeck/runs/<runId>/<agentId>` on branch `fleet/<runId>/<agentId>`, pinned to the same base SHA. A dirty main checkout is left untouched.
- **Nothing is lost.** Whatever an agent leaves behind is snapshot-committed before judging, even if it timed out or forgot to commit. Unified patches are saved per candidate.
- **A judge you can read.** Verification tier (pass > skipped > fail) dominates; within a tier, a 0–100 score combines lint, diff size, files touched, speed and completion. No hidden LLM vote.
- **Boring merges.** `merge` creates a real merge commit, refuses a dirty main worktree, aborts conflicts cleanly, then removes the chosen worktree and branch.
- **Live visibility.** Per-agent JSONL logs, `status`/`diff` tables, and a local SSE dashboard with streamed logs and a merge button.
- **Testable by design.** The built-in deterministic `sim`/`echo` adapter edits files from `fleetdeck.sim.json`, so the whole CLI, judge, merge and test suite work without agents installed.

## Why now

December 2026 made parallel coding agents a mainstream workflow: **orca** rode the worktree-orchestration wave to roughly **+24.9k GitHub stars in a month**, with **t3code** and a fast-growing field of agent frontends close behind. The demand is clear — but most options are desktop apps or IDEs with their own opinions about state and diffs.

`fleetdeck` is the CLI-first, hackable version: git is the source of truth, the judge is a readable heuristic, the dashboard is one embedded HTML page, and the whole thing is a few thousand lines of strict TypeScript with zero runtime dependencies. Run it in a terminal, a script, or CI.

## Install

Requirements: **Node 20+**, **npm**, **git** with worktree support.

### From source (works today)

```bash
git clone <your-fork-or-org>/fleetdeck.git
cd fleetdeck
npm install
npm run build
npm link          # optional: puts `fleetdeck` on your PATH
fleetdeck --help
```

Without `npm link`, run `node dist/src/cli.js` instead. `npm install` only fetches `typescript`, `tsx` and `@types/node` for development; `fleetdeck` itself has **zero runtime dependencies** and no native modules.

Once the package is published, `npm install -g fleetdeck` is equivalent.

### Real agent CLIs (optional)

Install and authenticate whichever CLIs you want, then pass their ids to `--agents`:

```bash
claude --version && codex --version && opencode --version && gemini --version
fleetdeck run "Fix the failing tests" --agents claude,codex,opencode,gemini
```

Missing CLIs fail cleanly as failed candidates and do not block the others.

## Quickstart with the sim adapter

`examples/demo-repo` is a tiny buggy shopping cart with one failing test (`cartTotal` subtracts instead of adds) and a `fleetdeck.sim.json` recipe. Copy it so you never mutate the example:

```bash
# macOS / Linux (PowerShell: Copy-Item -Recurse examples\demo-repo $env:TEMP\fleetdeck-demo)
cp -r examples/demo-repo /tmp/fleetdeck-demo
cd /tmp/fleetdeck-demo
git init -b main
git add -A
git commit -m "initial demo repo"
```

Run the fleet. By default `run` launches agents in parallel, snapshot-commits their edits, and auto-judges them:

```bash
fleetdeck run "Fix cartTotal so prices are added, not subtracted, and add edge-case tests." --agents sim,echo
```

Explore, merge the winner, open the dashboard, clean up:

```bash
fleetdeck status                                   # list runs (add a runId for full detail)
fleetdeck diff <runId> sim --stat                  # summary + files; omit --stat for the patch
fleetdeck judge <runId>                            # re-run verification + lint and re-rank
fleetdeck ui                                       # http://127.0.0.1:4173 — leave running in another terminal
fleetdeck merge <runId> sim                        # merge commit + clean winner worktree/branch
fleetdeck clean <runId>                            # remove remaining worktrees/branches (logs stay)
```

What each sim agent does in the demo:

| Agent | Recipe in `fleetdeck.sim.json` | Result |
| --- | --- | --- |
| `sim` | Fixes the `-` to `+` in `src/cart.js` and expands `test/cart.test.js` | `npm test` passes, lint passes → rank #1 |
| `echo` | Writes `ECHO_PLAN.md` only, deliberately no code changes | `npm test` fails → no winner if run alone |

Every command supports `--json` where it makes sense (`run`, `status`, `diff`, `judge`, `merge`, `clean`), so you can script fleetdeck. `--no-judge` skips automatic judging.

## Commands

| Command | What it does |
| --- | --- |
| `fleetdeck run "<task>" [--agents a,b] [--dir repo] [--base ref] [--verify cmd] [--lint cmd] [--timeout sec] [--no-judge] [--agent name=cmd]` | Create worktrees, run agents in parallel, snapshot + diff each candidate, auto-judge unless `--no-judge` |
| `fleetdeck status [runId]` | List all runs, or show branches, statuses, diffs, results and merge state for one run |
| `fleetdeck diff <runId> <agentId> [--stat]` | Print the saved unified patch, or a summary with `--stat`. Still available after merge/clean unless purged |
| `fleetdeck judge <runId> [--verify cmd] [--lint cmd] [--timeout sec]` | Verify, lint and rank candidates; overrides persist on the run |
| `fleetdeck merge <runId> <agentId>` | Merge chosen branch into the current branch with `--no-ff`; clean its worktree/branch. One merge per run |
| `fleetdeck clean <runId> [--purge] [--force]` | Force-remove all candidate worktrees and branches; `--purge` also deletes logs + saved patches |
| `fleetdeck ui [--port 4173] [--host 127.0.0.1] [--dir repo]` | Serve the embedded dashboard with SSE live updates and `POST /api/merge` |

Run ids are sortable (`20261225-040238-48d6`) and unique prefixes work anywhere a `<runId>` is accepted. `--agents` defaults to `sim,echo`. `--timeout` defaults to 900 seconds per agent. `--dir` defaults to the current directory (a subdirectory resolves to the repo root).

### Where things live

```text
<repo>/.fleetdeck/
  state.json                           # atomic JSON state (temp file + fsync + rename)
  runs/<runId>/
    <agentId>/                         # git worktree: branch fleet/<runId>/<agentId>
    logs/<agentId>.jsonl               # append-only event log: meta, stdout, stderr, edit, status, error
    diffs/<agentId>.patch              # saved unified diff against the base commit
```

`.fleetdeck/` is added to `.git/info/exclude` automatically, so it never dirties `git status`. fleetdeck never pushes anywhere.

## Agent adapters

Built-in adapters are resolved by name in `--agents`:

| Id | Kind | Command / behavior | Notes |
| --- | --- | --- | --- |
| `claude` | Claude Code | `claude -p <task> --dangerously-skip-permissions` | Non-interactive; auto-approval is contained to the agent's worktree |
| `codex` | OpenAI Codex CLI | `codex exec --full-auto <task>` | Runs inside the isolated worktree |
| `opencode` | OpenCode | `opencode run <task>` | Uses your OpenCode config/permissions |
| `gemini` | Gemini CLI | `gemini -p <task> --yolo` | Auto-approves tools for the non-interactive run |
| `sim` | built-in deterministic | Applies `common` + `sim` actions from `fleetdeck.sim.json`; without a recipe writes `FLEETDECK_SIM.md` and a `node:test` probe | No model, network or API key; used by tests and demos |
| `echo` | built-in deterministic | Applies `common` + `echo` actions from the recipe; without a recipe writes `FLEETDECK_ECHO.md` only | Deliberately does not solve the task; can win only if tests already pass or are skipped |
| custom | any shell command | `--agent reviewer="my-agent --yes {prompt}"` | Repeatable `--agent`; can override a built-in name like `claude` |

### Custom commands

```bash
fleetdeck run "Add rate limiting" \
  --agent writer="my-agent --yes {prompt}" \
  --agent reviewer="node scripts/reviewer.mjs --out {worktree}/review.md"
```

- Placeholders `{prompt}`, `{task}`, `{agent}`, `{worktree}`, `{run}` are replaced with **shell-quoted** values.
- If the template has no `{prompt}` or `{task}`, the task is appended as the final quoted argument.
- Env vars are always set: `FLEETDECK_TASK`, `FLEETDECK_PROMPT`, `FLEETDECK_RUN_ID`, `FLEETDECK_AGENT_ID`, `FLEETDECK_WORKTREE`, `FLEETDECK_REPO_ROOT`, `FLEETDECK_BASE_REF`, `FLEETDECK_BASE_COMMIT`.
- On POSIX, built-in CLIs spawn directly without a shell; on Windows they go through `cmd.exe` so npm-installed `.cmd` shims work. Custom commands always run through the platform shell in the worktree.

### The deterministic `sim` adapter

`fleetdeck.sim.json` at the repo root drives deterministic edits:

```json
{
  "common": [],
  "sim": [
    { "file": "src/cart.js", "find": "return total - item.price * item.qty;", "replace": "return total + item.price * item.qty;" },
    { "file": "test/cart.test.js", "content": "...full replacement file..." }
  ],
  "echo": [
    { "file": "ECHO_PLAN.md", "content": "# Plan\n" }
  ]
}
```

- `find` + `replace` patches an existing file (all occurrences; LF/CRLF aware). `content` writes or replaces a file.
- `sim` applies `common` + `sim`; `echo` applies `common` + `echo`. If the recipe file exists, only those actions run.
- `FLEETDECK_SIM_DELAY_MS` (default `40`) controls the simulated streaming pause per step; tests set `0`.

`echo` can only win a judged run when verification is skipped or already passing, because verification tier dominates ranking. In the demo repo and the test fixtures, initial tests fail, so `echo` loses to `sim`.

## How judging works

`fleetdeck judge <runId>` (also run automatically after `run`) evaluates every candidate inside its own worktree:

1. **Verification** — your `--verify` command, or the run's saved override, or auto-detection:
   `package.json` `scripts.test` (`npm test`, `pnpm test`, `yarn test`, `bun run test` based on lockfile) → `cargo test` → `go test ./...` → `pytest` → `make test` → skipped.
2. **Lint** — your `--lint` command, or `package.json` `scripts.lint` (same package-manager mapping), plus diff hygiene on the saved patch: conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) fail lint; leftover debug statements (`debugger`, `console.log(`, `dbg!(`, `print("DEBUG`) are reported as warnings. No lint command and no conflict markers → lint `skipped`.
3. **Metrics** — `git diff --numstat` lines added/deleted, files touched, captured elapsed agent time, and agent completion status.

Ranking rules, in order:

1. **Verification tier dominates:** `pass` > `skipped` (no test command detected) > `fail`.
2. Within a tier, higher **score** (0–100) wins:

| Component | Points |
| --- | --- |
| Verification | pass **+60**, skipped **+30**, fail **0** |
| Lint | pass **+10**, skipped **+5**, fail **0** |
| Execution | completed **0**, failed or timed out **−25** |
| Speed | up to **+5**, scaled against the fastest agent (`5 × fastest / elapsed`) |
| Diff size | up to **−15**: `1.5 × log2(1 + changed lines)` |
| Files touched | **−2** per file beyond the first, capped at **−10** |

3. Ties break on fewer changed lines, fewer files, faster elapsed time, then agent id.

`winner` is the top-ranked candidate when its verification is `pass` or `skipped`; if every candidate failed verification, `winner` is `null` and you can still inspect diffs or merge a candidate explicitly. The judge is intentionally heuristic — no LLM, no network, fully reproducible from `src/judge.ts`.

Verification and lint output tails (last 4,000 chars) are stored in `state.json` and shown on failed cards in the dashboard.

## Web dashboard

```bash
fleetdeck ui                 # http://127.0.0.1:4173
fleetdeck ui --port 8080
```

One Node HTTP server, Server-Sent Events, and one embedded HTML page (inline CSS/JS, dark theme, no CDN, no fonts, no telemetry). Leave it running while you start runs in another terminal:

- **Runs sidebar** with live status, winner, and auto-selection of the newest run.
- **Winner banner** with score summary, "Merge winner" (two-click confirm), winner logs and diff.
- **Stats strip**: candidates done, verification passed, top score, fastest agent.
- **Candidate cards** in rank order: score, status, verify/lint pills, diff bar (+/−), files touched, branch, worktree, verification command + failure output, lint issues/warnings, errors, and actions.
- **Logs drawer** tails the agent's JSONL log incrementally (650 ms while open).
- **Diff drawer** renders the saved unified patch with add/delete/hunk coloring.
- **Merge button** calls `POST /api/merge`; on success the server merges, cleans, and broadcasts a fresh snapshot immediately. Conflicts and dirty-tree refusals appear as toasts.

HTTP API used by the page (also handy for scripts):

| Route | Purpose |
| --- | --- |
| `GET /` | Embedded dashboard HTML |
| `GET /api/state` | `{ generatedAt, repoRoot, runs: [...] }` newest first |
| `GET /api/events` | SSE stream; initial `state` event, then on any state/log/diff change (300 ms poll) + heartbeats |
| `GET /api/runs/:runId/logs/:agentId?offset=N` | Incremental JSONL log events (`?limit=300` for tail); returns `{ events, offset, reset, missing }` |
| `GET /api/runs/:runId/diff/:agentId` | Saved patch (capped at 250k chars for display) + diff stat |
| `POST /api/merge` | `{ runId, agentId }` → merge + cleanup; JSON success or `{ ok: false, error }` |

The server binds `127.0.0.1` by default and performs merges locally with the same rules as the CLI. There is no authentication; do not expose it to untrusted networks.

## Architecture

```mermaid
flowchart LR
  CLI[fleetdeck CLI] -->|run| Runner[Runner]
  Runner -->|worktree add -b fleet/run/agent| WT[Worktree manager]
  WT --> A1[claude]
  WT --> A2[codex / opencode / gemini]
  WT --> A3[sim / echo deterministic]
  WT --> A4[custom shell command]
  A1 & A2 & A3 & A4 -->|stdout/stderr/edit events| LOGS[(JSONL logs)]
  A1 & A2 & A3 & A4 -->|snapshot commit| DIFFS[(saved patches)]
  Runner --> STATE[(.fleetdeck/state.json atomic)]
  Runner -->|auto-judge| JUDGE[Judge: verify + lint + diff + files + speed]
  JUDGE --> STATE
  CLI -->|status / diff / merge / clean| STATE
  STATE --> UI[Web dashboard HTTP + SSE]
  UI -->|POST /api/merge| MERGE[Merge commit + cleanup]
  CLI -->|merge| MERGE
  MERGE --> STATE
```

Run sequence:

1. Validate repo/HEAD/base ref; append `.fleetdeck/` to `.git/info/exclude`; persist the run as `running`.
2. Create one worktree + branch per agent from the resolved base commit (sequential git calls, safe with a dirty main tree).
3. Launch all agents concurrently with independent timeouts and logs; on timeout or completion, snapshot-commit the worktree, save the diff/patch, record stats.
4. Auto-judge (unless `--no-judge`): verify + lint every worktree, score, rank, persist `results` + `winner`.
5. `merge <runId> <agentId>`: refuse dirty main → merge `--no-ff` → abort cleanly on conflict → remove chosen worktree and branch → mark `merged`.
6. `clean <runId>`: force-remove remaining worktrees and branches; keep logs/patches/results unless `--purge`.

## Comparison

| | **fleetdeck** | **orca / t3code** | **Plain terminals** |
| --- | --- | --- | --- |
| Primary interface | CLI + local web dashboard | Visual / desktop-first orchestrators | Tabs and muscle memory |
| Parallel agents on one task | One `run` command | Yes, GUI-driven | Manual: separate worktrees, prompts, diffs |
| Git isolation | Automatic worktree + branch per agent, pinned to one base SHA | Worktree-based orchestration | You create and clean worktrees yourself |
| Built-in ranked judge | Yes: verification tier + 0–100 heuristic (tests, lint, diff, files, speed) | Compare diffs manually or via add-ons; see their docs | No |
| Deterministic no-LLM demo + test adapter | `sim` / `echo` with `fleetdeck.sim.json` | Needs real agents / API keys | Needs real agents |
| Local live dashboard | Embedded page, SSE, logs, saved diffs, merge button | Product UI | None |
| Merge safety | Clean-tree check, real merge commit, abort on conflict, cleanup | Varies | Manual `git merge` and conflict recovery |
| Runtime dependencies | **0** (Node 20+ built-ins; TypeScript only for dev) | Not comparable — full apps | Shell + git |
| Best for | Scriptable/CI-friendly races, hackable workflows, local-first teams | Users who want a polished visual cockpit | One agent at a time |

orca and t3code are excellent tools that proved the category; if you want a polished GUI cockpit, try them. fleetdeck is for people who want the workflow as a small CLI they can read, script and extend.

## Configuration & environment

| Variable | Effect |
| --- | --- |
| `FLEETDECK_SIM_DELAY_MS` | Simulated streaming pause per step for `sim`/`echo` (default 40; `0` in tests) |
| `FLEETDECK_DEBUG=1` | Print stack traces for unexpected CLI errors |
| `NO_COLOR` | Accepted; CLI tables are plain text already |
| `FLEETDECK_TEST_TMP` | Base directory for test temp repos (defaults to OS temp dir) |

There is no config file in v0.1. Everything is flags + optional `fleetdeck.sim.json`.

## Limitations (honest v0.1.0)

- Real-agent invocations are smoke-tested through custom commands and the deterministic adapters in this repo's CI; live Claude Code / Codex / OpenCode / Gemini runs need those CLIs and credentials installed and may need flag tweaks as upstream CLIs evolve. Override any built-in with `--agent name="<command> {prompt}"`.
- The judge is a heuristic, not a semantic reviewer. It cannot tell whether a passing diff actually implements the feature — you still review the diff before merging.
- One merge per run; no squash, rebase, cherry-pick or integration-branch modes yet.
- State uses one JSON file with atomic writes, and fleetdeck's own mutations are serialized across processes: every `state.json` update holds `.fleetdeck/state.lock`, merges hold `.fleetdeck/merge.lock`, and worktree creation/removal holds `.fleetdeck/worktree.lock`. A second fleetdeck process waits for the lock (30 s for state and merge, 60 s for worktrees) and fails with a timeout instead of overwriting state; locks left behind by a dead local process are reclaimed. The dashboard is read-only except for the merge endpoint, which calls the same locked merge path.
- Windows built-in CLI invocation goes through `cmd.exe` quoting; unusual prompt characters like `%` may need a custom command template.
- Verification/lint commands are shell commands from your own flags or `package.json`, run inside the candidate worktree with your user permissions. Only run tasks from repos you trust.

## Roadmap

- [ ] More first-class adapters and per-adapter flag overrides (Aider, Cursor CLI, Amp, Goose, Cline)
- [ ] Optional judge modes: LLM-as-judge rubric, custom scoring weights via config file
- [ ] `fleetdeck watch <runId>` attaching to an in-progress run's streamed logs
- [ ] `merge --squash` and multi-candidate integration branch
- [ ] Cost/token/turn accounting per agent where the CLI exposes it
- [ ] GitHub Action wrapper: race agents on a PR, post the ranked table as a comment
- [ ] `fleetdeck doctor` for CLI versions, auth and flag drift
- [x] State locking for concurrent mutating commands

Have a killer feature in mind? Open an issue or a PR — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Related

Deeper dives in this repo: [Architecture](docs/ARCHITECTURE.md) · [Comparison](docs/COMPARISON.md) · [FAQ](docs/FAQ.md) · [Demo script](docs/DEMO_SCRIPT.md) · [Showcase](docs/SHOWCASE.md) · [Launch kit](launch/LAUNCH.md).

More experiments in the same fleet:

- [pocketagent](https://github.com/k1yr5/pocketagent) — sibling project in the fleet
- [keel-skills](https://github.com/k1yr5/keel-skills) — sibling project in the fleet

## Star CTA

If fleetdeck saves you from merging the wrong agent — or just makes parallel worktrees feel easy — **give the repo a star**. Stars help more developers find a local-first, zero-dependency way to run agent fleets, and they keep the roadmap moving.

[![Star fleetdeck](https://img.shields.io/badge/★%20Star-fleetdeck-7c6cff?style=for-the-badge)](../../stargazers)

Built with TypeScript, git worktrees, and a healthy suspicion of auto-picked diffs. [MIT licensed](LICENSE).
