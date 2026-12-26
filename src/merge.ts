import { existsSync } from 'node:fs';
import path from 'node:path';
import { errorMessage, FleetError } from './errors.js';
import {
  branchExists,
  ensureFleetdeckExcluded,
  git,
  isAncestor,
  mergeWithCommit,
  revListCount,
} from './git.js';
import { withFileLock } from './lock.js';
import { ownEntry, resolveRunId, StateStore } from './state.js';
import type { MergedInfo, RunRecord } from './types.js';
import { nowIso } from './util.js';
import { WorktreeManager, type RemovedWorktree } from './worktree.js';

export interface MergeParams {
  repoRoot: string;
  runId: string;
  agentId: string;
  store?: StateStore;
}

export interface MergeResult {
  run: RunRecord;
  mergeCommit: string;
  cleanup: RemovedWorktree;
  cleanupWarning?: string;
}

/**
 * Merge the chosen agent branch into the repository's current branch with a
 * real merge commit, then remove the chosen worktree and delete its branch.
 *
 * A repo-level merge lock serializes concurrent `merge` processes: losers wait,
 * re-read state, and receive the clean "already merged" guard error instead of
 * racing git. A dirty or mid-merge worktree is refused before git merge runs;
 * conflicts are aborted so main is never left dirty or with MERGE_HEAD behind.
 */
export async function mergeRun(params: MergeParams): Promise<MergeResult> {
  const repoRoot = path.resolve(params.repoRoot);
  const store = params.store ?? new StateStore(repoRoot);
  if (!store.hasState()) {
    // Fail fast without creating .fleetdeck for an unknown run on an empty repo.
    resolveRunId(store.load(), params.runId);
  }
  const lockPath = path.join(store.fleetDir, 'merge.lock');
  return withFileLock(lockPath, { label: 'merge', timeoutMs: 30_000, staleMs: 30_000 }, async () => {
    return mergeRunLocked(repoRoot, store, params);
  });
}

