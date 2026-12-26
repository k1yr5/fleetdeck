import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FleetError } from './errors.js';
import { acquireFileLock } from './lock.js';
import type { FleetState, RunRecord, RunSummary } from './types.js';
import { atomicWriteJsonSync, makeRunId, nowIso } from './util.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Structural validation for state.json. Runs must be keyed objects with a
 * string id; optional agents/agentOrder fields, when present, must be an
 * object of objects / an array of strings. Unknown extra fields are kept for
 * forward compatibility.
 */
function isValidState(value: unknown): value is FleetState {
  if (!isPlainObject(value) || value.version !== 1 || !isPlainObject(value.runs)) return false;
  for (const run of Object.values(value.runs)) {
    if (!isPlainObject(run)) return false;
    if (typeof run.id !== 'string' || run.id.length === 0) return false;
    if (run.agents !== undefined) {
      if (!isPlainObject(run.agents)) return false;
      if (Object.values(run.agents).some((agent) => !isPlainObject(agent))) return false;
    }
    if (run.agentOrder !== undefined) {
      if (!Array.isArray(run.agentOrder) || run.agentOrder.some((id) => typeof id !== 'string')) return false;
    }
  }
  return true;
}

export function emptyState(): FleetState {
  return { version: 1, updatedAt: nowIso(), runs: {} };
}

/**
 * JSON-file state store rooted at `<repo>/.fleetdeck`.
 *
 * Every write goes through temp-file + fsync + atomic rename, so a crash or a
 * concurrent dashboard read never sees a truncated state.json.
 */
export class StateStore {
  readonly repoRoot: string;
  readonly fleetDir: string;
  readonly stateFile: string;
  readonly lockFile: string;
  readonly runsDir: string;

  constructor(repoRoot: string) {
    this.repoRoot = path.resolve(repoRoot);
    this.fleetDir = path.join(this.repoRoot, '.fleetdeck');
    this.stateFile = path.join(this.fleetDir, 'state.json');
    this.lockFile = path.join(this.fleetDir, 'state.lock');
    this.runsDir = path.join(this.fleetDir, 'runs');
  }

  runDir(runId: string): string {
    return path.join(this.runsDir, runId);
  }

  logsDir(runId: string): string {
    return path.join(this.runDir(runId), 'logs');
  }

  diffsDir(runId: string): string {
    return path.join(this.runDir(runId), 'diffs');
  }

  logFile(runId: string, agentId: string): string {
    return path.join(this.logsDir(runId), `${agentId}.jsonl`);
  }

  patchFile(runId: string, agentId: string): string {
    return path.join(this.diffsDir(runId), `${agentId}.patch`);
  }

  worktreeDir(runId: string, agentId: string): string {
    return path.join(this.runDir(runId), agentId);
  }

  hasState(): boolean {
    return existsSync(this.stateFile);
  }

  load(): FleetState {
    if (!existsSync(this.stateFile)) return emptyState();
    let raw: string;
    try {
      raw = readFileSync(this.stateFile, 'utf8');
    } catch (error) {
      throw new FleetError(`Could not read state file ${this.stateFile}: ${(error as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new FleetError(
        `State file is not valid JSON: ${this.stateFile} (${(error as Error).message}). ` +
          `Move it aside to reset fleetdeck state; run artifacts under .fleetdeck/runs are kept.`,
      );
    }
    if (!isValidState(parsed)) {
      throw new FleetError(`Unsupported or corrupt fleetdeck state file: ${this.stateFile}`);
    }
    const state = parsed;
    if (!state.updatedAt) state.updatedAt = nowIso();
    return state;
  }

  private writeState(state: FleetState): void {
    state.updatedAt = nowIso();
    atomicWriteJsonSync(this.stateFile, state);
  }

  /** Atomically save a full state snapshot under the state lock. */
  save(state: FleetState): void {
    const release = acquireFileLock(this.lockFile, { label: 'state', staleMs: 15_000 });
    try {
      this.writeState(state);
    } finally {
      release();
    }
  }

  /**
   * Load, mutate, and atomically persist state while holding the cross-process
   * state lock. Every read-modify-write happens on the latest on-disk state, so
   * concurrent fleetdeck processes cannot lose each other's updates.
   */
  update(mutator: (state: FleetState) => void): FleetState {
    const release = acquireFileLock(this.lockFile, { label: 'state', staleMs: 15_000 });
    try {
      const state = this.load();
      mutator(state);
      this.writeState(state);
      return state;
    } finally {
      release();
    }
  }

  /**
   * Atomically allocate a collision-free run id and reserve it in state.json
   * under one lock. Checking state.runs and existing run directories inside the
   * lock guarantees concurrent `run` processes never choose the same id.
   */
  createRun(factory: (runId: string, state: FleetState) => RunRecord): RunRecord {
    const release = acquireFileLock(this.lockFile, { label: 'state', staleMs: 15_000 });
    try {
      const state = this.load();
      for (let attempt = 0; attempt < 64; attempt++) {
        const id = makeRunId();
        if (state.runs[id] || existsSync(this.runDir(id))) continue;
        const record = factory(id, state);
        state.runs[id] = record;
        this.writeState(state);
        return record;
      }
      throw new FleetError('Could not allocate a unique run id after 64 attempts. Try again.');
    } finally {
      release();
    }
  }

  /** Reserve a fresh run id that does not collide with state or an existing directory. */
  nextRunId(): string {
    const release = acquireFileLock(this.lockFile, { label: 'state', staleMs: 15_000 });
    try {
      const state = this.load();
      for (let attempt = 0; attempt < 64; attempt++) {
        const id = makeRunId();
        if (!state.runs[id] && !existsSync(this.runDir(id))) return id;
      }
      throw new FleetError('Could not allocate a unique run id. Try again.');
    } finally {
      release();
    }
  }

  ensureRunArtifactDirs(runId: string): void {
    mkdirSync(this.logsDir(runId), { recursive: true });
    mkdirSync(this.diffsDir(runId), { recursive: true });
  }
}

/** Own-property lookup for records keyed by names that come from user input. */
export function ownEntry<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Resolve a full run id or unique prefix. Only own run entries count: names
 * inherited from Object.prototype ("constructor", "toString", "__proto__")
 * are not runs and must fail with the normal not-found error.
 */
export function resolveRunId(state: FleetState, input: string): string {
  const wanted = input.trim();
  if (!wanted) throw new FleetError('Run id must not be empty.');
  if (ownEntry(state.runs, wanted) !== undefined) return wanted;
  const matches = Object.keys(state.runs).filter((id) => id.startsWith(wanted));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new FleetError(`Ambiguous run id "${wanted}" matches: ${matches.sort().join(', ')}`);
  }
  throw new FleetError(`Run not found: ${wanted}. Run "fleetdeck status" to list runs.`);
}

export function sortRunsNewestFirst(runs: RunRecord[]): RunRecord[] {
  return [...runs].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

export function summarizeRun(run: RunRecord): RunSummary {
  const agents = run.agentOrder.map((id) => run.agents[id]).filter((a): a is NonNullable<typeof a> => Boolean(a));
  const completed = agents.filter(
    (agent) => agent.status === 'completed' || agent.status === 'failed' || agent.status === 'timed_out',
  ).length;
  const winnerEntry = run.results?.entries.find((entry) => entry.agentId === run.winner);
  return {
    id: run.id,
    task: run.task,
    status: run.status,
    repoName: run.repoName,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    agentCount: agents.length,
    completedCount: completed,
    winner: run.winner ?? null,
    mergedAgent: run.merged?.agentId ?? null,
    winnerScore: winnerEntry?.score ?? null,
  };
}
