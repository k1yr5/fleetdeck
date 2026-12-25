import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BuiltinCommandAdapter, CustomCommandAdapter } from '../src/agents/adapters.js';
import { AgentLogger } from '../src/agents/logger.js';
import { SimAdapter } from '../src/agents/sim.js';
import type { AgentContext } from '../src/agents/types.js';
import { FleetError } from '../src/errors.js';
import { branchExists } from '../src/git.js';
import { StateStore } from '../src/state.js';
import { WorktreeManager } from '../src/worktree.js';
import { cleanupDir, gitSync, makeTempDir, repoFromFiles } from './helpers.js';

const IS_WIN = process.platform === 'win32';

function agentContext(
  worktree: string,
  logDir: string,
  agentId: string,
  task: string,
  env: NodeJS.ProcessEnv,
): AgentContext {
  const runId = 'run-regression';
  return {
    runId,
    agentId,
    adapter: 'test',
    task,
    worktree,
    branch: `fleet/${runId}/${agentId}`,
    timeoutMs: 15_000,
    env,
    log: new AgentLogger(path.join(logDir, `${agentId}.jsonl`), runId, agentId),
  };
}

test('regression BUG-03: custom prompts with newlines, %VAR%, quotes, metacharacters and trailing backslash arrive verbatim', async () => {
  const root = makeTempDir('reg-custom');
  try {
    const worktree = path.join(root, 'wt');
    mkdirSync(worktree, { recursive: true });
    const outFile = path.join(root, 'argv.json');
    const recorder = path.join(root, 'rec.mjs');
    writeFileSync(
      recorder,
      "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)));\n",
      'utf8',
    );

    const task = 'Fix "login"\nSteps: explain %FLEETDECK_TEST_SECRET% & C:\\build\\out\\';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      FLEETDECK_TEST_SECRET: 's3cr3t-value',
      FLEETDECK_SIM_DELAY_MS: '0',
    };
    const template = `"${process.execPath}" "${recorder}" "${outFile}" --prompt {prompt} --agent {agent} --worktree={worktree} --run {run}`;
    const ctx = agentContext(worktree, path.join(root, 'logs'), 'multi', task, env);

    const out = await new CustomCommandAdapter(template).run(ctx);
    assert.equal(out.status, 'completed', out.error);
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), [
      '--prompt',
      task,
      '--agent',
      'multi',
      `--worktree=${worktree}`,
      '--run',
      'run-regression',
    ]);

    // No placeholder in the template: the task is appended as one final argument.
    const plainCtx = agentContext(worktree, path.join(root, 'logs'), 'plain', task, env);
    const appended = await new CustomCommandAdapter(`"${process.execPath}" "${recorder}" "${outFile}" --mode report`).run(plainCtx);
    assert.equal(appended.status, 'completed', appended.error);
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), ['--mode', 'report', task]);

    // A placeholder the user already wrapped in double quotes is not double-quoted on Windows.
    if (IS_WIN) {
      const quotedCtx = agentContext(worktree, path.join(root, 'logs'), 'quoted', task, env);
      const quoted = await new CustomCommandAdapter(`"${process.execPath}" "${recorder}" "${outFile}" --prompt "{prompt}"`).run(quotedCtx);
      assert.equal(quoted.status, 'completed', quoted.error);
      assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), ['--prompt', task]);
    }
  } finally {
    cleanupDir(root);
  }
});

