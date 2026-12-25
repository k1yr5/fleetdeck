import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LogEvent } from '../types.js';
import { nowIso } from '../util.js';

const FLUSH_THRESHOLD_BYTES = 256 * 1024;
const FLUSH_INTERVAL_MS = 100;

/** Loggers with pending output; flushed synchronously on process exit as a last resort. */
const openLoggers = new Set<AgentLogger>();
let exitHookInstalled = false;

function registerLogger(logger: AgentLogger): void {
  openLoggers.add(logger);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const item of openLoggers) {
      try {
        item.flush();
      } catch {
        /* nothing more we can do during exit */
      }
    }
  });
}

/**
 * Append-only JSONL logger for one agent in one run. Each line is a complete
 * event with a monotonic sequence number, so the dashboard can tail incrementally.
 *
 * Writes are buffered and flushed in batches (on a microtask, a 100ms timer, a
 * 256 KiB threshold, or explicitly via flush()/close()) instead of one
 * synchronous syscall per line. This keeps high-volume agent output fast while
 * preserving every line; the first event is written synchronously so freshly
 * constructed log files are immediately visible, and the process exit hook
 * flushes any remaining buffer.
 */
export class AgentLogger {
  readonly file: string;
  readonly runId: string;
  readonly agentId: string;
  private seq = 0;
  private totalEvents = 0;
  private pending: string[] = [];
  private pendingBytes = 0;
  private flushScheduled = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(file: string, runId: string, agentId: string) {
    this.file = file;
    this.runId = runId;
    this.agentId = agentId;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', 'utf8');
    registerLogger(this);
  }

  log(type: string, fields: Record<string, unknown> = {}): LogEvent {
    this.seq += 1;
    this.totalEvents += 1;
    const event: LogEvent = {
      seq: this.seq,
      ts: nowIso(),
      runId: this.runId,
      agentId: this.agentId,
      type,
      ...fields,
    };
    const line = `${JSON.stringify(event)}\n`;
    this.pending.push(line);
    this.pendingBytes += line.length;

    if (this.totalEvents === 1) {
      // Keep the long-standing contract that a new logger's first line is on disk immediately.
      this.flush();
    } else if (this.pendingBytes >= FLUSH_THRESHOLD_BYTES) {
      this.flush();
    } else {
      this.scheduleFlush();
    }
    return event;
  }

  /** Synchronously write all buffered lines. Safe to call at any time; no-op when empty. */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pending.length === 0) return;
    const chunk = this.pending.join('');
    appendFileSync(this.file, chunk, 'utf8');
    this.pending = [];
    this.pendingBytes = 0;
  }

  /** Flush and finish using this logger for a run step (the logger stays reusable). */
  close(): void {
    this.flush();
  }

  private scheduleFlush(): void {
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flushScheduled = false;
        try {
          this.flush();
        } catch {
          // Keep pending lines for the timer, next log call, close(), or exit hook to retry.
        }
      });
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        try {
          this.flush();
        } catch {
          /* retried on next log/close/exit */
        }
      }, FLUSH_INTERVAL_MS);
      this.flushTimer.unref();
    }
  }
}

/** Parse JSONL text, skipping blank or incomplete lines. */
export function parseJsonLines(text: string): LogEvent[] {
  const events: LogEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as LogEvent;
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
        events.push(parsed);
      }
    } catch {
      // A crash could leave a partial final line; ignore it rather than break the stream.
    }
  }
  return events;
}
