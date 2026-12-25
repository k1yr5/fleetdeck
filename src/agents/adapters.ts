import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FleetError } from '../errors.js';
import { encodeCrtQuotedContent, firstLine, shellQuote, truncate } from '../util.js';
import { runProcess, runWindowsCmdLine, type ProcessResult } from './process.js';
import type { AdapterOutcome, AgentAdapter, AgentContext } from './types.js';

interface BuiltinProcessDef {
  bin: string;
  display: string;
  args: (task: string) => string[];
  /** Index in args() that carries the user task; all other args are static flags. */
  taskArgIndex: number;
  installHint: string;
}

export const BUILTIN_PROCESS_DEFS: Record<string, BuiltinProcessDef> = {
  claude: {
    bin: 'claude',
    display: 'claude -p <task> --dangerously-skip-permissions',
    args: (task) => ['-p', task, '--dangerously-skip-permissions'],
    taskArgIndex: 1,
    installHint:
      'Install Claude Code and make sure `claude` is on PATH. Inside fleetdeck each agent runs in its own worktree, so bypassing per-edit prompts is contained to that checkout.',
  },
  codex: {
    bin: 'codex',
    display: 'codex exec --full-auto <task>',
    args: (task) => ['exec', '--full-auto', task],
    taskArgIndex: 2,
    installHint:
      'Install the OpenAI Codex CLI and make sure `codex` is on PATH. Override the command with --agent codex="<command> {prompt}".',
  },
  opencode: {
    bin: 'opencode',
    display: 'opencode run <task>',
    args: (task) => ['run', task],
    taskArgIndex: 1,
    installHint:
      'Install OpenCode and make sure `opencode` is on PATH. Override the command with --agent opencode="<command> {prompt}".',
  },
  gemini: {
    bin: 'gemini',
    display: 'gemini -p <task> --yolo',
    args: (task) => ['-p', task, '--yolo'],
    taskArgIndex: 1,
    installHint:
      'Install Gemini CLI and make sure `gemini` is on PATH. Override the command with --agent gemini="<command> {prompt}".',
  },
};

export const BUILTIN_NAMES = ['claude', 'codex', 'opencode', 'gemini', 'sim', 'echo'] as const;
const SIM_NAMES = new Set(['sim', 'echo']);
const PROCESS_NAMES = new Set(['claude', 'codex', 'opencode', 'gemini']);

type PlaceholderKey = 'prompt' | 'task' | 'agent' | 'worktree' | 'run';

/**
 * Internal env variables used on Windows to carry placeholder values into
 * cmd.exe without splicing them into the command string. They hold values
 * encoded for MSVC/CRT quoted-argument parsing and are referenced as `!VAR!`
 * under cmd.exe `/v:on` (delayed expansion happens after percent expansion and
 * command parsing, so newlines, `%VAR%`, quotes and metacharacters stay inert).
 */
const PLACEHOLDER_ENV: Record<PlaceholderKey, string> = {
  prompt: 'FLEETDECK_ARG_PROMPT',
  task: 'FLEETDECK_ARG_TASK',
  agent: 'FLEETDECK_ARG_AGENT',
  worktree: 'FLEETDECK_ARG_WORKTREE',
  run: 'FLEETDECK_ARG_RUN',
};

function placeholderValues(ctx: Pick<AgentContext, 'task' | 'agentId' | 'worktree' | 'runId'>): Record<PlaceholderKey, string> {
  return {
    prompt: ctx.task,
    task: ctx.task,
    agent: ctx.agentId,
    worktree: ctx.worktree,
    run: ctx.runId,
  };
}

/** Values for the internal Windows placeholder variables, CRT-escaped for use inside quotes. */
export function buildWindowsPlaceholderEnv(values: Record<PlaceholderKey, string>): Record<string, string> {
  return {
    [PLACEHOLDER_ENV.prompt]: encodeCrtQuotedContent(values.prompt),
    [PLACEHOLDER_ENV.task]: encodeCrtQuotedContent(values.task),
    [PLACEHOLDER_ENV.agent]: encodeCrtQuotedContent(values.agent),
    [PLACEHOLDER_ENV.worktree]: encodeCrtQuotedContent(values.worktree),
    [PLACEHOLDER_ENV.run]: encodeCrtQuotedContent(values.run),
  };
}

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

