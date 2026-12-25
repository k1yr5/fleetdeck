# Frequently asked questions

Twelve questions developers actually ask before letting a fleet loose on their repository. Commands assume you are inside the repository; add `--dir <path>` to target another checkout. For exact syntax on your installed version, run `fleetdeck <command> --help`.

## 1. Does fleetdeck need my subscription or API keys?

No. fleetdeck does not sell tokens, host models, or store provider accounts. It launches the coding-agent CLIs you already have installed and signed in to, so usage counts against your existing Claude, OpenAI, Gemini, OpenCode, or other provider plan.

- The built-in `claude`, `codex`, `opencode`, and `gemini` adapters reuse whatever login or environment credentials those CLIs normally use.
- The default fleet is `sim,echo`, two deterministic stand-ins that need no model, network, API key, or subscription. They are useful for trying the workflow and for CI.
- fleetdeck does not read or manage your provider credentials. It passes its environment to child processes, so if you authenticate agents through environment variables, export only what those agents need. See [SECURITY.md](../SECURITY.md).

## 2. Which agents does fleetdeck support, and how do I add another one?

Built-in CLI adapters: **Claude Code** (`claude`), **OpenAI Codex CLI** (`codex`), **OpenCode** (`opencode`), and **Gemini CLI** (`gemini`). Two deterministic adapters, `sim` and `echo`, are also built in. You can name one or more unique agents per run.

Anything else joins through a custom shell-command template passed with `--agent <name>="..."`. Defining a template automatically adds that name to the run; listing it in `--agents` as well is harmless and only sets the order:

```bash
fleetdeck run "Fix the failing parser test" \
  --agents claude,codex,aider \
  --agent aider="aider --message {prompt} --yes --no-auto-commits"
```

- Placeholders: `{prompt}` (or `{task}`), `{agent}`, `{worktree}`, and `{run}`. Values are shell-quoted; if a template has no prompt placeholder, the task is appended as the last argument.
- Built-ins can be overridden by defining a custom command with the same name. For example, to narrow Claude Code's permissions: `--agent claude="claude -p {prompt} --permission-mode acceptEdits"`. Passing `--agent claude` without `=<command>` simply adds the built-in to the run.
- The agent id must be 1–40 lowercase letters, digits, hyphens, or underscores, starting with a letter or digit. Duplicate ids and empty agent lists are rejected before any worktree is created.
- Optional, non-loaded reference presets for Claude Code, Codex, OpenCode, Gemini, Aider, and a custom CLI live in [extras/agent-presets](../extras/agent-presets/). They record platform-specific executable names (`.cmd` / `.exe` on Windows) and environment needs.

In PowerShell, wrap templates in single quotes so PowerShell passes them through intact: `--agent aider='aider.exe --message {prompt} --yes --no-auto-commits'`.

## 3. How much disk space do the worktrees use?

Plan for roughly **one full working copy per agent**, plus any dependencies or build output each agent creates.

- Each candidate gets a real checkout under `.fleetdeck/runs/<runId>/<agentId>`. Worktrees share the repository's git object database, so history is not copied five times, but every tracked file is checked out separately.
- Gitignored paths such as `node_modules/`, virtualenvs, and build caches are not present in a new worktree. If an agent or a verify command installs dependencies, each candidate pays that disk cost separately.
- Logs and patches are small compared with checkouts, though a huge lockfile diff or very chatty agent makes them larger.
- Example: a repository with a 40 MB tracked checkout uses roughly 200 MB of working files for five agents before dependencies. A project with a 400 MB `node_modules` per candidate can pass 2 GB quickly.

`fleetdeck merge` removes the merged candidate's worktree and branch. Losing worktrees remain until `fleetdeck clean <runId>`; `--purge` also removes logs and patches. `git worktree list` shows every registered worktree.

## 4. What happens if my repo is dirty or has untracked files?

Your main checkout is left alone: fleetdeck does not stash, commit, reset, or clean it during `run`.

Every candidate worktree is created from the exact base commit resolved from `--base` (default `HEAD`). Uncommitted edits and untracked files in your main checkout are therefore **not** part of any candidate. If they should be in the race, commit them first or point `--base` at a commit or ref that contains them.

`.fleetdeck/` is added to `.git/info/exclude`, so fleetdeck's own worktrees, logs, and state do not make your checkout dirty. Merging is stricter: `fleetdeck merge` refuses to start while the main checkout has any uncommitted or untracked changes and prints the offending status lines. Commit or stash them first.

## 5. What happens on a merge conflict?

The judge runs tests and lint inside each candidate worktree; it does **not** pre-check whether the winning branch still merges cleanly with your current branch. A conflict can appear at merge time if your branch moved since the run's base commit or the changes overlap.

When `fleetdeck merge <runId> <agentId>` hits a conflict:

1. It lists the conflicting files.
2. It runs `git merge --abort` and reports whether the abort succeeded. On a clean abort, your main worktree is unchanged, with no half-merged index left behind.
3. No `merged` state is recorded, and the candidate's branch, worktree, patch, and logs remain.

