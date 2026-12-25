import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { RunRecord } from '../src/types.js';
import { VERSION } from '../src/version.js';
import { cleanupDir, demoRepo, gitSync, makeTempDir, parseJsonOutput, runCli } from './helpers.js';

test('CLI: help, version, unknown commands, and non-git errors are clean', () => {
  const notGit = makeTempDir('cli-nongit');
  try {
    const help = runCli(['--help'], { cwd: notGit });
    assert.equal(help.status, 0);
    for (const word of ['run', 'status', 'diff', 'judge', 'merge', 'clean', 'ui', 'One task. Five agents. One winner.']) {
      assert.ok(help.stdout.includes(word), `help should mention ${word}`);
    }
    assert.equal(runCli(['--version'], { cwd: notGit }).stdout.trim(), VERSION);
    assert.equal(runCli(['run', '--help'], { cwd: notGit }).status, 0);
    assert.ok(runCli(['help', 'merge'], { cwd: notGit }).stdout.includes('merge <runId> <agentId>'));

    const unknown = runCli(['explode'], { cwd: notGit });
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /Unknown command "explode"/);

    const badOption = runCli(['status', '--wat'], { cwd: notGit });
    assert.notEqual(badOption.status, 0);
    assert.match(badOption.stderr, /Unknown option: --wat/);

    const nonGit = runCli(['run', 'Fix it', '--agents', 'sim'], { cwd: notGit });
    assert.notEqual(nonGit.status, 0);
    assert.match(nonGit.stderr, /Not a git repository/);
    assert.equal(nonGit.stdout, '');
    assert.equal(existsSync(path.join(notGit, '.fleetdeck')), false);

    const missingTask = runCli(['run', '--agents', 'sim'], { cwd: notGit });
    assert.notEqual(missingTask.status, 0);
    assert.match(missingTask.stderr, /Missing task/);

    const unknownAgent = runCli(['run', 'Fix it', '--agents', 'sim,nope'], { cwd: notGit });
    assert.notEqual(unknownAgent.status, 0);
    assert.match(unknownAgent.stderr, /Unknown agent "nope"/);
  } finally {
    cleanupDir(notGit);
  }
});

test('CLI: duplicate agent ids are rejected before work starts; one --agent definition may override a listed built-in', () => {
  const repo = demoRepo('cli-dup');
  try {
    const duplicateInvocations: string[][] = [
      ['run', 'Dup test', '--agents', 'sim,sim', '--no-judge', '--json'],
      ['run', 'Dup test', '--agents', 'Sim,sim', '--no-judge', '--json'],
      ['run', 'Dup test', '--agents', 'sim', '--agent', 'sim', '--no-judge', '--json'],
      ['run', 'Dup test', '--agent', 'sim', '--agent', 'sim', '--no-judge', '--json'],
      ['run', 'Dup test', '--agent', 'writer=node a.mjs {prompt}', '--agent', 'writer=node b.mjs {prompt}', '--no-judge', '--json'],
      [
        'run',
        'Dup test',
        '--agents',
        'sim',
        '--agent',
        'sim=node a.mjs {prompt}',
        '--agent',
        'sim=node b.mjs {prompt}',
        '--no-judge',
        '--json',
      ],
    ];
    for (const args of duplicateInvocations) {
      const result = runCli(args, { cwd: repo.dir });
      assert.notEqual(result.status, 0, `duplicate must fail: ${args.join(' ')}`);
      assert.equal(result.stdout, '', `duplicate must not print JSON: ${args.join(' ')}`);
      assert.match(result.stderr, /Duplicate agent id/, args.join(' '));
    }
    assert.equal(
      existsSync(path.join(repo.dir, '.fleetdeck', 'state.json')),
      false,
      'rejected duplicate runs must fail before creating state or worktrees',
    );

    // One custom definition can override a built-in that was listed in --agents, preserving fleet order.
    const script = path.join(repo.dir, 'override.mjs');
    writeFileSync(
      script,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('OVERRIDE.txt', 'overridden ' + (process.argv[2] ?? '') + '\\n');\n",
      'utf8',
    );
    gitSync(['add', '-A'], repo.dir);
    gitSync(['commit', '-m', 'add override probe'], repo.dir);
    const template = `"${process.execPath}" "${script}" {prompt}`;
    const override = runCli(
      ['run', 'Override echo', '--agents', 'sim,echo', '--agent', `echo=${template}`, '--no-judge', '--json'],
      { cwd: repo.dir },
    );
    assert.equal(override.status, 0, override.stderr);
    const record = parseJsonOutput<RunRecord>(override.stdout);
    assert.deepEqual(record.agentOrder, ['sim', 'echo']);
    assert.equal(record.agents.echo?.kind, 'custom');
    assert.equal(record.agents.echo?.command, template);
    assert.equal(record.agents.echo?.status, 'completed', record.agents.echo?.error);
    assert.ok(record.agents.echo?.diff?.files.includes('OVERRIDE.txt'));
    assert.equal(record.agents.sim?.status, 'completed');
  } finally {
    repo.cleanup();
  }
});

