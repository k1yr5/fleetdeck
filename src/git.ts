import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FleetError } from './errors.js';
import type { DiffStat } from './types.js';
import { atomicWriteFileSync } from './util.js';

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface GitOptions {
  /** Return the result on a non-zero exit instead of throwing. */
  allowFail?: boolean;
}

const MAX_BUFFER = 64 * 1024 * 1024;

export function git(args: string[], cwd: string, options: GitOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: MAX_BUFFER,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout, stderr) => {
        const out = stdout ?? '';
        const err = stderr ?? '';
        let code = 0;
        if (error) {
          const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
          code = typeof rawCode === 'number' ? rawCode : 127;
        }
        if (error && !options.allowFail) {
          const detail = (err || out || (error as Error).message).trim();
          reject(new FleetError(`git ${args[0] ?? ''} failed${detail ? `: ${detail}` : ''}`));
          return;
        }
        resolve({ stdout: out, stderr: err, exitCode: code });
      },
    );
  });
}

export interface RepoInfo {
  repoRoot: string;
  headCommit: string;
}

/**
 * Validate that `dir` is inside a git working tree with at least one commit,
 * and return its top-level worktree root and HEAD commit.
 */
export async function resolveRepo(dir: string): Promise<RepoInfo> {
  const abs = path.resolve(dir);
  if (!existsSync(abs)) {
    throw new FleetError(`Directory does not exist: ${abs}`);
  }
  let isDir = false;
  try {
    isDir = statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new FleetError(`Not a directory: ${abs}`);
  }

  const inside = await git(['rev-parse', '--is-inside-work-tree'], abs, { allowFail: true });
  if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
    throw new FleetError(
      `Not a git repository: ${abs}\n` +
        `fleetdeck needs a git repository with at least one commit. Run "git init && git add -A && git commit -m init" first, or pass --dir <repo>.`,
    );
  }

  const top = await git(['rev-parse', '--show-toplevel'], abs);
  const repoRoot = path.resolve(top.stdout.trim());
  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'], repoRoot, { allowFail: true });
  if (head.exitCode !== 0) {
    throw new FleetError(
      `Repository has no commits yet: ${repoRoot}\nCreate an initial commit before running fleetdeck.`,
    );
  }

  return { repoRoot, headCommit: head.stdout.trim() };
}

export async function resolveCommit(repoRoot: string, ref: string): Promise<string> {
  const result = await git(['rev-parse', '--verify', `${ref}^{commit}`], repoRoot, { allowFail: true });
  if (result.exitCode !== 0) {
    throw new FleetError(
      `Base ref not found: ${ref}. Pass a branch, tag or commit that exists with --base <ref>.`,
    );
  }
  return result.stdout.trim();
}

export async function currentBranch(repoRoot: string): Promise<string | undefined> {
  const result = await git(['symbolic-ref', '--short', '-q', 'HEAD'], repoRoot, { allowFail: true });
  const branch = result.stdout.trim();
  return result.exitCode === 0 && branch ? branch : undefined;
}

/**
 * Make sure `.fleetdeck/` is ignored locally via .git/info/exclude so the state
 * directory, logs and nested worktrees never dirty `git status` in the repo.
 */
export async function ensureFleetdeckExcluded(repoRoot: string): Promise<void> {
  const common = await git(['rev-parse', '--git-common-dir'], repoRoot, { allowFail: true });
  if (common.exitCode !== 0) return;
  const raw = common.stdout.trim();
  if (!raw) return;
  const commonDir = path.resolve(repoRoot, raw);
  const infoDir = path.join(commonDir, 'info');
  const excludeFile = path.join(infoDir, 'exclude');
  let content = '';
  try {
    content = readFileSync(excludeFile, 'utf8');
  } catch {
    content = '';
  }
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes('.fleetdeck/') || lines.includes('.fleetdeck')) return;
  mkdirSync(infoDir, { recursive: true });
  const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  writeFileSync(excludeFile, `${content}${prefix}.fleetdeck/\n`, 'utf8');
}

async function identityArgs(cwd: string): Promise<string[]> {
  const args: string[] = [];
  const name = await git(['config', '--get', 'user.name'], cwd, { allowFail: true });
  const email = await git(['config', '--get', 'user.email'], cwd, { allowFail: true });
  if (name.exitCode !== 0 || !name.stdout.trim()) {
    args.push('-c', 'user.name=Fleetdeck');
  }
  if (email.exitCode !== 0 || !email.stdout.trim()) {
    args.push('-c', 'user.email=fleetdeck@localhost');
  }
  return args;
}