You can then resolve the branch manually in its worktree, merge a different candidate from the same run (only a successful merge locks the run to one winner), or start a fresh run on the updated base. If the error says the automatic abort did not complete, inspect `git status` before continuing. Merging also refuses outright if your main checkout is dirty.

## 6. Does fleetdeck work on Windows?

Yes. fleetdeck targets Windows 10/11 with Git for Windows and PowerShell or `cmd`, alongside macOS and Linux. It needs Node.js 20 or newer and `git`; there is no tmux, WSL, or native build requirement.

- Built-in agents are routed through the system shell on Windows so npm-installed `.cmd` shims (`claude.cmd`, `codex.cmd`, `opencode.cmd`, `gemini.cmd`) resolve from `PATH`. Custom templates also run through the system shell.
- Timeouts terminate the whole process tree with `taskkill /PID <pid> /T /F`, so hanging agents do not leave children editing the worktree.
- State writes retry rename operations on transient Windows sharing violations (`EPERM`, `EBUSY`, `EACCES`).
- Agent CLIs must themselves support Windows. If a CLI you want only runs on Linux, install fleetdeck and that CLI inside WSL; WSL behaves as a Linux environment. The presets in `extras/agent-presets/` list known Windows executable names.
- Paths with spaces work; keep custom templates quoted as your shell expects. In PowerShell, wrap templates in single quotes.

## 7. How do I control cost?

Running five agents on one task can consume up to five times the tokens of a single attempt. fleetdeck does not meter tokens or enforce provider spending caps — your provider plans and budgets remain the source of truth.

Practical controls:

- **Start with two agents.** `--agents claude,codex` is often enough to compare approaches. Reserve five-agent races for bugs or refactors where being wrong is expensive.
- **Run free dry runs.** Use the default `sim,echo` fleet, or a single sim agent, to rehearse worktree setup, verify commands, and merge cleanup without spending anything.
- **Write a tighter task.** Point at the failing test or module and state the definition of done. Shorter, clearer prompts waste fewer tokens and produce smaller diffs.
- **Bound wall-clock time.** The per-agent timeout (15 minutes by default) stops a stuck agent from burning time or quota. Lower it for small tasks.
- **Pin cheaper or faster models** in custom templates for routine work, and keep premium models for the hard race.
- **Review before merging.** A cheap losing candidate costs tokens too; check the ranked table and logs to learn which agents earn their place on your codebase.

## 8. How many agents can run in parallel? Is there a limit?

There is no built-in concurrency cap or queue. fleetdeck creates worktrees sequentially, then launches **every named agent at once** in parallel. During judging, verify and lint commands for all candidates also run concurrently.

The practical limits are your machine and your providers:

- **Disk and CPU/RAM:** each candidate is a full checkout; each agent and each test suite wants memory and CPU.
- **Provider rate limits:** five simultaneous sessions on one plan can throttle or queue behind your provider's limits.
- **Shared services:** separate worktrees do not separate ports, databases, or Docker containers. Run tests that bind fixed ports one at a time or give each candidate ephemeral resources.
- **Review attention:** every extra candidate is another diff, log, and patch to inspect if the ranking is close.

Two to five agents is the sweet spot for most developers. If you need more candidates than that, split the work into separate runs on independent tasks rather than launching ten at once.

## 9. How do I configure the test command, lint command, and timeouts?

fleetdeck has no configuration file. Per-run flags are the configuration:

```bash
fleetdeck run "Fix the retry race" \
  --agents claude,codex,opencode \
  --verify "npm test" \
  --lint "npm run lint"
```

- **Verify** is the gate that matters. Precedence: `--verify` on the run → a stored `judge --verify` override for that run → auto-detection → skipped. Auto-detection uses the `package.json` `test` script (`npm test`, or `pnpm test` / `yarn test` / `bun run test` from the lockfile), `cargo test` for Cargo projects, `go test ./...` for Go modules, `python -m pytest -q` / `python3 -m pytest -q` for detected pytest projects, or `make test` when a Makefile target exists.
- **Lint** precedence: `--lint` → stored `judge --lint` override → `package.json` `scripts.lint` → skipped. Patch hygiene (conflict markers fail lint; debug statements warn) always runs, even when the lint command is skipped.
- **Re-judging:** `fleetdeck judge <runId> --verify "<cmd>" --lint "<cmd>"` re-runs judging and saves the new commands on the run. It is rejected once a run is merged or cleaned. To defer judging at launch, add `--no-judge` to `run` and call `judge` yourself afterward.
- **Timeouts:** `--timeout <seconds>` means different things per command. On `run`, it is the per-agent timeout (default 900 seconds = 15 minutes). On `judge`, it is the per-command timeout for each verify or lint run (default 300 seconds = 5 minutes). Keep verify commands fast because they run once per candidate, all at once.
- **Fresh worktrees lack installed dependencies.** A verify command that needs `node_modules` should install them or use a self-contained runner, for example `--verify "npm ci --no-audit --no-fund && npm test"`. Installing separately in every candidate is slower and uses more disk.

