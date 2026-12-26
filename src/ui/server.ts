import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { parseJsonLines } from '../agents/logger.js';
import { errorMessage, FleetError } from '../errors.js';
import { mergeRun } from '../merge.js';
import { ownEntry, resolveRunId, sortRunsNewestFirst, StateStore } from '../state.js';
import type { RunRecord } from '../types.js';
import { nowIso } from '../util.js';
import { PAGE_HTML } from './page.js';

export interface UiSnapshot {
  generatedAt: string;
  repoRoot: string;
  runs: RunRecord[];
}

export interface StartUiOptions {
  repoRoot: string;
  port?: number;
  host?: string;
}

export interface UiServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close(): Promise<void>;
}

const MAX_DIFF_CHARS = 250_000;
const MAX_BODY_BYTES = 64 * 1024;
const POLL_MS = 300;
const HEARTBEAT_MS = 15_000;

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function html(res: ServerResponse, status: number, body: string, contentLength = Buffer.byteLength(body)): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(contentLength),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
  });
  res.end(body);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new FleetError('Invalid URL encoding.');
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new FleetError('Request body is too large.');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FleetError('Request body must be valid JSON.');
  }
}

/** Hash state.json plus run logs/diffs metadata; ignores worktree churn. */
function computeFingerprint(repoRoot: string): string {
  const hash = createHash('sha1');
  const fleetDir = path.join(repoRoot, '.fleetdeck');
  try {
    hash.update(readFileSync(path.join(fleetDir, 'state.json')));
  } catch {
    hash.update('no-state');
  }
  const runsDir = path.join(fleetDir, 'runs');
  try {
    const runDirs = readdirSync(runsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const runName of runDirs) {
      hash.update(`run:${runName};`);
      for (const sub of ['logs', 'diffs']) {
        const dir = path.join(runsDir, runName, sub);
        try {
          for (const file of readdirSync(dir).sort()) {
            try {
              const st = statSync(path.join(dir, file));
              hash.update(`${sub}/${file}:${st.size}:${st.mtimeMs};`);
            } catch {
              /* file vanished between readdir and stat */
            }
          }
        } catch {
          /* directory does not exist yet */
        }
      }
    }
  } catch {
    /* runs directory does not exist yet */
  }
  return hash.digest('hex');
}

function buildLogsResponse(store: StateStore, run: RunRecord, agentId: string, url: URL): Record<string, unknown> {
  const agent = ownEntry(run.agents, agentId);
  if (!agent) throw new FleetError(`Unknown agent "${agentId}" for run ${run.id}.`);
  const file = store.logFile(run.id, agent.id);

  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return { events: [], offset: 0, reset: false, missing: true };
  }

  // Only consume up to the last complete line so a partial append is retried next poll.
  const lastNewline = buf.lastIndexOf(0x0a);
  const committedSize = lastNewline >= 0 ? lastNewline + 1 : 0;
  const committed = buf.subarray(0, committedSize);

  const offsetRaw = url.searchParams.get('offset');
  if (offsetRaw !== null) {
    const offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      throw new FleetError('offset must be a non-negative integer.');
    }
    const reset = offset > committedSize;
    const start = reset ? 0 : offset;
    const events = parseJsonLines(committed.subarray(start).toString('utf8'));
    return { events, offset: committedSize, reset, missing: false };
  }

  const limitRaw = url.searchParams.get('limit');
  let limit = 300;
  if (limitRaw !== null) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2000) {
      throw new FleetError('limit must be an integer between 1 and 2000.');
    }
    limit = parsed;
  }
  const lines = committed
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const events = parseJsonLines(lines.slice(-limit).join('\n'));
  return { events, offset: committedSize, reset: false, missing: false };
}

function buildDiffResponse(store: StateStore, run: RunRecord, agentId: string): Record<string, unknown> {
  const agent = ownEntry(run.agents, agentId);
  if (!agent) throw new FleetError(`Unknown agent "${agentId}" for run ${run.id}.`);
  if (run.purged) {
    return { runId: run.id, agentId: agent.id, patch: '', truncated: false, missing: true, diffStat: agent.diff ?? null };
  }
  const file = store.patchFile(run.id, agent.id);
  let patch = '';
  let missing = false;
  try {
    patch = readFileSync(file, 'utf8');
  } catch {
    missing = true;
  }
  let truncated = false;
  if (patch.length > MAX_DIFF_CHARS) {
    patch = patch.slice(0, MAX_DIFF_CHARS);
    truncated = true;
  }
  return { runId: run.id, agentId: agent.id, patch, truncated, missing, diffStat: agent.diff ?? null };
}

/**
 * Start the single-process local dashboard server: embedded HTML page, JSON
 * API, SSE live updates, and POST /api/merge backed by the shared merge logic.
 */