test('CLI lifecycle: run, status, diff, judge, merge, clean (JSON and human output)', () => {
  const repo = demoRepo('cli');
  try {
    const runResult = runCli(
      [
        'run',
        'Fix cartTotal and add edge-case tests',
        '--agents',
        'sim,echo',
        '--verify',
        'node --test',
        '--lint',
        'node --check src/cart.js',
        '--json',
      ],
      { cwd: repo.dir },
    );
    assert.equal(runResult.status, 0, runResult.stderr);
    assert.equal(runResult.stderr, '', '--json should not emit progress');
    const run = parseJsonOutput<RunRecord>(runResult.stdout);
    assert.equal(run.status, 'judged');
    assert.equal(run.winner, 'sim');
    assert.equal(run.results?.verifyCommand, 'node --test');
    assert.equal(run.results?.lintCommand, 'node --check src/cart.js');
    assert.deepEqual(run.results?.entries.map((entry) => entry.agentId), ['sim', 'echo']);
    assert.equal(run.agents.sim?.status, 'completed');

    // status list (human) from a different cwd via --dir
    const list = runCli(['status', '--dir', repo.dir], { cwd: path.dirname(repo.dir) });
    assert.equal(list.status, 0, list.stderr);
    assert.ok(list.stdout.includes(run.id));
    assert.ok(list.stdout.includes('judged'));
    assert.ok(list.stdout.includes('sim'));

    const listJson = runCli(['status', '--json'], { cwd: repo.dir });
    assert.equal(listJson.status, 0, listJson.stderr);
    const listParsed = parseJsonOutput<{ repoRoot: string; runs: Array<{ id: string; status: string; winner: string | null }> }>(listJson.stdout);
    assert.equal(listParsed.repoRoot, repo.dir);
    assert.equal(listParsed.runs[0]?.id, run.id);
    assert.equal(listParsed.runs[0]?.winner, 'sim');

    // status detail human + JSON + prefix resolution
    const detail = runCli(['status', run.id.slice(0, 8)], { cwd: repo.dir });
    assert.equal(detail.status, 0, detail.stderr);
    assert.ok(detail.stdout.includes(`Run:      ${run.id}`));
    assert.ok(detail.stdout.includes('Winner:   sim'));
    assert.ok(detail.stdout.includes('Agents:'));
    assert.ok(detail.stdout.includes('Ranked results'));
    const detailJson = runCli(['status', run.id, '--json'], { cwd: repo.dir });
    assert.equal(parseJsonOutput<RunRecord>(detailJson.stdout).id, run.id);

    // diff: full patch, --stat, --json
    const patch = runCli(['diff', run.id, 'sim'], { cwd: repo.dir });
    assert.equal(patch.status, 0, patch.stderr);
    assert.ok(patch.stdout.includes('diff --git a/src/cart.js b/src/cart.js'));
    assert.ok(patch.stdout.includes('+    return total + item.price * item.qty;'));
    const stat = runCli(['diff', run.id, 'sim', '--stat'], { cwd: repo.dir });
    assert.equal(stat.status, 0, stat.stderr);
    assert.ok(stat.stdout.includes('src/cart.js'));
    assert.ok(stat.stdout.includes('test/cart.test.js'));
    const diffJson = runCli(['diff', run.id, 'echo', '--json'], { cwd: repo.dir });
    const diffParsed = parseJsonOutput<{ agentId: string; patch: string; purged: boolean; diff: { files: string[] } }>(diffJson.stdout);
    assert.equal(diffParsed.agentId, 'echo');
    assert.ok(diffParsed.patch.includes('ECHO_PLAN.md'));
    assert.equal(diffParsed.purged, false);
    assert.deepEqual(diffParsed.diff.files, ['ECHO_PLAN.md']);

    // judge: human + JSON
    const judgedHuman = runCli(['judge', run.id], { cwd: repo.dir });
    assert.equal(judgedHuman.status, 0, judgedHuman.stderr);
    assert.ok(judgedHuman.stdout.includes('Ranked results for'));
    assert.ok(judgedHuman.stdout.includes('Winner: sim'));
    assert.ok(judgedHuman.stdout.includes('1     sim'));
    assert.ok(judgedHuman.stdout.includes('2     echo'));
    const judgedJson = runCli(['judge', run.id, '--json'], { cwd: repo.dir });
    assert.equal(judgedJson.status, 0, judgedJson.stderr);
    const judged = parseJsonOutput<{ runId: string; winner: string; verifyCommand: string; entries: Array<{ agentId: string; rank: number }> }>(judgedJson.stdout);
    assert.equal(judged.runId, run.id);
    assert.equal(judged.winner, 'sim');
    assert.equal(judged.verifyCommand, 'node --test');
    assert.deepEqual(judged.entries.map((entry) => entry.agentId), ['sim', 'echo']);

    // merge --json
    const merge = runCli(['merge', run.id, 'sim', '--json'], { cwd: repo.dir });
    assert.equal(merge.status, 0, merge.stderr);
    const merged = parseJsonOutput<{ ok: boolean; mergeCommit: string; cleanup: { worktreeRemoved: boolean; branchDeleted: boolean } }>(merge.stdout);
    assert.equal(merged.ok, true);
    assert.deepEqual(merged.cleanup, { worktreeRemoved: true, branchDeleted: true });
    assert.equal(gitSync(['rev-parse', 'HEAD'], repo.dir), merged.mergeCommit);
    assert.ok(readFileSync(path.join(repo.dir, 'src', 'cart.js'), 'utf8').includes('total + item.price * item.qty'));
    assert.equal(existsSync(run.agents.sim!.worktree), false);

    const mergeAgain = runCli(['merge', run.id, 'echo'], { cwd: repo.dir });
    assert.notEqual(mergeAgain.status, 0);
    assert.match(mergeAgain.stderr, /already merged agent "sim"/);

    const mergedStatus = runCli(['status', run.id], { cwd: repo.dir });
    assert.ok(mergedStatus.stdout.includes('Status:   merged'));
    assert.ok(mergedStatus.stdout.includes('Merged:   sim'));

    // clean --purge --json
    const clean = runCli(['clean', run.id, '--purge', '--json'], { cwd: repo.dir });
    assert.equal(clean.status, 0, clean.stderr);
    const cleaned = parseJsonOutput<{ ok: boolean; runId: string; purged: boolean; removed: Array<{ agentId: string; worktreeRemoved: boolean; branchDeleted: boolean }> }>(clean.stdout);
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.purged, true);
    assert.equal(existsSync(run.agents.echo!.worktree), false);
    assert.equal(existsSync(path.join(repo.dir, '.fleetdeck', 'runs', run.id)), false);

    // After purge, diff reports purged and prints a note instead of a patch.
    const diffAfter = runCli(['diff', run.id, 'sim'], { cwd: repo.dir });
    assert.equal(diffAfter.status, 0);
    assert.equal(diffAfter.stdout, '');
    assert.match(diffAfter.stderr, /no diff recorded/);
    assert.match(diffAfter.stderr, /purged/);
    const diffAfterJson = runCli(['diff', run.id, 'sim', '--json'], { cwd: repo.dir });
    const afterParsed = parseJsonOutput<{ purged: boolean; patch: string }>(diffAfterJson.stdout);
    assert.equal(afterParsed.purged, true);
    assert.equal(afterParsed.patch, '');

    // State file remains valid and operations on cleaned runs fail cleanly.
    const judgeAfter = runCli(['judge', run.id], { cwd: repo.dir });
    assert.notEqual(judgeAfter.status, 0);
    assert.match(judgeAfter.stderr, /has been cleaned/);
    assert.equal(gitSync(['status', '--porcelain'], repo.dir), '');
  } finally {
    repo.cleanup();
  }
});

