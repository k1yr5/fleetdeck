import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseJsonLines } from '../src/agents/logger.js';
import { FleetError } from '../src/errors.js';
import { runFleet } from '../src/runner.js';
import { StateStore } from '../src/state.js';
import type { FleetState } from '../src/types.js';
import { demoRepo, gitSync, readJson, repoFromFiles } from './helpers.js';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

test('parallel run: sim and echo edit concurrently in isolated worktrees and snapshot commits', async () => {
  const repo = demoRepo('parallel');
  try {
    const task = 'Fix cartTotal so prices are added, not subtracted, and add edge-case tests.';
    const run = await runFleet({
      task,
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: false,
      verifyCommand: 'node --test',
      lintCommand: 'node --check src/cart.js',
      env: { FLEETDECK_SIM_DELAY_MS: '70' },
    });

    assert.equal(run.status, 'completed');
    assert.deepEqual(run.agentOrder, ['sim', 'echo']);
    assert.equal(run.results, undefined);
    assert.equal(run.winner, undefined);
    assert.equal(run.baseCommit, repo.baseCommit);
    assert.match(run.id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);

    const sim = run.agents.sim!;
    const echo = run.agents.echo!;
    assert.equal(sim.status, 'completed');
    assert.equal(echo.status, 'completed');
    assert.equal(sim.exitCode, 0);
    assert.equal(sim.branch, `fleet/${run.id}/sim`);
    assert.equal(echo.branch, `fleet/${run.id}/echo`);
    assert.equal(sim.worktree, path.join(repo.dir, '.fleetdeck', 'runs', run.id, 'sim'));
    assert.equal(echo.worktree, path.join(repo.dir, '.fleetdeck', 'runs', run.id, 'echo'));
    assert.ok(existsSync(sim.worktree));
    assert.ok(existsSync(echo.worktree));
    assert.equal(gitSync(['branch', '--show-current'], sim.worktree), sim.branch);
    assert.equal(gitSync(['branch', '--show-current'], echo.worktree), echo.branch);
    assert.ok(sim.commit && sim.commit !== repo.baseCommit);
    assert.ok(echo.commit && echo.commit !== repo.baseCommit);
    assert.equal(sim.snapshotCommit, true);
    assert.equal(echo.snapshotCommit, true);
    assert.equal(gitSync(['status', '--porcelain'], sim.worktree), '');

    // Parallel execution: the agent time intervals overlap.
    const simStart = Date.parse(sim.startedAt!);
    const simEnd = Date.parse(sim.finishedAt!);
    const echoStart = Date.parse(echo.startedAt!);
    const echoEnd = Date.parse(echo.finishedAt!);
    assert.ok(Math.max(simStart, echoStart) < Math.min(simEnd, echoEnd), 'agents should run concurrently');
    assert.ok((sim.elapsedMs ?? 0) >= 200, 'sim delay should make elapsed time measurable');

    // Diffs are captured per worktree, not mixed.
    assert.deepEqual(sim.diff?.files.sort(), ['src/cart.js', 'test/cart.test.js']);
    assert.equal(sim.diff?.filesChanged, 2);
    assert.ok((sim.diff?.added ?? 0) > 0);
    assert.deepEqual(echo.diff?.files, ['ECHO_PLAN.md']);
    assert.ok((echo.diff?.added ?? 0) > 0);
    const simPatch = readFileSync(sim.patchFile, 'utf8');
    const echoPatch = readFileSync(echo.patchFile, 'utf8');
    assert.ok(simPatch.includes('return total + item.price * item.qty;'));
    assert.ok(!simPatch.includes('ECHO_PLAN.md'));
    assert.ok(echoPatch.includes('ECHO_PLAN.md'));
    assert.ok(!echoPatch.includes('return total + item.price'));

    // Commits live on the candidate branches, not on main.
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), repo.baseCommit);
    assert.equal(gitSync(['show', `${sim.branch}:src/cart.js`], repo.dir).includes('total + item.price * item.qty'), true);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');

    // JSONL logs: meta -> status running -> stdout/edit -> status completed.
    const simEvents = parseJsonLines(readFileSync(sim.logFile, 'utf8'));
    assert.equal(simEvents[0]?.type, 'meta');
    assert.equal(simEvents[0]?.agentId, 'sim');
    assert.equal(simEvents[0]?.task, task);
    assert.ok(simEvents.some((event) => event.type === 'status' && event.status === 'running'));
    assert.ok(simEvents.some((event) => event.type === 'stdout' && String(event.line).includes('[sim] received task')));
    assert.ok(simEvents.some((event) => event.type === 'edit' && event.file === 'src/cart.js'));
    assert.ok(simEvents.some((event) => event.type === 'edit' && event.file === 'test/cart.test.js'));
    const finalSim = simEvents.at(-1)!;
    assert.equal(finalSim.type, 'status');
    assert.equal(finalSim.status, 'completed');
    assert.equal(finalSim.commit, sim.commit);
    const echoEvents = parseJsonLines(readFileSync(echo.logFile, 'utf8'));
    assert.ok(echoEvents.some((event) => event.type === 'edit' && event.file === 'ECHO_PLAN.md'));
    assert.equal(echoEvents.at(-1)?.status, 'completed');
    // Sequence numbers are monotonic.
    for (let i = 1; i < simEvents.length; i++) {
      assert.ok((simEvents[i]!.seq ?? 0) > (simEvents[i - 1]!.seq ?? 0));
    }

    // State is persisted atomically and no temp files are left behind.
    const store = new StateStore(repo.dir);
    const persisted = readJson<FleetState>(store.stateFile);
    assert.equal(persisted.version, 1);
    assert.equal(persisted.runs[run.id]?.status, 'completed');
    assert.ok(!readdirSync(store.fleetDir).some((name) => name.endsWith('.tmp')));
    assert.ok(!gitSync(['status', '--porcelain'], repo.dir).includes('.fleetdeck'));
  } finally {
    repo.cleanup();
  }
});

