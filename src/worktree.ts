import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { FleetError } from './errors.js';
import { deleteBranch, ensureFleetdeckExcluded, git, pruneWorktrees, removeWorktree } from './git.js';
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

  /**
   * Create the worktree from an exact commit so every candidate starts from
   * identical code even if the main checkout is dirty or moves during the run.
   */
  async create(runId: string, agentId: string, baseCommit: string): Promise<CreatedWorktree> {
    validateAgentId(agentId);
    await this.prepare();

    const worktree = path.resolve(this.worktreePath(runId, agentId));
    const branch = this.branchName(runId, agentId);
    if (existsSync(worktree)) {
      throw new FleetError(`Worktree path already exists: ${worktree}`);
    }
    mkdirSync(path.dirname(worktree), { recursive: true });

    const result = await git(['worktree', 'add', '-b', branch, worktree, baseCommit], this.repoRoot, {
      allowFail: true,
    });
    if (result.exitCode !== 0) {
      // Roll back a partially created branch (or registration) without touching main.
      await git(['worktree', 'prune'], this.repoRoot, { allowFail: true });
      await deleteBranch(this.repoRoot, branch);
      const detail = (result.stderr || result.stdout).trim() || 'git worktree add failed';
      throw new FleetError(`Could not create worktree for agent "${agentId}": ${detail}`);
    }
    return { worktree, branch };
  }

  /** Force-remove the agent worktree and delete its branch. Safe to call when already gone. */
  async remove(runId: string, agentId: string): Promise<RemovedWorktree> {
    validateAgentId(agentId);
    const worktree = this.worktreePath(runId, agentId);
    const branch = this.branchName(runId, agentId);
    const worktreeRemoved = await removeWorktree(this.repoRoot, worktree);
    const branchDeleted = await deleteBranch(this.repoRoot, branch);
    return { worktreeRemoved, branchDeleted };
  }
}