// ---------------------------------------------------------------------------
// Windows shim / executable resolution
// ---------------------------------------------------------------------------

type WindowsCommandResolution =
  | { kind: 'direct'; command: string; prefixArgs: string[] }
  | { kind: 'shell' }
  | { kind: 'missing' };

/** Pick the effective PATH value, preferring an explicit `PATH` override over inherited `Path`. */
function effectiveWindowsPath(env: NodeJS.ProcessEnv): string {
  const entries = Object.entries(env);
  const explicit = entries.find(([key, value]) => key === 'PATH' && value !== undefined);
  if (explicit && explicit[1] !== undefined) return explicit[1];
  const anyCase = entries.find(([key, value]) => key.toLowerCase() === 'path' && value !== undefined);
  return anyCase?.[1] ?? '';
}

/** Locate executables with where.exe. Returns null if where.exe itself could not run. */
function findExecutableOnWindowsPath(bin: string, env: NodeJS.ProcessEnv): string[] | null {
  const whereEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.toLowerCase() === 'path') continue;
    whereEnv[key] = value;
  }
  whereEnv.PATH = effectiveWindowsPath(env);
  if (!whereEnv.PATHEXT) {
    const inherited = process.env.PATHEXT ?? process.env.Pathext;
    if (inherited) whereEnv.PATHEXT = inherited;
  }
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.windir || process.env.SystemRoot || 'C:\\Windows';
  const absoluteWhere = path.join(systemRoot, 'System32', 'where.exe');
  const whereExe = existsSync(absoluteWhere) ? absoluteWhere : 'where.exe';

  const result = spawnSync(whereExe, [bin], {
    env: whereEnv,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.error) return null;
  if (result.status !== 0) return [];
  return (result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Split a simple batch launch line into tokens, respecting double quotes. */
function splitWindowsCommandLine(line: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  let hasContent = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasContent = true;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (hasContent) {
        tokens.push(current);
        current = '';
        hasContent = false;
      }
      continue;
    }
    current += ch;
    hasContent = true;
  }
  if (inQuotes) return null;
  if (hasContent) tokens.push(current);
  return tokens;
}

function stripWrappingParens(line: string): string {
  const trimmed = line.trim();
  const match = /^\((.*)\)$/s.exec(trimmed);
  return (match ? match[1]! : trimmed).trim();
}

/**
 * Conservatively interpret common Windows CLI shims (one-line wrappers such as
 * `node "script.js" %*`, npm cmd-shim output, and pnpm-style node branches)
 * into a direct argv launch. Running the resolved program directly lets Node's
 * Windows spawn handle newlines, `%VAR%`, quotes and trailing backslashes in
 * arguments verbatim — something cmd.exe + batch `%*` cannot do.
 *
 * Returns null for shims we cannot confidently parse; callers then fall back
 * to cmd.exe with delayed-expansion quoting.
 */
