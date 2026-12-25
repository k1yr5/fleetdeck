import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FleetError } from '../src/errors.js';
import { branchExists, ensureFleetdeckExcluded, resolveRepo } from '../src/git.js';
import { WorktreeManager } from '../src/worktree.js';
import { cleanupDir, demoRepo, gitSync, makeTempDir } from './helpers.js';

test('resolveRepo rejects non-git directories with a clean error', async () => {
  const dir = makeTempDir('nongit');
  try {
    await assert.rejects(
      () => resolveRepo(dir),
      (error: unknown) => error instanceof FleetError && /Not a git repository/.test(error.message),
    );
    await assert.rejects(
      () => resolveRepo(path.join(dir, 'does-not-exist')),
      (error: unknown) => error instanceof FleetError && /does not exist/.test(error.message),
    );
  } finally {
    cleanupDir(dir);
  }
});

test('worktree manager creates per-agent worktrees and branches, survives a dirty main tree, and force-cleans', async () => {
  const repo = demoRepo('worktree');
  try {
    // Dirty the main worktree: tracked modification + untracked file.
    writeFileSync(path.join(repo.dir, 'src', 'cart.js'), '// dirty main edit\nexport const dirty = true;\n', 'utf8');
    writeFileSync(path.join(repo.dir, 'scratch.txt'), 'untracked main scratch\n', 'utf8');

    const manager = new WorktreeManager(repo.dir);
    await ensureFleetdeckExcluded(repo.dir);
    await manager.prepare();
    const runId = '20261225-010203-abcd';

    const alpha = await manager.create(runId, 'alpha', repo.baseCommit);
    const beta = await manager.create(runId, 'beta', repo.baseCommit);

    assert.equal(alpha.worktree, path.join(repo.dir, '.fleetdeck', 'runs', runId, 'alpha'));
    assert.equal(beta.worktree, path.join(repo.dir, '.fleetdeck', 'runs', runId, 'beta'));
    assert.equal(alpha.branch, `fleet/${runId}/alpha`);
    assert.equal(beta.branch, `fleet/${runId}/beta`);
    assert.ok(existsSync(alpha.worktree));
    assert.ok(existsSync(beta.worktree));
    assert.equal(gitSync(['branch', '--show-current'], alpha.worktree), alpha.branch);
    assert.equal(gitSync(['branch', '--show-current'], beta.worktree), beta.branch);
    assert.equal(gitSync(['rev-parse', 'HEAD'], alpha.worktree), repo.baseCommit);

    // Both worktrees start from the committed base, not the dirty main checkout.
    const alphaCart = readFileSync(path.join(alpha.worktree, 'src', 'cart.js'), 'utf8');
    assert.ok(!alphaCart.includes('dirty main edit'));
    assert.ok(alphaCart.includes('total - item.price * item.qty'));

    // The main worktree's dirty changes are untouched, and .fleetdeck is excluded from status.
    assert.ok(readFileSync(path.join(repo.dir, 'src', 'cart.js'), 'utf8').includes('dirty main edit'));
    assert.ok(existsSync(path.join(repo.dir, 'scratch.txt')));
    const status = gitSync(['status', '--porcelain'], repo.dir);
    assert.ok(status.includes('src/cart.js'));
    assert.ok(status.includes('scratch.txt'));
    assert.ok(!status.includes('.fleetdeck'));

    const list = gitSync(['worktree', 'list', '--porcelain'], repo.dir);
    const normWt = (p: string): string => {
      const resolved = existsSync(p) ? realpathSync.native(p) : p;
      const fwd = resolved.replace(/\\/g, '/');
      return process.platform === 'win32' ? fwd.toLowerCase() : fwd;
    };
    const listedPaths = list
      .split(/\r?\n/)
      .filter((line) => line.startsWith('worktree '))
      .map((line) => normWt(line.slice('worktree '.length)));
    assert.ok(listedPaths.includes(normWt(alpha.worktree)));
    assert.ok(listedPaths.includes(normWt(beta.worktree)));

    // Dirty the agent worktree before removal: --force cleanup must survive it.
    writeFileSync(path.join(alpha.worktree, 'src', 'cart.js'), 'broken uncommitted agent edit\n', 'utf8');
    writeFileSync(path.join(alpha.worktree, 'debug.tmp'), 'left by agent\n', 'utf8');
    rmSync(path.join(alpha.worktree, 'test'), { recursive: true, force: true });

    const removedAlpha = await manager.remove(runId, 'alpha');
    assert.deepEqual(removedAlpha, { worktreeRemoved: true, branchDeleted: true });
    assert.ok(!existsSync(alpha.worktree));
    assert.equal(await branchExists(repo.dir, alpha.branch), false);

    // Removing an already-removed worktree is safe and idempotent.
    const removedAgain = await manager.remove(runId, 'alpha');
    assert.deepEqual(removedAgain, { worktreeRemoved: false, branchDeleted: false });

    // The other candidate is untouched until removed.
    assert.ok(existsSync(beta.worktree));
    assert.equal(await branchExists(repo.dir, beta.branch), true);
    const removedBeta = await manager.remove(runId, 'beta');
    assert.deepEqual(removedBeta, { worktreeRemoved: true, branchDeleted: true });
    assert.ok(!existsSync(beta.worktree));
    assert.equal(await branchExists(repo.dir, beta.branch), false);

    const after = gitSync(['worktree', 'list', '--porcelain'], repo.dir);
    assert.ok(!after.includes('.fleetdeck'));
  } finally {
    repo.cleanup();
  }
});

test('worktree creation rejects duplicate agent ids and rolls back collisions cleanly', async () => {
  const repo = demoRepo('worktree-dup');
  try {
    const manager = new WorktreeManager(repo.dir);
    await assert.rejects(
      () => manager.create('run-x', '../escape', repo.baseCommit),
      (error: unknown) => error instanceof FleetError && /Invalid agent id/.test(error.message),
    );
    const runId = '20261225-010204-beef';
    const first = await manager.create(runId, 'solo', repo.baseCommit);
    await assert.rejects(
      () => manager.create(runId, 'solo', repo.baseCommit),
      (error: unknown) => error instanceof FleetError && /Could not create worktree|already exists/.test(error.message),
    );
    assert.ok(existsSync(first.worktree));
    const removed = await manager.remove(runId, 'solo');
    assert.equal(removed.worktreeRemoved, true);
    assert.equal(removed.branchDeleted, true);
  } finally {
    repo.cleanup();
  }
});
