import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { runShellCommand } from './agents/process.js';
import { FleetError } from './errors.js';
import { resolveRunId, StateStore } from './state.js';
import type {
  AgentRun,
  CommandCheck,
  DiffStat,
  JudgeEntry,
  JudgeResult,
  LintCheck,
  RunRecord,
  ScoreBreakdown,
} from './types.js';
import { nowIso, tail } from './util.js';

export interface JudgeParams {
  repoRoot: string;
  runId: string;
  /** Override and persist the verification command for this run. */
  verify?: string;
  /** Override and persist the lint command for this run. */
  lint?: string;
  /** Per-command verification/lint timeout in milliseconds (default 5 minutes). */
  timeoutMs?: number;
  store?: StateStore;
}

const DEFAULT_JUDGE_TIMEOUT_MS = 5 * 60 * 1000;
const OUTPUT_TAIL_CHARS = 4000;

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

interface PackageJsonShape {
  scripts?: Record<string, unknown>;
}

function readPackageJson(repoRoot: string): PackageJsonShape | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as PackageJsonShape;
  } catch {
    /* no package.json or invalid JSON */
  }
  return null;
}

function packageManagerFor(repoRoot: string): PackageManager {
  if (existsSync(path.join(repoRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(repoRoot, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(repoRoot, 'bun.lock')) || existsSync(path.join(repoRoot, 'bun.lockb'))) return 'bun';
  return 'npm';
}

function testCommandFor(pm: PackageManager): string {
  switch (pm) {
    case 'pnpm':
      return 'pnpm test';
    case 'yarn':
      return 'yarn test';
    case 'bun':
      return 'bun run test';
    default:
      return 'npm test';
  }
}

function lintCommandFor(pm: PackageManager): string {
  switch (pm) {
    case 'pnpm':
      return 'pnpm run lint';
    case 'yarn':
      return 'yarn run lint';
    case 'bun':
      return 'bun run lint';
    default:
      return 'npm run lint';
  }
}

function looksLikePythonProject(repoRoot: string): boolean {
  for (const marker of ['pytest.ini', 'conftest.py']) {
    if (existsSync(path.join(repoRoot, marker))) return true;
  }
  try {
    const pyproject = readFileSync(path.join(repoRoot, 'pyproject.toml'), 'utf8');
    if (/pytest/i.test(pyproject)) return true;
  } catch {
    /* absent */
  }
  try {
    const setupCfg = readFileSync(path.join(repoRoot, 'setup.cfg'), 'utf8');
    if (setupCfg.includes('[tool:pytest]')) return true;
  } catch {
    /* absent */
  }
  try {
    const testsDir = path.join(repoRoot, 'tests');
    if (statSync(testsDir).isDirectory()) {
      if (readdirSync(testsDir).some((entry) => entry.endsWith('.py'))) return true;
    }
  } catch {
    /* absent */
  }
  return false;
}

function makefileHasTarget(repoRoot: string, target: string): boolean {
  for (const name of ['Makefile', 'makefile', 'GNUmakefile']) {
    try {
      const content = readFileSync(path.join(repoRoot, name), 'utf8');
      if (new RegExp(`^${target}\\s*:`, 'm').test(content)) return true;
    } catch {
      /* absent */
    }
  }
  return false;
}

/** Detect a sensible default test command for the repository. */
export function detectTestCommand(repoRoot: string): string | null {
  const pkg = readPackageJson(repoRoot);
  const testScript = pkg?.scripts?.test;
  if (
    typeof testScript === 'string' &&
    testScript.trim().length > 0 &&
    !/no test specified/i.test(testScript)
  ) {
    return testCommandFor(packageManagerFor(repoRoot));
  }
  if (existsSync(path.join(repoRoot, 'Cargo.toml'))) return 'cargo test';
  if (existsSync(path.join(repoRoot, 'go.mod'))) return 'go test ./...';
  if (looksLikePythonProject(repoRoot)) {
    return process.platform === 'win32' ? 'python -m pytest -q' : 'python3 -m pytest -q';
  }
  if (makefileHasTarget(repoRoot, 'test')) return 'make test';
  return null;
}

/** Detect a lint command from package.json scripts.lint, if present. */
export function detectLintCommand(repoRoot: string): string | null {
  const pkg = readPackageJson(repoRoot);
  const lintScript = pkg?.scripts?.lint;
  if (typeof lintScript === 'string' && lintScript.trim().length > 0) {
    return lintCommandFor(packageManagerFor(repoRoot));
  }
  return null;
}

/**
 * Diff hygiene: conflict markers fail lint; leftover debug statements are
 * reported as warnings. Works on added lines in a unified patch.
 */
export function scanPatchHygiene(patch: string): { issues: string[]; warnings: string[] } {
  const issues: string[] = [];
  const warnings: string[] = [];
  const conflictFiles = new Set<string>();
  const debugFiles = new Set<string>();
  let currentFile = 'diff';

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6);
      continue;
    }
    if (line.startsWith('+++ /dev/null')) {
      currentFile = 'deleted file';
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const added = line.slice(1);
    if (/^(<{7}|={7}|>{7})(\s|$)/.test(added)) {
      if (!conflictFiles.has(currentFile)) {
        conflictFiles.add(currentFile);
        issues.push(`Conflict marker left in ${currentFile}`);
      }
    }
    if (/\bdebugger\b|console\.log\s*\(|\bdbg!\s*\(|\bprint\(["']DEBUG/.test(added)) {
      if (!debugFiles.has(currentFile)) {
        debugFiles.add(currentFile);
        warnings.push(`Debug statement added in ${currentFile}`);
      }
    }
  }
  return { issues, warnings };
}

function emptyDiff(): DiffStat {
  return { files: [], filesChanged: 0, added: 0, deleted: 0, changedLines: 0, binaryFiles: 0 };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function verifyTier(status: CommandCheck['status']): number {
  if (status === 'pass') return 0;
  if (status === 'skipped') return 1;
  return 2;
}

function usableWorktree(worktree: string): boolean {
  try {
    return existsSync(worktree) && statSync(worktree).isDirectory();
  } catch {
    return false;
  }
}

export interface RawEvaluation {
  agent: AgentRun;
  verification: CommandCheck;
  lint: LintCheck;
}

async function evaluateAgent(
  agent: AgentRun,
  verifyCmd: string | null,
  lintCmd: string | null,
  timeoutMs: number,
): Promise<RawEvaluation> {
  const worktreeOk = usableWorktree(agent.worktree);
  if (!worktreeOk) {
    const missing = `Worktree for agent "${agent.id}" is missing at ${agent.worktree}.`;
    return {
      agent,
      verification: {
        status: 'fail',
        command: verifyCmd,
        exitCode: null,
        durationMs: 0,
        timedOut: false,
        outputTail: '',
        note: `${missing} Verification could not run.`,
      },
      lint: {
        status: 'fail',
        command: lintCmd,
        exitCode: null,
        durationMs: 0,
        issues: [missing],
        warnings: [],
        outputTail: '',
      },
    };
  }

  let verification: CommandCheck;
  if (verifyCmd) {
    const result = await runShellCommand(verifyCmd, agent.worktree, timeoutMs);
    const passed = !result.timedOut && result.exitCode === 0;
    verification = {
      status: passed ? 'pass' : 'fail',
      command: verifyCmd,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      outputTail: tail(result.output.trim(), OUTPUT_TAIL_CHARS),
      ...(result.timedOut ? { note: `Timed out after ${timeoutMs}ms` } : {}),
    };
  } else {
    verification = {
      status: 'skipped',
      command: null,
      exitCode: null,
      durationMs: 0,
      timedOut: false,
      outputTail: '',
      note: 'No test command detected. Pass --verify "<cmd>" or add a test script.',
    };
  }

  let patch = '';
  try {
    if (agent.patchFile && existsSync(agent.patchFile)) {
      patch = readFileSync(agent.patchFile, 'utf8');
    }
  } catch {
    patch = '';
  }
  const hygiene = scanPatchHygiene(patch);
  const issues = [...hygiene.issues];
  const warnings = [...hygiene.warnings];

  let lintStatus: LintCheck['status'] = 'skipped';
  let lintExitCode: number | null = null;
  let lintDurationMs = 0;
  let lintOutput = '';

  if (lintCmd) {
    const result = await runShellCommand(lintCmd, agent.worktree, timeoutMs);
    lintExitCode = result.exitCode;
    lintDurationMs = result.durationMs;
    lintOutput = tail(result.output.trim(), OUTPUT_TAIL_CHARS);
    if (!result.timedOut && result.exitCode === 0) {
      lintStatus = 'pass';
    } else {
      lintStatus = 'fail';
      issues.push(
        result.timedOut
          ? `Lint command timed out after ${timeoutMs}ms`
          : `Lint command exited with code ${result.exitCode ?? 'null'}`,
      );
    }
  }
  if (issues.length > 0) lintStatus = 'fail';

  const lint: LintCheck = {
    status: lintStatus,
    command: lintCmd,
    exitCode: lintExitCode,
    durationMs: lintDurationMs,
    issues,
    warnings,
    outputTail: lintOutput,
  };

  return { agent, verification, lint };
}

/**
 * Score and sort candidates.
 *
 * Ranking rules:
 *  1. Verification tier dominates: pass > skipped (no test command) > fail.
 *  2. Within a tier, higher score wins.
 *  3. Ties break on smaller diff, fewer files, faster wall time, then agent id.
 *
 * Score (0-100): verification pass +60 / skipped +30 / fail 0; lint pass +10 /
 * skipped +5 / fail 0; completed +0 / failed or timed out -25; speed bonus up
 * to +5 scaled against the fastest agent; diff penalty up to -15 (log2 of
 * changed lines); files penalty -2 per extra file beyond the first, max -10.
 */
export function scoreAndRank(evaluations: RawEvaluation[]): { entries: JudgeEntry[]; winner: string | null } {
  const fastest = evaluations.length
    ? Math.max(1, Math.min(...evaluations.map(({ agent }) => Math.max(1, agent.elapsedMs ?? 0))))
    : 1;

  const entries: JudgeEntry[] = evaluations.map(({ agent, verification, lint }) => {
    const elapsedMs = Math.max(0, agent.elapsedMs ?? 0);
    const diff = agent.diff ?? emptyDiff();
    const verificationPts = verification.status === 'pass' ? 60 : verification.status === 'skipped' ? 30 : 0;
    const lintPts = lint.status === 'pass' ? 10 : lint.status === 'skipped' ? 5 : 0;
    const executionPts = agent.status === 'completed' ? 0 : -25;
    const speedPts = round1(5 * (fastest / Math.max(1, elapsedMs)));
    const diffPenalty = round1(Math.min(15, 1.5 * Math.log2(1 + diff.changedLines)));
    const filesPenalty = Math.min(10, 2 * Math.max(0, diff.filesChanged - 1));
    const rawScore = verificationPts + lintPts + executionPts + speedPts - diffPenalty - filesPenalty;
    const score = Math.round(Math.min(100, Math.max(0, rawScore)) * 10) / 10;
    const breakdown: ScoreBreakdown = {
      verification: verificationPts,
      lint: lintPts,
      speed: speedPts,
      execution: executionPts,
      diffPenalty,
      filesPenalty,
    };
    return {
      rank: 0,
      agentId: agent.id,
      adapter: agent.adapter,
      agentStatus: agent.status,
      score,
      breakdown,
      verification,
      lint,
      diff,
      elapsedMs,
      branch: agent.branch,
      commit: agent.commit ?? null,
      ...(agent.error ? { error: agent.error } : {}),
    };
  });

  entries.sort((a, b) => {
    const tier = verifyTier(a.verification.status) - verifyTier(b.verification.status);
    if (tier !== 0) return tier;
    if (a.score !== b.score) return b.score - a.score;
    if (a.diff.changedLines !== b.diff.changedLines) return a.diff.changedLines - b.diff.changedLines;
    if (a.diff.filesChanged !== b.diff.filesChanged) return a.diff.filesChanged - b.diff.filesChanged;
    if (a.elapsedMs !== b.elapsedMs) return a.elapsedMs - b.elapsedMs;
    return a.agentId.localeCompare(b.agentId);
  });
  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });

  const top = entries[0];
  const winner = top && top.verification.status !== 'fail' ? top.agentId : null;
  return { entries, winner };
}

/**
 * Run verification + lint in every candidate worktree, rank the results, and
 * persist the ranked table to state.json.
 */
export async function judgeRun(params: JudgeParams): Promise<RunRecord> {
  const store = params.store ?? new StateStore(params.repoRoot);
  const timeoutMs = params.timeoutMs ?? DEFAULT_JUDGE_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new FleetError('Judge timeout must be a positive number of milliseconds.');
  }

  const loaded = store.load();
  const runId = resolveRunId(loaded, params.runId);
  const run = loaded.runs[runId]!;
  if (run.status === 'running') {
    throw new FleetError(`Run ${runId} is still in progress. Wait for the agents to finish before judging.`);
  }
  if (run.status === 'cleaned' || run.cleanedAt) {
    throw new FleetError(`Run ${runId} has been cleaned; candidate worktrees no longer exist. Start a new run to judge again.`);
  }
  if (run.status === 'merged' || run.merged) {
    throw new FleetError(`Run ${runId} has already been merged; re-judging is disabled after merge. Start a new run to compare again.`);
  }

  let verifyOverride: string | undefined;
  if (params.verify !== undefined) {
    verifyOverride = params.verify.trim();
    if (!verifyOverride) throw new FleetError('--verify must not be empty.');
  }
  let lintOverride: string | undefined;
  if (params.lint !== undefined) {
    lintOverride = params.lint.trim();
    if (!lintOverride) throw new FleetError('--lint must not be empty.');
  }

  const verifyCmd =
    verifyOverride ?? run.options.verifyCommand ?? detectTestCommand(run.repoRoot) ?? null;
  const lintCmd = lintOverride ?? run.options.lintCommand ?? detectLintCommand(run.repoRoot) ?? null;

  const agentIds = run.agentOrder.length > 0 ? run.agentOrder : Object.keys(run.agents);
  const agents = agentIds.map((id) => run.agents[id]).filter((agent): agent is AgentRun => Boolean(agent));

  const evaluations = await Promise.all(
    agents.map((agent) => evaluateAgent(agent, verifyCmd, lintCmd, timeoutMs)),
  );
  const { entries, winner } = scoreAndRank(evaluations);
  const result: JudgeResult = {
    judgedAt: nowIso(),
    winner,
    verifyCommand: verifyCmd,
    lintCommand: lintCmd,
    entries,
  };

  const updated = store.update((state) => {
    const record = state.runs[runId];
    if (!record) return;
    record.updatedAt = nowIso();
    record.results = result;
    record.winner = winner;
    record.status = 'judged';
    if (verifyOverride !== undefined) record.options.verifyCommand = verifyOverride;
    if (lintOverride !== undefined) record.options.lintCommand = lintOverride;
  });

  return updated.runs[runId]!;
}
