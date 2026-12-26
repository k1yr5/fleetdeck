import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentLogger, parseJsonLines } from '../src/agents/logger.js';
import { mergeRun } from '../src/merge.js';
import { runFleet } from '../src/runner.js';
import { emptyState, ownEntry, resolveRunId, StateStore } from '../src/state.js';
import type { FleetState, RunRecord } from '../src/types.js';
import { cleanupDir, gitSync, makeTempDir, parseJsonOutput, repoFromFiles, runCli, runCliAsync } from './helpers.js';

const IS_WIN = process.platform === 'win32';
const RAW_GIT = /index\.lock|MERGE_HEAD exists|not concluded your merge|Unable to create|stash failed|would be overwritten|Another git process|update_ref failed|fatal:/i;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killPid(pid: number): void {
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    /* already gone */
  }
}

test('B8: prototype-named run and agent ids report unknown instead of resolving through Object.prototype', () => {
  const protoNames = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
  const empty = emptyState();
  for (const name of protoNames) {
    assert.throws(() => resolveRunId(empty, name), new RegExp(`Run not found: ${name}\\.`));
    assert.equal(ownEntry(empty.runs, name), undefined);
  }

  const repo = repoFromFiles('proto-ids', { 'README.md': 'hello\n' });
  try {
    // Empty state: `status constructor` used to crash with "unexpected error"
    // (and `--json` printed `undefined`) because Object.prototype.constructor is truthy.
    for (const name of protoNames) {
      const human = runCli(['status', name], { cwd: repo.dir });
      assert.notEqual(human.status, 0);
      assert.match(human.stderr, new RegExp(`Run not found: ${name}\\.`));
      assert.ok(!/unexpected error|TypeError/.test(human.stderr), human.stderr);
      const json = runCli(['status', name, '--json'], { cwd: repo.dir });
      assert.notEqual(json.status, 0);
      assert.equal(json.stdout, '');
    }

    const runResult = runCli(['run', 'say hi', '--agents', 'sim', '--no-judge', '--json'], { cwd: repo.dir });
    assert.equal(runResult.status, 0, runResult.stderr);
    const run = parseJsonOutput<RunRecord>(runResult.stdout);
    for (const name of ['constructor', 'toString', '__proto__']) {
      assert.equal(ownEntry(run.agents, name), undefined);
      const diff = runCli(['diff', run.id, name], { cwd: repo.dir });
      assert.notEqual(diff.status, 0);
      assert.match(diff.stderr, new RegExp(`Unknown agent "${name}" for run ${run.id}`));
      assert.ok(!/unexpected error|TypeError/.test(diff.stderr), diff.stderr);
    }
  } finally {
    repo.cleanup();
  }
});

