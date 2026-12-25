# 50-second demo script

**Title:** One bug. Five agents. One winner.
**Runtime:** 50.0 seconds · **Format:** 16:9, record at 1920×1080 (deliver 1080p and 720p) · **Voiceover:** 124 words, about 149 wpm.

This is the shot list for the worked example in [SHOWCASE.md](SHOWCASE.md) (run `20261225-143012-a1b2` on `checkout-worker`). Record a real run on the prepared demo repository, then cut and time-compress the waits. If you record a fresh run instead, substitute that run's real id, scores, and statuses in the narration and captions — do not read numbers that are not on screen.

## Before you record

- **Demo repository:** `checkout-worker` on base commit `4c1e9a2`, clean working tree, with the failing regression test `test/billing/retry.race.test.js` already committed. `npm test` fails on base; `npm run lint` passes. Node 20+, zero dependencies, so no `node_modules` folder is required.
- **Agents ready:** `claude`, `codex`, `opencode`, `gemini`, and a wrapper named `acme-agent` (the fifth "custom" candidate) are installed, on `PATH`, and authenticated. Decide ahead of time whether to accept the built-in adapters' unattended flags or narrower custom overrides.
- **Dashboard ready:** in a second terminal at the repository root, start `fleetdeck ui` and keep it running. It prints `Fleetdeck dashboard for <repo>`, the URL `http://127.0.0.1:4173`, and "Serving live updates over SSE. Press Ctrl+C to stop." Open that URL in the browser, zoom 110–125%, bookmarks bar hidden. The page has no CDN or external fonts.
- **Capture setup:** terminal at the repository root, dark theme, font 18–20 pt, prompt shortened to `~/checkout-worker $`. Do Not Disturb on, notifications off. 60 fps screen capture, cursor visible, separate microphone track. Record one clean full run, then edit to this script.
- **Time compression:** real work spans minutes, including the 15-minute custom-agent timeout. Shots 3 and 4 are time-compressed; keep a small persistent lower-third reading **"time-lapse"** during the compressed segments. Hard-cut between shots and do not imply real-time execution.
- **Numbers to show (from the sample run):** Winner **codex 59.1**; claude 57.0; opencode 51.0; gemini 1.2 with verification `fail`; custom 0.0 with status `timed_out`. Codex diff: 3 files, +96 / −28, 4m 12s.

## Shot list

| # | Time | Length | Visual / action | On-screen text | Voiceover |
| --- | --- | --- | --- | --- | --- |
| 1 | 00:00–00:04 | 4.0 s | **Cold open.** Black. Five terminal cursors blink in a row, each paired with a colored dot and agent name: claude (sky), codex (mint), opencode (indigo), gemini (amber), custom (rose). Quick cuts every ~0.6 s until all five appear; snap cut to the terminal prompt at 00:03.3. | No caption, or a tiny upper-left `5 CLIs · 1 task` | "One bug. Five coding agents. Which one gets it right?" |
| 2 | 00:04–00:11 | 7.0 s | **Launch.** Terminal at `~/checkout-worker $`. Paste the command (do not type it live), hold for one beat, press Enter. Cut to the progress lines on stderr: `fleetdeck: run 20261225-143012-a1b2 - launching 5 agent(s): claude, codex, opencode, gemini, custom`, then per-agent finish lines as they land. Bump terminal zoom so the `--agents` line is readable. | Lower-third at 00:06: `one command → five worktrees` | "With fleetdeck, one command sends the same task to five agents, each in its own git worktree." |
| 3 | 00:11–00:19 | 8.0 s | **Live dashboard.** Cut to the browser at `http://127.0.0.1:4173`. The left sidebar lists the run; the top-right badge reads **live**. The main pane shows the task header, stats row, and five candidate cards (claude, codex, opencode, gemini, custom) with running pills and blue running bars. Hover the codex card and click **Logs**: the right drawer opens with `LOGS · codex`, agent/branch pills, and timestamped log lines streaming in. Diff bars and file chips fill as results arrive. Add the `time-lapse` lower-third at 00:12. | Lower-third: `time-lapse · live status, logs, diffs` | "The local dashboard streams every status, log line, and diff live, so you can spot progress or trouble at a glance." |
| 4 | 00:19–00:28 | 9.0 s | **Results and judging.** Continue time-lapse. Agents finish in order: gemini first, then claude, codex, opencode; custom's pill flips to **timed out**. Judge state runs; `verify pass` / `lint pass` pills, scores, and rank badges fill in. Cards reorder by rank and the winner banner appears: **Winner · rank #1 of 5**, `codex  score 59.1 · verify pass · +96 -28 in 3 files`, with **Merge winner**, **Winner logs**, and **View diff** buttons. Gemini shows `verify fail` in red with score 1.2; custom shows `timed out` with score 0.0. Stats row reads `3 / 5 passed`. Hold on the winner banner for the final second. | Lower-third: `time-lapse · judge runs tests + lint in every worktree` | "When agents finish, the judge runs your tests and scores each diff. Gemini fails a check; the custom agent times out." |
| 5 | 00:28–00:35 | 7.0 s | **Inspect the winner.** Click **View diff**. The right drawer opens with `DIFF · codex`, the branch pill, `+96 -28 lines across 3 files`, and file headers for `src/billing/retry.js`, `src/billing/ledger.js`, and `test/billing/retry.unit.test.js`. Scroll a few lines of green/red diff. In post, cut briefly to a labeled overlay graphic — tag it `score breakdown (from rubric)` — showing: verify 60, lint 10, speed 3.5, diff −10.4, files −4 → **59.1**. | Lower-third: `codex · 3 files · +96 −28 · 4m 12s` | "Codex and Claude both pass. Codex edges ahead with a tighter diff: fifty-nine point one to fifty-seven." |
| 6 | 00:35–00:42 | 7.0 s | **Merge.** Cut to terminal. Paste and run `fleetdeck merge 20261225-143012-a1b2 codex`. Show the success output: `Merged codex from run 20261225-143012-a1b2 into the current branch at <sha> (<short>).`, `Removed winner worktree for codex and deleted branch fleet/20261225-143012-a1b2/codex.`, and the reminder `Other candidates remain for review. Remove them with: fleetdeck clean 20261225-143012-a1b2`. Optional 1-second `git log --oneline -2` showing the merge commit `fleetdeck: merge codex from run 20261225-143012-a1b2`. | Right-side tag at 00:38: `explicit merge · real merge commit` | "Review the diff, then merge with one command. Codex lands as a merge commit; its worktree is removed." |
| 7 | 00:42–00:47.5 | 5.5 s | **Clean and confirm.** Cut to terminal. Run `fleetdeck clean 20261225-143012-a1b2 --purge`. Show output: `Cleaned run 20261225-143012-a1b2.`, removed worktree/branch lines for claude, opencode, gemini, and custom, then `Purged logs and saved diffs for 20261225-143012-a1b2.` Quick cut to `git status` (clean) and `git worktree list` (only the main checkout). | Lower-third: `main checkout untouched` | "Clean removes the remaining worktrees and branches, and purges the logs. Main stayed untouched." |
| 8 | 00:47.5–00:50.0 | 2.5 s | **End card.** Dark `#070C16` frame. Animate in `assets/logo.svg` centered (or the wordmark from `assets/banner.svg` cropped left). Hold for the full brand line. Optional small footer: `CLI + local dashboard · MIT · Node 20+`. Cut to black on the last word. | `fleetdeck` / `One task. Five agents. One winner.` | "fleetdeck. One task. Five agents. One winner." |