export async function headOf(cwd: string): Promise<string> {
  const result = await git(['rev-parse', 'HEAD'], cwd);
  return result.stdout.trim();
}

export interface SnapshotResult {
  commit: string;
  /** True when fleetdeck created a commit; false when the tree was already clean. */
  created: boolean;
}

/**
 * Stage and commit anything the agent left in its worktree. Agents that already
 * committed their own work leave a clean tree and keep their commits untouched.
 */
export async function snapshotCommit(worktree: string, message: string): Promise<SnapshotResult> {
  const status = await git(['status', '--porcelain'], worktree);
  if (!status.stdout.trim()) {
    return { commit: await headOf(worktree), created: false };
  }

  await git(['add', '-A'], worktree);
  const staged = await git(['diff', '--cached', '--quiet'], worktree, { allowFail: true });
  if (staged.exitCode === 0) {
    // Only ignored or otherwise non-committable files changed.
    return { commit: await headOf(worktree), created: false };
  }
  if (staged.exitCode !== 1) {
    const detail = (staged.stderr || staged.stdout).trim();
    throw new FleetError(`Could not inspect staged changes in ${worktree}${detail ? `: ${detail}` : ''}`);
  }

  const identity = await identityArgs(worktree);
  await git([...identity, 'commit', '--no-verify', '-m', message], worktree);
  return { commit: await headOf(worktree), created: true };
}

export interface CollectedDiff {
  diff: DiffStat;
  patch: string;
}

/** Parse `git diff --numstat -z` output into totals. */
export function parseNumstatZ(output: string): { added: number; deleted: number; binaryFiles: number } {
  let added = 0;
  let deleted = 0;
  let binaryFiles = 0;
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(token);
    if (!match) continue;
    const [, addRaw, delRaw, maybePath] = match;
    if (addRaw === '-' || delRaw === '-') {
      binaryFiles += 1;
    } else {
      added += Number.parseInt(addRaw ?? '0', 10);
      deleted += Number.parseInt(delRaw ?? '0', 10);
    }
    // Rename/copy records in -z numstat look like "a\td\t\0old\0new\0".
    if (maybePath === '' && i + 2 < tokens.length) {
      i += 2;
    }
  }
  return { added, deleted, binaryFiles };
}

export function buildDiffStat(files: string[], numstat: { added: number; deleted: number; binaryFiles: number }): DiffStat {
  return {
    files,
    filesChanged: files.length,
    added: numstat.added,
    deleted: numstat.deleted,
    changedLines: numstat.added + numstat.deleted,
    binaryFiles: numstat.binaryFiles,
  };
}

/** Collect the full diff and patch for a commit range. */
export async function collectDiff(repoRoot: string, baseCommit: string, tipCommit: string): Promise<CollectedDiff> {
  const range = `${baseCommit}..${tipCommit}`;
  const names = await git(['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', range], repoRoot, {
    allowFail: true,
  });
  const numstat = await git(['diff', '--numstat', '-z', range], repoRoot, { allowFail: true });
  const patchRes = await git(
    ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', range],
    repoRoot,
    { allowFail: true },
  );
  if (names.exitCode !== 0 || numstat.exitCode !== 0 || patchRes.exitCode !== 0) {
    const detail = (patchRes.stderr || names.stderr || numstat.stderr || '').trim();
    throw new FleetError(`Could not read diff for ${tipCommit.slice(0, 7)}${detail ? `: ${detail}` : ''}`);
  }
  const files = names.stdout
    .split('\0')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return {
    diff: buildDiffStat(files, parseNumstatZ(numstat.stdout)),
    patch: patchRes.stdout,
  };
}

export async function savePatch(file: string, patch: string): Promise<void> {
  atomicWriteFileSync(file, patch);
}

export async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  const result = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], repoRoot, {
    allowFail: true,
  });
  return result.exitCode === 0;
}

export async function deleteBranch(repoRoot: string, branch: string): Promise<boolean> {
  const existed = await branchExists(repoRoot, branch);
  if (!existed) return false;
  const result = await git(['branch', '-D', branch], repoRoot, { allowFail: true });
  return result.exitCode === 0;
}

/**
 * Force-remove a registered worktree. Falls back to pruning + directory removal
 * if git refuses (e.g. stale registration or files locked by an exited process).
 */
