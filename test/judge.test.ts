import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { judgeRun, detectLintCommand, detectTestCommand, scanPatchHygiene } from '../src/judge.js';
import { runFleet } from '../src/runner.js';
import type { FleetState } from '../src/types.js';
import { cleanupDir, demoRepo, makeTempDir, readJson, repoFromFiles } from './helpers.js';

test('judge: sim passes and ranks first, echo fails; overrides persist on re-judge', async () => {
  const repo = demoRepo('judge');
  try {
    const run = await runFleet({
      task: 'Fix cartTotal and add edge-case tests',
      dir: repo.dir,
      agents: ['sim', 'echo'],
      autoJudge: false,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.results, undefined);

    const judged = await judgeRun({ repoRoot: repo.dir, runId: run.id });
    assert.equal(judged.status, 'judged');
    assert.equal(judged.winner, 'sim');
    const result = judged.results!;
    assert.equal(result.winner, 'sim');
    assert.equal(result.verifyCommand, 'npm test');
    assert.equal(result.lintCommand, 'npm run lint');
    assert.equal(result.entries.length, 2);
    assert.deepEqual(result.entries.map((entry) => entry.agentId), ['sim', 'echo']);
    assert.deepEqual(result.entries.map((entry) => entry.rank), [1, 2]);

    const sim = result.entries[0]!;
    assert.equal(sim.agentStatus, 'completed');
    assert.equal(sim.verification.status, 'pass');
    assert.equal(sim.verification.command, 'npm test');
    assert.equal(sim.verification.exitCode, 0);
    assert.equal(sim.verification.timedOut, false);
    assert.ok(sim.verification.durationMs >= 0);
    assert.equal(sim.lint.status, 'pass');
    assert.equal(sim.lint.command, 'npm run lint');
    assert.equal(sim.lint.exitCode, 0);
    assert.deepEqual(sim.lint.issues, []);
    assert.deepEqual(sim.lint.warnings, []);
    assert.deepEqual(sim.diff.files.slice().sort(), ['src/cart.js', 'test/cart.test.js']);
    assert.equal(sim.diff.filesChanged, 2);
    assert.ok(sim.diff.added > 0);
    assert.equal(sim.breakdown.verification, 60);
    assert.equal(sim.breakdown.lint, 10);
    assert.equal(sim.breakdown.execution, 0);
    assert.ok(sim.score > 40 && sim.score <= 80, `unexpected score ${sim.score}`);
    // Breakdown components add up to the reported score.
    const sum =
      sim.breakdown.verification + sim.breakdown.lint + sim.breakdown.execution + sim.breakdown.speed -
      sim.breakdown.diffPenalty - sim.breakdown.filesPenalty;
    assert.ok(Math.abs(Math.round(sum * 10) / 10 - sim.score) <= 0.11);
    assert.equal(sim.branch, `fleet/${run.id}/sim`);
    assert.ok(sim.commit);

    const echo = result.entries[1]!;
    assert.equal(echo.agentStatus, 'completed');
    assert.equal(echo.verification.status, 'fail');
    assert.notEqual(echo.verification.exitCode, 0);
    assert.ok(echo.verification.outputTail.length > 0);
    assert.equal(echo.lint.status, 'pass');
    assert.deepEqual(echo.diff.files, ['ECHO_PLAN.md']);
    assert.equal(echo.breakdown.verification, 0);
    assert.ok(echo.score < sim.score);

    // Persisted ranked result matches the returned record.
    const persisted = readJson<FleetState>(path.join(repo.dir, '.fleetdeck', 'state.json'));
    assert.equal(persisted.runs[run.id]?.winner, 'sim');
    assert.equal(persisted.runs[run.id]?.results?.entries[0]?.agentId, 'sim');
    assert.equal(persisted.runs[run.id]?.status, 'judged');

    // Re-judge with explicit commands: overrides are applied and persisted.
    const rejudged = await judgeRun({
      repoRoot: repo.dir,
      runId: run.id,
      verify: 'node --test',
      lint: 'node --check src/cart.js',
    });
    assert.equal(rejudged.winner, 'sim');
    assert.equal(rejudged.results?.verifyCommand, 'node --test');
    assert.equal(rejudged.results?.lintCommand, 'node --check src/cart.js');
    assert.equal(rejudged.options.verifyCommand, 'node --test');
    assert.equal(rejudged.options.lintCommand, 'node --check src/cart.js');
    assert.equal(rejudged.results?.entries[0]?.verification.status, 'pass');
    assert.equal(rejudged.results?.entries[1]?.verification.status, 'fail');

    await assert.rejects(
      () => judgeRun({ repoRoot: repo.dir, runId: run.id, verify: '   ' }),
      /--verify must not be empty/,
    );
  } finally {
    repo.cleanup();
  }
});

test('judge: all candidates failing verification yields no winner', async () => {
  const repo = demoRepo('judge-fail');
  try {
    const run = await runFleet({
      task: 'Fix the cart bug',
      dir: repo.dir,
      agents: ['echo'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'judged');
    assert.equal(run.winner, null);
    const entry = run.results!.entries[0]!;
    assert.equal(entry.agentId, 'echo');
    assert.equal(entry.rank, 1);
    assert.equal(entry.verification.status, 'fail');
    assert.equal(entry.lint.status, 'pass');
    assert.ok(entry.score >= 0 && entry.score < 30);
  } finally {
    repo.cleanup();
  }
});

test('judge: diff hygiene flags conflict markers and warns on debug leftovers', async () => {
  const repo = repoFromFiles('hygiene', {
    'package.json': JSON.stringify({
      name: 'hygiene-fixture',
      private: true,
      type: 'module',
      scripts: { test: 'node --test' },
    }, null, 2) + '\n',
    'src/app.js': 'export function run() {\n  return 1;\n}\n',
    'test/ok.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.equal(1, 1); });\n",
    'fleetdeck.sim.json': JSON.stringify({
      sim: [
        { file: 'CONFLICT.md', content: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> fleet\n' },
        { file: 'src/app.js', content: "export function run() {\n  console.log('debug');\n  return 1;\n}\n" },
      ],
    }, null, 2) + '\n',
  });
  try {
    const run = await runFleet({
      task: 'Ship something',
      dir: repo.dir,
      agents: ['sim'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'judged');
    const entry = run.results!.entries[0]!;
    assert.equal(entry.verification.status, 'pass');
    assert.equal(run.results!.lintCommand, null);
    assert.equal(entry.lint.command, null);
    assert.equal(entry.lint.status, 'fail');
    assert.deepEqual(entry.lint.issues, ['Conflict marker left in CONFLICT.md']);
    assert.deepEqual(entry.lint.warnings, ['Debug statement added in src/app.js']);
    // Verification still dominates and the candidate is the only one.
    assert.equal(run.winner, 'sim');
    assert.equal(entry.breakdown.lint, 0);

    const hygiene = scanPatchHygiene(
      'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1,2 @@\n+<<<<<<< HEAD\n+debugger;\n',
    );
    assert.deepEqual(hygiene.issues, ['Conflict marker left in x.ts']);
    assert.deepEqual(hygiene.warnings, ['Debug statement added in x.ts']);
  } finally {
    repo.cleanup();
  }
});

test('judge: no test command detected means verification skipped and documented', async () => {
  const repo = repoFromFiles('no-tests', {
    'README.md': '# Notes only\n',
    'notes.txt': 'hello\n',
  });
  try {
    const run = await runFleet({
      task: 'Write a deterministic note',
      dir: repo.dir,
      agents: ['sim'],
      autoJudge: true,
      env: { FLEETDECK_SIM_DELAY_MS: '0' },
    });
    assert.equal(run.status, 'judged');
    assert.equal(run.winner, 'sim');
    const result = run.results!;
    assert.equal(result.verifyCommand, null);
    assert.equal(result.lintCommand, null);
    const entry = result.entries[0]!;
    assert.equal(entry.verification.status, 'skipped');
    assert.equal(entry.verification.command, null);
    assert.match(entry.verification.note ?? '', /No test command detected/);
    assert.equal(entry.lint.status, 'skipped');
    assert.equal(entry.breakdown.verification, 30);
    assert.equal(entry.breakdown.lint, 5);
    assert.deepEqual(entry.diff.files, ['FLEETDECK_SIM.md']);
    assert.equal(entry.error, undefined);
  } finally {
    repo.cleanup();
  }
});

test('command detection: package managers, cargo, go, pytest, make, and lint scripts', () => {
  const dir = makeTempDir('detect');
  try {
    assert.equal(detectTestCommand(dir), null);
    assert.equal(detectLintCommand(dir), null);

    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { test: 'node --test', lint: 'eslint .' },
    }));
    assert.equal(detectTestCommand(dir), 'npm test');
    assert.equal(detectLintCommand(dir), 'npm run lint');

    writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    assert.equal(detectTestCommand(dir), 'pnpm test');
    assert.equal(detectLintCommand(dir), 'pnpm run lint');
    rmSync(path.join(dir, 'pnpm-lock.yaml'));

    writeFileSync(path.join(dir, 'yarn.lock'), '# yarn lockfile\n');
    assert.equal(detectTestCommand(dir), 'yarn test');
    assert.equal(detectLintCommand(dir), 'yarn run lint');
    rmSync(path.join(dir, 'yarn.lock'));

    writeFileSync(path.join(dir, 'bun.lock'), '{}\n');
    assert.equal(detectTestCommand(dir), 'bun run test');
    assert.equal(detectLintCommand(dir), 'bun run lint');
    rmSync(path.join(dir, 'bun.lock'));

    // Default npm test placeholder is ignored; fall through to other ecosystems.
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
    }));
    assert.equal(detectTestCommand(dir), null);
    assert.equal(detectLintCommand(dir), null);

    writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "demo"\n');
    assert.equal(detectTestCommand(dir), 'cargo test');
    rmSync(path.join(dir, 'Cargo.toml'));

    writeFileSync(path.join(dir, 'go.mod'), 'module example.com/demo\n');
    assert.equal(detectTestCommand(dir), 'go test ./...');
    rmSync(path.join(dir, 'go.mod'));

    writeFileSync(path.join(dir, 'pytest.ini'), '[pytest]\n');
    const py = detectTestCommand(dir);
    assert.ok(py === 'python -m pytest -q' || py === 'python3 -m pytest -q');
    rmSync(path.join(dir, 'pytest.ini'));

    writeFileSync(path.join(dir, 'Makefile'), 'build:\n\techo build\n\ntest:\n\techo test\n');
    assert.equal(detectTestCommand(dir), 'make test');
  } finally {
    cleanupDir(dir);
  }
});