test(
  'regression BUG-03: Windows built-in adapters preserve hostile multi-line tasks through cmd shims',
  { skip: !IS_WIN },
  async () => {
    const root = makeTempDir('reg-builtin');
    try {
      const binDir = path.join(root, 'bin');
      mkdirSync(binDir, { recursive: true });
      const outFile = path.join(root, 'record.json');
      const recorder = path.join(binDir, 'record.mjs');
      writeFileSync(
        recorder,
        "import { writeFileSync } from 'node:fs'; writeFileSync(process.env.FAKE_OUT, JSON.stringify({ bin: process.env.FAKE_BIN, argv: process.argv.slice(2) }));\n",
        'utf8',
      );
      for (const name of ['claude', 'codex', 'opencode', 'gemini']) {
        writeFileSync(path.join(binDir, `${name}.cmd`), `@echo off\r\nnode "${recorder}" %*\r\n`, 'utf8');
      }

      const worktree = path.join(root, 'wt');
      mkdirSync(worktree, { recursive: true });
      const task = 'Fix "login"\nSteps: explain %FLEETDECK_TEST_SECRET% & C:\\build\\out\\';
      const expected: Record<string, string[]> = {
        claude: ['-p', task, '--dangerously-skip-permissions'],
        codex: ['exec', '--full-auto', task],
        opencode: ['run', task],
        gemini: ['-p', task, '--yolo'],
      };
      const inheritedPath = process.env.PATH ?? process.env.Path ?? '';
      for (const [name, argv] of Object.entries(expected)) {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: [binDir, inheritedPath].join(path.delimiter),
          FAKE_OUT: outFile,
          FAKE_BIN: name,
          FLEETDECK_TEST_SECRET: 's3cr3t-value',
        };
        const ctx = agentContext(worktree, path.join(root, 'logs'), name, task, env);
        ctx.adapter = name;
        const out = await new BuiltinCommandAdapter(name).run(ctx);
        assert.equal(out.status, 'completed', `${name}: ${out.error ?? ''}`);
        assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), { bin: name, argv }, name);
      }
    } finally {
      cleanupDir(root);
    }
  },
);

test('regression BUG-04: SimAdapter refuses .git/.fleetdeck paths case-insensitively and with Windows trailing-dot aliases', async () => {
  const repo = repoFromFiles('reg-sim-reserved', { 'seed.txt': 'seed\n' });
  try {
    const root = makeTempDir('reg-sim-logs');
    try {
      const logDir = path.join(root, 'logs');
      const descriptionBefore = readFileSync(path.join(repo.dir, '.git', 'description'), 'utf8');
      const cases = ['.GIT/description', '.Fleetdeck/evil.txt', '.fleetdeck./x.txt', 'nested/.Git/hook.sh', '.GIT /x.txt'];

      for (const file of cases) {
        writeFileSync(
          path.join(repo.dir, 'fleetdeck.sim.json'),
          JSON.stringify({ sim: [{ file, content: 'PWNED\n' }] }),
          'utf8',
        );
        const out = await new SimAdapter('sim').run(agentContext(repo.dir, logDir, 'sim', 'test', { ...process.env, FLEETDECK_SIM_DELAY_MS: '0' }));
        assert.equal(out.status, 'failed', `${file} must be refused, got ${JSON.stringify(out)}`);
        assert.match(out.error ?? '', /refusing to edit reserved path/);
      }

      assert.equal(readFileSync(path.join(repo.dir, '.git', 'description'), 'utf8'), descriptionBefore);
      assert.ok(!existsSync(path.join(repo.dir, '.Fleetdeck')));
      assert.ok(!existsSync(path.join(repo.dir, 'nested')));
      const status = gitSync(['status', '--porcelain'], repo.dir).toLowerCase();
      assert.ok(!status.includes('.fleetdeck/evil.txt') && !status.includes('.git/') && !status.includes('.git '));

      // A normal path still works after the guard rejections.
      writeFileSync(
        path.join(repo.dir, 'fleetdeck.sim.json'),
        JSON.stringify({ sim: [{ file: 'out/ok.txt', content: 'fine\n' }] }),
        'utf8',
      );
      const ok = await new SimAdapter('sim').run(agentContext(repo.dir, logDir, 'sim', 'test', { ...process.env, FLEETDECK_SIM_DELAY_MS: '0' }));
      assert.equal(ok.status, 'completed', ok.error);
      assert.equal(readFileSync(path.join(repo.dir, 'out', 'ok.txt'), 'utf8'), 'fine\n');
    } finally {
      cleanupDir(root);
    }
  } finally {
    repo.cleanup();
  }
});