function parseSimpleShim(shimPath: string): WindowsCommandResolution | null {
  let text: string;
  try {
    text = readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }
  text = text.replace(/^\uFEFF/, '');
  const shimDir = path.dirname(shimPath);
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const passthrough = lines.filter((line) => {
    const lower = line.toLowerCase();
    if (lower.startsWith('rem ') || lower.startsWith('::')) return false;
    if (lower.startsWith('set ')) return false;
    return line.endsWith('%*');
  });
  if (passthrough.length === 0) return null;

  let launch: string | undefined;
  if (passthrough.length === 1) {
    launch = stripWrappingParens(passthrough[0]!);
    // npm cmd-shim ends its launcher with: `... || title %COMSPEC% & "%_prog%" ... %*`
    const amp = launch.lastIndexOf('&');
    if (amp >= 0 && /title\s+%COMSPEC%/i.test(launch.slice(0, amp))) {
      launch = launch.slice(amp + 1).trim();
    }
  } else {
    // pnpm-style shims have one `%*` line in an IF branch and one in the ELSE branch.
    launch = passthrough.map(stripWrappingParens).find((line) => /^@?node(?:\.exe)?\s/i.test(line));
    if (!launch) return null;
  }
  if (!launch) return null;
  launch = launch.replace(/^@/, '').trim();

  const tokens = splitWindowsCommandLine(launch);
  if (!tokens || tokens.length < 2) return null;
  if (tokens.at(-1) !== '%*') return null;
  tokens.pop();

  const bundledNode = path.join(shimDir, 'node.exe');
  const hasBundledNode = existsSync(bundledNode);
  const defaultNode = hasBundledNode ? bundledNode : process.execPath;

  const expanded: string[] = [];
  for (const rawToken of tokens) {
    if (/%_prog%/i.test(rawToken)) {
      if (rawToken.toLowerCase() !== '%_prog%') return null;
      expanded.push(defaultNode);
      continue;
    }
    let token = rawToken;
    let usedDp0 = false;
    if (/%~dp0/i.test(token)) {
      token = token.replace(/%~dp0/gi, `${shimDir}${path.sep}`);
      usedDp0 = true;
    }
    if (/%dp0%/i.test(token)) {
      token = token.replace(/%dp0%/gi, `${shimDir}${path.sep}`);
      usedDp0 = true;
    }
    // Leave shims with unresolved environment variables to the cmd.exe fallback.
    if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(token)) return null;
    if (usedDp0) token = path.normalize(token);
    expanded.push(token);
  }

  let program = expanded[0];
  if (!program) return null;
  let prefixArgs = expanded.slice(1);
  const lowerProgram = program.toLowerCase();

  if (lowerProgram === 'node' || lowerProgram === 'node.exe') {
    program = defaultNode;
  } else if (/\.(?:js|mjs|cjs)$/i.test(program)) {
    prefixArgs = [program, ...prefixArgs];
    program = defaultNode;
  } else if (/\.(?:cmd|bat)$/i.test(program)) {
    return null;
  } else if (!/\.(?:exe|com)$/i.test(program) || !path.isAbsolute(program)) {
    return null;
  }

  return { kind: 'direct', command: program, prefixArgs };
}

function resolveWindowsBinary(bin: string, env: NodeJS.ProcessEnv): WindowsCommandResolution {
  const matches = findExecutableOnWindowsPath(bin, env);
  if (matches === null) return { kind: 'shell' };
  if (matches.length === 0) return { kind: 'missing' };
  for (const candidate of matches) {
    const ext = path.extname(candidate).toLowerCase();
    if (ext === '.exe' || ext === '.com') {
      return { kind: 'direct', command: candidate, prefixArgs: [] };
    }
    if (ext === '.cmd' || ext === '.bat') {
      return parseSimpleShim(candidate) ?? { kind: 'shell' };
    }
  }
  return { kind: 'shell' };
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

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
    const onOutput = (stream: 'stdout' | 'stderr', line: string): void => logOutput(ctx, stream, line);

    if (process.platform === 'win32') {
      const resolution = resolveWindowsBinary(this.def.bin, ctx.env);
      if (resolution.kind === 'missing') {
        return {
          status: 'failed',
          exitCode: null,
          error: `${this.def.bin} could not be started: executable not found on PATH. ${this.def.installHint}`,
        };
      }
      if (resolution.kind === 'direct') {
        const result = await runProcess({
          command: resolution.command,
          args: [...resolution.prefixArgs, ...args],
          cwd: ctx.worktree,
          env: ctx.env,
          shell: false,
          timeoutMs: ctx.timeoutMs,
          onSpawn: ctx.onPid,
          onOutput,
        });
        return outcomeFromProcess(result, ctx, this.def.bin, this.def.installHint);
      }

      // Fallback for unparseable .cmd/.bat shims: keep the task out of the
      // cmd.exe command string and inject it via delayed expansion.
      const env: NodeJS.ProcessEnv = {
        ...ctx.env,
        [PLACEHOLDER_ENV.prompt]: encodeCrtQuotedContent(ctx.task),
      };
      const cmdArgs = args.map((arg, index) =>
        index === this.def.taskArgIndex ? `"!${PLACEHOLDER_ENV.prompt}!"` : `"${arg.replace(/"/g, '""')}"`,
      );
      const result = await runWindowsCmdLine({
        commandLine: `"${this.def.bin}" ${cmdArgs.join(' ')}`,
        cwd: ctx.worktree,
        env,
        timeoutMs: ctx.timeoutMs,
        onSpawn: ctx.onPid,
        onOutput,
      });
      return outcomeFromProcess(result, ctx, this.def.bin, this.def.installHint);
    }

    // POSIX: spawn directly with an argv array, no shell in between.
    const result = await runProcess({
      command: this.def.bin,
      args,
      cwd: ctx.worktree,
      env: ctx.env,
      shell: false,
      timeoutMs: ctx.timeoutMs,
      onSpawn: ctx.onPid,
      onOutput,
    });
    return outcomeFromProcess(result, ctx, this.def.bin, this.def.installHint);
  }
}

