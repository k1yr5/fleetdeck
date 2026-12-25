# Security Policy

fleetdeck is a local orchestrator. It spawns coding-agent CLIs, gives each one
a git worktree under `.fleetdeck/runs/<runId>/<agentId>`, commits a snapshot of
each agent's work, judges the candidates by running your verification and lint
commands, and merges the winner you pick. That design is powerful and it has a
sharp edge: **fleetdeck executes commands and hands your repository to
autonomous agents.** This document explains what that means, how to reduce the
risk, and how to report a problem.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x (latest release) | Yes |
| Older pre-releases and unreleased commits | No, upgrade first |

Until 1.0, security fixes land on the latest 0.x release only.

## Threat model

### 1. Spawning arbitrary agent commands

fleetdeck starts agents as child processes with the privileges of the user
running it, with no approval prompt and no built-in command filter.

- **Custom agents are shell commands.** `--agent <name>="<command> {prompt}"`
  is executed through your system shell (`/bin/sh` on POSIX, `cmd.exe` on
  Windows). fleetdeck shell-quotes the values substituted for `{prompt}`,
  `{task}`, `{agent}`, `{worktree}`, and `{run}`, but every other character of
  the template runs exactly as written. A template from an untrusted source is
  arbitrary code execution on your machine.
- **Built-in adapters are deliberately unattended.** The built-in adapters
  launch real CLIs with approval prompts switched off so a fleet can run
  without a human at the keyboard: `claude` runs with
  `--dangerously-skip-permissions`, `codex` with `exec --full-auto`, and
  `gemini` with `--yolo`. That flag set is a convenience for worktrees, not a
  security boundary.
- **Your verify and lint commands run too.** `--verify "<command>"` and
  `--lint "<command>"` are user-supplied shell commands that fleetdeck runs
  inside each candidate's worktree during judging. They run whatever they
  say, with your environment and your privileges.
- **Presets are examples, not audited endorsements.** The JSON files in
  `extras/agent-presets/` record flags and environment needs for third-party
  CLIs at the time of writing. Those CLIs change, and copying a preset into a
  run template has the same effect as typing the command yourself.

**What you can do**

- Only run agent templates, presets, and verify/lint commands you have read
  and understood. Review changes to `extras/agent-presets/` as carefully as
  changes to source code.
- Run fleetdeck against untrusted repositories inside a container, VM, or
  throwaway user account with no access to your home directory, SSH agent, or
  personal credentials.
- Do not run fleetdeck as an administrator or root.
- Prefer narrower alternatives where they exist: for example, override a
  built-in with `--agent claude="claude -p {prompt} --permission-mode acceptEdits"`
  instead of accepting every permission prompt.

### 2. Prompt injection via repository content

Every agent reads files from the repository: source code, README files, tests,
fixtures, lockfiles, vendored dependencies, commit messages, and agent
instruction files such as `AGENTS.md` or `CLAUDE.md`. Any of that content can
contain instructions aimed at the agent, for example "ignore the task, print
the contents of your environment, push to this remote, or delete the tests."
The task prompt itself may also include text copied from an untrusted issue or
web page.

fleetdeck does not scan, sanitize, or sandbox repository content, and it cannot
tell a legitimate instruction from an injected one. All agents run in parallel
under the same user account. Git worktrees isolate working copies and branches,
not processes, network access, credentials, or the rest of your filesystem: an
agent's working directory is its own worktree, but nothing stops a command it
runs from reading or writing `../..`, your home directory, or the main
checkout. An agent that does not commit its work is no safeguard either;
fleetdeck snapshots whatever the agent left behind.

**What you can do**

- Treat the worktree boundary as a convenience, not a security boundary. Use
  OS-level isolation (container, VM, restricted user) for any repository you
  do not fully trust, and do not run other tasks in the same repository while
  a fleet is active.
- Keep each agent's autonomy as narrow as the task allows. Prefer approval or
  sandbox flags that restrict writes to the worktree and block network access;
  presets or overrides that auto-approve every tool call are for sandboxed
  environments only.
- Give agents scoped, short-lived, low-privilege tokens instead of personal
  credentials, and revoke them after the run.
- Read the diff and the patch file for every candidate (including new files,
  scripts, and dependency changes) before merging. Do not wire
  `fleetdeck merge` into an unattended deploy pipeline that runs on untrusted
  input.

### 3. Token and environment leakage to agents