test('CLI: human run output, --no-judge, default agents, and failed-agent exit code', () => {
  const repo = demoRepo('cli-human');
  try {
    const noJudge = runCli(['run', 'Fix the cart', '--agents', 'sim', '--no-judge'], { cwd: repo.dir });
    assert.equal(noJudge.status, 0, noJudge.stderr);
    assert.ok(noJudge.stdout.includes('Status:   completed'));
    assert.ok(noJudge.stdout.includes('Next: fleetdeck judge '));
    assert.match(noJudge.stderr, /launching 1 agent\(s\): sim/);
    const runId = /Run:\s+(\S+)/.exec(noJudge.stdout)?.[1];
    assert.ok(runId);
    const judged = runCli(['judge', runId!, '--verify', 'node --test'], { cwd: repo.dir });
    assert.equal(judged.status, 0, judged.stderr);
    assert.ok(judged.stdout.includes('Winner: sim'));

    const defaultAgents = runCli(['run', 'Fix the cart again', '--no-judge', '--json'], { cwd: repo.dir });
    assert.equal(defaultAgents.status, 0, defaultAgents.stderr);
    const parsed = parseJsonOutput<RunRecord>(defaultAgents.stdout);
    assert.deepEqual(parsed.agentOrder, ['sim', 'echo']);

    const failed = runCli(['run', 'Do something slowly', '--agent', 'slow=fleetdeck-not-a-real-binary {prompt}', '--json'], { cwd: repo.dir });
    assert.equal(failed.status, 1, 'run should exit 1 when no agent completed');
    const failedRun = parseJsonOutput<RunRecord>(failed.stdout);
    assert.equal(failedRun.status, 'failed');
    assert.equal(failedRun.agents.slow?.status, 'failed');
    assert.match(failedRun.error ?? '', /No agent completed successfully/);
  } finally {
    repo.cleanup();
  }
});