test('custom command adapter: placeholders, env vars, stdout/stderr capture, and judging', async () => {
  const fixer = [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const prompt = process.argv[2] ?? '';",
    "console.log('fixer stdout: ' + prompt);",
    "console.error('fixer stderr: worktree=' + process.env.FLEETDECK_WORKTREE + ' agent=' + process.env.FLEETDECK_AGENT_ID);",
    "const file = 'src/math.js';",
    "writeFileSync(file, readFileSync(file, 'utf8').replace('return a - b;', 'return a + b;'));",
    "console.log('fixer finished run=' + process.env.FLEETDECK_RUN_ID);",
    '',
  ].join('\n');
  const repo = repoFromFiles('custom', {
    'package.json': JSON.stringify({
      name: 'custom-fixture',
      private: true,
      type: 'module',
      scripts: { test: 'node --test' },
    }, null, 2) + '\n',
    'src/math.js': 'export function add(a, b) {\n  return a - b;\n}\n',
    'test/math.test.js': [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { add } from '../src/math.js';",
      "test('adds positive numbers', () => { assert.equal(add(2, 3), 5); });",
      "test('adds negative numbers', () => { assert.equal(add(-4, 1), -3); });",
      '',
    ].join('\n'),
    'tools/fixer.mjs': fixer,
  });
  try {
    const task = 'Fix add so it returns the sum & logs progress';
    const script = path.join(repo.dir, 'tools', 'fixer.mjs');
    const template = `"${process.execPath}" "${script}" {prompt}`;
    const run = await runFleet({
      task,
      dir: repo.dir,
      agents: ['fixer'],
      customAgents: { fixer: template },
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });

    const agent = run.agents.fixer!;
    assert.equal(run.status, 'judged');
    assert.equal(agent.adapter, 'custom');
    assert.equal(agent.kind, 'custom');
    assert.equal(agent.status, 'completed');
    assert.equal(agent.exitCode, 0);
    assert.equal(run.winner, 'fixer');
    assert.equal(run.results?.verifyCommand, 'npm test');
    assert.equal(run.results?.lintCommand, null);
    const entry = run.results!.entries[0]!;
    assert.equal(entry.verification.status, 'pass');
    assert.equal(entry.verification.exitCode, 0);
    assert.equal(entry.lint.status, 'skipped');
    assert.equal(entry.agentStatus, 'completed');
    assert.deepEqual(entry.diff.files, ['src/math.js']);
    assert.equal(entry.diff.added, 1);
    assert.equal(entry.diff.deleted, 1);
    assert.ok(entry.score > 50);

    const events = parseJsonLines(readFileSync(agent.logFile, 'utf8'));
    const stdout = events.filter((event) => event.type === 'stdout').map((event) => String(event.line));
    const stderr = events.filter((event) => event.type === 'stderr').map((event) => String(event.line));
    assert.ok(stdout.includes(`fixer stdout: ${task}`));
    assert.ok(stdout.some((line) => line.startsWith('fixer finished run=')));
    assert.ok(stderr.some((line) => line.includes(`worktree=${agent.worktree.replace(/\\/g, '/')}`) || line.includes(`worktree=${agent.worktree}`)));
    assert.ok(stderr.some((line) => line.includes('agent=fixer')));
    const patch = readFileSync(agent.patchFile, 'utf8');
    assert.ok(patch.includes('-  return a - b;'));
    assert.ok(patch.includes('+  return a + b;'));
  } finally {
    repo.cleanup();
  }
});

