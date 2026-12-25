import type { AgentLogger } from './logger.js';

export interface AgentContext {
  runId: string;
  agentId: string;
  adapter: string;
  task: string;
  worktree: string;
  branch: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  log: AgentLogger;
  onPid?: (pid: number) => void;
}

export interface AdapterOutcome {
  status: 'completed' | 'failed' | 'timed_out';
  exitCode: number | null;
  signal?: string | null;
  error?: string;
}

export interface AgentAdapter {
  readonly kind: 'builtin' | 'sim' | 'custom';
  run(ctx: AgentContext): Promise<AdapterOutcome>;
}
