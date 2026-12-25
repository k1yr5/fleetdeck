import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunRecord } from '../src/types.js';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const cliPath = path.join(projectRoot, 'dist', 'src', 'cli.js');
export const demoRepoDir = path.join(projectRoot, 'examples', 'demo-repo');

function tempBase(): string {
  const configured = process.env.FLEETDECK_TEST_TMP;
  const base = configured && configured.trim() ? configured : os.tmpdir();
  mkdirSync(base, { recursive: true });
  return base;
}

export function makeTempDir(prefix: string): string {
  return realpathSync.native(mkdtempSync(path.join(tempBase(), `fleetdeck-${prefix}-`)));
}

export function cleanupDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 60 });
  } catch {
    /* best-effort cleanup for temp fixtures */
  }
}

export interface FixtureRepo {
  dir: string;
  baseCommit: string;
  cleanup(): void;
}

export function gitSync(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Initialize a git repo with a deterministic local identity and clean line endings. */
export function initGitRepo(dir: string, message = 'initial commit'): string {
  gitSync(['init', '-b', 'main'], dir);
  gitSync(['config', 'user.name', 'Fleetdeck Test'], dir);
  gitSync(['config', 'user.email', 'fleetdeck-test@example.com'], dir);
  gitSync(['config', 'commit.gpgsign', 'false'], dir);
  gitSync(['config', 'core.autocrlf', 'false'], dir);
  gitSync(['add', '-A'], dir);
  gitSync(['commit', '-m', message], dir);
  return gitSync(['rev-parse', 'HEAD'], dir);
}

/** Create a temp git repo from a map of relative file paths -> UTF-8 contents. */
export function repoFromFiles(prefix: string, files: Record<string, string>, message = 'initial commit'): FixtureRepo {
  const dir = realpathSync.native(mkdtempSync(path.join(tempBase(), `fleetdeck-${prefix}-`)));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(dir, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  const baseCommit = initGitRepo(dir, message);
  return { dir, baseCommit, cleanup: () => cleanupDir(dir) };
}

/** Copy examples/demo-repo into a fresh temp git repo (tests never mutate the example). */
export function demoRepo(prefix = 'demo'): FixtureRepo {
  const parent = realpathSync.native(mkdtempSync(path.join(tempBase(), `fleetdeck-${prefix}-`)));
  const dir = path.join(parent, 'repo');
  cpSync(demoRepoDir, dir, { recursive: true });
  const baseCommit = initGitRepo(dir, 'initial demo repo');
  return { dir, baseCommit, cleanup: () => cleanupDir(parent) };
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Spawn the compiled CLI in a child process with deterministic sim timing. */
export function runCli(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): CliResult {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
    env: {
      ...process.env,
      FLEETDECK_SIM_DELAY_MS: '0',
      NO_COLOR: '1',
      ...options.env,
    },
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Async CLI runner for concurrency tests (spawns several processes in parallel). */
export function runCliAsync(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        FLEETDECK_SIM_DELAY_MS: '0',
        NO_COLOR: '1',
        ...options.env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      reject(new Error(`CLI timed out after ${options.timeoutMs ?? 120_000}ms: fleetdeck ${args.join(' ')}`));
    }, options.timeoutMs ?? 120_000);
    timer.unref?.();
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

export function parseJsonOutput<T>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export type { RunRecord };
