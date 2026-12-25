import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { runFleet } from '../src/runner.js';
import type { RunRecord } from '../src/types.js';
import { startUiServer } from '../src/ui/server.js';
import { PAGE_HTML } from '../src/ui/page.js';
import { demoRepo, gitSync } from './helpers.js';

interface ApiSnapshot {
  generatedAt: string;
  repoRoot: string;
  runs: RunRecord[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 6000, label = 'condition'): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await sleep(30);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('dashboard: embedded page, JSON state, SSE updates, logs/diff APIs, and merge button endpoint', async () => {
  const repo = demoRepo('ui');
  let ui: Awaited<ReturnType<typeof startUiServer>> | null = null;
  const sse: { req?: http.ClientRequest } = {};
  try {
    const run = await runFleet({
      task: 'Fix cartTotal and add edge-case tests',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'judged');
    assert.equal(run.winner, 'sim');

    ui = await startUiServer({ repoRoot: repo.dir, port: 0, host: '127.0.0.1' });
    assert.ok(ui.port > 0);
    assert.equal(ui.url, `http://127.0.0.1:${ui.port}`);

    // Embedded HTML: single page, dark theme, hook, no CDN/external scripts.
    const pageRes = await fetch(`${ui.url}/`);
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers.get('content-type') ?? '', /text\/html/);
    assert.match(pageRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const html = await pageRes.text();
    assert.ok(html.includes('One task. Five agents. One winner.'));
    assert.ok(html.includes('fleetdeck'));
    assert.ok(html.includes('data-action="merge"') || html.includes("data-action=\"merge\""));
    assert.ok(html.includes('EventSource'));
    assert.ok(!/https?:\/\//.test(html), 'dashboard page must not reference external URLs/CDNs');
    assert.ok(!/<script[^>]+src=/i.test(html));
    assert.ok(!/<link[^>]+href=["']https?:/i.test(html));
    assert.equal(html, PAGE_HTML);

    // HEAD advertises the GET body length (not 0) while sending no body.
    const pageBytes = String(Buffer.byteLength(PAGE_HTML, 'utf8'));
    for (const route of ['/', '/index.html']) {
      const headRes: Response = await fetch(`${ui.url}${route}`, { method: 'HEAD' });
      assert.equal(headRes.status, 200, route);
      assert.equal(headRes.headers.get('content-length'), pageBytes, `${route} Content-Length`);
      assert.equal(headRes.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.match(headRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
      assert.equal(await headRes.text(), '', `${route} HEAD body must be empty`);
    }
    const postRoot = await fetch(`${ui.url}/`, { method: 'POST' });
    assert.equal(postRoot.status, 405);

    // State API.
    const stateRes = await fetch(`${ui.url}/api/state`);
    assert.equal(stateRes.status, 200);
    const snapshot = (await stateRes.json()) as ApiSnapshot;
    assert.equal(snapshot.repoRoot, repo.dir);
    assert.equal(snapshot.runs.length, 1);
    assert.equal(snapshot.runs[0]?.id, run.id);
    assert.equal(snapshot.runs[0]?.winner, 'sim');
    assert.equal(snapshot.runs[0]?.results?.entries.length, 2);
    assert.ok(Date.parse(snapshot.generatedAt) > 0);

    // SSE initial snapshot.
    let sseRaw = '';
    let sseStatus = 0;
    let sseContentType = '';
    const sseReady = new Promise<void>((resolve, reject) => {
      sse.req = http.get(`${ui!.url}/api/events`, (res) => {
        sseStatus = res.statusCode ?? 0;
        sseContentType = String(res.headers['content-type'] ?? '');
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          sseRaw += chunk;
        });
        res.on('error', () => {
          /* connection torn down at test end */
        });
        resolve();
      });
      sse.req.on('error', reject);
    });
    await sseReady;
    assert.equal(sseStatus, 200);
    assert.match(sseContentType, /text\/event-stream/);
    await waitFor(() => sseRaw.includes('event: state') && sseRaw.includes(`"id":"${run.id}"`), 6000, 'initial SSE state');
    assert.ok(sseRaw.includes('retry: 1500'));
    assert.ok(sseRaw.includes('"winner":"sim"'));

    // Logs API: tail + incremental offset.
    const logTailRes = await fetch(`${ui.url}/api/runs/${run.id}/logs/sim?limit=3`);
    assert.equal(logTailRes.status, 200);
    const logTail = (await logTailRes.json()) as { events: Array<{ seq: number; type: string }>; offset: number; missing: boolean; reset: boolean };
    assert.equal(logTail.missing, false);
    assert.equal(logTail.reset, false);
    assert.ok(logTail.events.length > 0 && logTail.events.length <= 3);
    assert.ok(logTail.offset > 0);
    assert.equal(logTail.events.at(-1)?.type, 'status');

    const noNew = (await (await fetch(`${ui.url}/api/runs/${run.id}/logs/sim?offset=${logTail.offset}`)).json()) as { events: unknown[]; offset: number };
    assert.deepEqual(noNew.events, []);
    assert.equal(noNew.offset, logTail.offset);

    appendFileSync(
      run.agents.sim!.logFile,
      `${JSON.stringify({ seq: 9999, ts: new Date().toISOString(), runId: run.id, agentId: 'sim', type: 'stdout', line: 'late event from test' })}\n`,
      'utf8',
    );
    const delta = (await (await fetch(`${ui.url}/api/runs/${run.id}/logs/sim?offset=${logTail.offset}`)).json()) as {
      events: Array<{ line?: string; seq: number }>;
      offset: number;
      reset: boolean;
    };
    assert.equal(delta.reset, false);
    assert.equal(delta.events.length, 1);
    assert.equal(delta.events[0]?.line, 'late event from test');
    assert.ok(delta.offset > logTail.offset);

    // Log change alone triggers a new SSE snapshot from the 300ms poller.
    const beforeLogPolls = (sseRaw.match(/event: state/g) ?? []).length;
    await waitFor(() => (sseRaw.match(/event: state/g) ?? []).length > beforeLogPolls, 6000, 'SSE snapshot after log append');

    const unknownAgentLog = await fetch(`${ui.url}/api/runs/${run.id}/logs/nobody`);
    assert.equal(unknownAgentLog.status, 404);
    assert.equal(((await unknownAgentLog.json()) as { ok: boolean }).ok, false);

    // Diff API.
    const diffRes = await fetch(`${ui.url}/api/runs/${run.id}/diff/sim`);
    assert.equal(diffRes.status, 200);
    const diff = (await diffRes.json()) as { patch: string; truncated: boolean; missing: boolean; diffStat: { filesChanged: number } };
    assert.equal(diff.missing, false);
    assert.equal(diff.truncated, false);
    assert.ok(diff.patch.includes('+    return total + item.price * item.qty;'));
    assert.equal(diff.diffStat.filesChanged, 2);
    const diffMissing = await fetch(`${ui.url}/api/runs/${run.id}/diff/nobody`);
    assert.equal(diffMissing.status, 404);

    // Merge endpoint validation.
    const badBody = await fetch(`${ui.url}/api/merge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"runId": 5}' });
    assert.equal(badBody.status, 400);
    assert.equal(((await badBody.json()) as { ok: boolean }).ok, false);
    const badJson = await fetch(`${ui.url}/api/merge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not json' });
    assert.equal(badJson.status, 400);
    const wrongMethod = await fetch(`${ui.url}/api/merge`);
    assert.equal(wrongMethod.status, 405);

    // Merge button hits POST /api/merge -> real merge + cleanup + immediate SSE broadcast.
    const mergeRes = await fetch(`${ui.url}/api/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: run.id, agentId: 'sim' }),
    });
    assert.equal(mergeRes.status, 200);
    const merged = (await mergeRes.json()) as {
      ok: boolean;
      runId: string;
      agentId: string;
      mergeCommit: string;
      cleanup: { worktreeRemoved: boolean; branchDeleted: boolean };
      cleanupWarning: string | null;
    };
    assert.equal(merged.ok, true);
    assert.equal(merged.runId, run.id);
    assert.equal(merged.agentId, 'sim');
    assert.equal(merged.cleanupWarning, null);
    assert.deepEqual(merged.cleanup, { worktreeRemoved: true, branchDeleted: true });
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), merged.mergeCommit);
    assert.ok(readFileSync(`${repo.dir}/src/cart.js`, 'utf8').includes('total + item.price * item.qty'));
    assert.equal(existsSync(run.agents.sim!.worktree), false);
    assert.equal(existsSync(run.agents.echo!.worktree), true);

    await waitFor(() => sseRaw.includes('"status":"merged"') && sseRaw.includes(merged.mergeCommit), 6000, 'SSE merged snapshot');
    assert.ok(sseRaw.includes('"mergedAgent":"sim"') || sseRaw.includes('"merged":{"agentId":"sim"'));

    const stateAfter = (await (await fetch(`${ui.url}/api/state`)).json()) as ApiSnapshot;
    assert.equal(stateAfter.runs[0]?.status, 'merged');
    assert.equal(stateAfter.runs[0]?.merged?.commit, merged.mergeCommit);
    assert.equal(stateAfter.runs[0]?.merged?.worktreeRemoved, true);

    // Second merge attempt (another candidate or same) is rejected, leaving echo intact.
    const secondMerge = await fetch(`${ui.url}/api/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: run.id, agentId: 'echo' }),
    });
    assert.equal(secondMerge.status, 409);
    const secondBody = (await secondMerge.json()) as { ok: boolean; error: string };
    assert.equal(secondBody.ok, false);
    assert.match(secondBody.error, /already merged/);
    assert.equal(existsSync(run.agents.echo!.worktree), true);

    sse.req?.destroy();
    await ui.close();
    ui = null;
  } finally {
    sse.req?.destroy();
    if (ui) await ui.close();
    repo.cleanup();
  }
});

test('dashboard: empty repo renders the empty state and 404s unknown routes', async () => {
  const repo = demoRepo('ui-empty');
  let ui: Awaited<ReturnType<typeof startUiServer>> | null = null;
  try {
    ui = await startUiServer({ repoRoot: repo.dir, port: 0, host: '127.0.0.1' });
    const snapshot = (await (await fetch(`${ui.url}/api/state`)).json()) as ApiSnapshot;
    assert.deepEqual(snapshot.runs, []);
    assert.equal(snapshot.repoRoot, repo.dir);
    const notFound = await fetch(`${ui.url}/api/nope`);
    assert.equal(notFound.status, 404);
    assert.equal(((await notFound.json()) as { ok: boolean }).ok, false);
    const page = await fetch(`${ui.url}/`);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('No runs in this repository yet'));
    await ui.close();
    ui = null;
  } finally {
    if (ui) await ui.close();
    repo.cleanup();
  }
});
