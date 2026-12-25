# fleetdeck vs. the alternatives

**Short version:** Orca is a desktop IDE for running agents side by side. T3 Code is a multi-client control plane for coding-agent threads. `git worktree` + tmux is a toolbox you wire together yourself. A single-agent loop is still the cheapest way to get most changes done. fleetdeck is the narrow tool in between: **one command races several agents on the same task, scores every result with your checks, streams the race to a local dashboard, and merges the winner you pick.**

This comparison was written in December 2026 from each project's public documentation, README, and release notes. Orca and T3 Code ship quickly; verify current details before making a choice. We build fleetdeck, so the "where fleetdeck loses" section is deliberately blunt.

## Legend

| Mark | Meaning |
| --- | --- |
| **Yes** | First-class, built-in capability. |
| **Partial** | Available with caveats, setup, or narrower scope. |
| **Manual** | Possible, but you do the work each time. |
| **No** | Not a supported part of the product. |

## Core workflow

| Capability | fleetdeck | Orca | T3 Code | git worktrees + tmux | Single-agent loop |
| --- | --- | --- | --- | --- | --- |
| **Primary shape** | CLI + local web dashboard | Desktop IDE workspace | Open-source control plane with desktop, web, and mobile clients | Terminal panes + scripts you write | One agent CLI or chat |
| **Isolation unit** | One git worktree and branch per candidate, created from the same base commit | One git worktree per task workspace | Each thread can use its own git worktree | One worktree per task or agent, managed by hand | None unless you add one |
| **Same task across N agents** | **Yes.** List agents in one `run` command; all start in parallel on the same prompt | **Manual.** Create several worktrees, launch an agent in each, paste the same prompt | **Partial.** Parallel work goes through threads, delegation, and subagents; there is no fixed "N candidates on one prompt" race button | **Manual.** Write the loop, worktree creation, and prompt fan-out yourself | **No.** One attempt at a time; retries are sequential |
| **Live progress view** | Local SSE dashboard: status, JSONL logs, diffstats, patches, scores | Agent terminals, sidebar status, diff view, browser tabs | Thread timelines and subagent views synchronized across clients | Raw tmux panes | The one agent's output |
| **Automated judging** | **Yes.** Deterministic scorecard from verification result, lint, diff hygiene, speed, and diff size | **No.** Human reads and annotates diffs; the developer picks the winner | **No.** Human reviews threads and diffs; the developer picks the winner | **Manual.** You write the test/scoring script | Agent self-checks plus human review |
| **Winner integration** | **Yes.** Explicit `merge` command creates a real merge commit and removes that candidate's worktree and branch | Commit, push, and open a PR from the workspace UI | Commit, push, and open a PR from the thread | `git merge` by hand | Manual |
| **Interactive chat and approvals** | **No.** Agents run non-interactively to completion or timeout | **Yes.** Full interactive terminal agents and inline diff annotations | **Yes.** Thread chat, approvals, and provider handoffs | **Yes.** You sit in the terminal | **Yes** |
| **Steering an agent mid-run** | **No.** Wait, let it time out, or kill and start a new run | **Yes** | **Yes** | **Yes** | **Yes** |

## Platform, integration, and operations

| Capability | fleetdeck | Orca | T3 Code | git worktrees + tmux | Single-agent loop |
| --- | --- | --- | --- | --- | --- |
| **Agent coverage** | Built-ins for `claude`, `codex`, `opencode`, `gemini`; any other CLI via a custom shell-command template; deterministic `sim` and `echo` stand-ins | Broad built-in support for popular coding CLIs (Claude Code, Codex, Gemini CLI, OpenCode, Cursor CLI, and others), plus any terminal agent | Very broad: Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, ACP agents | Anything you can run in a pane | Anything you can run |
| **Bring your own subscriptions** | **Yes.** fleetdeck never resells tokens or stores provider accounts | **Yes** | **Yes** | **Yes** | **Yes** |
| **Remote execution and mobile** | **No.** Local repository and loopback dashboard; no hosted service, remote runner, or mobile app | **Yes.** SSH targets, self-hosted server, cloud VMs, and messaging "bots" | **Yes.** Linked machines, network/Tailscale/T3 Connect, plus iOS and Android apps | **DIY** with SSH + tmux | Depends on the agent CLI |
| **Diff review depth** | Saved `.patch` per candidate, dashboard diff view, `status` tables; read-only — no inline comments sent back to agents | Rich diff review, inline annotations, and "send to agent" feedback; editor and browser panes | Thread diffs with commit, push, and PR actions | `git diff`, editor, or your own tools | In the agent or editor |
| **Multi-client sync** | One local dashboard tab per viewer | Desktop-first | Desktop, web, and phone views of the same threads | Whatever terminal you attach | One terminal |
| **Runtime footprint** | Node.js 20+, `git`, zero runtime npm dependencies | Desktop application | Server process plus client apps | `git`, `tmux`, shell | One agent CLI |
| **Setup for a five-agent race** | One command and an agent list (plus optional `--agent` templates) | A few minutes of creating workspaces and launching agents | Start threads and delegate tasks; no one-shot race command | Build and maintain your own runner script | Nothing to set up |
| **Built-in offline demo and CI tests** | **Yes.** Deterministic `sim` and `echo` agents need no model, network, or API key | Not the product's focus | Not the product's focus | You write fakes yourself | Depends on the agent |
| **Maturity and ecosystem (Dec 2026)** | New 0.1.0 release; small ecosystem; narrow scope | Very large, fast-growing community and a broad, quickly evolving feature set | Large, fast-growing community and polished multi-client apps | Mature primitives, zero vendor risk | Universal |
| **License** | MIT | MIT (public repository) | MIT (public repository) | Your scripts plus OS tools | Varies by agent |

