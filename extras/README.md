# fleetdeck extras

Everything in this folder is **additive and optional**. Nothing here is
required to build, test, or run fleetdeck, and core never loads these files
automatically: the built-in adapters (`claude`, `codex`, `opencode`, `gemini`,
`sim`, `echo`) and custom command agents (`--agent <name>="<command> {prompt}"`)
work without this folder. Deleting `extras/` breaks nothing.

Presets are starting points maintained on a best-effort basis. They track
third-party agent CLIs, which change flags between releases, so a preset can
drift out of date even when fleetdeck itself has not changed. Always check a
preset against the CLI version you have installed (`<agent> --help`).

## What is here

`agent-presets/` contains one JSON file per agent CLI. Each file records how
to drive that CLI non-interactively, which OS command to use, how long it
should reasonably take, and which environment variables it needs:

| File | Agent | Prompt mode | Timeout | POSIX command | Windows command | How to use it with fleetdeck today |
| --- | --- | --- | --- | --- | --- | --- |
| `claude.json` | Claude Code | `arg` | 900 s | `claude` | `claude.cmd` | Built in as `claude`; apply the more conservative preset flags with `--agent claude="claude -p {prompt} --permission-mode acceptEdits"` |
| `codex.json` | OpenAI Codex CLI | `arg` | 1200 s | `codex` | `codex.cmd` | Built in as `codex`; core runs the same `exec --full-auto` invocation |
| `opencode.json` | OpenCode | `arg` | 900 s | `opencode` | `opencode.cmd` | Built in as `opencode`; core runs the same `run` invocation |
| `gemini.json` | Gemini CLI | `arg` | 900 s | `gemini` | `gemini.cmd` | Built in as `gemini` (core uses `--yolo`); apply the narrower preset flags with `--agent gemini="gemini -p {prompt} --approval-mode auto_edit"` |
| `aider.json` | Aider | `arg` | 1200 s | `aider` | `aider.exe` | Not built in; add it with `--agent aider="aider --message {prompt} --yes --no-auto-commits"` (use `aider.exe` on Windows) |
| `custom-example.json` | Template for any other CLI | `stdin` | 600 s | `my-agent` | `my-agent.cmd` | Copy, rename, and adapt it; see below for `stdin` mode |

## How presets relate to core

A preset is a portable JSON description of how to run one agent CLI. fleetdeck
core does not read preset files directly; you apply a preset to a run by
translating it into the agent names and custom commands you pass on the
command line (see the configuration reference in the main
[README](../README.md)).

- **Built-in agents.** `claude`, `codex`, `opencode`, and `gemini` already
  exist as built-in names and can be listed directly, for example
  `fleetdeck run "Fix the failing tests" --agents claude,codex`. Built-in
  adapters use fleetdeck's own flag choices. A custom definition with the same
  name overrides the built-in for that run, which is how the `claude.json` and
  `gemini.json` presets apply their narrower approval modes.
- **Custom agents.** For any other CLI, pass a shell command template with
  `--agent <name>="<command> {prompt}"` and list `<name>` in `--agents`.
  Templates support these placeholders, which fleetdeck replaces with
  shell-quoted values:
  - `{prompt}` (or `{task}`) — the task prompt. If the template has no
    `{prompt}` or `{task}` placeholder, the prompt is appended as the final
    argument.
  - `{agent}` — the agent id, `{worktree}` — the absolute path of that agent's
    worktree, `{run}` — the `runId`.
  Every agent also receives `FLEETDECK_RUN_ID`, `FLEETDECK_AGENT_ID`,
  `FLEETDECK_TASK`, `FLEETDECK_PROMPT`, `FLEETDECK_WORKTREE`,
  `FLEETDECK_REPO_ROOT`, `FLEETDECK_BASE_REF`, and `FLEETDECK_BASE_COMMIT` in
  its environment, and starts with its working directory set to its worktree.
- **`prompt_mode: "arg"`** means the prompt is passed on the command line.
  That maps one-to-one onto `{prompt}` in a custom template.
- **`prompt_mode: "stdin"`** means the CLI reads the prompt from standard
  input. The command-template mechanism does not feed stdin by itself, so
  `custom-example.json` is aimed at a small launcher script: write a wrapper
  that takes the prompt as its argument and forwards it on stdin to the CLI,
  then pass `--agent myagent="<path-to-wrapper> {prompt}"`.
- **`env_passthrough`** lists the environment variables the CLI needs.
  fleetdeck passes its own environment to agents, so use this list to decide
  which variables to export in the shell you start fleetdeck from. Keep the
  list short; see [SECURITY.md](../SECURITY.md).
- **`timeout_seconds`** is a suggested per-agent budget. Core applies one
  timeout to every agent in a run (15 minutes by default), so pick a timeout
  at least as large as the largest preset you use; the main README documents
  the flag.
- **`notes`** is for humans: it explains the flags, approval behavior,
  authentication, and platform caveats.

## Preset schema

Every file in `agent-presets/` uses the same keys:

