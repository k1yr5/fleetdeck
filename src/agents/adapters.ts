import { FleetError } from '../errors.js';
import { firstLine, shellQuote, truncate } from '../util.js';
import { runProcess, type ProcessResult } from './process.js';
import type { AdapterOutcome, AgentAdapter, AgentContext } from './types.js';

interface BuiltinProcessDef {
  bin: string;
  display: string;
  args: (task: string) => string[];
  installHint: string;
}

export const BUILTIN_PROCESS_DEFS: Record<string, BuiltinProcessDef> = {
  claude: {
    bin: 'claude',
    display: 'claude -p <task> --dangerously-skip-permissions',
    args: (task) => ['-p', task, '--dangerously-skip-permissions'],
    installHint:
      'Install Claude Code and make sure `claude` is on PATH. Inside fleetdeck each agent runs in its own worktree, so bypassing per-edit prompts is contained to that checkout.',
  },
  codex: {
    bin: 'codex',
    display: 'codex exec --full-auto <task>',
    args: (task) => ['exec', '--full-auto', task],
    installHint:
      'Install the OpenAI Codex CLI and make sure `codex` is on PATH. Override the command with --agent codex="<command> {prompt}".',
  },
  opencode: {
    bin: 'opencode',
    display: 'opencode run <task>',
    args: (task) => ['run', task],
    installHint:
      'Install OpenCode and make sure `opencode` is on PATH. Override the command with --agent opencode="<command> {prompt}".',
  },
  gemini: {
    bin: 'gemini',
    display: 'gemini -p <task> --yolo',
    args: (task) => ['-p', task, '--yolo'],
    installHint:
      'Install Gemini CLI and make sure `gemini` is on PATH. Override the command with --agent gemini="<command> {prompt}".',
  },
};

export const BUILTIN_NAMES = ['claude', 'codex', 'opencode', 'gemini', 'sim', 'echo'] as const;
const SIM_NAMES = new Set(['sim', 'echo']);
const PROCESS_NAMES = new Set(['claude', 'codex', 'opencode', 'gemini']);

function outcomeFromProcess(
  result: ProcessResult,
  ctx: AgentContext,
  label: string,
  hint: string,
): AdapterOutcome {
  if (result.spawnError) {
    return {
      status: 'failed',
      exitCode: null,
      error: `${label} could not be started: ${result.spawnError}. ${hint}`,
    };
  }
  if (result.timedOut) {
    return {
      status: 'timed_out',
      exitCode: result.exitCode,
      signal: result.signal,
      error: `Timed out after ${ctx.timeoutMs}ms; the process tree was terminated.`,
    };
  }
  if (result.exitCode === 0) {
    return { status: 'completed', exitCode: 0, signal: result.signal };
  }
  return {
    status: 'failed',
    exitCode: result.exitCode,
    signal: result.signal,
    error: `${label} exited with code ${result.exitCode ?? 'null'}${result.signal ? ` (signal ${result.signal})` : ''}.`,
  };
}

function logOutput(ctx: AgentContext, stream: 'stdout' | 'stderr', line: string): void {
  ctx.log.log(stream, { line: truncate(line, 16_000) });
}

/** Spawns a real coding-agent CLI as a child process. */
export class BuiltinCommandAdapter implements AgentAdapter {
  readonly kind = 'builtin' as const;
  private readonly def: BuiltinProcessDef;

  constructor(name: string) {
    const def = BUILTIN_PROCESS_DEFS[name];
    if (!def) throw new FleetError(`Unknown built-in adapter: ${name}`);
    this.def = def;
  }

  async run(ctx: AgentContext): Promise<AdapterOutcome> {
    const args = this.def.args(ctx.task);

    // On Windows npm-installed CLIs are .cmd shims, so route through the shell.
    // On POSIX we spawn directly with an argv array to avoid shell injection.
    const useShell = process.platform === 'win32';
    const command = useShell ? [this.def.bin, ...args].map(shellQuote).join(' ') : this.def.bin;

    const result = await runProcess({
      command,
      args: useShell ? [] : args,
      cwd: ctx.worktree,
      env: ctx.env,
      shell: useShell,
      timeoutMs: ctx.timeoutMs,
      onSpawn: ctx.onPid,
      onOutput: (stream, line) => logOutput(ctx, stream, line),
    });
    return outcomeFromProcess(result, ctx, this.def.bin, this.def.installHint);
  }
}

/**
 * Renders a custom shell command template. Placeholders are replaced with
 * shell-quoted values; env vars (FLEETDECK_TASK, FLEETDECK_WORKTREE, ...) are
 * always available too. If the template has no {prompt}/{task} placeholder,
 * the task is appended as the final shell-quoted argument.
 */
export function renderCustomCommand(template: string, ctx: Pick<AgentContext, 'task' | 'agentId' | 'worktree' | 'runId'>): string {
  const values: Record<string, string> = {
    prompt: ctx.task,
    task: ctx.task,
    agent: ctx.agentId,
    worktree: ctx.worktree,
    run: ctx.runId,
  };
  let rendered = template.replace(/\{(prompt|task|agent|worktree|run)\}/g, (_match, key: string) => {
    return shellQuote(values[key] ?? '');
  });
  if (!/\{(?:prompt|task)\}/.test(template)) {
    rendered += ` ${shellQuote(ctx.task)}`;
  }
  return rendered;
}

export class CustomCommandAdapter implements AgentAdapter {
  readonly kind = 'custom' as const;
  private readonly template: string;

  constructor(template: string) {
    if (!template.trim()) throw new FleetError('Custom agent command must not be empty.');
    this.template = template;
  }

  async run(ctx: AgentContext): Promise<AdapterOutcome> {
    const command = renderCustomCommand(this.template, ctx);
    const result = await runProcess({
      command,
      args: [],
      cwd: ctx.worktree,
      env: ctx.env,
      shell: true,
      timeoutMs: ctx.timeoutMs,
      onSpawn: ctx.onPid,
      onOutput: (stream, line) => logOutput(ctx, stream, line),
    });
    return outcomeFromProcess(
      result,
      ctx,
      `custom agent "${ctx.agentId}"`,
      'Check the command in --agent <name>=<command> and make sure it can run from a git worktree.',
    );
  }
}

export function isSimName(name: string): boolean {
  return SIM_NAMES.has(name);
}

export function isProcessName(name: string): boolean {
  return PROCESS_NAMES.has(name);
}

export function describeTaskForLog(task: string): string {
  return truncate(firstLine(task, 200), 200);
}
