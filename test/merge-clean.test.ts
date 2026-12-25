import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanRun } from '../src/clean.js';
import { FleetError } from '../src/errors.js';
import { branchExists } from '../src/git.js';
import { judgeRun } from '../src/judge.js';
import { mergeRun } from '../src/merge.js';
import { runFleet } from '../src/runner.js';
import { StateStore } from '../src/state.js';
import { demoRepo, gitSync, repoFromFiles } from './helpers.js';

test('merge winner with a real merge commit, clean its worktree/branch, clean the rest, then purge', async () => {
  const repo = demoRepo('merge');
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
    const sim = run.agents.sim!;
    const echo = run.agents.echo!;

    const merged = await mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'sim' });
    assert.deepEqual(merged.cleanup, { worktreeRemoved: true, branchDeleted: true });
    assert.equal(merged.cleanupWarning, undefined);
    assert.equal(merged.run.status, 'merged');
    assert.equal(merged.run.winner, 'sim');
    assert.ok(merged.run.results);
    assert.equal(merged.run.merged?.agentId, 'sim');
    assert.equal(merged.run.merged?.commit, merged.mergeCommit);
    assert.equal(merged.run.merged?.worktreeRemoved, true);
    assert.equal(merged.run.merged?.branchDeleted, true);
    assert.equal(merged.run.agents.sim?.merged, true);
    assert.equal(merged.run.agents.sim?.cleaned, true);
    assert.ok(merged.run.agents.sim?.mergedAt);

    // Main contains the merge commit with two parents and the winning content.
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), merged.mergeCommit);
    assert.notEqual(merged.mergeCommit, repo.baseCommit);
    assert.equal(gitSync(['rev-list', '--parents', '-n', '1', 'HEAD'], repo.dir).split(/\s+/).length, 3);
    assert.equal(gitSync(['log', '-1', '--format=%s'], repo.dir), `fleetdeck: merge sim from run ${run.id}`);
    assert.ok(readFileSync(path.join(repo.dir, 'src', 'cart.js'), 'utf8').includes('total + item.price * item.qty'));
    assert.ok(!readFileSync(path.join(repo.dir, 'test', 'cart.test.js'), 'utf8').includes('echo'));
    assert.ok(existsSync(path.join(repo.dir, 'test', 'cart.test.js')));
    assert.ok(!existsSync(path.join(repo.dir, 'ECHO_PLAN.md')));
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');

    // Chosen worktree + branch are cleaned; the loser stays for inspection.
    assert.equal(existsSync(sim.worktree), false);
    assert.equal(await branchExists(repo.dir, sim.branch), false);
    assert.equal(existsSync(echo.worktree), true);
    assert.equal(await branchExists(repo.dir, echo.branch), true);

    // Only one candidate can be merged per run, and merged runs cannot be re-judged.
    await assert.rejects(
      () => mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'sim' }),
      (error: unknown) => error instanceof FleetError && /already merged agent "sim"/.test(error.message),
    );
    await assert.rejects(
      () => mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'echo' }),
      (error: unknown) => error instanceof FleetError && /Only one candidate can be merged per run/.test(error.message),
    );
    await assert.rejects(
      () => judgeRun({ repoRoot: repo.dir, runId: run.id }),
      (error: unknown) => error instanceof FleetError && /already been merged/.test(error.message),
    );
    await assert.rejects(
      () => mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'nobody' }),
      (error: unknown) => error instanceof FleetError && /Run .* already merged|Unknown agent/.test(error.message),
    );

    // Clean removes the losing candidate, keeps logs, saved patches, results and merge info.
    const cleaned = await cleanRun({ repoRoot: repo.dir, runId: run.id });
    assert.equal(cleaned.run.status, 'cleaned');
    assert.equal(cleaned.run.merged?.agentId, 'sim');
    assert.equal(cleaned.run.merged?.commit, merged.mergeCommit);
    assert.ok(cleaned.run.cleanedAt);
    assert.equal(cleaned.purged, false);
    assert.equal(cleaned.run.purged, undefined);
    assert.ok(cleaned.run.results);
    assert.deepEqual(
      cleaned.removed.find((entry) => entry.agentId === 'echo'),
      { agentId: 'echo', worktreeRemoved: true, branchDeleted: true },
    );
    assert.equal(existsSync(echo.worktree), false);
    assert.equal(await branchExists(repo.dir, echo.branch), false);
    assert.ok(existsSync(sim.logFile));
    assert.ok(existsSync(echo.logFile));
    assert.ok(existsSync(sim.patchFile));
    assert.ok(existsSync(echo.patchFile));
    assert.equal(cleaned.run.agents.echo?.cleaned, true);

    // Idempotent clean while keeping artifacts.
    const cleanedAgain = await cleanRun({ repoRoot: repo.dir, runId: run.id });
    assert.equal(cleanedAgain.purged, false);
    assert.ok(cleanedAgain.removed.every((entry) => !entry.worktreeRemoved && !entry.branchDeleted));
    assert.ok(existsSync(echo.logFile));

    // Purge deletes logs and saved patches; state and ranked results remain.
    const purged = await cleanRun({ repoRoot: repo.dir, runId: run.id, purge: true });
    assert.equal(purged.purged, true);
    assert.equal(purged.run.purged, true);
    assert.equal(existsSync(new StateStore(repo.dir).runDir(run.id)), false);
    assert.equal(existsSync(echo.logFile), false);
    assert.equal(existsSync(sim.patchFile), false);
    assert.ok(purged.run.results);
    assert.equal(purged.run.merged?.commit, merged.mergeCommit);

    const afterPurge = await cleanRun({ repoRoot: repo.dir, runId: run.id });
    assert.equal(afterPurge.run.status, 'cleaned');
    assert.equal(afterPurge.run.purged, true);
    assert.equal(afterPurge.purged, false);
  } finally {
    repo.cleanup();
  }
});

