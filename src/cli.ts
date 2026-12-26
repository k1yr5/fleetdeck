#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getBoolean, getString, getStrings, parseArgs, requirePositionals, type OptionSpec, type ParsedArgs } from './args.js';
import { cleanRun } from './clean.js';
import { FleetError } from './errors.js';
import {
  agentTable,
  formatIsoShort,
  formatTable,
  oneLine,
  rankedTable,
  renderRunDetail,
  runListTable,
  winnerLine,
} from './format.js';
import { resolveRepo } from './git.js';
import { judgeRun } from './judge.js';
import { mergeRun } from './merge.js';
import { runFleet } from './runner.js';
import { ownEntry, resolveRunId, sortRunsNewestFirst, StateStore, summarizeRun } from './state.js';
import type { DiffStat, RunRecord } from './types.js';
import { startUiServer } from './ui/server.js';
import { formatDuration, parseNonNegativeInteger, parsePositiveNumber, shortSha } from './util.js';
import { DEFAULT_AGENTS } from './agents/index.js';
import { VERSION } from './version.js';

const GENERAL_HELP = `fleetdeck ${VERSION} - One task. Five agents. One winner.

Run a fleet of coding agents on the same task. Each agent works in its own git
worktree and branch; fleetdeck snapshots every candidate, verifies and ranks
them, and merges the winner you choose.

Usage:
  fleetdeck <command> [options]

Commands:
  run "<task>" [options]      Launch agents in parallel worktrees, then judge them
  status [runId]              List runs, or show one run in detail
  diff <runId> <agentId>      Show the captured unified diff for a candidate
  judge <runId> [options]     Verify, lint and rank candidates
  merge <runId> <agentId>     Merge the chosen branch, then clean its worktree
  clean <runId> [options]     Remove all worktrees and fleet branches for a run
  ui [options]                Local live dashboard (SSE updates + merge button)

Global options:
  --dir <repo>                Repository directory (default: current directory)
  --json                      Machine-readable output where supported
  -h, --help                  Show help (also: fleetdeck help <command>)
  -v, --version               Print version

Quickstart:
  fleetdeck run "Fix the failing tests" --agents sim,echo
  fleetdeck run "Fix the failing tests" --agents claude,codex,opencode
  fleetdeck merge <runId> sim
  fleetdeck ui

Built-in agents: claude, codex, opencode, gemini, sim, echo
Custom agents:  --agent reviewer="my-agent --yes {prompt}"
`;

const RUN_HELP = `Usage:
  fleetdeck run "<task>" [options]

Runs every agent on the same task in parallel, each in its own worktree under
.fleetdeck/runs/<runId>/<agentId> on branch fleet/<runId>/<agentId>. Changes
are snapshot-committed, unified diffs are saved, and by default the judge
verifies, lints and ranks every candidate before printing the winner.

Options:
  --agents <list>       Comma-separated agent ids (default: sim,echo)
                        Built-ins: claude, codex, opencode, gemini, sim, echo
  --agent <spec>        Add an agent: "name" or "name=<shell command>". Repeatable.
                        Custom commands understand {prompt}, {task}, {agent},
                        {worktree} and {run} placeholders (values are shell-quoted)
                        plus FLEETDECK_* env vars. If no {prompt}/{task} appears,
                        the task is appended as the final quoted argument.
  --dir <repo>          Repository directory (default: current directory)
  --base <ref>          Ref every candidate starts from (default: HEAD)
  --verify <cmd>        Verification command run in each worktree
                        (default: package.json test / cargo / go / pytest / make)
  --lint <cmd>          Lint command (default: package.json scripts.lint + diff hygiene)
  --timeout <seconds>   Per-agent timeout in seconds (default: 900)
  --no-judge            Skip automatic judging; run "fleetdeck judge <runId>" later
  --json                Print the full run record as JSON
  -h, --help            Show this help

Examples:
  fleetdeck run "Fix cartTotal and add edge-case tests" --agents sim,echo
  fleetdeck run "Fix the failing tests" --agents claude,codex,opencode --dir ./repo
  fleetdeck run "Add input validation" --agent writer="my-agent --yes {prompt}"
`;