test('timeout kills the whole process tree and records timed_out', async () => {
  const sleeper = [
    "import { spawn } from 'node:child_process';",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "console.log('sleeper started');",
    "console.log('grandchild pid ' + child.pid);",
    "setInterval(() => {}, 1000);",
    '',
  ].join('\n');
  const repo = repoFromFiles('timeout', {
    'package.json': JSON.stringify({ name: 'sleep-fixture', private: true, type: 'module' }) + '\n',
    'README.md': '# sleep fixture\n',
    'tools/sleeper.mjs': sleeper,
  });
  try {
    const script = path.join(repo.dir, 'tools', 'sleeper.mjs');
    const template = `"${process.execPath}" "${script}" {prompt}`;
    const wallStart = Date.now();
    const run = await runFleet({
      task: 'Do nothing slowly',
      dir: repo.dir,
      agents: ['sleeper'],
      customAgents: { sleeper: template },
      timeoutMs: 700,
      autoJudge: false,
    });
    const wallMs = Date.now() - wallStart;

    assert.equal(run.status, 'failed');
    assert.equal(run.results, undefined);
    assert.match(run.error ?? '', /No agent completed successfully/);
    const agent = run.agents.sleeper!;
    assert.equal(agent.status, 'timed_out');
    assert.match(agent.error ?? '', /Timed out after 700ms/);
    assert.ok((agent.elapsedMs ?? 0) < 10_000);
    assert.ok(wallMs < 20_000, 'timeout should terminate promptly instead of waiting for the full sleep');
    assert.ok(agent.commit, 'snapshot commit should still be recorded for a timed out agent');

    const events = parseJsonLines(readFileSync(agent.logFile, 'utf8'));
    const lines = events.filter((event) => event.type === 'stdout').map((event) => String(event.line));
    assert.ok(lines.includes('sleeper started'));
    const pidLine = lines.find((line) => line.startsWith('grandchild pid '));
    assert.ok(pidLine, 'grandchild pid should be logged before the timeout');
    const grandchildPid = Number(pidLine!.split(' ').pop());
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);

    // The grandchild is in a separate process from the shell; kill-tree must reach it.
    let alive = true;
    for (let attempt = 0; attempt < 20 && alive; attempt++) {
      alive = isAlive(grandchildPid);
      if (alive) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(alive, false, `grandchild pid ${grandchildPid} should have been killed with the tree`);
    const last = events.at(-1)!;
    assert.equal(last.type, 'status');
    assert.equal(last.status, 'timed_out');
  } finally {
    repo.cleanup();
  }
});

