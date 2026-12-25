import { rmSync } from 'node:fs';
import { FleetError } from './errors.js';
import { resolveRunId, StateStore } from './state.js';
import type { RunRecord } from './types.js';
import { isProcessAlive, nowIso } from './util.js';
import { WorktreeManager } from './worktree.js';

export interface CleanParams {
  repoRoot: string;
  runId: string;
  /** Also delete logs and saved patches under .fleetdeck/runs/<runId>. */
  purge?: boolean;
  /** Clean even if the run still looks active (use after a killed process). */
  force?: boolean;
  store?: StateStore;
}

export interface CleanRemovedEntry {
  agentId: string;
  worktreeRemoved: boolean;
  branchDeleted: boolean;
}

export interface CleanResult {
  run: RunRecord;
  removed: CleanRemovedEntry[];
  /** True when --purge was requested and logs/diffs were deleted this time. */
  purged: boolean;
  /** True when cleanup was allowed for a run whose owner process is gone. */
  staleRunRecovered: boolean;
}

/**
 * Remove every candidate worktree and fleet branch for a run. Logs, saved
 * patches and the ranked results stay in state by default for audit; pass
 * purge to delete the run's log/diff artifacts as well. Idempotent.
 */
export async function cleanRun(params: CleanParams): Promise<CleanResult> {
  const store = params.store ?? new StateStore(params.repoRoot);
  const loaded = store.load();
  const runId = resolveRunId(loaded, params.runId);
  const run = loaded.runs[runId]!;
  const agentIds = run.agentOrder.length > 0 ? run.agentOrder : Object.keys(run.agents);
  const agents = Object.values(run.agents);
  const inFlight =
    run.status === 'running' || agents.some((agent) => agent.status === 'pending' || agent.status === 'running');

  let staleRunRecovered = false;
  if (inFlight && !params.force) {
    const ownerAlive = run.ownerPid !== undefined && isProcessAlive(run.ownerPid);
    if (ownerAlive || run.ownerPid === undefined) {
      throw new FleetError(
        `Run ${runId} is still in progress${run.ownerPid !== undefined ? ` (pid ${run.ownerPid})` : ''}. ` +
          `Wait for it to finish, or pass --force to remove its worktrees anyway.`,
      );
    }
    staleRunRecovered = true;
  } else if (inFlight && params.force) {
    staleRunRecovered = true;
  }

  const repoRoot = params.repoRoot;
  const manager = new WorktreeManager(repoRoot);
  await manager.prepare();

  const removed: CleanRemovedEntry[] = [];
  for (const agentId of agentIds) {
    const outcome = await manager.remove(runId, agentId);
    removed.push({ agentId, ...outcome });
  }

  let purged = false;
  if (params.purge) {
    const runDir = store.runDir(runId);
    try {
      rmSync(runDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 60 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new FleetError(
        `Could not purge run artifacts at ${runDir}: files are still in use or locked${code ? ` (${code})` : ''}.\n` +
          `Close any process or dashboard viewer reading the logs or patches, then retry "fleetdeck clean ${runId} --purge".\n` +
          'Run state was left unchanged.',
      );
    }
    purged = true;
  }

  const cleanedAt = nowIso();
  const updated = store.update((state) => {
    const record = state.runs[runId];
    if (!record) return;
    record.updatedAt = nowIso();
    record.status = 'cleaned';
    record.cleanedAt = cleanedAt;
    if (params.purge) record.purged = true;
    for (const agentId of agentIds) {
      const agent = record.agents[agentId];
      if (!agent) continue;
      agent.cleaned = true;
      agent.cleanedAt = cleanedAt;
    }
  });

  return {
    run: updated.runs[runId]!,
    removed,
    purged,
    staleRunRecovered,
  };
}