const STATUS_HELP = `Usage:
  fleetdeck status [runId] [--dir <repo>] [--json]

Without a runId, lists all runs for the repository. With a runId (or unique
prefix), shows branches, agent statuses, diffs, ranked results and merge state.

Options:
  --dir <repo>   Repository directory (default: current directory)
  --json         Print JSON
  -h, --help     Show this help
`;

const DIFF_HELP = `Usage:
  fleetdeck diff <runId> <agentId> [--stat] [--dir <repo>] [--json]

Prints the unified diff captured when the candidate finished. Saved patches
stay available after judge, merge and clean; only "clean --purge" removes them.

Options:
  --stat         Show a diff summary and changed file list instead of the patch
  --dir <repo>   Repository directory (default: current directory)
  --json         Print { runId, agentId, diff, patch, purged } as JSON
  -h, --help     Show this help
`;

const JUDGE_HELP = `Usage:
  fleetdeck judge <runId> [options]

Runs the verification command and lint command in every candidate worktree,
adds diff size, files touched, lint hygiene and elapsed time, then writes a
ranked table to state. Verification tier dominates ranking (pass > skipped >
fail); within a tier the 0-100 score decides.

Options:
  --verify <cmd>      Override and persist the verification command for this run
  --lint <cmd>        Override and persist the lint command for this run
  --timeout <seconds> Per-command timeout (default: 300)
  --dir <repo>        Repository directory (default: current directory)
  --json              Print the judge result as JSON
  -h, --help          Show this help
`;

const MERGE_HELP = `Usage:
  fleetdeck merge <runId> <agentId> [--dir <repo>] [--json]

Merges the chosen agent branch into the repository's current branch with a
merge commit, then removes that agent's worktree and deletes its branch. The
main worktree must be clean. Conflicts abort the merge and leave main untouched.
Only one candidate can be merged per run.

Options:
  --dir <repo>   Repository directory (default: current directory)
  --json         Print { ok, runId, agentId, mergeCommit, cleanup } as JSON
  -h, --help     Show this help
`;

const CLEAN_HELP = `Usage:
  fleetdeck clean <runId> [options]

Force-removes every candidate worktree for the run and deletes all fleet
branches. Logs, saved patches and ranked results stay in state by default.

Options:
  --purge        Also delete logs and saved patches under .fleetdeck/runs/<runId>
  --force        Clean even if the run still looks active (for killed processes)
  --dir <repo>   Repository directory (default: current directory)
  --json         Print JSON
  -h, --help     Show this help
`;

const UI_HELP = `Usage:
  fleetdeck ui [options]

Starts a local dashboard with live SSE updates: run list, status columns,
candidate cards, diff summaries, streamed logs, saved diffs and a merge button
that calls POST /api/merge. One embedded HTML page, no CDN and no runtime deps.
Leave it running in one terminal while you use the CLI in another.

Options:
  --port <n>     Port to listen on (default: 4173; 0 picks a free port)
  --host <addr>  Interface to bind (default: 127.0.0.1)
  --dir <repo>   Repository directory (default: current directory)
  -h, --help     Show this help
`;

const HELP_BY_COMMAND: Record<string, string> = {
  run: RUN_HELP,
  status: STATUS_HELP,
  diff: DIFF_HELP,
  judge: JUDGE_HELP,
  merge: MERGE_HELP,
  clean: CLEAN_HELP,
  ui: UI_HELP,
};

const HELP_SPEC: OptionSpec = { name: 'help', type: 'boolean', alias: 'h' };
const JSON_SPEC: OptionSpec = { name: 'json', type: 'boolean' };
const DIR_SPEC: OptionSpec = { name: 'dir', type: 'string' };

