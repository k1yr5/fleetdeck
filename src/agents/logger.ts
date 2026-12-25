import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LogEvent } from '../types.js';
import { nowIso } from '../util.js';

/**
 * Append-only JSONL logger for one agent in one run. Each line is a complete
 * event with a monotonic sequence number, so the dashboard can tail incrementally.
 */
export class AgentLogger {
  readonly file: string;
  readonly runId: string;
  readonly agentId: string;
  private seq = 0;

  constructor(file: string, runId: string, agentId: string) {
    this.file = file;
    this.runId = runId;
    this.agentId = agentId;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', 'utf8');
  }

  log(type: string, fields: Record<string, unknown> = {}): LogEvent {
    this.seq += 1;
    const event: LogEvent = {
      seq: this.seq,
      ts: nowIso(),
      runId: this.runId,
      agentId: this.agentId,
      type,
      ...fields,
    };
    appendFileSync(this.file, `${JSON.stringify(event)}\n`, 'utf8');
    return event;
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
