# Contributing to fleetdeck

Thanks for helping make parallel agent orchestration boring and reliable.

## Development setup

Requirements: Node 20+, npm, git.

```bash
git clone <your-fork>
cd fleetdeck
npm install
npm run build
npm test
```

- `npm run dev -- --help` runs the CLI from TypeScript via `tsx`.
- `npm test` compiles with `tsc` and runs the `node:test` suite in `dist/test`.
- Zero runtime dependencies is a hard rule. Dev dependencies stay limited to `typescript`, `tsx` and `@types/node`.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/cli.ts` | Hand-rolled CLI commands and argument parsing |
| `src/runner.ts` | Parallel run orchestration, snapshot commits, diff capture |
| `src/worktree.ts` | Git worktree and branch lifecycle |
| `src/agents/` | Built-in CLI adapters, custom shell adapter, deterministic `sim`/`echo` |
| `src/judge.ts` | Verification, lint hygiene, scoring and ranking |
| `src/merge.ts`, `src/clean.ts` | Merge winner, abort conflicts, worktree/branch cleanup |
| `src/state.ts` | Crash-safe `.fleetdeck/state.json` (temp file + fsync + rename) |
| `src/ui/` | Single HTTP server, SSE updates and embedded dashboard page |
| `examples/demo-repo/` | Self-contained fixture for the quickstart and tests |
| `test/` | `node:test` suite using temp git fixtures and the sim adapter |

## Ground rules

1. **No stubs or TODOs.** Every command and code path you add must work and be tested.
2. **Zero runtime dependencies.** Prefer Node built-ins. Ask before adding a runtime package.
3. **TypeScript strict mode.** `noUncheckedIndexedAccess` is on; avoid `any`.
4. **Cross-platform.** CI runs on Linux and Windows. Use `path.join`, avoid shell-only assumptions in core code, and test process killing on both.
5. **Never push or touch user work.** fleetdeck only writes inside `.fleetdeck/`, agent worktrees, and (on merge) the chosen branch. Commands must fail cleanly instead of leaving a half-merged repo.
6. **Keep JSON output stable.** `--json` is the scripting contract; update tests and README together when it changes.

## Adding an agent adapter

- Built-in CLI commands live in `src/agents/adapters.ts` (`BUILTIN_PROCESS_DEFS`).
- For one-off commands, users can run `--agent name="cmd {prompt}"` without touching code; see README.
- New first-class adapters should stream stdout/stderr lines into the JSONL logger, honour the timeout with process-tree termination, and return an `AdapterOutcome` rather than throwing.
- The `sim` adapter (`src/agents/sim.ts`) must stay deterministic and model-free so CI and contributors can test everything offline.

## Tests

- Put fixtures in temp directories; never mutate `examples/demo-repo`.
- Use `demoRepo()` / `repoFromFiles()` from `test/helpers.ts`.
- Set `FLEETDECK_SIM_DELAY_MS=0` for fast deterministic runs unless you are testing concurrency.
- Add a regression test for every bug fix. Run `npm test` before opening a PR.

## Pull requests

- Keep changes focused; describe user-visible behavior and verification commands in the PR body.
- Update `README.md` when commands, flags, scoring or adapters change.
- By contributing you agree your work is licensed under the MIT License.