function out(text: string): void {
  process.stdout.write(text);
}

function err(text: string): void {
  process.stderr.write(text);
}

function parseOrThrow(argv: string[], specs: OptionSpec[], helpText: string): ParsedArgs | null {
  const parsed = parseArgs(argv, specs);
  if (getBoolean(parsed, 'help')) {
    out(helpText);
    return null;
  }
  return parsed;
}

function optionalCommand(parsed: ParsedArgs, name: string): string | undefined {
  const raw = getString(parsed, name);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) throw new FleetError(`--${name} must not be empty.`);
  return trimmed;
}

function secondsToMs(raw: string, flag: string): number {
  const seconds = parsePositiveNumber(raw, flag);
  const ms = Math.round(seconds * 1000);
  if (ms < 1) throw new FleetError(`${flag} is too small; use at least 0.001 seconds.`);
  return ms;
}

function parseAgentSelection(parsed: ParsedArgs): { names: string[]; customAgents: Record<string, string> } {
  const names: string[] = [];
  const customAgents: Record<string, string> = {};
  const claimedByAgentOption = new Set<string>();
  const duplicateError = (name: string): FleetError =>
    new FleetError(
      `Duplicate agent id "${name}". Each candidate needs a unique name; ` +
        `use --agent ${name}2="<command> {prompt}" to add another custom agent.`,
    );

  const agentsRaw = getString(parsed, 'agents');
  if (agentsRaw !== undefined) {
    if (!agentsRaw.trim()) throw new FleetError('--agents requires at least one agent name (e.g. --agents sim,echo).');
    for (const part of agentsRaw.split(',')) {
      const name = part.trim().toLowerCase();
      if (!name) continue;
      if (names.includes(name)) throw duplicateError(name);
      names.push(name);
    }
    if (names.length === 0) throw new FleetError('--agents requires at least one agent name (e.g. --agents sim,echo).');
  }

  for (const rawSpec of getStrings(parsed, 'agent')) {
    const eq = rawSpec.indexOf('=');
    if (eq < 0) {
      const name = rawSpec.trim().toLowerCase();
      if (!name) throw new FleetError('--agent requires a name or name=<command>.');
      if (claimedByAgentOption.has(name) || names.includes(name)) throw duplicateError(name);
      names.push(name);
      claimedByAgentOption.add(name);
      continue;
    }
    const name = rawSpec.slice(0, eq).trim().toLowerCase();
    const command = rawSpec.slice(eq + 1).trim();
    if (!name || !command) {
      throw new FleetError(`Invalid --agent "${rawSpec}". Use --agent name="<command> {prompt}".`);
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) {
      throw new FleetError(
        `Invalid agent name "${name}". Use 1-40 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.`,
      );
    }
    // One `--agent name=<command>` may override a name listed in --agents
    // (e.g. --agents claude,codex --agent claude="my-claude {prompt}"), but a
    // second --agent entry for the same id is a duplicate.
    if (claimedByAgentOption.has(name)) throw duplicateError(name);
    claimedByAgentOption.add(name);
    customAgents[name] = command;
    if (!names.includes(name)) names.push(name);
  }

  return {
    names: names.length > 0 ? names : [...DEFAULT_AGENTS],
    customAgents,
  };
}

async function openRepo(dir: string): Promise<{ repoRoot: string; store: StateStore }> {
  const { repoRoot } = await resolveRepo(dir);
  return { repoRoot, store: new StateStore(repoRoot) };
}

function emptyDiff(): DiffStat {
  return { files: [], filesChanged: 0, added: 0, deleted: 0, changedLines: 0, binaryFiles: 0 };
}