test('B1: timeout kills a background grandchild holding stdio and returns promptly', async () => {
  const backgroundAgent = [
    "import { spawn } from 'node:child_process';",
    "const options = process.platform === 'win32'",
    "  ? { stdio: ['ignore', 1, 2], detached: true, windowsHide: true }",
    "  : { stdio: 'inherit' };",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);",
    "console.log('GRANDCHILD ' + child.pid);",
    'child.unref();',
    '',
  ].join('\n');
  const repo = repoFromFiles('h-bg', { 'README.md': '# bg\n', 'tools/bg-agent.mjs': backgroundAgent });
  let grandchildPid: number | undefined;
  try {
    const started = Date.now();
    const run = await runFleet({
      task: 'spawn a background grandchild',
      dir: repo.dir,
      agents: ['bg'],
      customAgents: { bg: `"${process.execPath}" "tools/bg-agent.mjs" {prompt}` },
      timeoutMs: 600,
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    const wallMs = Date.now() - started;
    const agent = run.agents.bg!;
    assert.equal(run.status, 'failed');
    assert.equal(agent.status, 'timed_out');
    assert.match(agent.error ?? '', /Timed out after 600ms/);
    assert.ok(wallMs < 15_000, `timed-out run should not wait for the pipe-holding grandchild (took ${wallMs}ms)`);
    assert.ok((agent.elapsedMs ?? 0) < 10_000);

    const raw = readFileSync(agent.logFile, 'utf8');
    const match = /GRANDCHILD (\d+)/.exec(raw);
    assert.ok(match, `GRANDCHILD pid should be logged; log: ${raw.slice(0, 300)}`);
    grandchildPid = Number(match[1]);
    for (let attempt = 0; attempt < 20 && pidAlive(grandchildPid); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(pidAlive(grandchildPid), false, `grandchild pid ${grandchildPid} must not survive timeout`);
    const events = parseJsonLines(raw);
    assert.equal(events.at(-1)?.type, 'status');
    assert.equal(events.at(-1)?.status, 'timed_out');
  } finally {
    if (grandchildPid !== undefined && pidAlive(grandchildPid)) killPid(grandchildPid);
    repo.cleanup();
  }
});

test('B2: concurrent runs serialize state updates without lost runs, orphan dirs or locks', async () => {
  const repo = repoFromFiles('h-conc-run', { 'README.md': '# concurrent runs\n' });
  try {
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        runCliAsync(['run', `Concurrent run ${index}`, '--agents', 'sim,echo', '--no-judge', '--json'], {
          cwd: repo.dir,
          env: { FLEETDECK_SIM_DELAY_MS: '40' },
        }),
      ),
    );
    for (const [index, result] of results.entries()) {
      assert.equal(result.status, 0, `run ${index} failed: ${result.stderr}`);
      assert.ok(!/unexpected error|TypeError|EPERM/.test(result.stderr), result.stderr);
    }
    const records = results.map((result) => parseJsonOutput<RunRecord>(result.stdout));
    const returnedIds = records.map((record) => record.id);
    assert.equal(new Set(returnedIds).size, 4, 'all four runs must receive distinct ids');
    for (const record of records) {
      assert.equal(record.status, 'completed');
      assert.equal(record.agents.sim?.status, 'completed');
      assert.equal(record.agents.echo?.status, 'completed');
    }

    const store = new StateStore(repo.dir);
    const state = JSON.parse(readFileSync(store.stateFile, 'utf8')) as FleetState;
    const stateIds = Object.keys(state.runs);
    assert.equal(stateIds.length, 4);
    for (const id of returnedIds) assert.ok(state.runs[id], `state.json is missing concurrent run ${id}`);
    const runDirs = readdirSync(store.runsDir).sort();
    assert.deepEqual(runDirs, [...returnedIds].sort(), 'every run directory must belong to a recorded run');
    for (const id of returnedIds) {
      assert.ok(state.runs[id]!.agents.sim?.diff?.files?.length);
      assert.ok(state.runs[id]!.agents.echo?.diff?.files?.length);
    }
    assert.deepEqual(
      readdirSync(store.fleetDir).filter((name) => name.endsWith('.lock')),
      [],
      'no lock files should remain after concurrent runs finish',
    );
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');

    // A stale lock owned by a dead local pid is reclaimed automatically.
    writeFileSync(
      store.lockFile,
      JSON.stringify({ token: 'stale-token', pid: 2_000_000_000, hostname: os.hostname(), createdAt: Date.now(), label: 'state' }),
      'utf8',
    );
    const firstId = records[0]!.id;
    store.update((draft) => {
      draft.runs[firstId]!.task = 'updated after stale lock';
    });
    assert.equal(existsSync(store.lockFile), false);
    assert.equal(store.load().runs[firstId]?.task, 'updated after stale lock');
    assert.equal(Object.keys(store.load().runs).length, 4);
  } finally {
    repo.cleanup();
  }
});