test('merge refuses a dirty main worktree, then succeeds after the user cleans it', async () => {
  const repo = demoRepo('dirty-main');
  try {
    const run = await runFleet({
      task: 'Fix the cart',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    const originalCart = readFileSync(path.join(repo.dir, 'src', 'cart.js'), 'utf8');
    writeFileSync(path.join(repo.dir, 'src', 'cart.js'), '// local work in progress\nexport const wip = 1;\n', 'utf8');
    writeFileSync(path.join(repo.dir, 'scratch.txt'), 'untracked\n', 'utf8');

    await assert.rejects(
      () => mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'sim' }),
      (error: unknown) => error instanceof FleetError && /uncommitted changes/.test(error.message),
    );
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), repo.baseCommit);
    assert.equal(existsSync(path.join(repo.dir, '.git', 'MERGE_HEAD')), false);
    assert.ok(existsSync(run.agents.sim!.worktree));
    assert.equal(await branchExists(repo.dir, run.agents.sim!.branch), true);
    const stateAfterRefusal = new StateStore(repo.dir).load().runs[run.id]!;
    assert.equal(stateAfterRefusal.merged, undefined);
    assert.equal(stateAfterRefusal.status, 'completed');
    assert.equal(gitSync(['status', '--porcelain'], repo.dir).includes('src/cart.js'), true);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir).includes('scratch.txt'), true);

    // User cleans up main, then merge succeeds.
    writeFileSync(path.join(repo.dir, 'src', 'cart.js'), originalCart, 'utf8');
    rmSync(path.join(repo.dir, 'scratch.txt'));
    const merged = await mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'sim' });
    assert.equal(merged.run.status, 'merged');
    assert.ok(readFileSync(path.join(repo.dir, 'src', 'cart.js'), 'utf8').includes('total + item.price * item.qty'));
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
  } finally {
    repo.cleanup();
  }
});

test('merge conflict is aborted, leaves main untouched, and keeps the candidate worktree', async () => {
  const repo = demoRepo('conflict');
  try {
    const run = await runFleet({
      task: 'Fix the cart',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    // Advance main with a conflicting edit on the same line.
    const cartFile = path.join(repo.dir, 'src', 'cart.js');
    writeFileSync(
      cartFile,
      readFileSync(cartFile, 'utf8').replace(
        'return total - item.price * item.qty;',
        'return total + item.price * item.qty + 1; // main moved on',
      ),
      'utf8',
    );
    gitSync(['add', '-A'], repo.dir);
    gitSync(['commit', '-m', 'conflicting main change'], repo.dir);
    const mainBefore = gitSync(['rev-parse', 'HEAD'], repo.dir);

    await assert.rejects(
      () => mergeRun({ repoRoot: repo.dir, runId: run.id, agentId: 'sim' }),
      (error: unknown) =>
        error instanceof FleetError &&
        /Merge failed for agent "sim"/.test(error.message) &&
        /src\/cart\.js/.test(error.message) &&
        /aborted/.test(error.message),
    );

    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), mainBefore);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
    assert.equal(existsSync(path.join(repo.dir, '.git', 'MERGE_HEAD')), false);
    assert.ok(existsSync(run.agents.sim!.worktree));
    assert.equal(await branchExists(repo.dir, run.agents.sim!.branch), true);
    const state = new StateStore(repo.dir).load().runs[run.id]!;
    assert.equal(state.merged, undefined);
    assert.equal(state.status, 'judged');
    assert.equal(state.winner, 'sim');

    // Cleanup still works after a failed merge.
    const cleaned = await cleanRun({ repoRoot: repo.dir, runId: run.id });
    assert.equal(cleaned.run.status, 'cleaned');
    assert.ok(cleaned.removed.every((entry) => entry.worktreeRemoved && entry.branchDeleted));
  } finally {
    repo.cleanup();
  }
});