async function cmdRun(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(
    argv,
    [
      { name: 'agents', type: 'string' },
      { name: 'agent', type: 'multi' },
      DIR_SPEC,
      { name: 'base', type: 'string' },
      { name: 'verify', type: 'string' },
      { name: 'lint', type: 'string' },
      { name: 'timeout', type: 'string' },
      { name: 'no-judge', type: 'boolean' },
      JSON_SPEC,
      HELP_SPEC,
    ],
    RUN_HELP,
  );
  if (!parsed) return 0;

  const task = parsed.positionals.join(' ').trim();
  if (!task) {
    throw new FleetError(`Missing task. Usage: fleetdeck run "<task>" --agents sim,echo`);
  }
  const json = getBoolean(parsed, 'json');
  const { names, customAgents } = parseAgentSelection(parsed);
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const timeoutRaw = getString(parsed, 'timeout');
  const timeoutMs = timeoutRaw !== undefined ? secondsToMs(timeoutRaw, '--timeout') : undefined;
  const base = getString(parsed, 'base');
  const verify = optionalCommand(parsed, 'verify');
  const lint = optionalCommand(parsed, 'lint');

  const run = await runFleet({
    task,
    dir,
    agents: names,
    customAgents,
    ...(base !== undefined ? { baseRef: base } : {}),
    ...(verify !== undefined ? { verifyCommand: verify } : {}),
    ...(lint !== undefined ? { lintCommand: lint } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    autoJudge: !getBoolean(parsed, 'no-judge'),
    ...(json
      ? {}
      : {
          onProgress: (event) => {
            if (event.type === 'run-created') {
              err(`fleetdeck: run ${event.runId} - launching ${event.agents.length} agent(s): ${event.agents.join(', ')}\n`);
            } else if (event.type === 'agent-finished') {
              const suffix = event.error ? ` - ${oneLine(event.error, 110)}` : '';
              err(`  ${event.agentId}: ${event.status} in ${formatDuration(event.elapsedMs)}${suffix}\n`);
            } else if (event.type === 'judging') {
              err('fleetdeck: judging candidates (verification + lint)...\n');
            }
          },
        }),
  });

  if (json) {
    out(`${JSON.stringify(run, null, 2)}\n`);
    return run.status === 'failed' ? 1 : 0;
  }

  out(`\n${renderRunDetail(run)}\n`);
  if (run.results) {
    if (run.winner) {
      out(`\nNext:\n  fleetdeck diff ${run.id} ${run.winner}\n  fleetdeck merge ${run.id} ${run.winner}\n`);
    } else {
      out(`\nInspect a candidate with "fleetdeck diff ${run.id} <agent>"; merge explicitly with "fleetdeck merge ${run.id} <agent>".\n`);
    }
  } else if (run.status === 'completed') {
    out(`\nNext: fleetdeck judge ${run.id}\n`);
  } else if (run.status === 'failed') {
    out('\nNo agent completed. Check the errors above or run "fleetdeck status ' + run.id + '".\n');
  }
  return run.status === 'failed' ? 1 : 0;
}

async function cmdStatus(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(argv, [DIR_SPEC, JSON_SPEC, HELP_SPEC], STATUS_HELP);
  if (!parsed) return 0;
  if (parsed.positionals.length > 1) {
    throw new FleetError('Usage: fleetdeck status [runId] [--dir <repo>] [--json]');
  }
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const json = getBoolean(parsed, 'json');
  const { repoRoot, store } = await openRepo(dir);
  const state = store.load();
  const wanted = parsed.positionals[0];

  if (!wanted) {
    const runs = sortRunsNewestFirst(Object.values(state.runs));
    if (json) {
      out(`${JSON.stringify({ repoRoot, runs: runs.map(summarizeRun) }, null, 2)}\n`);
      return 0;
    }
    if (runs.length === 0) {
      out(`No fleetdeck runs found in ${repoRoot}.\nStart one with: fleetdeck run "Fix the failing tests" --agents sim,echo\n`);
      return 0;
    }
    out(`Repository: ${repoRoot}\n\n${runListTable(runs.map(summarizeRun))}\n\nShow one run: fleetdeck status <runId>\n`);
    return 0;
  }

  const runId = resolveRunId(state, wanted);
  const run = state.runs[runId]!;
  if (json) {
    out(`${JSON.stringify(run, null, 2)}\n`);
    return 0;
  }
  out(`${renderRunDetail(run)}\n`);
  return 0;
}

async function cmdDiff(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(
    argv,
    [DIR_SPEC, { name: 'stat', type: 'boolean' }, JSON_SPEC, HELP_SPEC],
    DIFF_HELP,
  );
  if (!parsed) return 0;
  const [runArg, agentArg] = requirePositionals(
    parsed,
    2,
    'fleetdeck diff <runId> <agentId> [--stat] [--dir <repo>] [--json]',
  );
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const { store } = await openRepo(dir);
  const state = store.load();
  const runId = resolveRunId(state, runArg!);
  const run = state.runs[runId]!;
  const agent = ownEntry(run.agents, agentArg!);
  if (!agent) {
    throw new FleetError(`Unknown agent "${agentArg}" for run ${runId}. Available agents: ${run.agentOrder.join(', ')}`);
  }
  const diff = agent.diff ?? emptyDiff();
  let patch = '';
  if (!run.purged && existsSync(agent.patchFile)) {
    patch = readFileSync(agent.patchFile, 'utf8');
  }

  if (getBoolean(parsed, 'json')) {
    out(`${JSON.stringify({ runId, agentId: agent.id, diff, patch, purged: Boolean(run.purged) }, null, 2)}\n`);
    return 0;
  }

  if (getBoolean(parsed, 'stat')) {
    const lines = [
      `Agent:   ${agent.id} (${agent.adapter})`,
      `Branch:  ${agent.branch}`,
      `Commit:  ${agent.commit ?? '-'}`,
      `Diff:    +${diff.added} -${diff.deleted} across ${diff.filesChanged} file(s)${diff.binaryFiles > 0 ? ` (${diff.binaryFiles} binary)` : ''}`,
    ];
    if (diff.files.length > 0) {
      lines.push('Files:');
      for (const file of diff.files) lines.push(`  ${file}`);
    }
    if (run.purged) lines.push('Note:    saved diff and logs were purged by clean --purge.');
    out(`${lines.join('\n')}\n`);
    return 0;
  }

  if (!patch) {
    err(`fleetdeck: no diff recorded for agent "${agent.id}" in run ${runId}${run.purged ? ' (logs and diffs were purged)' : ''}.\n`);
    return 0;
  }
  out(patch.endsWith('\n') ? patch : `${patch}\n`);
  return 0;
}

async function cmdJudge(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(
    argv,
    [
      DIR_SPEC,
      { name: 'verify', type: 'string' },
      { name: 'lint', type: 'string' },
      { name: 'timeout', type: 'string' },
      JSON_SPEC,
      HELP_SPEC,
    ],
    JUDGE_HELP,
  );
  if (!parsed) return 0;
  const [runArg] = requirePositionals(parsed, 1, 'fleetdeck judge <runId> [--verify <cmd>] [--lint <cmd>] [--json]');
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const json = getBoolean(parsed, 'json');
  const verify = optionalCommand(parsed, 'verify');
  const lint = optionalCommand(parsed, 'lint');
  const timeoutRaw = getString(parsed, 'timeout');
  const timeoutMs = timeoutRaw !== undefined ? secondsToMs(timeoutRaw, '--timeout') : undefined;
  const { repoRoot, store } = await openRepo(dir);

  const run = await judgeRun({
    repoRoot,
    runId: runArg!,
    ...(verify !== undefined ? { verify } : {}),
    ...(lint !== undefined ? { lint } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    store,
  });
  const result = run.results!;

  if (json) {
    out(`${JSON.stringify({ runId: run.id, ...result }, null, 2)}\n`);
    return 0;
  }

  out(`Ranked results for ${run.id}\n`);
  out(`Verification: ${result.verifyCommand ?? 'skipped (no test command detected)'}\n`);
  out(`Lint:         ${result.lintCommand ?? 'diff hygiene only (no lint script detected)'}\n\n`);
  out(`${rankedTable(result)}\n\n`);
  out(`${winnerLine(result)}\n`);
  if (result.winner) {
    out(`\nNext:\n  fleetdeck diff ${run.id} ${result.winner}\n  fleetdeck merge ${run.id} ${result.winner}\n`);
  } else {
    out(`\nInspect with "fleetdeck diff ${run.id} <agent>". Merge any candidate explicitly with "fleetdeck merge ${run.id} <agent>".\n`);
  }
  return 0;
}

async function cmdMerge(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(argv, [DIR_SPEC, JSON_SPEC, HELP_SPEC], MERGE_HELP);
  if (!parsed) return 0;
  const [runArg, agentArg] = requirePositionals(
    parsed,
    2,
    'fleetdeck merge <runId> <agentId> [--dir <repo>] [--json]',
  );
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const json = getBoolean(parsed, 'json');
  const { repoRoot, store } = await openRepo(dir);
  const result = await mergeRun({ repoRoot, runId: runArg!, agentId: agentArg!, store });

  if (json) {
    out(
      `${JSON.stringify(
        {
          ok: true,
          runId: result.run.id,
          agentId: agentArg,
          mergeCommit: result.mergeCommit,
          cleanup: result.cleanup,
          ...(result.cleanupWarning ? { cleanupWarning: result.cleanupWarning } : {}),
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  const branch = result.run.agents[agentArg!]?.branch ?? `fleet/${result.run.id}/${agentArg}`;
  out(`Merged ${agentArg} from run ${result.run.id} into the current branch at ${result.mergeCommit} (${shortSha(result.mergeCommit)}).\n`);
  if (result.cleanup.worktreeRemoved && result.cleanup.branchDeleted) {
    out(`Removed winner worktree for ${agentArg} and deleted branch ${branch}.\n`);
  } else {
    out(
      `Cleanup: worktree ${result.cleanup.worktreeRemoved ? 'removed' : 'kept'}, branch ${result.cleanup.branchDeleted ? 'deleted' : 'kept'}.\n`,
    );
  }
  if (result.cleanupWarning) out(`Warning: ${result.cleanupWarning}\n`);
  out(`Other candidates remain for review. Remove them with: fleetdeck clean ${result.run.id}\n`);
  return 0;
}

async function cmdClean(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(
    argv,
    [DIR_SPEC, { name: 'purge', type: 'boolean' }, { name: 'force', type: 'boolean' }, JSON_SPEC, HELP_SPEC],
    CLEAN_HELP,
  );
  if (!parsed) return 0;
  const [runArg] = requirePositionals(parsed, 1, 'fleetdeck clean <runId> [--purge] [--force] [--dir <repo>]');
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const json = getBoolean(parsed, 'json');
  const { repoRoot, store } = await openRepo(dir);
  const result = await cleanRun({
    repoRoot,
    runId: runArg!,
    purge: getBoolean(parsed, 'purge'),
    force: getBoolean(parsed, 'force'),
    store,
  });

  if (json) {
    out(
      `${JSON.stringify(
        {
          ok: true,
          runId: result.run.id,
          removed: result.removed,
          purged: result.purged,
          staleRunRecovered: result.staleRunRecovered,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  out(`Cleaned run ${result.run.id}.\n`);
  if (result.staleRunRecovered) out('Note: the run still looked active but its owner process was gone (or --force was used).\n');
  const touched = result.removed.filter((entry) => entry.worktreeRemoved || entry.branchDeleted);
  if (touched.length === 0) {
    out('  Nothing left to remove; all candidate worktrees and branches were already gone.\n');
  } else {
    for (const entry of result.removed) {
      if (!entry.worktreeRemoved && !entry.branchDeleted) continue;
      out(`  ${entry.agentId}: worktree ${entry.worktreeRemoved ? 'removed' : 'not present'}, branch ${entry.branchDeleted ? 'deleted' : 'not present'}\n`);
    }
  }
  if (result.purged) {
    out(`Purged logs and saved diffs for ${result.run.id}.\n`);
  } else {
    out(`Logs, saved diffs and ranked results remain in state; use --purge next time to delete logs and diffs.\n`);
  }
  return 0;
}

async function cmdUi(argv: string[]): Promise<number> {
  const parsed = parseOrThrow(
    argv,
    [DIR_SPEC, { name: 'port', type: 'string' }, { name: 'host', type: 'string' }, HELP_SPEC],
    UI_HELP,
  );
  if (!parsed) return 0;
  if (parsed.positionals.length > 0) {
    throw new FleetError('Usage: fleetdeck ui [--port <n>] [--host <addr>] [--dir <repo>]');
  }
  const dir = getString(parsed, 'dir') ?? process.cwd();
  const portRaw = getString(parsed, 'port');
  const port = portRaw !== undefined ? parseNonNegativeInteger(portRaw, '--port') : 4173;
  if (port > 65535) throw new FleetError(`--port must be between 0 and 65535 (got ${port}).`);
  const host = (getString(parsed, 'host') ?? '127.0.0.1').trim();
  if (!host) throw new FleetError('--host must not be empty.');
  const { repoRoot } = await resolveRepo(dir);
  const ui = await startUiServer({ repoRoot, port, host });

  out(`Fleetdeck dashboard for ${repoRoot}\n  ${ui.url}\nServing live updates over SSE. Press Ctrl+C to stop.\n`);

  await new Promise<void>((resolve) => {
    let closing = false;
    const shutdown = (): void => {
      if (closing) return;
      closing = true;
      ui.close()
        .then(() => resolve())
        .catch(() => resolve());
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    ui.server.once('close', () => {
      if (!closing) {
        closing = true;
        resolve();
      }
    });
  });
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0) {
    out(GENERAL_HELP);
    return 0;
  }
  const first = argv[0]!;
  if (first === '--help' || first === '-h') {
    out(GENERAL_HELP);
    return 0;
  }
  if (first === 'help') {
    const topic = argv[1];
    if (!topic) {
      out(GENERAL_HELP);
      return 0;
    }
    const help = HELP_BY_COMMAND[topic];
    if (!help) throw new FleetError(`Unknown help topic "${topic}". Commands: ${Object.keys(HELP_BY_COMMAND).join(', ')}`);
    out(help);
    return 0;
  }
  if (first === '--version' || first === '-v' || first === 'version') {
    out(`${VERSION}\n`);
    return 0;
  }

  const rest = argv.slice(1);
  switch (first) {
    case 'run':
      return cmdRun(rest);
    case 'status':
      return cmdStatus(rest);
    case 'diff':
      return cmdDiff(rest);
    case 'judge':
      return cmdJudge(rest);
    case 'merge':
      return cmdMerge(rest);
    case 'clean':
      return cmdClean(rest);
    case 'ui':
      return cmdUi(rest);
    default:
      throw new FleetError(`Unknown command "${first}". Run "fleetdeck --help" for usage.`);
  }
}

function reportError(error: unknown): number {
  if (error instanceof FleetError) {
    err(`fleetdeck: ${error.message}\n`);
    return error.exitCode;
  }
  const message = error instanceof Error ? error.message : String(error);
  err(`fleetdeck: unexpected error: ${message}\n`);
  if (process.env.FLEETDECK_DEBUG && error instanceof Error && error.stack) {
    err(`${error.stack}\n`);
  } else {
    err('Set FLEETDECK_DEBUG=1 for a stack trace.\n');
  }
  return 1;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.exitCode = reportError(error);
  });