Commands run through your shell with the candidate worktree as the working directory, after the candidate has been snapshotted. Make sure the command fails on the base commit before the fix — otherwise a no-op candidate can score well.

## 10. Are spawned commands secure? Is there a sandbox?

**No. fleetdeck is an orchestrator, not a security sandbox.** Read [SECURITY.md](../SECURITY.md) before running untrusted code or prompts.

- Agents run as child processes with your user account's privileges. Worktrees isolate working copies and branches, not processes, network access, credentials, or the rest of your filesystem. A shell command run by an agent can read `~/`, your main checkout, and your environment.
- **Built-in adapters are deliberately unattended:** `claude` runs with `--dangerously-skip-permissions`, `codex exec` with `--full-auto`, `gemini` with `--yolo`. That keeps runs from stalling on approval prompts; it is a convenience, not a boundary. Override any built-in with narrower flags via `--agent <name>="..."`.
- **Custom agent templates, `--verify`, and `--lint` are arbitrary shell commands.** fleetdeck shell-quotes placeholder substitutions, but everything else in a template or check command runs exactly as written.
- **The environment is inherited.** Every agent receives fleetdeck's environment plus `FLEETDECK_*` variables. API keys, cloud credentials, SSH agent access, and `.env` files your user can read may be visible to an agent and can end up in logs or snapshots. `env_passthrough` lists in the bundled presets are guidance, not an enforced allowlist.
- **Repository content can inject instructions.** README files, tests, fixtures, issue text, and `AGENTS.md` / `CLAUDE.md` can tell an agent to exfiltrate environment variables or touch files outside its worktree.
- **Logs are durable.** `.fleetdeck/runs/<runId>/logs/*.jsonl` and patches can contain anything an agent printed. Treat them like shell history and delete them when done.
- **The dashboard has no authentication.** `fleetdeck ui` binds to `127.0.0.1:4173` by default (`--port` and `--host` change that). Anyone or any local process that can reach that port can read every run's state, logs, and diffs and call the merge endpoint. The embedded page loads no external scripts, styles, or fonts, but the server does not authenticate callers. Keep it on loopback; if you override `--host`, put an authenticated proxy in front of it.

What to do instead: run untrusted repositories in a container, VM, or throwaway account; keep credentials scoped and short-lived; do not run fleetdeck as root or administrator; prefer narrower agent flags; and read the diff before merging. Never expose the local dashboard beyond your machine.

## 11. What state files does fleetdeck write, and where?

Everything lives under `.fleetdeck/` at the repository root:

| Path | Contents |
| --- | --- |
| `.fleetdeck/state.json` | Version 1 state: every run, options, base commit, agent records, diffstats, judge results, scores, merge/cleanup status. Written atomically via temp file + fsync + rename. |
| `.fleetdeck/runs/<runId>/<agentId>/` | The candidate's git worktree. Removed by merge for the winner and by `clean` for everyone else. |
| `.fleetdeck/runs/<runId>/logs/<agentId>.jsonl` | Append-only event log per candidate: metadata, stdout/stderr lines, errors, final status. |
| `.fleetdeck/runs/<runId>/diffs/<agentId>.patch` | Unified diff of the candidate snapshot against the base commit. |

`.fleetdeck/` is appended to `.git/info/exclude` so it never dirties `git status` or lands in a commit. State is written only by fleetdeck; do not edit it by hand. Logs, patches, and commits can contain secrets or private code, so protect `.fleetdeck/` and purge old runs. Deleting `state.json` out from under live worktrees loses fleetdeck's tracking of them; run `fleetdeck clean` first.

## 12. How do I uninstall fleetdeck and clean everything up?

fleetdeck installs no daemon, service, or global database. Cleanup is repository-local.

1. **Clean each run** so git worktree registrations and fleet branches are removed properly:
   ```bash
   fleetdeck status
   fleetdeck clean <runId> --purge
   ```
   Repeat for each run. `--purge` deletes logs and patches under `.fleetdeck/runs/<runId>/`. Add `--force` only for a run whose owning process is gone or stuck; never force-clean a run that is still actively writing.
2. **Check for leftovers:**
   ```bash
   git worktree list
   git branch --list 'fleet/*'
   ```
   Cleaned runs should leave no `.fleetdeck/runs/<runId>/<agentId>` entries and no `fleet/<runId>/*` branches. If a rogue registration remains, `git worktree remove --force <path>` and `git branch -D <branch>` remove it.
3. **Remove fleetdeck's local data** once no runs need to be kept:
   - macOS / Linux / WSL: `rm -rf .fleetdeck`
   - Windows PowerShell: `Remove-Item -Recurse -Force .fleetdeck`
   - Optionally remove the `.fleetdeck/` line that fleetdeck appended to `.git/info/exclude`.
4. **Uninstall the package** the way you installed it — for example `npm uninstall -g fleetdeck`, or delete the local checkout / remove it from your project's dev dependencies. The web dashboard is served by the CLI on demand and is not a background service.

Uninstalling does not delete agent CLIs or their logins, your git history, or branches you created yourself. Merged commits stay in your repository as ordinary merge commits.