| Key | Type | Description |
| --- | --- | --- |
| `name` | string | Short agent name; use it as the agent id or `--agent` name when you apply the preset. |
| `command` | string | Executable for POSIX systems (macOS, Linux, WSL). |
| `command_windows` | string, optional | Windows override used when the executable differs from `command` (`.cmd` shims, `.exe` binaries). Falls back to `command` when omitted. |
| `args` | string[] | Argument vector, one element per argument. Supports the `{prompt}` and `{worktree}` placeholders. |
| `prompt_mode` | `"arg"` or `"stdin"` | How the task prompt reaches the agent. |
| `timeout_seconds` | integer | Suggested wall-clock budget for the agent process. |
| `env_passthrough` | string[] | Environment variable names this CLI needs. Unset names are simply skipped; see the note above on how core handles the environment. |
| `notes` | string | Human-readable guidance: flags used, approval behavior, authentication, platform caveats. |

### Placeholders in `args`

- `{worktree}` is replaced with the absolute path of the agent's own git
  worktree. The process already starts with its working directory set there,
  so most presets do not need it.
- `{prompt}` is replaced with the task prompt as a single argument when
  `prompt_mode` is `"arg"`. If an `"arg"` preset has no `{prompt}` placeholder,
  the prompt is appended as the final argument.
- With `prompt_mode` `"stdin"`, the task prompt is written to the process's
  standard input (followed by end-of-input) and `{prompt}` is not used.

Placeholders are substituted after argument splitting, so a prompt containing
spaces, quotes, or newlines stays one argument and is never split by a shell.

### `prompt_mode` at a glance

- **`arg`** — best for CLIs with a one-shot prompt flag or positional prompt:
  `claude -p "<prompt>"`, `codex exec "<prompt>"`, `opencode run "<prompt>"`,
  `gemini -p "<prompt>"`, `aider --message "<prompt>"`.
- **`stdin`** — best for CLIs that read the task from standard input, or when
  the prompt is long or sensitive and should not appear in process listings.

### `env_passthrough` at a glance

- List only the variables an agent needs. An allowlist for one provider should
  not include another provider's keys.
- Provider logins stored on disk (OAuth or subscription login, `codex login`,
  `opencode auth login`, `gemini` interactive login) need no environment entry
  at all.
- Nothing on the list is a secret vault: the agent and every subprocess it
  starts can read what it receives. See [SECURITY.md](../SECURITY.md).

## Windows and POSIX command variants

The bundled presets differ across platforms because installers produce
different executables:

- **npm-installed CLIs** (Claude Code, Codex CLI, OpenCode, Gemini CLI) create
  `.cmd` shims on Windows. Each preset sets `command_windows` to the `.cmd`
  shim and keeps `command` as the POSIX name for macOS, Linux, and WSL.
  Built-in adapters already run through the shell on Windows, so `claude`,
  `codex`, `opencode`, and `gemini` resolve their `.cmd` shims from `PATH`
  without extra setup.
- **Python console scripts** (Aider) install as `aider` on POSIX and
  `aider.exe` on Windows. Custom agent templates are interpreted by your
  shell, so spell the executable the way your shell sees it: `aider.exe` in a
  Windows template, `aider` on POSIX.
- **Native binaries and alternative installers** may expose `.exe` files
  instead of `.cmd` shims (for example the native Claude Code or Codex
  installers, or Scoop and Chocolatey packages). Edit `command_windows` to
  match what your installer created.
- **WSL** is Linux as far as fleetdeck is concerned: use the POSIX `command`
  installed inside the WSL distribution, not a Windows `.cmd` path.
- **PowerShell quoting.** When overriding a built-in or adding a custom agent
  in PowerShell, wrap the template in single quotes so PowerShell passes it
  through intact, for example
  `--agent aider='aider.exe --message {prompt} --yes --no-auto-commits'`.

## Safety notes for presets

Presets are configured to be non-interactive so a fleet can run unattended.
That means several of them auto-approve file edits, some notes explain how to
widen permissions further when an agent must run shell commands, and
fleetdeck's built-in adapters skip approval prompts entirely. Only widen
permissions inside a sandbox or on repositories you trust. Review every diff
before merging, and read [SECURITY.md](../SECURITY.md) for the threat model
around arbitrary agent commands, prompt injection from repository content, and
token leakage.

## Contributing a preset

1. Add one file per agent to `agent-presets/`, named in lowercase kebab-case
   after the CLI (for example `my-agent.json`).
2. Use valid JSON with no comments and include every key listed in the schema
   above, plus `command_windows` when the Windows executable differs.
3. Verify every flag against the CLI version you tested and record that
   version in `notes`.
4. Describe how the agent authenticates and which environment variables are
   truly required; keep `env_passthrough` short.
5. Never include tokens, account identifiers, machine paths, or model
   defaults tied to a personal account.
6. Add a row to the table above and mention the preset under `[Unreleased]`
   in [CHANGELOG.md](../CHANGELOG.md).