**Total: 50.0 seconds.**

## Voiceover script (teleprompter copy)

Read at a measured, confident pace, roughly 149 words per minute. Pause briefly at each shot boundary; do not rush the numbers.

**[00:00]** One bug. Five coding agents. Which one gets it right?

**[00:04]** With fleetdeck, one command sends the same task to five agents, each in its own git worktree.

**[00:11]** The local dashboard streams every status, log line, and diff live, so you can spot progress or trouble at a glance.

**[00:19]** When agents finish, the judge runs your tests and scores each diff. Gemini fails a check; the custom agent times out.

**[00:28]** Codex and Claude both pass. Codex edges ahead with a tighter diff: fifty-nine point one to fifty-seven.

**[00:35]** Review the diff, then merge with one command. Codex lands as a merge commit; its worktree is removed.

**[00:42]** Clean removes the remaining worktrees and branches, and purges the logs. Main stayed untouched.

**[00:47.5]** fleetdeck. One task. Five agents. One winner.

## Commands shown on screen

Shot 2 — launch (paste as one command; line breaks are only for readability):

```bash
fleetdeck run "Fix the duplicate-charge retry race in the billing worker. A gateway timeout can happen after the charge was accepted, so a retry must not charge the same order twice. The failing test in test/billing/retry.race.test.js reproduces the incident. Make it pass, keep the rest of the suite green, add any coverage you need, and keep the public API unchanged. Run npm test before you finish." \
  --agents claude,codex,opencode,gemini,custom \
  --agent custom="acme-agent {prompt}" \
  --verify "npm test" \
  --lint "npm run lint"
```

Shot 6 — merge:

```bash
fleetdeck merge 20261225-143012-a1b2 codex
```

Shot 7 — clean:

```bash
fleetdeck clean 20261225-143012-a1b2 --purge
```

## Edit and sound notes

- **Cuts:** hard cuts between shots 1→2, 2→3, 5→6, 6→7; use a short 6-frame dip-to-dark before shot 8. Keep the terminal and dashboard at the same aspect and crop so text never shrinks below ~22 px in the delivered 1080p file.
- **Highlight the evidence:** during shot 4, the two red items that matter are gemini's `verify fail` pill and custom's `timed out` status. Do not linger on raw logs during the judging beat. The dashboard does not display the score breakdown; the shot-5 overlay is a post-production graphic and must stay labeled `score breakdown (from rubric)`.
- **Do not oversell:** no "automatic PR", no "sandbox", no "replaces your team". The demo shows exactly what happened: one command, five worktrees, deterministic judging, a human-chosen merge, cleanup.
- **Audio:** voice track around −16 LUFS; optional quiet synth pulse from 00:04 to 00:47 at −28 LUFS, ducked under speech. Add one soft key click on each Enter. No whooshes on numbers.
- **If you have no access to all five real CLIs:** record the workflow with `--agents sim,echo` or three real CLIs and update the shot list and voiceover to match the actual run. Never stage fake dashboard results and present them as live output.
- **Captions:** burn in or upload a caption track from the teleprompter copy; keep numerals in captions matching the screen (`59.1`, `57.0`, `00:15:00`). For the end card, reuse the tagline verbatim: **One task. Five agents. One winner.**
