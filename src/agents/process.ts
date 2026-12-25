import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { FleetError } from '../errors.js';

export type OutputStream = 'stdout' | 'stderr';

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  spawnError?: string;
  durationMs: number;
}

export interface RunProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
  /** Pass args to the child exactly as provided (used for cmd.exe /s /c wrappers). */
  windowsVerbatimArguments?: boolean;
  timeoutMs: number;
  onOutput?: (stream: OutputStream, line: string) => void;
  onSpawn?: (pid: number) => void;
}

const MAX_LINE_BUFFER = 64 * 1024;

interface LineEmitter {
  push(chunk: string): void;
  flush(): void;
}

function createLineEmitter(emit: (line: string) => void): LineEmitter {
  let buffer = '';
  return {
    push(chunk: string): void {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        let line = buffer.slice(0, newline);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        emit(line);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
      if (buffer.length > MAX_LINE_BUFFER) {
        emit(buffer);
        buffer = '';
      }
    },
    flush(): void {
      if (buffer.length > 0) {
        emit(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer);
        buffer = '';
      }
    },
  };
}

function killTree(child: ChildProcess, force: boolean): void {
  const pid = child.pid;
  if (!pid) return;

  if (process.platform === 'win32') {
    // taskkill /T terminates the whole process tree, including shell children.
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000,
      });
    } catch {
      // Fall through to direct kill.
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // Process already exited.
    }
    return;
  }

  const signal: NodeJS.Signals = force ? 'SIGKILL' : 'SIGTERM';
  try {
    // Negative pid targets the detached process group created for this child.
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Process already exited.
    }
  }
}

/**
 * Spawn a child process, line-stream stdout/stderr, enforce a timeout, and
 * terminate the entire process tree on timeout. Never rejects for non-zero
 * exits or spawn errors; callers get a structured ProcessResult instead.
 */
export function runProcess(options: RunProcessOptions): Promise<ProcessResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        shell: options.shell ?? false,
        windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        spawnError: (error as Error).message,
        durationMs: Date.now() - started,
      });
      return;
    }

    const stdout = createLineEmitter((line) => {
      try {
        options.onOutput?.('stdout', line);
      } catch {
        /* output handlers must never crash the runner */
      }
    });
    const stderr = createLineEmitter((line) => {
      try {
        options.onOutput?.('stderr', line);
      } catch {
        /* ignore */
      }
    });

    let finished = false;
    let timedOut = false;
    let spawnError: string | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (finished) return;
      finished = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceTimer) clearTimeout(forceTimer);
      stdout.flush();
      stderr.flush();
      resolve({
        exitCode: code,
        signal,
        timedOut,
        ...(spawnError ? { spawnError } : {}),
        durationMs: Date.now() - started,
      });
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: string) => stderr.push(chunk));

    child.on('error', (error) => {
      spawnError = error.message;
      if (child.pid === undefined) {
        finish(null, null);
      }
    });

    child.on('close', (code, signal) => {
      finish(code, signal);
    });

    try {
      child.stdin?.end();
    } catch {
      /* stdin may already be closed */
    }

    if (child.pid !== undefined) {
      try {
        options.onSpawn?.(child.pid);
      } catch {
        /* ignore */
      }
      timeoutTimer = setTimeout(() => {
        if (finished) return;
        timedOut = true;
        if (process.platform === 'win32') {
          killTree(child, true);
        } else {
          killTree(child, false);
          forceTimer = setTimeout(() => {
            if (!finished) killTree(child, true);
          }, 1500);
          forceTimer.unref();
        }
      }, options.timeoutMs);
    }
  });
}

export interface WindowsCmdOptions {
  commandLine: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  onOutput?: (stream: OutputStream, line: string) => void;
  onSpawn?: (pid: number) => void;
}

/**
 * Run a cmd.exe command line with delayed expansion enabled (`/v:on`).
 *
 * Adapters reference untrusted values through `"!FLEETDECK_ARG_*!"` env
 * variables (encoded with encodeCrtQuotedContent) instead of splicing them
 * into the command string. Delayed expansion happens after cmd.exe has parsed
 * quotes, percent variables and command separators, so newlines, `%VAR%`,
 * quotes, backslashes and metacharacters arrive verbatim in argv. `/s /c` with
 * the outer quote pair is the same invocation shape Node uses for shell:true.
 */
export function runWindowsCmdLine(options: WindowsCmdOptions): Promise<ProcessResult> {
  const comspec = options.env.ComSpec || options.env.COMSPEC || process.env.ComSpec || 'cmd.exe';
  return runProcess({
    command: comspec,
    args: ['/d', '/v:on', '/s', '/c', `"${options.commandLine}"`],
    cwd: options.cwd,
    env: options.env,
    shell: false,
    windowsVerbatimArguments: true,
    timeoutMs: options.timeoutMs,
    onOutput: options.onOutput,
    onSpawn: options.onSpawn,
  });
}

/** Run a shell command string and collect its combined output tail. */
export async function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ exitCode: number | null; timedOut: boolean; durationMs: number; output: string; spawnError?: string }> {
  let output = '';
  const maxCapture = 16 * 1024;
  const append = (chunk: string): void => {
    output = (output + chunk).slice(-maxCapture);
  };
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  // When fleetdeck itself runs under `node --test`, this marker would make nested
  // `node --test` verification commands behave like test-runner children instead of
  // standalone test commands. Never leak it into agent or verification processes.
  delete cleanEnv.NODE_TEST_CONTEXT;
  const result = await runProcess({
    command,
    args: [],
    cwd,
    env: cleanEnv,
    shell: true,
    timeoutMs,
    onOutput: (stream, line) => {
      append(`${stream === 'stderr' ? '[stderr] ' : ''}${line}\n`);
    },
  });
  if (result.spawnError) append(`[spawn error] ${result.spawnError}\n`);
  return {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    output,
    ...(result.spawnError ? { spawnError: result.spawnError } : {}),
  };
}

/** Validate that an executable name is non-empty for custom commands. */
export function assertCommandPresent(command: string): void {
  if (!command.trim()) throw new FleetError('Custom agent command must not be empty.');
}