export async function removeWorktree(repoRoot: string, worktreePath: string): Promise<boolean> {
  const fleetRunsDir = path.resolve(repoRoot, '.fleetdeck', 'runs');
  const target = path.resolve(worktreePath);
  const rel = path.relative(fleetRunsDir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new FleetError(`Refusing to remove worktree outside ${fleetRunsDir}: ${worktreePath}`);
  }

  const existed = existsSync(target);
  if (existed) {
    await git(['worktree', 'remove', '--force', '--force', target], repoRoot, {
      allowFail: true,
    });
    if (existsSync(target)) {
      // Fallback for stale registrations, partially removed worktrees, or a
      // directory git refuses to delete. Retry briefly; a live process with its
      // cwd inside the worktree (Windows lock) can still block removal.
      let lastError: unknown;
      for (let attempt = 0; attempt < 3 && existsSync(target); attempt++) {
        try {
          rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
          lastError = undefined;
        } catch (error) {
          lastError = error;
        }
        if (existsSync(target) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
        }
      }
      if (existsSync(target)) {
        const code = (lastError as NodeJS.ErrnoException | undefined)?.code;
        const locked = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY';
        throw new FleetError(
          `Could not remove worktree at ${target}: the directory is still present and may be in use or locked${code ? ` (${code})` : ''}.\n` +
            (locked
              ? 'Close any live agent, terminal, editor, browser or dashboard viewer using it (or wait for/kill the owning process), then retry "fleetdeck clean --force".'
              : 'Check permissions on the directory, then retry "fleetdeck clean --force".') +
            '\nRun state was left unchanged.',
        );
      }
    }
    await git(['worktree', 'prune'], repoRoot, { allowFail: true });
  } else {
    await git(['worktree', 'prune'], repoRoot, { allowFail: true });
  }
  return existed && !existsSync(target);
}

export async function pruneWorktrees(repoRoot: string): Promise<void> {
  await git(['worktree', 'prune'], repoRoot, { allowFail: true });
}

export async function isAncestor(repoRoot: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await git(['merge-base', '--is-ancestor', ancestor, descendant], repoRoot, { allowFail: true });
  return result.exitCode === 0;
}

export async function revListCount(repoRoot: string, range: string): Promise<number> {
  const result = await git(['rev-list', '--count', range], repoRoot, { allowFail: true });
  if (result.exitCode !== 0) return 0;
  const count = Number.parseInt(result.stdout.trim(), 10);
  return Number.isFinite(count) ? count : 0;
}

export async function mergeWithCommit(
  repoRoot: string,
  branch: string,
  message: string,
): Promise<{ ok: true; commit: string } | { ok: false; detail: string; conflicts: string[]; aborted: boolean }> {
  const identity = await identityArgs(repoRoot);
  const merged = await git([...identity, 'merge', '--no-ff', '--no-edit', '-m', message, branch], repoRoot, {
    allowFail: true,
  });
  if (merged.exitCode === 0) {
    const commit = await headOf(repoRoot);
    return { ok: true, commit };
  }

  const conflictsRes = await git(['diff', '--name-only', '--diff-filter=U'], repoRoot, { allowFail: true });
  const conflicts = conflictsRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const detail = (merged.stderr || merged.stdout || 'git merge failed').trim();
  let aborted = false;
  const hasMergeHead = async (): Promise<boolean> => {
    const result = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], repoRoot, { allowFail: true });
    return result.exitCode === 0;
  };
  if (await hasMergeHead()) {
    // Only abort a merge that actually started; if no MERGE_HEAD exists there
    // is nothing owned by this git invocation to abort.
    const abort = await git(['merge', '--abort'], repoRoot, { allowFail: true });
    aborted = abort.exitCode === 0 && !(await hasMergeHead());
    if (!aborted) {
      // Fallback when `merge --abort` refuses (e.g. transient lock): reset --merge
      // restores the pre-merge index/worktree; a second abort clears MERGE_HEAD if needed.
      const reset = await git(['reset', '--merge', 'ORIG_HEAD'], repoRoot, { allowFail: true });
      if (reset.exitCode === 0) {
        if (!(await hasMergeHead())) {
          aborted = true;
        } else {
          const retry = await git(['merge', '--abort'], repoRoot, { allowFail: true });
          aborted = retry.exitCode === 0 && !(await hasMergeHead());
        }
      }
    }
  }
  return { ok: false, detail, conflicts, aborted };
}