test('regression BUG-05: StateStore.load rejects malformed runs containers and run records', () => {
  const dir = makeTempDir('reg-state');
  try {
    const store = new StateStore(dir);
    mkdirSync(store.fleetDir, { recursive: true });
    const malformed = [
      '{"version":1,"runs":[]}',
      '{"version":1,"runs":{"x":null}}',
      '{"version":1,"runs":{"x":[]}}',
      '{"version":1,"runs":{"x":{}}}',
      '{"version":1,"runs":{"x":{"id":42}}}',
      '{"version":1,"runs":{"x":{"id":""}}}',
      '{"version":1,"runs":{"x":{"id":"x","agents":[]}}}',
      '{"version":1,"runs":{"x":{"id":"x","agents":{"a":null}}}}',
      '{"version":1,"runs":{"x":{"id":"x","agentOrder":"a"}}}',
      '{"version":1,"runs":{"x":{"id":"x","agentOrder":[1]}}}',
    ];
    for (const raw of malformed) {
      writeFileSync(store.stateFile, raw, 'utf8');
      assert.throws(
        () => store.load(),
        (error: unknown) =>
          error instanceof FleetError &&
          /Unsupported or corrupt/.test(error.message) &&
          error.message.includes(store.stateFile),
        `malformed state must be rejected cleanly: ${raw}`,
      );
    }

    // Minimal valid run records (id only) and well-formed records still load.
    writeFileSync(store.stateFile, '{"version":1,"runs":{"x":{"id":"x"}}}', 'utf8');
    const minimal = store.load();
    assert.equal(minimal.runs.x?.id, 'x');
    assert.ok(!Number.isNaN(Date.parse(minimal.updatedAt)));

    writeFileSync(
      store.stateFile,
      JSON.stringify({ version: 1, runs: { y: { id: 'y', agents: { sim: { id: 'sim' } }, agentOrder: ['sim'] } } }),
      'utf8',
    );
    const structured = store.load();
    assert.equal(structured.runs.y?.agents.sim?.id, 'sim');
    assert.deepEqual(structured.runs.y?.agentOrder, ['sim']);
  } finally {
    cleanupDir(dir);
  }
});

test('regression BUG-06: worktree creation never deletes a pre-existing fleet branch on failure', async () => {
  const repo = repoFromFiles('reg-branch', { 'a.txt': 'a\n' });
  try {
    const manager = new WorktreeManager(repo.dir);
    const runId = '20261225-050607-abcd';
    const branch = `fleet/${runId}/taken`;
    gitSync(['checkout', '-b', branch], repo.dir);
    writeFileSync(path.join(repo.dir, 'precious.txt'), 'work that must not be lost\n', 'utf8');
    gitSync(['add', '-A'], repo.dir);
    gitSync(['commit', '-m', 'pre-existing branch commit'], repo.dir);
    const precious = gitSync(['rev-parse', 'HEAD'], repo.dir);
    gitSync(['checkout', 'main'], repo.dir);

    await assert.rejects(
      () => manager.create(runId, 'taken', repo.baseCommit),
      (error: unknown) =>
        error instanceof FleetError &&
        /Could not create worktree for agent "taken"/.test(error.message) &&
        /already exists/.test(error.message),
    );
    assert.equal(await branchExists(repo.dir, branch), true);
    assert.equal(gitSync(['rev-parse', branch], repo.dir), precious);
    assert.equal(existsSync(manager.worktreePath(runId, 'taken')), false);

    // A pre-existing branch sitting at the base commit is also left intact.
    const baseBranch = `fleet/${runId}/taken-at-base`;
    gitSync(['branch', baseBranch, repo.baseCommit], repo.dir);
    await assert.rejects(
      () => manager.create(runId, 'taken-at-base', repo.baseCommit),
      (error: unknown) => error instanceof FleetError && /already exists/.test(error.message),
    );
    assert.equal(await branchExists(repo.dir, baseBranch), true);
    assert.equal(gitSync(['rev-parse', baseBranch], repo.dir), repo.baseCommit);
    assert.equal(existsSync(manager.worktreePath(runId, 'taken-at-base')), false);
  } finally {
    repo.cleanup();
  }
});
