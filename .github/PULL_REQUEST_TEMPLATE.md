# Pull request

## Summary

<!-- What does this change and why? Link the issue it closes, if any. -->

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Agent adapter or preset (`extras/agent-presets/`)
- [ ] Documentation
- [ ] Refactor, tests, or maintenance

## What changed

<!-- A short, reviewer-friendly list of the moving parts. Mention user-visible behavior changes and any CLI or config surface changes. -->

-

## How was this tested?

<!-- Commands you ran, OS, Node version, and which agents were exercised. -->

| What | Details |
| --- | --- |
| OS and architecture | <!-- e.g. Windows 11 x64, Ubuntu 24.04 x64 --> |
| Node.js version | <!-- output of `node --version` --> |
| fleetdeck version / commit | <!-- output of `fleetdeck --version` or commit SHA --> |
| Agent CLIs exercised | <!-- e.g. sim, claude 2.x.y, codex 0.x.y --> |
| Commands run | <!-- e.g. `npm test`, type check, a manual `fleetdeck` run --> |

## Checklist

- [ ] Tests pass locally (`npm test`, plus any type-check or lint script defined in `package.json`).
- [ ] The `sim` adapter still works end to end: a sim-only fleet runs, is judged, and merges without network access or API keys, and the sim adapter tests pass.
- [ ] No native dependencies added: no `node-gyp` builds, prebuilt binaries, N-API/N-API-rs addons, or new dependencies that compile native code. `package.json` and the lockfile contain nothing platform-specific.
- [ ] New or changed behavior is covered by tests, including at least one failure-path test where it makes sense.
- [ ] User-facing changes are documented (README and/or `extras/README.md`) and noted under `[Unreleased]` in `CHANGELOG.md`.
- [ ] No secrets, tokens, API keys, or personal absolute paths are committed in code, tests, fixtures, logs, or screenshots.
- [ ] Cross-platform behavior considered: Windows `.cmd`/`.exe` shims, path separators, quoting, and line endings, as well as POSIX shells.

## Adapter or preset changes (if applicable)

- [ ] Preset JSON is valid and uses the documented keys: `name`, `command`, `args`, `prompt_mode`, `timeout_seconds`, `env_passthrough`, `notes` (plus `command_windows` where the Windows command differs).
- [ ] `prompt_mode` is `"arg"` or `"stdin"` and matches how the CLI actually accepts the task prompt.
- [ ] `env_passthrough` lists only the variables the CLI needs, never wildcards or unrelated credentials.
- [ ] Verified against the real agent CLI version listed above, including the Windows and POSIX command variants where they differ.
- [ ] Preset notes explain non-interactive flags, how edits are approved, and any known limitations.

## Security and safety (if applicable)

- [ ] This PR does not weaken worktree isolation, command validation, timeout handling, or environment allowlisting.
- [ ] If this PR fixes a security issue, the details have been shared privately per `SECURITY.md` and are not described in this public pull request.

## Notes for reviewers

<!-- Screenshots, sample output, follow-up work, or open questions. -->