async function mergeRunLocked(repoRoot: string, store: StateStore, params: MergeParams): Promise<MergeResult> {
  // Re-read state only after the merge lock is held; another process may have
  // merged this run while we waited.
  const loaded = store.load();
  const runId = resolveRunId(loaded, params.runId);
  const run = loaded.runs[runId]!;

  const agents = run.agentOrder
    .map((id) => run.agents[id])
    .filter((agent): agent is NonNullable<typeof agent> => Boolean(agent));
  const inFlight =
    run.status === 'running' || agents.some((agent) => agent.status === 'pending' || agent.status === 'running');
  if (inFlight) {
    throw new FleetError(`Run ${runId} is still in progress. Wait for all agents to finish before merging.`);
  }
  if (run.status === 'cleaned' || run.cleanedAt) {
    throw new FleetError(
      `Run ${runId} has been cleaned; its worktrees and fleet branches are gone. Start a new run to merge.`,
    );
  }
  const agentId = params.agentId.trim();
  const agent = ownEntry(run.agents, agentId);
  if (!agent) {
    const choices = run.agentOrder.join(', ');
    throw new FleetError(`Unknown agent "${agentId}" for run ${runId}. Available agents: ${choices}`);
  }
  if (run.merged) {
    if (run.merged.agentId === agentId || agent.merged) {
      throw new FleetError(
        `Run ${runId} already merged agent "${run.merged.agentId}" at ${run.merged.commit.slice(0, 7)}. Nothing to do.`,
      );
    }
    throw new FleetError(
      `Run ${runId} already merged agent "${run.merged.agentId}" at ${run.merged.commit.slice(0, 7)}. ` +
        `Only one candidate can be merged per run; start a new run to try another.`,
    );
  }
  if (agent.merged) {
    throw new FleetError(`Agent "${agentId}" from run ${runId} has already been merged.`);
  }
  if (agent.cleaned) {
    throw new FleetError(
      `Agent "${agentId}" from run ${runId} has already been cleaned; its branch no longer exists.`,
    );
  }

  const branch = agent.branch;
  if (!(await branchExists(repoRoot, branch))) {
    throw new FleetError(`Branch ${branch} not found. It may have been merged or cleaned already.`);
  }

  const commitsAhead = await revListCount(repoRoot, `${run.baseCommit}..${branch}`);
  if (commitsAhead === 0) {
    throw new FleetError(
      `Agent "${agentId}" has no changes to merge (branch ${branch} has no commits beyond the base).`,
    );
  }
  const headBefore = await git(['rev-parse', 'HEAD'], repoRoot, { allowFail: true });
  if (headBefore.exitCode !== 0) {
    throw new FleetError(
      'Could not read the current HEAD of the repository. Make sure the repository has a valid checked-out branch and retry.',
    );
  }
  const beforeHead = headBefore.stdout.trim();
  if (await isAncestor(repoRoot, branch, 'HEAD')) {
    throw new FleetError(
      `Branch ${branch} is already contained in the current branch (${beforeHead.slice(0, 7)}). Nothing to merge.`,
    );
  }

  await ensureFleetdeckExcluded(repoRoot);

  // Pre-validate: do not start a fleetdeck merge on top of another merge.
  const pendingMerge = await git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], repoRoot, { allowFail: true });
  if (pendingMerge.exitCode === 0) {
    throw new FleetError(
      'Repository has an unfinished merge in progress. Complete it or abort it with "git merge --abort" before merging an agent.',
    );
  }

  const status = await git(['status', '--porcelain', '--untracked-files=normal'], repoRoot, { allowFail: true });
  if (status.exitCode !== 0) {
    throw new FleetError(
      'Could not inspect the main worktree status before merging. Check for another git command holding repository locks, then retry.',
    );
  }
  if (status.stdout.trim()) {
    const dirty = status.stdout
      .trim()
      .split(/\r?\n/)
      .slice(0, 8)
      .map((line) => `  ${line}`)
      .join('\n');
    const more = status.stdout.trim().split(/\r?\n/).length > 8 ? '\n  …' : '';
    throw new FleetError(
      `Main worktree has uncommitted changes:\n${dirty}${more}\n` +
        `Commit or stash them before merging agent "${agentId}". No files were changed.`,
    );
  }

  const message = `fleetdeck: merge ${agentId} from run ${runId}`;
  const merge = await mergeWithCommit(repoRoot, branch, message);
  if (!merge.ok) {
    const isConflict = merge.conflicts.length > 0 || /\bCONFLICT\b/.test(merge.detail);
    if (isConflict) {
      const conflictText =
        merge.conflicts.length > 0
          ? `\nConflicting files:\n${merge.conflicts.map((file) => `  ${file}`).join('\n')}`
          : '';
      const abortText = merge.aborted
        ? 'The merge was aborted; your main worktree is unchanged.'
        : 'Automatic merge abort did not complete cleanly; inspect "git status" before continuing.';
      throw new FleetError(`Merge failed for agent "${agentId}":\n${merge.detail}${conflictText}\n${abortText}`);
    }
    const resolutionText = merge.aborted
      ? 'The merge was aborted; your main worktree is unchanged.'
      : 'No merge commit was created; inspect "git status" before continuing.';
    throw new FleetError(
      `Merge failed for agent "${agentId}": could not apply branch ${branch}.\n${resolutionText}\n` +
        'Another git command, a lock file, or a repository hook may be blocking the merge. Resolve it and retry.',
    );
  }

  const manager = new WorktreeManager(repoRoot);
  let cleanup: RemovedWorktree = { worktreeRemoved: false, branchDeleted: false };
  let cleanupWarning: string | undefined;
  try {
    cleanup = await manager.remove(runId, agentId);
    // A worktree directory that was already deleted by hand needs no removal:
    // what matters is that no worktree or branch remains after cleanup.
    const worktreeGone = cleanup.worktreeRemoved || !existsSync(manager.worktreePath(runId, agentId));
    const branchGone = cleanup.branchDeleted || !(await branchExists(repoRoot, branch));
    cleanup = { worktreeRemoved: worktreeGone, branchDeleted: branchGone };
    if (!worktreeGone || !branchGone) {
      const parts: string[] = [];
      if (!worktreeGone) parts.push('worktree');
      if (!branchGone) parts.push('branch');
      cleanupWarning = `Merge succeeded, but cleanup could not remove the ${parts.join(' and ')}. Run "fleetdeck clean ${runId}" to finish cleanup.`;
    }
  } catch (error) {
    cleanupWarning = `Merge succeeded, but cleanup failed: ${errorMessage(error)}. Run "fleetdeck clean ${runId}" to finish cleanup.`;
  }

  const mergedAt = nowIso();
  const mergedInfo: MergedInfo = {
    agentId,
    commit: merge.commit,
    branch,
    mergedAt,
    worktreeRemoved: cleanup.worktreeRemoved,
    branchDeleted: cleanup.branchDeleted,
    ...(cleanupWarning ? { cleanupWarning } : {}),
  };

  const updated = store.update((state) => {
    const record = state.runs[runId];
    if (!record) return;
    record.updatedAt = nowIso();
    record.status = 'merged';
    record.merged = mergedInfo;
    const recordAgent = record.agents[agentId];
    if (recordAgent) {
      recordAgent.merged = true;
      recordAgent.mergedAt = mergedAt;
      if (cleanup.worktreeRemoved && cleanup.branchDeleted) {
        recordAgent.cleaned = true;
        recordAgent.cleanedAt = mergedAt;
      }
    }
  });

  const finalRun = updated.runs[runId];
  if (!finalRun) {
    throw new FleetError(
      `Merge commit ${merge.commit.slice(0, 7)} was created, but run ${runId} disappeared from state.json. ` +
        'Inspect "git log -1" and .fleetdeck/state.json.',
    );
  }
  return {
    run: finalRun,
    mergeCommit: merge.commit,
    cleanup,
    ...(cleanupWarning ? { cleanupWarning } : {}),
  };
}