/**
 * Renders a custom command template.
 *
 * POSIX: placeholders become single-quoted shell values.
 * Windows: placeholders become `"!FLEETDECK_ARG_*!"` references resolved via
 * delayed expansion from CRT-escaped env vars that CustomCommandAdapter adds.
 * Values are never spliced into the cmd.exe command string. If the template
 * has no {prompt}/{task} placeholder, the task is appended as the final
 * (quoted) argument. Placeholders already wrapped in double quotes in the
 * template (`"{prompt}"`) are recognized and not double-wrapped.
 */
export function renderCustomCommand(
  template: string,
  ctx: Pick<AgentContext, 'task' | 'agentId' | 'worktree' | 'runId'>,
): string {
  const values = placeholderValues(ctx);
  const hasTaskPlaceholder = /\{(?:prompt|task)\}/.test(template);

  if (process.platform === 'win32') {
    let rendered = template.replace(/"\{(prompt|task|agent|worktree|run)\}"/g, (_match, key: string) => {
      return `"!${PLACEHOLDER_ENV[key as PlaceholderKey]}!"`;
    });
    rendered = rendered.replace(/\{(prompt|task|agent|worktree|run)\}/g, (_match, key: string) => {
      return `"!${PLACEHOLDER_ENV[key as PlaceholderKey]}!"`;
    });
    if (!hasTaskPlaceholder) rendered += ` "!${PLACEHOLDER_ENV.prompt}!"`;
    return rendered;
  }

  let rendered = template.replace(/\{(prompt|task|agent|worktree|run)\}/g, (_match, key: string) => {
    return shellQuote(values[key as PlaceholderKey] ?? '');
  });
  if (!hasTaskPlaceholder) rendered += ` ${shellQuote(ctx.task)}`;
  return rendered;
}

function resolveWindowsCustomProgram(
  program: string,
  worktree: string,
  env: NodeJS.ProcessEnv,
): { command: string; prefixArgs: string[] } | null {
  const pathLike = /[\\/]/.test(program) || path.isAbsolute(program);
  if (pathLike) {
    const candidate = path.isAbsolute(program) ? program : path.resolve(worktree, program);
    if (!existsSync(candidate)) return null;
    const ext = path.extname(candidate).toLowerCase();
    if (ext === '.exe' || ext === '.com') return { command: candidate, prefixArgs: [] };
    if (ext === '.cmd' || ext === '.bat') {
      const shim = parseSimpleShim(candidate);
      return shim && shim.kind === 'direct' ? { command: shim.command, prefixArgs: shim.prefixArgs } : null;
    }
    return null;
  }
  const matches = findExecutableOnWindowsPath(program, env);
  if (!matches || matches.length === 0) return null;
  for (const candidate of matches) {
    const ext = path.extname(candidate).toLowerCase();
    if (ext === '.exe' || ext === '.com') return { command: candidate, prefixArgs: [] };
    if (ext === '.cmd' || ext === '.bat') {
      const shim = parseSimpleShim(candidate);
      return shim && shim.kind === 'direct' ? { command: shim.command, prefixArgs: shim.prefixArgs } : null;
    }
  }
  return null;
}