export async function startUiServer(options: StartUiOptions): Promise<UiServer> {
  const repoRoot = path.resolve(options.repoRoot);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new FleetError(`Invalid port: ${port}. Use an integer between 0 and 65535.`);
  }
  const store = new StateStore(repoRoot);

  const clients = new Set<ServerResponse>();
  let pollTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let lastFingerprint = '';
  let lastSnapshot: UiSnapshot | null = null;
  let mergeInFlight = false;

  const currentSnapshot = (): UiSnapshot => {
    try {
      const state = store.load();
      lastSnapshot = {
        generatedAt: nowIso(),
        repoRoot,
        runs: sortRunsNewestFirst(Object.values(state.runs)),
      };
    } catch {
      lastSnapshot = { generatedAt: nowIso(), repoRoot, runs: lastSnapshot?.runs ?? [] };
    }
    return lastSnapshot;
  };

  const frameFor = (snapshot: UiSnapshot): string => `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;

  const broadcastNow = (): void => {
    const snapshot = currentSnapshot();
    lastFingerprint = computeFingerprint(repoRoot);
    const frame = frameFor(snapshot);
    for (const client of [...clients]) {
      try {
        client.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  };

  const stopTimersIfIdle = (): void => {
    if (clients.size > 0) return;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const ensureTimers = (): void => {
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (clients.size === 0) return;
        const fingerprint = computeFingerprint(repoRoot);
        if (fingerprint !== lastFingerprint) {
          broadcastNow();
        }
      }, POLL_MS);
      pollTimer.unref();
    }
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        for (const client of [...clients]) {
          try {
            client.write(': ping\n\n');
          } catch {
            clients.delete(client);
          }
        }
      }, HEARTBEAT_MS);
      heartbeatTimer.unref();
    }
  };

  const handleSse = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1500\n\n');
    const snapshot = currentSnapshot();
    if (clients.size === 0) lastFingerprint = computeFingerprint(repoRoot);
    clients.add(res);
    res.write(frameFor(snapshot));
    ensureTimers();

    const remove = (): void => {
      clients.delete(res);
      stopTimersIfIdle();
    };
    req.on('close', remove);
    res.on('error', remove);
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/' || pathname === '/index.html') {
      if (method !== 'GET' && method !== 'HEAD') {
        json(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      // HEAD advertises the same Content-Length as GET but sends no body.
      html(res, 200, method === 'HEAD' ? '' : PAGE_HTML, Buffer.byteLength(PAGE_HTML));
      return;
    }

    if (pathname === '/api/state') {
      if (method !== 'GET') {
        json(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
        return;
      }
      json(res, 200, currentSnapshot());
      return;
    }

    if (pathname === '/api/events') {
      if (method !== 'GET') {
        json(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
        return;
      }
      handleSse(req, res);
      return;
    }

    if (pathname === '/api/merge') {
      if (method !== 'POST') {
        json(res, 405, { ok: false, error: 'Method not allowed. Use POST.' });
        return;
      }
      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        json(res, error instanceof FleetError && /too large/i.test(error.message) ? 413 : 400, {
          ok: false,
          error: errorMessage(error),
        });
        return;
      }
      const record = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
      const runId = record && typeof record.runId === 'string' ? record.runId.trim() : '';
      const agentId = record && typeof record.agentId === 'string' ? record.agentId.trim() : '';
      if (!record || !runId || !agentId) {
        json(res, 400, { ok: false, error: 'Body must be JSON with non-empty "runId" and "agentId" strings.' });
        return;
      }
      if (mergeInFlight) {
        json(res, 409, { ok: false, error: 'Another merge is already in progress. Wait for it to finish.' });
        return;
      }
      mergeInFlight = true;
      try {
        const result = await mergeRun({ repoRoot, runId, agentId, store });
        broadcastNow();
        json(res, 200, {
          ok: true,
          runId: result.run.id,
          agentId,
          mergeCommit: result.mergeCommit,
          cleanup: result.cleanup,
          cleanupWarning: result.cleanupWarning ?? null,
        });
      } catch (error) {
        json(res, error instanceof FleetError ? 409 : 500, { ok: false, error: errorMessage(error) });
      } finally {
        mergeInFlight = false;
      }
      return;
    }

    const logsMatch = /^\/api\/runs\/([^/]+)\/logs\/([^/]+)$/.exec(pathname);
    if (logsMatch) {
      if (method !== 'GET') {
        json(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
        return;
      }
      try {
        const state = store.load();
        const runId = resolveRunId(state, safeDecode(logsMatch[1]!));
        const agentId = safeDecode(logsMatch[2]!);
        const run = state.runs[runId]!;
        let payload: Record<string, unknown>;
        if (run.purged) {
          payload = { events: [], offset: 0, reset: false, missing: true };
        } else {
          payload = buildLogsResponse(store, run, agentId, url);
        }
        json(res, 200, payload);
      } catch (error) {
        json(res, error instanceof FleetError ? 404 : 500, { ok: false, error: errorMessage(error) });
      }
      return;
    }

    const diffMatch = /^\/api\/runs\/([^/]+)\/diff\/([^/]+)$/.exec(pathname);
    if (diffMatch) {
      if (method !== 'GET') {
        json(res, 405, { ok: false, error: 'Method not allowed. Use GET.' });
        return;
      }
      try {
        const state = store.load();
        const runId = resolveRunId(state, safeDecode(diffMatch[1]!));
        const agentId = safeDecode(diffMatch[2]!);
        const run = state.runs[runId]!;
        json(res, 200, buildDiffResponse(store, run, agentId));
      } catch (error) {
        json(res, error instanceof FleetError ? 404 : 500, { ok: false, error: errorMessage(error) });
      }
      return;
    }

    json(res, 404, { ok: false, error: `Not found: ${pathname}` });
  };

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        json(res, 500, { ok: false, error: errorMessage(error) });
      } else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(new FleetError(`Could not start dashboard on ${host}:${port}: ${error.message}`));
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const actualPort = address.port;
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${actualPort}`;

  const close = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const client of [...clients]) {
        try {
          client.end();
        } catch {
          /* ignore */
        }
      }
      clients.clear();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections?.();
    });

  return { server, host, port: actualPort, url, close };
}