test('B3: concurrent merges serialize with one winner, clean guard errors, and clean main', async () => {
  const rawGit = RAW_GIT;
  async function seed(repoDir: string, agents: string): Promise<RunRecord> {
    const result = await runCliAsync(['run', 'merge race seed', '--agents', agents, '--no-judge', '--json'], {
      cwd: repoDir,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(result.status, 0, result.stderr);
    return parseJsonOutput<RunRecord>(result.stdout);
  }

  const repoA = repoFromFiles('h-race-diff', { 'README.md': '# race diff\n' });
  try {
    const run = await seed(repoA.dir, 'sim,echo');
    const baseHead = gitSync(['rev-parse', 'HEAD'], repoA.dir);
    const outcomes = await Promise.all(
      ['sim', 'echo'].map((agent) => runCliAsync(['merge', run.id, agent, '--json'], { cwd: repoA.dir })),
    );
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), [0, 1]);
    const winnerIndex = outcomes.findIndex((outcome) => outcome.status === 0);
    const winnerAgent = winnerIndex === 0 ? 'sim' : 'echo';
    const loser = outcomes.find((outcome) => outcome.status !== 0)!;
    const loserAgent = winnerAgent === 'sim' ? 'echo' : 'sim';
    const winner = parseJsonOutput<{ ok: boolean; mergeCommit: string; cleanup: { worktreeRemoved: boolean; branchDeleted: boolean } }>(
      outcomes[winnerIndex]!.stdout,
    );
    assert.equal(winner.ok, true);
    assert.deepEqual(winner.cleanup, { worktreeRemoved: true, branchDeleted: true });
    assert.match(loser.stderr, /already merged agent/);
    assert.ok(!rawGit.test(loser.stderr), `loser stderr leaked git internals: ${loser.stderr}`);
    assert.ok(!/unexpected error|abort did not complete/i.test(loser.stderr));

    const head = gitSync(['rev-parse', 'HEAD'], repoA.dir);
    assert.equal(head, winner.mergeCommit);
    assert.notEqual(head, baseHead);
    assert.equal(gitSync(['rev-list', '--count', '--merges', `${baseHead}..HEAD`], repoA.dir), '1');
    assert.equal(gitSync(['status', '--porcelain'], repoA.dir), '');
    assert.equal(existsSync(path.join(repoA.dir, '.git', 'MERGE_HEAD')), false);
    const state = JSON.parse(readFileSync(new StateStore(repoA.dir).stateFile, 'utf8')) as FleetState;
    assert.equal(state.runs[run.id]?.merged?.agentId, winnerAgent);
    assert.equal(state.runs[run.id]?.merged?.commit, head);
    assert.equal(existsSync(run.agents[winnerAgent]!.worktree), false);
    assert.equal(existsSync(run.agents[loserAgent]!.worktree), true);
  } finally {
    repoA.cleanup();
  }

  const repoB = repoFromFiles('h-race-same', { 'README.md': '# race same\n' });
  try {
    const run = await seed(repoB.dir, 'sim');
    const baseHead = gitSync(['rev-parse', 'HEAD'], repoB.dir);
    const outcomes = await Promise.all(
      Array.from({ length: 3 }, () => runCliAsync(['merge', run.id, 'sim', '--json'], { cwd: repoB.dir })),
    );
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), [0, 1, 1]);
    for (const loser of outcomes.filter((outcome) => outcome.status !== 0)) {
      assert.match(loser.stderr, /already merged agent "sim"/);
      assert.ok(!rawGit.test(loser.stderr), loser.stderr);
      assert.ok(!/unexpected error/i.test(loser.stderr));
    }
    const head = gitSync(['rev-parse', 'HEAD'], repoB.dir);
    assert.notEqual(head, baseHead);
    assert.equal(gitSync(['rev-list', '--count', '--merges', `${baseHead}..HEAD`], repoB.dir), '1');
    assert.equal(gitSync(['status', '--porcelain'], repoB.dir), '');
    assert.equal(existsSync(path.join(repoB.dir, '.git', 'MERGE_HEAD')), false);
  } finally {
    repoB.cleanup();
  }
});

test('B3: git merge failures are wrapped in FleetError with guidance and no raw git internals', async () => {
  const repo = repoFromFiles('h-merge-wrap', { 'README.md': '# merge wrap\n' });
  try {
    const seed = await runCliAsync(['run', 'wrap seed', '--agents', 'sim', '--no-judge', '--json'], { cwd: repo.dir });
    assert.equal(seed.status, 0, seed.stderr);
    const run = parseJsonOutput<RunRecord>(seed.stdout);
    const baseHead = gitSync(['rev-parse', 'HEAD'], repo.dir);

    // Simulate another git command holding the index lock.
    const indexLock = path.join(repo.dir, '.git', 'index.lock');
    writeFileSync(indexLock, '', 'utf8');
    const blocked = await runCliAsync(['merge', run.id, 'sim', '--json'], { cwd: repo.dir });
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, '');
    assert.match(blocked.stderr, /Merge failed for agent "sim": could not apply branch/);
    assert.match(blocked.stderr, /lock file, or a repository hook may be blocking the merge/);
    assert.ok(!/unexpected error|fatal:|index\.lock|Unable to create|Another git process/i.test(blocked.stderr), blocked.stderr);
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), baseHead);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
    assert.equal(existsSync(path.join(repo.dir, '.git', 'MERGE_HEAD')), false);
    const stateBefore = JSON.parse(readFileSync(new StateStore(repo.dir).stateFile, 'utf8')) as FleetState;
    assert.equal(stateBefore.runs[run.id]?.merged, undefined);
    assert.equal(stateBefore.runs[run.id]?.status, 'completed');

    rmSync(indexLock, { force: true });
    const merged = await runCliAsync(['merge', run.id, 'sim', '--json'], { cwd: repo.dir });
    assert.equal(merged.status, 0, merged.stderr);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
  } finally {
    repo.cleanup();
  }
});