/**
 * Tokenize a simple custom-command template for direct (shell-free) spawning on
 * Windows. Placeholders are left in tokens and expanded literally afterwards,
 * so values may contain spaces, quotes, newlines, `%VAR%` or trailing
 * backslashes without any cmd.exe parsing. Returns null when the template uses
 * shell features outside quotes (pipes, redirects, `&&`, env vars, ...); those
 * fall back to the delayed-expansion cmd.exe path.
 */
function tokenizeWindowsCustomTemplate(template: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let hasContent = false;
  let inQuotes = false;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasContent = true;
      continue;
    }
    if (!inQuotes) {
      if (ch === '\r' || ch === '\n') return null;
      if ('&|<>^()%!;'.includes(ch)) return null;
      if (/\s/.test(ch)) {
        if (hasContent) {
          tokens.push(current);
          current = '';
          hasContent = false;
        }
        continue;
      }
    }
    current += ch;
    hasContent = true;
  }
  if (inQuotes) return null;
  if (hasContent) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
}

function buildWindowsDirectCustomInvocation(
  template: string,
  ctx: Pick<AgentContext, 'task' | 'agentId' | 'worktree' | 'runId' | 'env'>,
): { command: string; args: string[] } | null {
  const rawTokens = tokenizeWindowsCustomTemplate(template);
  if (!rawTokens) return null;
  const values = placeholderValues(ctx);
  const hasTaskPlaceholder = /\{(?:prompt|task)\}/.test(template);
  const expanded = rawTokens.map((token) =>
    token.replace(/\{(prompt|task|agent|worktree|run)\}/g, (_match, key: string) => values[key as PlaceholderKey] ?? ''),
  );
  if (!hasTaskPlaceholder) expanded.push(ctx.task);
  const [program, ...args] = expanded;
  if (!program) return null;
  const resolved = resolveWindowsCustomProgram(program, ctx.worktree, ctx.env);
  if (!resolved) return null;
  return { command: resolved.command, args: [...resolved.prefixArgs, ...args] };
}

export class CustomCommandAdapter implements AgentAdapter {
  readonly kind = 'custom' as const;
  private readonly template: string;

  constructor(template: string) {
    if (!template.trim()) throw new FleetError('Custom agent command must not be empty.');
    this.template = template;
  }

  async run(ctx: AgentContext): Promise<AdapterOutcome> {
    const values = placeholderValues(ctx);
    const onOutput = (stream: 'stdout' | 'stderr', line: string): void => logOutput(ctx, stream, line);
    const label = `custom agent "${ctx.agentId}"`;
    const hint = 'Check the command in --agent <name>=<command> and make sure it can run from a git worktree.';

    if (process.platform === 'win32') {
      // Prefer direct argv spawning for simple templates: no cmd.exe parsing,
      // exact prompt fidelity, and the agent executable is the process-tree
      // root so timeout cleanup can find its descendants even if it exits early.
      const direct = buildWindowsDirectCustomInvocation(this.template, ctx);
      if (direct) {
        const result = await runProcess({
          command: direct.command,
          args: direct.args,
          cwd: ctx.worktree,
          env: ctx.env,
          shell: false,
          timeoutMs: ctx.timeoutMs,
          onSpawn: ctx.onPid,
          onOutput,
        });
        return outcomeFromProcess(result, ctx, label, hint);
      }
      const command = renderCustomCommand(this.template, ctx);
      const result = await runWindowsCmdLine({
        commandLine: command,
        cwd: ctx.worktree,
        env: { ...ctx.env, ...buildWindowsPlaceholderEnv(values) },
        timeoutMs: ctx.timeoutMs,
        onSpawn: ctx.onPid,
        onOutput,
      });
      return outcomeFromProcess(result, ctx, label, hint);
    }

    const command = renderCustomCommand(this.template, ctx);
    const result = await runProcess({
      command,
      args: [],
      cwd: ctx.worktree,
      env: ctx.env,
      shell: true,
      timeoutMs: ctx.timeoutMs,
      onSpawn: ctx.onPid,
      onOutput,
    });
    return outcomeFromProcess(result, ctx, label, hint);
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
