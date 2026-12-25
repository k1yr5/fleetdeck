# fleetdeck launch kit

Replace `[repo link]` with the published repository URL before posting. Record a short terminal demo from the README quickstart (or link the dashboard screenshot) and attach it to every post. Do not promise features from the roadmap as shipped. Reply to every technical question in the first two hours.

---

## Show HN

**Title:** Show HN: Fleetdeck – run Claude Code, Codex, OpenCode and Gemini on one task, merge the winner

**Body:**

Hi HN — I built fleetdeck because I was tired of babysitting one coding agent at a time, and equally tired of pasting four diffs into a scratch file to decide which run was least bad.

fleetdeck takes one task, gives every agent its own git worktree and branch, runs them in parallel, snapshots whatever each one leaves behind, then verifies and ranks the candidates. You pick the winner by agent id and fleetdeck merges it into your current branch with a real merge commit, then cleans up the worktree and branch.

What is in v0.1.0:

- `fleetdeck run "<task>" --agents claude,codex,opencode,gemini` (or `sim,echo`)
- `status`, `diff`, `judge`, `merge`, `clean`, and `ui`
- A deterministic built-in `sim`/`echo` adapter so you can try the whole loop, and run the test suite, without API keys or network calls
- Heuristic judge: verification command, lint script + diff hygiene, diff size, files touched, wall time, completion status. Scores are 0–100 and fully inspectable; no LLM in the loop
- Local dashboard: one embedded HTML page, SSE live updates, log/diff drawer, merge button
- JSON state with atomic writes, JSONL logs per agent, zero runtime dependencies (TypeScript + Node 20+)

What it is not: a desktop app, a hosted service, or an LLM-as-judge. It is CLI-first and deliberately small. Custom agents are a shell command (`--agent name="cmd {prompt}"`), and real CLIs run with their normal auto-approve flags inside isolated worktrees, so read those flags before pointing it at a repo you care about.

Quickstart:

```bash
git clone [repo link] && cd fleetdeck && npm install && npm run build && npm link
cp -r examples/demo-repo /tmp/fleetdeck-demo && cd /tmp/fleetdeck-demo
git init -b main && git add -A && git commit -m "demo"
fleetdeck run "Fix cartTotal and add edge-case tests" --agents sim,echo
```

I would love feedback on three things: the ranking heuristic (is verification tier + score the right default?), the merge safety rules, and which real agent CLI flags you want built in first.

---

## X thread

