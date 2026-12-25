import path from 'node:path';
import { AgentLogger } from './agents/logger.js';
import { createAdapter, resolveAgentSpecs, type AgentContext, type AdapterOutcome } from './agents/index.js';
import { errorMessage, FleetError } from './errors.js';
import {
  collectDiff,
  currentBranch,
  ensureFleetdeckExcluded,
  resolveCommit,
  resolveRepo,
  savePatch,
  snapshotCommit,
} from './git.js';
import { judgeRun } from './judge.js';
import { StateStore } from './state.js';
import type { AgentRun, AgentStatus, DiffStat, ResolvedAgentSpec, RunRecord } from './types.js';
import { firstLine, nowIso, truncate } from './util.js';
import { WorktreeManager } from './worktree.js';

export type RunProgressEvent =
  | { type: 'run-created'; runId: string; repoRoot: string; agents: string[] }
  | { type: 'agent-finished'; runId: string; agentId: string; status: AgentStatus; elapsedMs: number; error?: string }
  | { type: 'judging'; runId: string }
  | { type: 'judged'; runId: string; winner: string | null };

export interface RunFleetParams {
  task: string;
  /** Repository directory (defaults to cwd / params.cwd). */
  dir?: string;
  cwd?: string;
  /** Agent ids in display order; resolved against customAgents and built-ins. */
  agents: string[];
  /** Map of agent id -> shell command template, e.g. { reviewer: 'my-agent {prompt}' }. */
  customAgents?: Record<string, string>;
  baseRef?: string;
  verifyCommand?: string;
  lintCommand?: string;
  /** Per-agent timeout in milliseconds (default 15 minutes). */
  timeoutMs?: number;
  /** Per-candidate verification timeout used by the automatic judge (default 5 minutes). */
  verifyTimeoutMs?: number;
  /** Judge automatically after agents finish (default true). */
  autoJudge?: boolean;
  /** Extra environment variables merged into the child environment. */
  env?: NodeJS.ProcessEnv;
  onProgress?: (event: RunProgressEvent) => void;
}

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_VERIFY_TIMEOUT_MS = 5 * 60 * 1000;

function emptyDiff(): DiffStat {
  return { files: [], filesChanged: 0, added: 0, deleted: 0, changedLines: 0, binaryFiles: 0 };
}

function validatePositiveMs(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new FleetError(`${label} must be a positive number of milliseconds.`);
  }
  return Math.round(value);
}

