# Showcase: one billing bug, five agents, one winner

One failing regression test. Five coding agents. Each starts from the same commit in its own git worktree, and only evidence decides who wins.

This walkthrough uses a small zero-dependency Node checkout service (`checkout-worker`). The run, timings, diff sizes, and scores below are a worked example from a representative run — not a benchmark claim. Every score follows the deterministic formula in [ARCHITECTURE.md](ARCHITECTURE.md#5-judge-and-scoring), so you can reproduce the arithmetic with your own agents and repository.

## 1. The setup

### The bug

The billing worker charges a payment gateway, then writes a receipt to the ledger. When the gateway times out *after* accepting the charge, the worker treats the timeout as a failure and retries. The retry sends a second charge for the same order.

Before starting the race, the team adds a failing regression test, `test/billing/retry.race.test.js`, to `main`. On base commit `4c1e9a2`, `npm test` fails on that test while `npm run lint` passes. That failing test is the contract every agent has to satisfy.

The project has no runtime dependencies, and both scripts are simple Node commands, so a fresh worktree can run checks without installing packages first:

```json
{
  "scripts": {
    "test": "node --test",
    "lint": "node scripts/lint.mjs"
  }
}
```

### The task

> Fix the duplicate-charge retry race in the billing worker. A gateway timeout can happen after the charge was accepted, so a retry must not charge the same order twice. The failing test in `test/billing/retry.race.test.js` reproduces the incident. Make it pass, keep the rest of the suite green, add any coverage you need, and keep the public API unchanged. Run `npm test` before you finish.

### The command

```bash
fleetdeck run "Fix the duplicate-charge retry race in the billing worker. A gateway timeout can happen after the charge was accepted, so a retry must not charge the same order twice. The failing test in test/billing/retry.race.test.js reproduces the incident. Make it pass, keep the rest of the suite green, add any coverage you need, and keep the public API unchanged. Run npm test before you finish." \
  --agents claude,codex,opencode,gemini,custom \
  --agent custom="acme-agent {prompt}" \
  --verify "npm test" \
  --lint "npm run lint"
```

Five candidates are named in `--agents`:

| Candidate | Kind | How it runs |
| --- | --- | --- |
| `claude` | Built-in CLI adapter | `claude -p <task> --dangerously-skip-permissions` |
| `codex` | Built-in CLI adapter | `codex exec --full-auto <task>` |
| `opencode` | Built-in CLI adapter | `opencode run <task>` |
| `gemini` | Built-in CLI adapter | `gemini -p <task> --yolo` |
| `custom` | Custom shell template | `acme-agent "<task>"` inside the candidate's worktree |

`acme-agent` is treated as any other CLI that accepts a prompt and edits files — a stand-in for an in-house agent or another third-party tool. On your machine, replace it with something like `aider --message {prompt} --yes --no-auto-commits` or drop the fifth candidate entirely.

### What fleetdeck does in the first seconds

1. Resolves `main` at `4c1e9a2` as the base commit and records run id `20261225-143012-a1b2`.
2. Appends `.fleetdeck/` to `.git/info/exclude` so artifacts never dirty `git status`.
3. Creates five worktrees sequentially under `.fleetdeck/runs/20261225-143012-a1b2/<agent>` on branches named `fleet/20261225-143012-a1b2/<agent>`, all from `4c1e9a2`.
4. Launches all five agents in parallel. Uncommitted work in the main checkout, if there were any, would stay out of every candidate.
5. Streams each agent's output into `.fleetdeck/runs/20261225-143012-a1b2/logs/<agent>.jsonl` and exposes live status in the local dashboard.

No agent merges anything. No agent sees another agent's worktree.

## 2. The race

| Time from launch | What happens |
| --- | --- |
| 0:00 | Five worktrees exist; all five agents start. |
| 2:55 | **gemini** exits 0. Snapshot: 3 files, +74 / −19. |
| 3:48 | **claude** exits 0. Snapshot: 4 files, +118 / −31. |
| 4:12 | **codex** exits 0. Snapshot: 3 files, +96 / −28. |
| 5:05 | **opencode** exits 0. Snapshot: 7 files, +186 / −54. |
| 15:00 | **custom** hits the default 15-minute timeout. Its process tree is terminated, the partial work is snapshotted: 2 files, +40 / −8. |
| 15:01–15:16 | Judge runs `npm test` and `npm run lint` inside every candidate worktree concurrently, scans each patch for hygiene issues, computes scores, and ranks the table. |

The first three finished within about five minutes, but automatic judging waits for every candidate, so the 15-minute timeout sets the wall-clock time of this race. A shorter per-agent timeout would tighten that window.

## 3. What each agent tried

| Agent | Approach (from the saved patch and tests) | Result |
| --- | --- | --- |
| **codex** | Derives one idempotency key from order id + payment attempt, claims it in the ledger before calling the gateway, and stores the gateway receipt so a replay returns the original receipt. Touches only three files. | Tests pass, lint passes. Smallest passing diff. |
| **claude** | Adds an idempotency header at the gateway boundary, keeps a pending-charge map plus a persisted receipt path, and adds regression tests. Correct and readable, slightly larger. | Tests pass, lint passes. Runner-up. |
| **opencode** | Refactors the retry queue and adds a lock helper so duplicate attempts cannot overlap, then fixes the receipt lookup. Correct, but seven files and a much larger diff. | Tests pass, lint passes. Max file penalty. |
| **gemini** | Adds an idempotency key, but on duplicate replay throws a conflict error instead of returning the stored receipt. One assertion in the race test fails. Fastest candidate. | Test gate fails. Cannot win. |
| **custom** | Starts an idempotency stub and edits the ledger write, then stalls. Killed at 15:00; snapshot preserves the partial work for inspection. | Timed out. Verification fails. |

## 4. Sample result table

Judge output for run `20261225-143012-a1b2` (`fleetdeck status` prints the same columns: Rank, Agent, Score, Verify, Lint, Diff, Files, Time, Status):

| Rank | Agent | Status | Verify (`npm test`) | Lint (`npm run lint`) | Diff (+/−) | Changed lines | Files | Time | Score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **codex** | completed | pass | pass | +96 / −28 | 124 | 3 | 4m 12s | **59.1** |
| 2 | claude | completed | pass | pass | +118 / −31 | 149 | 4 | 3m 48s | 57.0 |
| 3 | opencode | completed | pass | pass | +186 / −54 | 240 | 7 | 5m 5s | 51.0 |
| 4 | gemini | completed | fail | pass | +74 / −19 | 93 | 3 | 2m 55s | 1.2 |
| 5 | custom | timed_out | fail | pass | +40 / −8 | 48 | 2 | 15m 0s | 0.0 |

### How the scores were built

Fastest candidate: gemini at 175 seconds. Speed points are `5 × 175 / elapsed`. Diff penalty is `min(15, 1.5 × log2(1 + changedLines))`; file penalty is `min(10, 2 × (files − 1))`. Every number below is rounded to one decimal before summing.

| Agent | Verify | Lint | Execution | Speed | Diff penalty | File penalty | Final |
| --- | --- | --- | --- | --- | --- | --- | --- |
| codex | +60 | +10 | 0 | +3.5 | −10.4 | −4 | **59.1** |
| claude | +60 | +10 | 0 | +3.8 | −10.8 | −6 | 57.0 |
| opencode | +60 | +10 | 0 | +2.9 | −11.9 | −10 | 51.0 |
| gemini | 0 | +10 | 0 | +5.0 | −9.8 | −4 | 1.2 |
| custom | 0 | +10 | −25 | +1.0 | −8.4 | −2 | −24.4 → **0.0** |

Why gemini ranks below opencode even though gemini was fastest and touched fewer files: **verification tier comes before score.** All three `pass` candidates rank above every `fail` candidate. Gemini's failing test makes it ineligible to win; its 1.2 comes from passing lint and being fastest. The custom agent's raw total is negative, so it clamps to 0.0.

## 5. How the winner was chosen

1. **Eligibility first.** Three candidates pass `npm test`: codex, claude, and opencode. Gemini and custom fail, so they cannot be winner even if their numeric score were higher.
2. **Score among eligible candidates.** codex 59.1, claude 57.0, opencode 51.0.
3. **Why codex edges claude by 2.1 points.** Both pass tests and lint. Codex's snapshot is smaller (3 files / 124 changed lines vs. 4 files / 149), saving 0.4 in diff penalty and 2 in file penalty, while claude's faster run earns 0.3 more speed points. Net: 2.1 for codex.
4. **Why opencode trails.** Its solution is correct, but 7 files and 240 changed lines hit the maximum file penalty (−10) and the largest diff penalty in the passing group (−11.9). The judge is deliberately biased toward the smallest coherent fix.
5. **The human check.** The reviewer runs `fleetdeck diff 20261225-143012-a1b2 codex` (or opens the same patch in the `fleetdeck ui` dashboard) and compares it with claude's patch. Codex's transaction-boundary claim and stored receipt satisfy the regression test and read cleanly. Claude's patch is also sound; on another day a reviewer might prefer its gateway-header approach. fleetdeck never treats a score as permission to merge automatically.

> If the base commit already passes your verification command, a no-op candidate can score highest and `fleetdeck merge` will refuse it because the branch has no commits beyond base. Always make sure the failing regression check is in the base or in `--verify`.

## 6. Merge and cleanup

The reviewer chooses the top candidate:

```bash
fleetdeck merge 20261225-143012-a1b2 codex
```

What happens:

- fleetdeck confirms no candidate is still running, the main checkout is clean, and the codex branch has commits beyond base that are not already in `HEAD`.
- It merges `fleet/20261225-143012-a1b2/codex` with a real merge commit (`--no-ff`) titled `fleetdeck: merge codex from run 20261225-143012-a1b2`.
- It removes codex's worktree and deletes its branch, records the merge commit and timestamp, and sets the run status to `merged`. The command prints the merge commit, confirms the worktree removal and branch deletion, and reminds you that other candidates remain for review.
- The four losing candidates, every log, and every patch remain under `.fleetdeck/` until you clean them. Only one candidate can be merged per run, so decide before running merge. (You can also trigger the same merge from the dashboard with its two-click **Merge winner** button.)

The main branch has not moved since `4c1e9a2`, so the merged tree is exactly the verified codex snapshot. If your target branch had moved, run your tests again after the merge — fleetdeck does not automatically test the merged result.

After reviewing the losers (or deciding not to), remove them:

```bash
fleetdeck clean 20261225-143012-a1b2 --purge
```

This removes the remaining four worktrees and all `fleet/20261225-143012-a1b2/*` branches, and `--purge` deletes logs, patches, and run artifacts. The state record stays, marked `cleaned` and `purged`. Omit `--purge` if you want to keep the evidence; omit `clean` entirely if you want to inspect losing patches first, or if a merge failed and you want to merge a different candidate.

## 7. Four concrete workflows

### Workflow A — Bug fix race

**Use it when** a bug has a reproducible failing test (or you can write one), and the fix could plausibly go several ways. This is the workflow in the walkthrough above.

```bash
# On a branch where the failing regression test is committed:
fleetdeck run "Fix the duplicate-charge retry race in src/billing/retry.js. The failing test test/billing/retry.race.test.js reproduces it. Make npm test and npm run lint pass; keep the public API unchanged." \
  --agents claude,codex,opencode,gemini,custom \
  --agent custom="acme-agent {prompt}" \
  --verify "npm test" \
  --lint "npm run lint"
```

- **What the judge optimizes:** passing tests first, then lint, speed, and a small focused diff. The smallest correct fix usually beats a broader rewrite.
- **Before you run:** confirm `--verify` fails on the base commit. If it already passes, an agent that changes nothing can win on speed.
- **After judging:** read the top two patches, then `fleetdeck merge <runId> <agent>` and `fleetdeck clean <runId> --purge`. If every candidate fails verification, the run reports no winner; inspect logs or diffs, adjust the prompt or agents, and run again.

### Workflow B — Refactor bake-off

**Use it when** the behavior is already covered by tests and you want several independent designs for a behavior-preserving refactor. Because tests should pass before *and* after, add a guard command that fails on the base commit so "change nothing" cannot win.

The repository keeps a small structural guard, `scripts/check-refactor.mjs`, on the base branch. It fails until the legacy adapter is removed and the golden parser fixtures match, and it exits non-zero if `test/` was modified.

```bash
fleetdeck run "Refactor the parser pipeline in src/parser to remove the legacy token stream adapter. Keep the public parse() API and all output identical, do not modify tests, and keep npm test and npm run lint green. Run node scripts/check-refactor.mjs and npm test before finishing." \
  --agents claude,codex,opencode,gemini \
  --verify "node scripts/check-refactor.mjs && npm test" \
  --lint "npm run lint"
```

- **What the judge optimizes:** every candidate that removes the legacy adapter and keeps tests green clears the same gate. From there, diff size and file count dominate: the cleanest refactor earns up to 15 fewer diff points and up to 10 fewer file points than a sprawling one.
- **Why a guard matters:** `npm test` passes on the untouched base. Without `check-refactor.mjs`, a no-op candidate passes verify, gets maximum speed and zero diff penalty, and wins — then `merge` refuses it for having no commits. The guard makes the task's actual goal part of the hard gate.
- **After judging:** semantic quality (naming, layering, readability) is not scored. Review the top two diffs before choosing; you may legitimately prefer rank 2. Then merge one candidate and clean the rest with `--purge` to recover their worktrees.

### Workflow C — Test-generation sweep

**Use it when** coverage is thin and you want tests only, with production code untouched. Encode both requirements in a repository guard script, `scripts/verify-tests-only.mjs`, committed to the base branch. It exits non-zero if any file under `src/` differs from the base commit or if `npm run test:coverage` misses the configured thresholds; the base fails because coverage is below target.

```bash
fleetdeck run "Add deterministic tests for src/pricing/discounts.js, tax.js, and totals.js. Do not modify src, package.json, or package-lock.json. Reach the coverage thresholds in npm run test:coverage with meaningful assertions, and keep npm run lint green." \
  --agents claude,codex,opencode,gemini,custom \
  --agent custom="acme-agent {prompt}" \
  --verify "node scripts/verify-tests-only.mjs" \
  --lint "npm run lint"
```

- **What the judge optimizes:** eligibility requires passing the guard (tests only + coverage threshold + green tests). Among eligible candidates the score is mostly speed minus diff and file penalties. A candidate that adds hundreds of assertion lines is penalized more than one that closes the same gaps with a compact table-driven suite — a useful bias against bloated tests, though reviewers should still confirm the tests are meaningful.
- **Dependencies in fresh worktrees:** if the suite needs installed packages, make the guard command do the install, e.g. `--verify "npm ci --no-audit --no-fund && node scripts/verify-tests-only.mjs"`. Every candidate installs into its own worktree; budget disk and time accordingly.
- **After judging:** inspect the winning tests for over-mocking or assertions that mirror implementation bugs. Merge the winner, clean, and re-run coverage on the main checkout.

### Workflow D — Dependency bump

**Use it when** a major dependency upgrade needs both lockfile correctness and code migration, and different agents take different migration paths. A guard script, `scripts/check-dep-version.mjs`, committed to the base branch, verifies that `package.json` and the installed package resolve to the target major. It fails on the base commit, so a no-op cannot pass.

```bash
fleetdeck run "Upgrade zod from 3.x to 4.x, migrate all type and runtime errors, and keep the rest of the dependency tree unchanged. Keep npm run build, npm test, and npm run lint green. Run node scripts/check-dep-version.mjs after installing." \
  --agents claude,codex,opencode \
  --verify "node scripts/check-dep-version.mjs && npm ci --no-audit --no-fund && npm run build && npm test" \
  --lint "npm run lint"
```

- **What the judge optimizes:** `npm ci` is a strict gate: a candidate that edits `package.json` without a matching lockfile fails verification. `npm run build` and `npm test` catch migration mistakes. Among survivors, extra dependency bumps and lockfile churn increase changed lines and file count, so the minimal correct upgrade tends to win.
- **Cost note:** `npm ci` runs once per candidate during judging, all at once. With three agents this is three installs in parallel; adjust disk and network expectations before listing five. The 15-minute agent timeout applies to the agent phase, not the judge phase, and each judge command has its own 5-minute timeout.
- **After judging:** the merged tree contains the updated manifest and lockfile; install and test in your main checkout yourself if your target branch moved. Clean losers with `--purge` to delete their `node_modules` and logs.

## Reproduce the mechanics locally

You do not need five paid agents to see the pipeline work. In any git repository with at least one commit:

```bash
fleetdeck run "Make a small note file and a test" --agents sim,echo
fleetdeck status
fleetdeck status <runId>
fleetdeck ui            # optional live dashboard at http://127.0.0.1:4173
fleetdeck merge <runId> sim
fleetdeck clean <runId> --purge
```

`sim` and `echo` are deterministic, run in-process, require no network or API keys, and exercise worktrees, snapshot commits, judging, ranking, merge, and cleanup. Swap in real agents when you are ready. To try the flow immediately without creating a repository by hand, use the bundled `examples/demo-repo` (copy it to a fresh git repository, commit it, and run the same command). For deeper mechanics, see [ARCHITECTURE.md](ARCHITECTURE.md), and for common objections see [FAQ.md](FAQ.md).