**1/** One task. Five agents. One winner.

Claude Code, Codex, OpenCode, Gemini CLI — racing on the same bug, each in its own git worktree.

I built fleetdeck to make that a single command, and it's open source today. [repo link]

**2/** The loop:

`fleetdeck run "fix the failing tests" --agents claude,codex,opencode`

Each agent gets its own branch (`fleet/<run>/<agent>`), JSONL log, timeout with process-tree kill, and a snapshot commit even if it forgot to commit.

**3/** Then fleetdeck judges what actually happened:

- verification command pass/fail
- lint + conflict markers/debug leftovers
- diff size and files touched
- elapsed time and completion status

No LLM judge. A transparent 0–100 heuristic you can read in `src/judge.ts`.

**4/** `fleetdeck ui` opens a local dashboard over SSE: candidate cards, scores, diff summaries, streamed logs, saved diffs, and a merge button.

One embedded HTML page. No CDN. No telemetry. Zero runtime dependencies.

**5/** Merging is deliberately boring:

`fleetdeck merge <run> <agent>`

Real merge commit. Refuses a dirty main tree. Aborts on conflict and leaves main untouched. Removes the winner's worktree + branch; `clean` removes the rest.

**6/** Want to try it without paying for five agents?

`fleetdeck run "..." --agents sim,echo`

The built-in deterministic sim adapter fixes a demo bug and adds tests from `fleetdeck.sim.json`. No API keys, no model, no network. The test suite uses it too.

**7/** Why now: the orca/t3code wave just put ~25k stars on parallel agent orchestration in a month. The category is real; the workflow shouldn't require a desktop app or a manual worktree ritual.

fleetdeck is the CLI-first, hackable version. [repo link] — stars and feedback welcome.

---

## Reddit — r/ClaudeAI

**Title:** I built a CLI that races Claude Code, Codex, OpenCode and Gemini on the same task in separate worktrees

**Body:**

I use Claude Code daily, but "one agent at a time" leaves a lot on the table — especially for bug fixes where I want to compare approaches instead of trusting the first diff.

fleetdeck runs N agents on the same prompt, each in its own git worktree/branch, then ranks the results and merges the one you pick.

How I use it:

```bash
fleetdeck run "Fix the failing cart tests and add edge cases" --agents claude,codex,opencode
fleetdeck diff <runId> codex
fleetdeck merge <runId> codex
```

What makes it different from just opening tabs:

- Every agent starts from the same commit in `.fleetdeck/runs/<runId>/<agentId>` on `fleet/<runId>/<agentId>` — dirty local changes are left alone
- Uncommitted agent work is snapshot-committed before judging, so nothing is lost
- The judge runs your test command and lint script in each worktree and ranks by verification, lint, diff size, files touched, and time
- The merge step refuses a dirty main tree and aborts conflicts cleanly
- `fleetdeck ui` gives you a local live dashboard; no account, no cloud

You can try the whole flow with no API keys via the built-in deterministic `sim`/`echo` agents, which is also how CI tests it:

```bash
fleetdeck run "Fix the cart bug" --agents sim,echo
```

Note on permissions: real CLIs are invoked with their non-interactive auto-approve flags (e.g. `claude -p <task> --dangerously-skip-permissions`) inside the worktree. That is still a real agent with write access to your repo — use a branch/sandbox you trust and read the adapter table.

It is MIT-licensed, TypeScript, zero runtime dependencies. Feedback on the judge heuristic and Claude Code flags is very welcome. [repo link]

---

## Reddit — r/programming

**Title:** Fleetdeck: run N coding-agent CLIs in parallel git worktrees, rank the diffs, merge one

**Body:**

I wanted a small, inspectable orchestration tool for coding agents that treated git as the source of truth instead of building another chat UI.

fleetdeck (TypeScript, Node 20+, zero runtime dependencies) does this:

1. `git worktree add -b fleet/<runId>/<agentId>` for each agent, all pinned to one base commit.
2. Spawns each agent CLI (or a custom shell command) with streaming stdout/stderr, per-agent timeout, and process-tree kill.
3. Snapshot-commits whatever was left in each worktree, captures `git diff --numstat` and a unified patch.
4. Runs your verification + lint commands in each worktree, scores candidates (verification tier dominates; then lint, diff size, files, speed, completion), and writes a ranked table.
5. Merges the chosen branch into your current branch with `--no-ff`, aborts on conflict, and deletes the merged worktree/branch.

Engineering details folks here might appreciate:

- State is `.fleetdeck/state.json` written with temp file + fsync + atomic rename; logs are append-only JSONL.
- `.fleetdeck/` is added to `.git/info/exclude`, so worktrees inside the state directory never dirty `git status`.
- The test suite uses `node:test` and a temp git repo with a deterministic `sim` adapter: parallel runs, timeouts that actually kill the grandchild process, judge ranking, merge/conflict/dirty-tree behavior, clean.
- The dashboard is one Node HTTP server with SSE and a single embedded HTML page, no frontend build.

It is early (v0.1.0). The scoring heuristic is intentionally simple and documented; if you have opinions on better ranking or merge strategies (squash, integration branch, multi-round), I am listening. [repo link]

---

## Five title hooks

1. **One task. Five agents. One winner.** — the product promise, six words.
2. **Stop babysitting coding agents. Race them in git worktrees and merge the winner.**
3. **Claude Code vs Codex vs OpenCode: same bug, same prompt, one command.**
4. **An LLM-free judge for LLM coding agents** — tests, lint, diff size, files, speed.
5. **The orca wave, as a zero-dependency CLI** — parallel worktrees, live dashboard, safe merge.

## Launch checklist

- [ ] Replace `[repo link]` in this file and publish the repo.
- [ ] Record a 20–30s GIF of the quickstart (`sim,echo`) and one real-agent run.
- [ ] Add topics on GitHub: `coding-agents`, `claude-code`, `codex`, `opencode`, `git-worktree`, `orchestration`.
- [ ] Post Show HN on a weekday morning US time; share the X thread after.
- [ ] Post tailored versions to r/ClaudeAI and r/programming; answer permission/security questions honestly.
- [ ] Pin an issue for adapter flags and judge heuristic feedback.