## Where fleetdeck genuinely wins

- **The race is one command, not a ritual.** `fleetdeck run "<task>" --agents ...` creates every worktree from the same commit, launches all agents, snapshots every uncommitted result, judges, and ranks. With Orca or raw worktrees you repeat the prompt and setup for each candidate; with T3 Code you drive separate threads.
- **The ranking is reproducible.** Verification pass/fail is a hard tier; lint, speed, changed lines, and touched files are explicit numbers. There is no hidden LLM judge and no tie-break by "vibes."
- **The workflow is headless and scriptable.** State is plain JSON, logs are JSONL, patches are unified diffs. It fits in a terminal, a CI job, or a script without opening an IDE.
- **Small surface, small install.** Zero runtime npm dependencies, no daemon, no hosted account, no telemetry service to configure — Node 20 and `git` are the runtime.
- **Unverified output is never crowned when a verified candidate exists.** A candidate that fails verification ranks below every candidate that passes it, no matter how fast or small its diff.

## Where fleetdeck honestly loses

- **Against Orca:** If you want a visual workspace where you watch terminals, click through diffs, annotate lines, send notes back to an agent, open PRs, run bots, or work over SSH/remote machines, Orca is far richer. fleetdeck has no editor, no chat, no inline agent feedback loop, and no remote runtime.
- **Against T3 Code:** If you want long-lived threads, mid-task model or provider handoffs, mobile approvals, linked remote machines, or protocol-level integrations with a dozen providers, T3 Code is the stronger control plane. fleetdeck treats every agent as a one-shot CLI process, covers four built-ins plus custom shell templates, and stops at your local machine.
- **Against `git worktree` + tmux:** If you want zero new software, total control over pane layout, or an interactive agent in every pane, raw worktrees and tmux win. fleetdeck is an opinionated wrapper: you trade flexibility for not maintaining snapshot commits, judging, cleanup, and a dashboard yourself.
- **Against a single-agent loop:** For a small, low-risk edit, one agent is cheaper in tokens (roughly one attempt instead of N), simpler to steer, and often faster to first result. Running five agents multiplies token spend and review attention; fleetdeck is worth it when being wrong is expensive or when you genuinely do not know which agent is best for the task.

## Shared blind spots

All five approaches leave you responsible for the same sharp edges:

- **Worktrees are not a security sandbox.** Agents run as your OS user and can usually reach files, credentials, and network outside their checkout. fleetdeck passes its environment to children and its built-in adapters skip approval prompts. Orca's own docs make a similar point about worktrees. See [SECURITY.md](../SECURITY.md).
- **Services are shared.** Two agents on different ports or databases are isolated; two test suites fighting over port 3000 or the same local database are not.
- **A green test suite is not correctness.** It is evidence. Review the winning diff before merging, and do not wire any of these tools into unattended deploys on untrusted input.

## Choose quickly

| Your priority | Best fit |
| --- | --- |
| Race several agents on one task with a repeatable scorecard and minimal setup | **fleetdeck** |
| Work visually in an IDE with interactive terminals, annotated diffs, bots, and remote runtimes | **Orca** |
| Coordinate long-lived agent threads across models, devices, and machines | **T3 Code** |
| Own every line of the workflow and already live in tmux | **git worktrees + tmux** |
| Cheapest path for a small, well-understood edit | **Single-agent loop** |