test('clean refuses an active run unless forced, and removes dirty worktrees left behind', async () => {
  const repo = demoRepo('clean-active');
  try {
    const run = await runFleet({
      task: 'Fix the cart',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    // Simulate a live owner process by marking the run as in-flight under this test's pid.
    const store = new StateStore(repo.dir);
    store.update((state) => {
      const record = state.runs[run.id]!;
      record.status = 'running';
      record.ownerPid = process.pid;
      record.agents.echo!.status = 'running';
    });

    await assert.rejects(
      () => cleanRun({ repoRoot: repo.dir, runId: run.id }),
      (error: unknown) => error instanceof FleetError && /still in progress/.test(error.message),
    );
    assert.ok(existsSync(run.agents.echo!.worktree));

    // Dirty the echo worktree so cleanup must use force.
    writeFileSync(path.join(run.agents.echo!.worktree, 'leftover.tmp'), 'agent temp file\n', 'utf8');
    writeFileSync(path.join(run.agents.echo!.worktree, 'ECHO_PLAN.md'), 'uncommitted edit\n', 'utf8');

    const forced = await cleanRun({ repoRoot: repo.dir, runId: run.id, force: true });
    assert.equal(forced.staleRunRecovered, true);
    assert.equal(forced.run.status, 'cleaned');
    for (const agent of Object.values(run.agents)) {
      assert.equal(existsSync(agent.worktree), false);
      assert.equal(await branchExists(repo.dir, agent.branch), false);
    }
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
    assert.ok(forced.removed.every((entry) => entry.worktreeRemoved && entry.branchDeleted));

    // A stale run whose owner pid is gone can be cleaned without --force.
    const second = await runFleet({
      task: 'Fix the cart again',
      dir: repo.dir,
      agents: ['echo'],
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(second.status, 'completed');
    store.update((state) => {
      const record = state.runs[second.id]!;
      record.status = 'running';
      // PID 0 is never a live process for kill(pid, 0) checks in our helper.
      record.ownerPid = 2_000_000_000;
    });
    const recovered = await cleanRun({ repoRoot: repo.dir, runId: second.id });
    assert.equal(recovered.staleRunRecovered, true);
    assert.equal(recovered.run.status, 'cleaned');
    assert.equal(existsSync(second.agents.echo!.worktree), false);
  } finally {
    repo.cleanup();
  }
});

test(
  'clean --force on a live locked worktree reports an actionable FleetError, then succeeds once the agent exits',
  { skip: process.platform !== 'win32' },
  async () => {
    const repo = repoFromFiles('live-force-clean', {
      'README.md': '# live force-clean probe\n',
      'hang-agent.mjs': 'setTimeout(() => {}, 60000);\n',
    });
    let activeRun: ReturnType<typeof runFleet> | undefined;
    let agentPid: number | undefined;
    try {
      activeRun = runFleet({
        task: 'Live force-clean probe',
        dir: repo.dir,
        agents: ['hang'],
        customAgents: { hang: 'node hang-agent.mjs' },
        timeoutMs: 60_000,
        autoJudge: false,
      });

      const store = new StateStore(repo.dir);
      let runId = '';
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const state = store.load();
        const running = Object.values(state.runs).find(
          (candidate) => candidate.status === 'running' && candidate.agents.hang?.status === 'running',
        );
        const pid = running?.agents.hang?.pid;
        if (running && typeof pid === 'number') {
          runId = running.id;
          agentPid = pid;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(runId && agentPid, 'the hanging custom agent should reach running state with a pid');

      // While node.exe is alive with its cwd inside the worktree, Windows locks the directory.
      let cleanError: unknown;
      try {
        await cleanRun({ repoRoot: repo.dir, runId, force: true });
      } catch (error) {
        cleanError = error;
      }
      assert.ok(cleanError instanceof FleetError, `expected FleetError, got: ${String(cleanError)}`);
      assert.match(cleanError.message, /Could not remove worktree at/);
      assert.match(cleanError.message, /in use or locked/);
      assert.match(cleanError.message, /Close any live agent, terminal, editor, browser or dashboard viewer/);
      assert.match(cleanError.message, /retry "fleetdeck clean --force"/);
      assert.doesNotMatch(cleanError.message, /EPERM, Permission denied:\s*'/);

      const stillRunning = store.load().runs[runId]!;
      assert.equal(stillRunning.status, 'running');
      assert.equal(stillRunning.agents.hang?.status, 'running');
      assert.equal(stillRunning.cleanedAt, undefined);

      // Stop the live agent tree; the runner finishes and a retry removes the worktree and branch.
      spawnSync('taskkill', ['/PID', String(agentPid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000,
      });
      const finished = await activeRun;
      activeRun = undefined;
      assert.equal(finished.status, 'failed');

      const cleaned = await cleanRun({ repoRoot: repo.dir, runId, force: true });
      assert.equal(cleaned.run.status, 'cleaned');
      assert.equal(existsSync(stillRunning.agents.hang!.worktree), false);
      assert.equal(cleaned.removed[0]?.worktreeRemoved, true);
      assert.equal(cleaned.removed[0]?.branchDeleted, true);
    } finally {
      if (agentPid !== undefined) {
        spawnSync('taskkill', ['/PID', String(agentPid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 10_000,
        });
      }
      if (activeRun) {
        await Promise.race([
          activeRun.catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      }
      repo.cleanup();
    }
  },
);