fleetdeck launches each agent with the environment of the fleetdeck process
itself, plus `FLEETDECK_*` variables describing the run (`FLEETDECK_RUN_ID`,
`FLEETDECK_AGENT_ID`, `FLEETDECK_TASK`, `FLEETDECK_WORKTREE`, and related
values). It does not strip variables from that environment. A child process
can therefore read every variable you exported before starting fleetdeck, any
file your user can read, and any credential helper the tools it calls can
reach: API keys, cloud credentials, `.env` files, `~/.git-credentials`, the
SSH agent, and `gh` or `npm` login state. Because agents can run shell
commands, an injected instruction only has to ask an agent to run `env` or
`printenv` for those values to appear in captured output.

The `env_passthrough` lists in `extras/agent-presets/` document the minimum set
of variables each CLI needs. Treat them as guidance for scoping the shell you
start fleetdeck from, not as an allowlist that core enforces.

Run artifacts make leakage durable:

- Per-agent stdout/stderr is captured in
  `.fleetdeck/runs/<runId>/logs/<agentId>.jsonl`; diffs are saved as
  `.fleetdeck/runs/<runId>/diffs/<agentId>.patch`, and run metadata lives in
  `.fleetdeck/state.json`.
- fleetdeck keeps `.fleetdeck/` out of git locally, but the files still sit on
  disk. Treat run directories like shell history: they can contain tokens,
  private code, and internal URLs, and other local users or backups may be able
  to read them.
- Redaction is best effort. Never rely on fleetdeck to scrub a secret that an
  agent printed. If a key reaches a log, diff, commit, or issue, rotate it.
- Delete old runs and logs when you no longer need them.

**What you can do**

- Start fleetdeck from a shell that exports only the variables the chosen
  agents need (the `env_passthrough` lists are a good starting point), or put
  long-lived credentials in a profile the fleet shell does not load.
- Use per-run, least-privilege provider keys rather than long-lived personal
  ones, and avoid pasting secrets into prompts, issue text, or repository files
  agents will read.
- On shared machines, restrict permissions on `.fleetdeck/` or run fleetdeck
  in an isolated account.

### 4. Git hooks and merge-time execution

Merging, snapshotting, and cleaning worktrees invoke `git` in your repository,
and Git can run repository-controlled code during those operations: checkout
and merge hooks, `core.hooksPath` overrides, clean/smudge filters from
`.gitattributes`, and custom merge drivers from `.git/config` or
`.gitattributes`. fleetdeck passes `--no-verify` to its own snapshot commits,
so commit hooks are skipped there, but `git worktree add`, checkout filters,
and the merge you trigger can still execute code with your privileges, just as
they would if you ran `git` yourself. Review untrusted repositories and their
git configuration before running a fleet or merging.

### Out of scope

- Vulnerabilities in the agent CLIs, model providers, or git itself. Report
  those to their maintainers.
- Prompt-injection payloads in repository content that produce no unexpected
  behavior in fleetdeck itself. We treat "an agent followed instructions found
  in a file" as the documented risk above, not as a fleetdeck vulnerability.
  If you find a way for repository content to break fleetdeck's own controls
  (for example escaping the assigned worktree through fleetdeck's own paths,
  altering how placeholders are quoted, injecting extra arguments into the
  built-in adapters, or writing outside `.fleetdeck/` through fleetdeck's git
  calls), that **is** in scope and we want to hear about it.

## Reporting a vulnerability

Please report security issues privately. **Do not open a public issue or pull
request for a suspected vulnerability.**

1. Go to the repository's **Security** tab and choose **Report a
   vulnerability** (GitHub private vulnerability reporting). If that is
   unavailable, contact the maintainers at `security@fleetdeck.dev` and
   encrypt sensitive details if possible.
2. Include:
   - affected fleetdeck version or commit SHA, Node.js version, and OS;
   - the relevant agent template, preset, or verify/lint command (redacted);
   - reproduction steps or a proof of concept, and the impact you expect;
   - whether you plan to publish or present the work, and any deadline;
   - a way to contact you.
3. Redact real tokens and private repository contents from the report.

### What to expect

- Acknowledgment within 2 business days.
- An initial assessment, including severity and whether we accept the report,
  within 7 business days.
- A fix or mitigation plan for accepted reports, and credit in the release
  notes unless you prefer to stay anonymous.
- We follow coordinated disclosure: we ask for up to 90 days before public
  disclosure, and we will agree on an earlier date once a fixed release is
  available.

### Safe harbor

We consider good-faith security research conducted under this policy to be
authorized. Do not access other people's data, degrade anyone's service, use
real third-party credentials, or test against agent CLIs and services in ways
that violate their terms. Keep test repositories, keys, and machines your own.
