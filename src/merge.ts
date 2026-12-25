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
import { resolveRunId, StateStore } from './state.js';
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
 * Refuses to start on a dirty main worktree; on conflict aborts the merge so
 * the repo is never left with a half-merged index or MERGE_HEAD.
 */
export async function mergeRun(params: MergeParams): Promise<MergeResult> {
  const store = params.store ?? new StateStore(params.repoRoot);
  const loaded = store.load();
  const runId = resolveRunId(loaded, params.runId);
  const run = loaded.runs[runId]!;

  const agents = run.agentOrder.map((id) => run.agents[id]).filter((agent): agent is NonNullable<typeof agent> => Boolean(agent));
  const inFlight = run.status === 'running' || agents.some((agent) => agent.status === 'pending' || agent.status === 'running');
  if (inFlight) {
    throw new FleetError(`Run ${runId} is still in progress. Wait for all agents to finish before merging.`);
  }
  if (run.status === 'cleaned' || run.cleanedAt) {
    throw new FleetError(`Run ${runId} has been cleaned; its worktrees and fleet branches are gone. Start a new run to merge.`);
  }
  if (run.merged) {
    throw new FleetError(
      `Run ${runId} already merged agent "${run.merged.agentId}" at ${run.merged.commit.slice(0, 7)}. ` +
        `Only one candidate can be merged per run; start a new run to try another.`,
    );
  }

  const agentId = params.agentId.trim();
  const agent = run.agents[agentId];
  if (!agent) {
    const choices = run.agentOrder.join(', ');
    throw new FleetError(`Unknown agent "${agentId}" for run ${runId}. Available agents: ${choices}`);
  }
  if (agent.merged) {
    throw new FleetError(`Agent "${agentId}" from run ${runId} has already been merged.`);
  }
  if (agent.cleaned) {
    throw new FleetError(`Agent "${agentId}" from run ${runId} has already been cleaned; its branch no longer exists.`);
  }

  const repoRoot = path.resolve(params.repoRoot);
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
  const headBefore = await git(['rev-parse', 'HEAD'], repoRoot);
  if (await isAncestor(repoRoot, branch, 'HEAD')) {
    throw new FleetError(
      `Branch ${branch} is already contained in the current branch (${headBefore.stdout.trim().slice(0, 7)}). Nothing to merge.`,
    );
  }

  await ensureFleetdeckExcluded(repoRoot);
  const status = await git(['status', '--porcelain', '--untracked-files=normal'], repoRoot);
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
    const conflictText = merge.conflicts.length > 0 ? `\nConflicting files:\n${merge.conflicts.map((f) => `  ${f}`).join('\n')}` : '';
    const abortText = merge.aborted
      ? 'The merge was aborted; your main worktree is unchanged.'
      : 'Automatic merge abort did not complete cleanly; inspect "git status" before continuing.';
    throw new FleetError(`Merge failed for agent "${agentId}":\n${merge.detail}${conflictText}\n${abortText}`);
  }

  const manager = new WorktreeManager(repoRoot);
  let cleanup: RemovedWorktree = { worktreeRemoved: false, branchDeleted: false };
  let cleanupWarning: string | undefined;
  try {
    cleanup = await manager.remove(runId, agentId);
    if (!cleanup.worktreeRemoved || !cleanup.branchDeleted) {
      const parts: string[] = [];
      if (!cleanup.worktreeRemoved) parts.push('worktree');
      if (!cleanup.branchDeleted) parts.push('branch');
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

  return {
    run: updated.runs[runId]!,
    mergeCommit: merge.commit,
    cleanup,
    ...(cleanupWarning ? { cleanupWarning } : {}),
  };
}