test('a failing custom agent does not block healthy candidates; unknown agents fail clearly', async () => {
  const repo = demoRepo('mixed');
  try {
    const run = await runFleet({
      task: 'Fix the cart and add tests',
      dir: repo.dir,
      agents: ['missing', 'sim'],
      customAgents: { missing: 'fleetdeck-definitely-not-a-real-binary {prompt}' },
      autoJudge: false,
      timeoutMs: 10_000,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.agents.missing?.status, 'failed');
    assert.match(run.agents.missing?.error ?? '', /exited with code/);
    assert.equal(run.agents.sim?.status, 'completed');
    const missingEvents = parseJsonLines(readFileSync(run.agents.missing!.logFile, 'utf8'));
    assert.equal(missingEvents.at(-1)?.status, 'failed');
    assert.ok(missingEvents.some((event) => event.type === 'stderr'));

    await assert.rejects(
      () => runFleet({ task: 'x', dir: repo.dir, agents: ['not-a-builtin'], autoJudge: false }),
      (error: unknown) => error instanceof FleetError && /Unknown agent "not-a-builtin"/.test(error.message),
    );
    await assert.rejects(
      () => runFleet({ task: '   ', dir: repo.dir, agents: ['sim'], autoJudge: false }),
      (error: unknown) => error instanceof FleetError && /Task must not be empty/.test(error.message),
    );
    await assert.rejects(
      () => runFleet({ task: 'x', dir: repo.dir, agents: ['sim', 'sim'], autoJudge: false }),
      (error: unknown) => error instanceof FleetError && /Duplicate agent id/.test(error.message),
    );
  } finally {
    repo.cleanup();
  }
});

test('sim fallback without a recipe adds a passing node:test probe and notes', async () => {
  const repo = repoFromFiles('sim-fallback', {
    'package.json': JSON.stringify({
      name: 'plain-node-project',
      private: true,
      type: 'module',
      scripts: { test: 'node --test' },
    }, null, 2) + '\n',
    'src/index.js': 'export const answer = 42;\n',
  });
  try {
    const run = await runFleet({
      task: 'Add a deterministic check',
      dir: repo.dir,
      agents: ['sim'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    const agent = run.agents.sim!;
    assert.equal(agent.status, 'completed');
    assert.equal(run.status, 'judged');
    assert.equal(run.winner, 'sim');
    assert.deepEqual(agent.diff?.files.sort(), ['FLEETDECK_SIM.md', 'test/fleetdeck.sim.test.mjs']);
    assert.equal(run.results?.entries[0]?.verification.status, 'pass');
    assert.ok(existsSync(agent.patchFile));
    // The recipe-less fallback is deterministic: repeat in another worktree and compare content.
    const content = gitSync(['show', `${agent.branch}:test/fleetdeck.sim.test.mjs`], repo.dir);
    assert.ok(content.includes("test('fleetdeck sim candidate note exists'"));
    // An unmodified source tree stays untouched by the fallback.
    assert.equal(gitSync(['diff', '--name-only', repo.baseCommit, agent.branch, '--', 'src/index.js'], repo.dir), '');
  } finally {
    repo.cleanup();
  }
});

test('runs from a subdirectory resolve the repository root and save state there', async () => {
  const repo = demoRepo('subdir');
  try {
    const sub = path.join(repo.dir, 'src');
    writeFileSync(path.join(repo.dir, 'SUB_MARKER.txt'), '', 'utf8');
    const run = await runFleet({
      task: 'Fix the cart from a subdirectory',
      dir: sub,
      agents: ['sim'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.repoRoot, repo.dir);
    assert.ok(existsSync(path.join(repo.dir, '.fleetdeck', 'state.json')));
    assert.equal(run.status, 'judged');
  } finally {
    repo.cleanup();
  }
});
