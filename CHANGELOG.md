# Changelog

All notable changes to fleetdeck are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While fleetdeck is in 0.x, minor releases may change the CLI and config format;
every breaking change is called out under **Changed** and gets a migration note.

## [Unreleased]

### Added

- Nothing yet. Proposed entries for the next release land here via pull request.

### Fixed

- `tail()` no longer starts a sliced output on the low half of a surrogate pair.
  Judge and lint output tails (`fleetdeck judge`, `fleetdeck show`) printed a replacement
  character when the cut landed inside an emoji or other astral character; the pair is now
  dropped whole, matching the other truncation helpers. ASCII output is unchanged.
- `oneLine`, `truncate`, `truncateMiddle` and `firstLine` no longer cut through a UTF-16
  surrogate pair. A task or error message with an emoji or other astral character at the
  truncation boundary used to end (or, for `truncateMiddle`, start) with a lone surrogate
  that printed as the replacement character next to the ellipsis; the pair is now dropped
  whole. ASCII output is unchanged.
- Run ids and agent names that exist on `Object.prototype` (`constructor`, `toString`,
  `__proto__`, `hasOwnProperty`) are now rejected with the normal `Run not found` /
  `Unknown agent` errors. `fleetdeck status constructor` used to fail with "unexpected
  error" (and `--json` printed `undefined` with exit code 0), and an agent name like
  `toString` on `fleetdeck diff` read the prototype function as an agent. Run and agent
  lookups now accept own entries only.
- Tables printed by `fleetdeck list`, `fleetdeck judge` and `fleetdeck show` now pad cells by
  terminal column width instead of JavaScript string length. Tasks or error text containing CJK
  characters, fullwidth forms, emoji or combining marks no longer push later columns out of
  alignment; plain ASCII output is unchanged.
- `formatDuration` no longer renders `1m 60s` when the seconds field rounds up to a full minute
  (119,600 ms now shows `2m 0s`). The dashboard's `fmtDuration` uses the same rounding.
- Concurrent fleetdeck processes no longer last-writer-win on `state.json`: state updates hold
  `.fleetdeck/state.lock`, merges hold `.fleetdeck/merge.lock`, and worktree create/remove holds
  `.fleetdeck/worktree.lock`, with stale locks from a dead local process reclaimed. README,
  ARCHITECTURE and the roadmap now describe these locks instead of claiming state is unlocked.

## [0.1.0] - 2026-12-25

The first public release: run a fleet of coding agents on one task, each in its
own git worktree, then judge the results and merge the winner.

### Added

- **Parallel fleet runs.** `fleetdeck run "<task>"` launches every configured
  agent on the same task at once. Each candidate gets its own git worktree
  under `.fleetdeck/runs/<runId>/<agentId>` on its own branch
  `fleet/<runId>/<agentId>`, created from the exact same base commit, so
  agents never fight over one checkout or each other's uncommitted edits.
- **Snapshot commits.** When an agent exits, fleetdeck commits whatever it
  left in its worktree (including edits it never committed) as a snapshot,
  then records the diffstat against the base commit and saves a `.patch` file
  per candidate.
- **Built-in agent adapters.** First-party adapters for Claude Code
  (`claude`), OpenAI Codex CLI (`codex`), OpenCode (`opencode`), and Gemini
  CLI (`gemini`), each launched non-interactively inside its own worktree.
- **Custom command agents.** Any other CLI joins the fleet with
  `--agent <name>="<command> {prompt}"`. Templates support the `{prompt}`,
  `{task}`, `{agent}`, `{worktree}`, and `{run}` placeholders, and every agent
  also receives `FLEETDECK_*` environment variables such as
  `FLEETDECK_RUN_ID`, `FLEETDECK_AGENT_ID`, and `FLEETDECK_WORKTREE`.
- **Deterministic `sim` and `echo` adapters.** Bundled simulated agents that
  make scripted edits without a model, network, or API keys. They are the
  default fleet, back the test suite, and let you try the whole workflow on a
  laptop offline.
- **Automatic judging.** When the agents finish, the judge scores each
  candidate on its verification command result, lint result, execution status,
  and speed, minus penalties for oversized diffs and too many touched files.
  The winner is the top-ranked candidate that passed verification.
  `fleetdeck judge <runId>` re-runs judging on demand.
- **Verify and lint gates.** `--verify "<command>"` and `--lint "<command>"`
  run inside every candidate's worktree during judging, so a candidate that
  breaks the build or the linter cannot win on speed alone.
- **Pick-the-winner merge.** Merge the chosen candidate's branch into your
  checked-out branch once you are happy with it. Merging records the result
  in run state and can remove the merged worktree and branch; losing
  candidates stay untouched until you clean them up.
- **Run state and artifacts.** Every run gets a `runId` and is tracked in
  `.fleetdeck/state.json`, with per-agent JSONL logs, patches, and worktree
  paths under `.fleetdeck/runs/<runId>/`. `.fleetdeck/` is excluded from git
  locally so run artifacts never end up in a commit.
- **Inspection commands.** `fleetdeck status` lists recorded runs, and
  `fleetdeck status <runId>` shows per-agent status, timings, diffstats,
  logs, and judge scores after the terminal that started the run is gone.
- **Timeouts and process cleanup.** Every run has a per-agent timeout
  (15 minutes by default). Overrunning agents are recorded as `timed_out`
  and their process trees are terminated so no orphan keeps editing a
  worktree.
- **Cross-platform, dependency-light runtime.** Runs on Windows, macOS, and
  Linux with Node.js 20 or newer. Pure TypeScript with zero runtime
  dependencies and no native modules; `git` is the only external tool
  required at runtime.
- **Optional agent presets.** `extras/agent-presets/` ships additive JSON
  recipes for claude, codex, opencode, gemini, aider, and a custom-command
  template, including Windows (`.cmd`/`.exe`) and POSIX command variants.

### Security

- Agents run in separate git worktrees, which isolates working copies and
  branches but is **not** an OS sandbox, and fleetdeck passes its own
  environment to child agents. See [SECURITY.md](SECURITY.md) for the threat
  model covering arbitrary agent commands, prompt injection from repository
  content, credential exposure, and merge-time git hooks.

### Documentation

- README quickstart, configuration reference, and adapter authoring notes.
- Issue forms for bug reports, feature requests, and adapter or preset
  problems, plus a pull request checklist.
- Contributor Covenant 2.1 code of conduct and a private vulnerability
  reporting process in [SECURITY.md](SECURITY.md).

