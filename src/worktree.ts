import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { FleetError } from './errors.js';
import { branchExists, deleteBranch, ensureFleetdeckExcluded, git, pruneWorktrees, removeWorktree } from './git.js';
import { withFileLock } from './lock.js';
import { validateAgentId } from './util.js';

export interface CreatedWorktree {
  worktree: string;
  branch: string;
}

export interface RemovedWorktree {
  worktreeRemoved: boolean;
  branchDeleted: boolean;
}

/**
 * One git worktree + branch per agent, stored under
 * `<repo>/.fleetdeck/runs/<runId>/<agentId>` on `fleet/<runId>/<agentId>`.
 */
export class WorktreeManager {
  readonly repoRoot: string;

  constructor(repoRoot: string) {
    this.repoRoot = path.resolve(repoRoot);
  }

  worktreePath(runId: string, agentId: string): string {
    return path.join(this.repoRoot, '.fleetdeck', 'runs', runId, agentId);
  }

  branchName(runId: string, agentId: string): string {
    return `fleet/${runId}/${agentId}`;
  }

  /** Make sure .fleetdeck is excluded locally and stale registrations are pruned. */
  async prepare(): Promise<void> {
    await ensureFleetdeckExcluded(this.repoRoot);
    await pruneWorktrees(this.repoRoot);
  }

  private lockFile(): string {
    return path.join(this.repoRoot, '.fleetdeck', 'worktree.lock');
  }

  private lockOptions(): { label: string; timeoutMs: number; staleMs: number } {
    return { label: 'worktree', timeoutMs: 60_000, staleMs: 30_000 };
  }

  /**
   * Create the worktree from an exact commit so every candidate starts from
   * identical code even if the main checkout is dirty or moves during the run.
   * Serialized across processes with a repo-level worktree lock so concurrent
   * runs never race on git's ref/worktree metadata.
   */
  async create(runId: string, agentId: string, baseCommit: string): Promise<CreatedWorktree> {
    validateAgentId(agentId);
    return withFileLock(this.lockFile(), this.lockOptions(), async () => {
      await this.prepare();

      const worktree = path.resolve(this.worktreePath(runId, agentId));
      const branch = this.branchName(runId, agentId);
      if (existsSync(worktree)) {
        throw new FleetError(`Worktree path already exists: ${worktree}`);
      }
      // Never reuse or roll back a branch this call did not create: a stale
      // fleet/<runId>/<agentId> branch may hold work from an earlier run.
      if (await branchExists(this.repoRoot, branch)) {
        throw new FleetError(
          `Could not create worktree for agent "${agentId}": branch ${branch} already exists. ` +
            `Delete it or start a new run; existing branch work was left untouched.`,
        );
      }
      mkdirSync(path.dirname(worktree), { recursive: true });

      const result = await git(['worktree', 'add', '-b', branch, worktree, baseCommit], this.repoRoot, {
        allowFail: true,
      });
      if (result.exitCode !== 0) {
        // Roll back only a branch this failed call actually created at baseCommit.
        await git(['worktree', 'prune'], this.repoRoot, { allowFail: true });
        const tip = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], this.repoRoot, {
          allowFail: true,
        });
        const expected = await git(['rev-parse', '--verify', '--quiet', `${baseCommit}^{commit}`], this.repoRoot, {
          allowFail: true,
        });
        const errorText = result.stderr || result.stdout;
        const branchAlreadyExisted = /branch named .* already exists|already exists/i.test(errorText);
        if (
          !branchAlreadyExisted &&
          tip.exitCode === 0 &&
          expected.exitCode === 0 &&
          tip.stdout.trim() === expected.stdout.trim()
        ) {
          await deleteBranch(this.repoRoot, branch);
        }
        const detail = (result.stderr || result.stdout).trim() || 'git worktree add failed';
        throw new FleetError(`Could not create worktree for agent "${agentId}": ${detail}`);
      }
      return { worktree, branch };
    });
  }

  /** Force-remove the agent worktree and delete its branch. Safe to call when already gone. */
  async remove(runId: string, agentId: string): Promise<RemovedWorktree> {
    validateAgentId(agentId);
    return withFileLock(this.lockFile(), this.lockOptions(), async () => {
      const worktree = this.worktreePath(runId, agentId);
      const branch = this.branchName(runId, agentId);
      const worktreeRemoved = await removeWorktree(this.repoRoot, worktree);
      const branchDeleted = await deleteBranch(this.repoRoot, branch);
      return { worktreeRemoved, branchDeleted };
    });
  }
}