function cleanCommand(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Run every agent on the same task in parallel, each in its own worktree and
 * branch. Agents leave their work in snapshot commits so judging and merging
 * operate on immutable commits even if an agent forgot to commit.
 */
export async function runFleet(params: RunFleetParams): Promise<RunRecord> {
  const task = params.task.trim();
  if (!task) throw new FleetError('Task must not be empty. Example: fleetdeck run "Fix the failing tests" --agents sim,echo');

  const timeoutMs = validatePositiveMs(params.timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs');
  const verifyTimeoutMs = validatePositiveMs(params.verifyTimeoutMs, DEFAULT_VERIFY_TIMEOUT_MS, 'verifyTimeoutMs');
  const verifyCommand = cleanCommand(params.verifyCommand);
  const lintCommand = cleanCommand(params.lintCommand);
  const baseRef = (params.baseRef ?? 'HEAD').trim() || 'HEAD';
  if (baseRef.startsWith('-')) throw new FleetError(`Invalid base ref: ${baseRef}`);

  const specs = resolveAgentSpecs(params.agents, params.customAgents ?? {});
  const targetDir = params.dir ?? params.cwd ?? process.cwd();
  const { repoRoot } = await resolveRepo(targetDir);
  await ensureFleetdeckExcluded(repoRoot);
  const baseCommit = await resolveCommit(repoRoot, baseRef);
  const baseBranch = await currentBranch(repoRoot);

  const store = new StateStore(repoRoot);
  const manager = new WorktreeManager(repoRoot);

  const startedWall = nowIso();
  let initialAgents: Record<string, AgentRun> = {};
  const run: RunRecord = store.createRun((runId) => {
    const agents: Record<string, AgentRun> = {};
    for (const spec of specs) {
      agents[spec.id] = {
        id: spec.id,
        adapter: spec.adapter,
        kind: spec.kind,
        command: spec.command,
        status: 'pending',
        branch: manager.branchName(runId, spec.id),
        worktree: path.resolve(manager.worktreePath(runId, spec.id)),
        logFile: store.logFile(runId, spec.id),
        patchFile: store.patchFile(runId, spec.id),
      };
    }
    initialAgents = agents;
    return {
      id: runId,
      task,
      repoRoot,
      repoName: path.basename(repoRoot),
      baseRef,
      baseCommit,
      ...(baseBranch ? { baseBranch } : {}),
      createdAt: startedWall,
      updatedAt: startedWall,
      status: 'running',
      options: {
        agents: specs.map((spec) => spec.id),
        timeoutMs,
        ...(verifyCommand ? { verifyCommand } : {}),
        ...(lintCommand ? { lintCommand } : {}),
      },
      ownerPid: process.pid,
      agents,
      agentOrder: specs.map((spec) => spec.id),
    };
  });
  const runId = run.id;
  store.ensureRunArtifactDirs(runId);

  const progress = (event: RunProgressEvent): void => {
    try {
      params.onProgress?.(event);
    } catch {
      /* progress listeners must not break a run */
    }
  };
  progress({ type: 'run-created', runId, repoRoot, agents: specs.map((spec) => spec.id) });

  // Create worktrees sequentially (git takes locks), then launch agents in parallel.
  const creationErrors = new Map<string, string>();
  for (const spec of specs) {
    try {
      await manager.create(runId, spec.id, baseCommit);
    } catch (error) {
      creationErrors.set(spec.id, errorMessage(error));
    }
  }

  const inheritedEnv: NodeJS.ProcessEnv = { ...process.env };
  // Do not leak node:test's child marker into agents or their verification commands.
  delete inheritedEnv.NODE_TEST_CONTEXT;
  const envBase: NodeJS.ProcessEnv = { ...inheritedEnv, ...(params.env ?? {}) };

  const executeAgent = async (spec: ResolvedAgentSpec): Promise<void> => {
    const startedAt = nowIso();
    const startedMs = Date.now();
    const initial = initialAgents[spec.id]!;
    const worktree = initial.worktree;
    const branch = initial.branch;
    const log = new AgentLogger(initial.logFile, runId, spec.id);
    log.log('meta', {
      adapter: spec.adapter,
      kind: spec.kind,
      command: spec.command,
      task,
      branch,
      worktree,
      timeoutMs,
    });

    const creationError = creationErrors.get(spec.id);
    if (creationError) {
      const finishedAt = nowIso();
      const elapsedMs = Math.max(0, Date.now() - startedMs);
      try {
        await savePatch(initial.patchFile, '');
      } catch {
        /* best effort */
      }
      log.log('error', { message: creationError });
      log.log('status', { status: 'failed', error: creationError, elapsedMs });
      try {
        log.close();
      } catch {
        /* best effort log flush */
      }
      store.update((state) => {
        const record = state.runs[runId];
        if (!record) return;
        record.updatedAt = nowIso();
        const agent = record.agents[spec.id];
        if (!agent) return;
        agent.status = 'failed';
        agent.error = creationError;
        agent.startedAt = startedAt;
        agent.finishedAt = finishedAt;
        agent.elapsedMs = elapsedMs;
        agent.diff = emptyDiff();
      });
      progress({
        type: 'agent-finished',
        runId,
        agentId: spec.id,
        status: 'failed',
        elapsedMs,
        error: creationError,
      });
      return;
    }

    store.update((state) => {
      const record = state.runs[runId];
      if (!record) return;
      record.updatedAt = nowIso();
      const agent = record.agents[spec.id];
      if (!agent) return;
      agent.status = 'running';
      agent.startedAt = startedAt;
    });
    log.log('status', { status: 'running' });

    const env: NodeJS.ProcessEnv = {
      ...envBase,
      FLEETDECK_RUN_ID: runId,
      FLEETDECK_AGENT_ID: spec.id,
      FLEETDECK_TASK: task,
      FLEETDECK_PROMPT: task,
      FLEETDECK_WORKTREE: worktree,
      FLEETDECK_REPO_ROOT: repoRoot,
      FLEETDECK_BASE_REF: baseRef,
      FLEETDECK_BASE_COMMIT: baseCommit,
    };

    const ctx: AgentContext = {
      runId,
      agentId: spec.id,
      adapter: spec.adapter,
      task,
      worktree,
      branch,
      timeoutMs,
      env,
      log,
      onPid: (pid) => {
        store.update((state) => {
          const record = state.runs[runId];
          const agent = record?.agents[spec.id];
          if (!record || !agent) return;
          record.updatedAt = nowIso();
          agent.pid = pid;
        });
      },
    };

    let outcome: AdapterOutcome;
    try {
      const adapter = createAdapter(spec);
      outcome = await adapter.run(ctx);
    } catch (error) {
      outcome = { status: 'failed', exitCode: 1, error: errorMessage(error) };
    }

    let commit: string | undefined;
    let snapshotCreated = false;
    let diff: DiffStat = emptyDiff();
    let snapshotError: string | undefined;
    try {
      const summary = truncate(firstLine(task, 160), 60);
      const snapshot = await snapshotCommit(worktree, `fleetdeck(${spec.id}): ${summary}`);
      commit = snapshot.commit;
      snapshotCreated = snapshot.created;
      const collected = await collectDiff(repoRoot, baseCommit, commit);
      diff = collected.diff;
      await savePatch(initial.patchFile, collected.patch);
    } catch (error) {
      snapshotError = errorMessage(error);
      try {
        await savePatch(initial.patchFile, '');
      } catch {
        /* best effort */
      }
    }

    let finalStatus: AgentStatus = outcome.status;
    let finalError = outcome.error;
    if (snapshotError) {
      finalStatus = 'failed';
      finalError = finalError
        ? `${finalError} Snapshot failed: ${snapshotError}`
        : `Could not snapshot agent changes: ${snapshotError}`;
    }
    const finishedAt = nowIso();
    const elapsedMs = Math.max(0, Date.now() - startedMs);

    store.update((state) => {
      const record = state.runs[runId];
      if (!record) return;
      record.updatedAt = nowIso();
      const agent = record.agents[spec.id];
      if (!agent) return;
      agent.status = finalStatus;
      agent.exitCode = outcome.exitCode;
      agent.signal = outcome.signal ?? null;
      if (finalError !== undefined) agent.error = finalError;
      else delete agent.error;
      agent.startedAt = startedAt;
      agent.finishedAt = finishedAt;
      agent.elapsedMs = elapsedMs;
      if (commit !== undefined) agent.commit = commit;
      agent.snapshotCommit = snapshotCreated;
      agent.diff = diff;
    });

    log.log('status', {
      status: finalStatus,
      exitCode: outcome.exitCode,
      elapsedMs,
      ...(commit ? { commit } : {}),
      ...(finalError ? { error: finalError } : {}),
      filesChanged: diff.filesChanged,
      added: diff.added,
      deleted: diff.deleted,
    });
    try {
      log.close();
    } catch {
      /* best effort log flush; process exit hook retries pending lines */
    }

    progress({
      type: 'agent-finished',
      runId,
      agentId: spec.id,
      status: finalStatus,
      elapsedMs,
      ...(finalError ? { error: finalError } : {}),
    });
  };

  await Promise.all(specs.map((spec) => executeAgent(spec)));

  const afterAgentsState = store.update((state) => {
    const record = state.runs[runId];
    if (!record) return;
    record.updatedAt = nowIso();
    const agents = record.agentOrder.map((id) => record.agents[id]).filter((a): a is AgentRun => Boolean(a));
    const anyCompleted = agents.some((agent) => agent.status === 'completed');
    record.status = anyCompleted ? 'completed' : 'failed';
    if (!anyCompleted) {
      const details = agents.map((agent) => `${agent.id}: ${agent.error ?? agent.status}`).join('; ');
      record.error = `No agent completed successfully.${details ? ` ${details}` : ''}`;
    } else {
      delete record.error;
    }
  });

  const afterAgents = afterAgentsState.runs[runId];
  if (!afterAgents) {
    throw new FleetError(
      `Run ${runId} is missing from .fleetdeck/state.json after its agents finished. ` +
        'The state file may have been edited or removed by another process; restore it and re-run.',
    );
  }
  if (params.autoJudge !== false && afterAgents.status === 'completed') {
    progress({ type: 'judging', runId });
    try {
      const judged = await judgeRun({ repoRoot, runId, timeoutMs: verifyTimeoutMs, store });
      progress({ type: 'judged', runId, winner: judged.winner ?? null });
    } catch (error) {
      const detail = errorMessage(error);
      store.update((state) => {
        const record = state.runs[runId];
        if (!record) return;
        record.updatedAt = nowIso();
        record.error = `Agents finished, but automatic judging failed: ${detail}`;
      });
      throw new FleetError(
        `Agents finished, but automatic judging failed: ${detail}\n` +
          `Inspect with "fleetdeck status ${runId}", or retry with "fleetdeck judge ${runId}".`,
      );
    }
  }

  const finalRecord = store.load().runs[runId];
  if (!finalRecord) {
    throw new FleetError(`Run ${runId} is missing from .fleetdeck/state.json after completion.`);
  }
  return finalRecord;
}