test('B4: merging a candidate whose worktree was already deleted is a clean no-op with no warning', async () => {
  const repo = repoFromFiles('h-b4', { 'README.md': '# b4\n' });
  try {
    const run = await runFleet({
      task: 'write candidate files',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    const echo = run.agents.echo!;
    rmSync(echo.worktree, { recursive: true, force: true });

    const merged = await mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'echo' });
    assert.equal(merged.cleanupWarning, undefined);
    assert.deepEqual(merged.cleanup, { worktreeRemoved: true, branchDeleted: true });
    assert.equal(merged.run.merged?.worktreeRemoved, true);
    assert.equal(merged.run.merged?.branchDeleted, true);
    assert.equal(merged.run.agents.echo?.merged, true);
    assert.equal(merged.run.agents.echo?.cleaned, true);
    assert.ok(merged.run.agents.echo?.mergedAt);
    assert.equal(merged.run.agents.echo?.cleanedAt, merged.run.agents.echo?.mergedAt);
    assert.ok(existsSync(path.join(repo.dir, 'FLEETDECK_ECHO.md')));
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
    assert.equal(gitSync(['branch', '--list', echo.branch], repo.dir), '');
    assert.ok(existsSync(run.agents.sim!.worktree));
  } finally {
    repo.cleanup();
  }
});

test('B7: AgentLogger buffers high-volume output, flushes on close and process exit, and loses no lines', async () => {
  const dir = makeTempDir('h-logger');
  try {
    const file = path.join(dir, 'logs', 'agent.jsonl');
    const log = new AgentLogger(file, 'run-log', 'agent');
    log.log('meta', { command: 'test' });
    // First event stays immediately visible.
    assert.equal(parseJsonLines(readFileSync(file, 'utf8')).length, 1);

    for (let index = 0; index < 5000; index++) {
      log.log('stdout', { line: `line-${index}` });
    }
    log.log('stdout', { line: 'nul\u0000escaped' });
    log.close();

    const raw = readFileSync(file, 'utf8');
    assert.ok(!raw.includes('\u0000'), 'raw NUL characters must be JSON-escaped in JSONL');
    assert.ok(raw.endsWith('\n'));
    const events = parseJsonLines(raw);
    assert.equal(events.length, 5002);
    assert.equal(events[0]?.type, 'meta');
    assert.equal(events[5000]?.line, 'line-4999');
    assert.equal(events[5001]?.line, 'nul\u0000escaped');
    for (let index = 1; index < events.length; index++) {
      assert.equal(events[index]?.seq, (events[index - 1]?.seq ?? 0) + 1);
    }

    // The process exit hook flushes pending lines even when the event loop never runs again.
    const exitFile = path.join(dir, 'logs', 'exit.jsonl');
    const loggerUrl = new URL('../src/agents/logger.js', import.meta.url).href;
    const script = [
      `import { AgentLogger } from ${JSON.stringify(loggerUrl)};`,
      `const log = new AgentLogger(${JSON.stringify(exitFile)}, 'run-exit', 'a');`,
      "for (let i = 0; i < 200; i++) log.log('stdout', { line: 'exit-' + i });",
      'process.exit(0);',
    ].join('\n');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    });
    assert.equal(child.status, 0, child.stderr);
    const exitEvents = parseJsonLines(readFileSync(exitFile, 'utf8'));
    assert.equal(exitEvents.length, 200);
    assert.equal(exitEvents.at(-1)?.line, 'exit-199');

    // Volume integration: thousands of stdout/stderr lines remain complete and fast.
    const spew = [
      "import fs from 'node:fs';",
      "const chunk = ('y'.repeat(60) + '\\n').repeat(500);",
      'for (let i = 0; i < 36; i++) process.stdout.write(chunk);',
      "process.stderr.write('stderr-line\\n'.repeat(1500));",
      "fs.writeFileSync('spew.txt', 'done\\n');",
      "console.log('DONE-SENTINEL');",
      '',
    ].join('\n');
    const repo = repoFromFiles('h-spew', { 'README.md': '# spew\n', 'tools/spew.mjs': spew });
    try {
      const started = Date.now();
      const run = await runFleet({
        task: 'spew logs',
        dir: repo.dir,
        agents: ['spew'],
        customAgents: { spew: 'node tools/spew.mjs' },
        autoJudge: false,
        env: { FLEETDECK_SIM_DELAY_MS: '0' },
      });
      const elapsed = Date.now() - started;
      const agent = run.agents.spew!;
      assert.equal(agent.status, 'completed', agent.error);
      const spewRaw = readFileSync(agent.logFile, 'utf8');
      const spewEvents = parseJsonLines(spewRaw);
      assert.ok(spewEvents.length >= 18_000 + 1500, `expected ~19.5k events, got ${spewEvents.length}`);
      assert.ok(spewEvents.some((event) => event.type === 'stdout' && event.line === 'DONE-SENTINEL'));
      assert.equal(spewRaw.split('\n').filter(Boolean).length, spewEvents.length, 'every JSONL line must parse');
      assert.ok(!spewRaw.includes('\u0000'));
      assert.ok(elapsed < 15_000, `buffered logging should keep the run fast (took ${elapsed}ms)`);
    } finally {
      repo.cleanup();
    }
  } finally {
    cleanupDir(dir);
  }
});
