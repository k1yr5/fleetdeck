export type AgentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'timed_out';

export type RunStatus = 'running' | 'completed' | 'judged' | 'merged' | 'cleaned' | 'failed';

export type AgentKind = 'builtin' | 'sim' | 'custom';

export interface DiffStat {
  files: string[];
  filesChanged: number;
  added: number;
  deleted: number;
  changedLines: number;
  binaryFiles: number;
}

export interface AgentRun {
  id: string;
  /** Adapter label shown in tables: claude, codex, opencode, gemini, sim, echo or custom. */
  adapter: string;
  kind: AgentKind;
  /** Human-readable command or description for this candidate. */
  command: string;
  status: AgentStatus;
  branch: string;
  worktree: string;
  logFile: string;
  patchFile: string;
  pid?: number;
  exitCode?: number | null;
  signal?: string | null;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  elapsedMs?: number;
  commit?: string;
  /** True when fleetdeck created the snapshot commit after the agent exited. */
  snapshotCommit?: boolean;
  diff?: DiffStat;
  merged?: boolean;
  mergedAt?: string;
  cleaned?: boolean;
  cleanedAt?: string;
}

export interface RunOptions {
  agents: string[];
  timeoutMs: number;
  verifyCommand?: string;
  lintCommand?: string;
}

export interface MergedInfo {
  agentId: string;
  commit: string;
  branch: string;
  mergedAt: string;
  worktreeRemoved: boolean;
  branchDeleted: boolean;
  cleanupWarning?: string;
}

export interface RunRecord {
  id: string;
  task: string;
  repoRoot: string;
  repoName: string;
  baseRef: string;
  baseCommit: string;
  baseBranch?: string;
  createdAt: string;
  updatedAt: string;
  status: RunStatus;
  options: RunOptions;
  ownerPid?: number;
  agents: Record<string, AgentRun>;
  agentOrder: string[];
  results?: JudgeResult;
  winner?: string | null;
  merged?: MergedInfo;
  cleanedAt?: string;
  purged?: boolean;
  error?: string;
}

export interface FleetState {
  version: 1;
  updatedAt: string;
  runs: Record<string, RunRecord>;
}

export interface CommandCheck {
  status: 'pass' | 'fail' | 'skipped';
  command: string | null;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  outputTail: string;
  note?: string;
}

export interface LintCheck {
  status: 'pass' | 'fail' | 'skipped';
  command: string | null;
  exitCode: number | null;
  durationMs: number;
  issues: string[];
  warnings: string[];
  outputTail: string;
}

export interface ScoreBreakdown {
  verification: number;
  lint: number;
  speed: number;
  execution: number;
  diffPenalty: number;
  filesPenalty: number;
}

export interface JudgeEntry {
  rank: number;
  agentId: string;
  adapter: string;
  agentStatus: AgentStatus;
  score: number;
  breakdown: ScoreBreakdown;
  verification: CommandCheck;
  lint: LintCheck;
  diff: DiffStat;
  elapsedMs: number;
  branch: string;
  commit: string | null;
  error?: string;
}

export interface JudgeResult {
  judgedAt: string;
  /** Top-ranked candidate when it passed verification (or verification was skipped). Null if every candidate failed verification. */
  winner: string | null;
  verifyCommand: string | null;
  lintCommand: string | null;
  entries: JudgeEntry[];
}

export interface ResolvedAgentSpec {
  id: string;
  adapter: string;
  kind: AgentKind;
  command: string;
  /** Present for custom commands; contains {prompt}, {agent}, {worktree}, {run} placeholders. */
  commandTemplate?: string;
}

export interface LogEvent {
  seq: number;
  ts: string;
  runId: string;
  agentId: string;
  type: string;
  [key: string]: unknown;
}

export interface RunSummary {
  id: string;
  task: string;
  status: RunStatus;
  repoName: string;
  createdAt: string;
  updatedAt: string;
  agentCount: number;
  completedCount: number;
  winner: string | null;
  mergedAgent: string | null;
  winnerScore: number | null;
}
