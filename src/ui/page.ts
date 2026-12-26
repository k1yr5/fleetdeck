/**
 * Single embedded dashboard page: inline CSS + inline JS, no CDN, no fonts,
 * no build step. Served by the Node HTTP server in server.ts.
 */
export const PAGE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>fleetdeck · one task, many agents, one winner</title>
<link rel="icon" href="data:,">
<style>
:root {
  --bg: #070a0f;
  --panel: #0f151e;
  --panel-2: #131b27;
  --panel-3: #1a2435;
  --border: #1d2838;
  --border-strong: #2a3a50;
  --text: #e8eef7;
  --muted: #8fa0b5;
  --faint: #5f7087;
  --accent: #7c6cff;
  --accent-2: #22d3ee;
  --green: #3ddc97;
  --green-soft: rgba(61, 220, 151, .12);
  --red: #ff6b6b;
  --red-soft: rgba(255, 107, 107, .12);
  --amber: #f5b84b;
  --amber-soft: rgba(245, 184, 75, .12);
  --blue: #62a8ff;
  --violet-soft: rgba(124, 108, 255, .14);
  --font: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  --radius: 14px;
  --shadow: 0 18px 50px rgba(0, 0, 0, .35);
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font); font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased; overflow: hidden; }
button { font: inherit; }
:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 2px; }
.bg-glow { position: fixed; inset: 0; pointer-events: none; background: radial-gradient(900px 420px at 12% -10%, rgba(124, 108, 255, .16), transparent 60%), radial-gradient(700px 380px at 96% 0%, rgba(34, 211, 238, .09), transparent 60%), linear-gradient(180deg, #080c12 0%, #070a0f 100%); }
.topbar { position: relative; z-index: 5; height: 64px; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 0 24px; border-bottom: 1px solid var(--border); background: rgba(8, 12, 18, .8); backdrop-filter: blur(14px); }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.brand-mark { width: 34px; height: 34px; border-radius: 10px; background: linear-gradient(135deg, #7c6cff, #22d3ee); display: flex; align-items: flex-end; justify-content: center; gap: 3px; padding-bottom: 8px; box-shadow: 0 8px 24px rgba(80, 90, 255, .35); flex: none; }
.brand-mark span { width: 4px; border-radius: 2px; background: #08101c; display: block; }
.brand-mark span:nth-child(1) { height: 8px; opacity: .75; }
.brand-mark span:nth-child(2) { height: 13px; }
.brand-mark span:nth-child(3) { height: 10px; opacity: .88; }
.brand-text { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
.brand-name { font-weight: 750; font-size: 19px; letter-spacing: -.03em; }
.brand-tag { color: var(--muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top-right { display: flex; align-items: center; gap: 10px; min-width: 0; }
.repo-chip { font-family: var(--mono); font-size: 11.5px; color: var(--muted); background: rgba(255, 255, 255, .035); border: 1px solid var(--border); padding: 5px 10px; border-radius: 999px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.conn { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 5px 10px; background: rgba(255, 255, 255, .02); white-space: nowrap; }
.conn i { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); box-shadow: 0 0 0 3px rgba(245, 184, 75, .15); }
.conn[data-state="live"] i { background: var(--green); box-shadow: 0 0 0 3px rgba(61, 220, 151, .15); animation: pulse 2.2s infinite; }
.conn[data-state="offline"] i { background: var(--red); box-shadow: 0 0 0 3px rgba(255, 107, 107, .15); }
@keyframes pulse { 0%, 100% { box-shadow: 0 0 0 3px rgba(61, 220, 151, .16); } 50% { box-shadow: 0 0 0 6px rgba(61, 220, 151, .04); } }
.layout { position: relative; z-index: 1; display: grid; grid-template-columns: 292px minmax(0, 1fr); height: calc(100vh - 64px); }
.sidebar { border-right: 1px solid var(--border); background: rgba(9, 13, 19, .62); display: flex; flex-direction: column; min-height: 0; }
.side-head { display: flex; align-items: center; justify-content: space-between; padding: 18px 18px 10px; }
.side-head h2 { margin: 0; font-size: 12px; font-weight: 650; letter-spacing: .1em; text-transform: uppercase; color: var(--faint); }
.count { font-family: var(--mono); font-size: 11px; color: var(--muted); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 1px 7px; }
.run-list { flex: 1; overflow-y: auto; padding: 4px 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.run-item { width: 100%; text-align: left; background: transparent; border: 1px solid transparent; color: var(--text); border-radius: 11px; padding: 11px 12px; cursor: pointer; display: block; transition: background .15s, border-color .15s; }
.run-item:hover { background: rgba(255, 255, 255, .03); }
.run-item.active { background: linear-gradient(180deg, rgba(124, 108, 255, .13), rgba(124, 108, 255, .04)); border-color: rgba(124, 108, 255, .35); box-shadow: inset 3px 0 0 var(--accent); }
.run-item-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 5px; }
.run-item-id { font-family: var(--mono); font-size: 11px; color: var(--muted); }
.run-item-task { font-size: 13px; font-weight: 550; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.run-item-meta { display: flex; align-items: center; gap: 8px; margin-top: 7px; font-size: 11.5px; color: var(--faint); flex-wrap: wrap; }
.run-item-meta code { font-family: var(--mono); font-size: 11px; color: var(--muted); }
.side-foot { border-top: 1px solid var(--border); padding: 14px 18px 16px; font-size: 12px; color: var(--muted); }
.foot-title { text-transform: uppercase; letter-spacing: .09em; font-size: 10.5px; color: var(--faint); margin-bottom: 8px; font-weight: 650; }
.side-foot code { display: block; font-family: var(--mono); font-size: 11px; color: #cbd5e1; background: #0b1119; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; white-space: normal; line-height: 1.5; word-break: break-word; }
.side-foot p { margin: 8px 0 0; font-size: 11.5px; color: var(--faint); }
.main { overflow-y: auto; min-width: 0; padding: 28px 32px 48px; }
.pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; letter-spacing: .02em; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); background: rgba(255, 255, 255, .025); white-space: nowrap; line-height: 1.5; }
.pill.green { color: var(--green); border-color: rgba(61, 220, 151, .28); background: var(--green-soft); }
.pill.red { color: var(--red); border-color: rgba(255, 107, 107, .28); background: var(--red-soft); }
.pill.amber { color: var(--amber); border-color: rgba(245, 184, 75, .28); background: var(--amber-soft); }
.pill.violet { color: #b7adff; border-color: rgba(124, 108, 255, .36); background: var(--violet-soft); }
.pill.blue { color: var(--blue); border-color: rgba(98, 168, 255, .28); background: rgba(98, 168, 255, .1); }
.pill.muted { color: var(--faint); }
.pill.running { color: var(--blue); border-color: rgba(98, 168, 255, .3); background: rgba(98, 168, 255, .1); }
.pill.running::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--blue); animation: blink 1s infinite; }
@keyframes blink { 50% { opacity: .35; } }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 7px 12px; border-radius: 9px; border: 1px solid var(--border-strong); background: var(--panel-2); color: var(--text); font-size: 12.5px; font-weight: 600; cursor: pointer; transition: transform .12s, background .15s, border-color .15s, opacity .15s, box-shadow .15s; white-space: nowrap; }
.btn:hover:not(:disabled) { background: var(--panel-3); border-color: #3b4f6b; }
.btn:active:not(:disabled) { transform: translateY(1px); }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary { background: linear-gradient(135deg, #6f5cff, #4b8bff); border-color: transparent; color: #fff; box-shadow: 0 8px 20px rgba(92, 102, 255, .25); }
.btn.primary:hover:not(:disabled) { background: linear-gradient(135deg, #7e6dff, #5c98ff); border-color: transparent; }
.btn.small { padding: 5px 9px; font-size: 11.5px; border-radius: 7px; }
.btn.ghost { background: transparent; border-color: var(--border); }
.btn.ghost:hover:not(:disabled) { background: rgba(255, 255, 255, .04); }
.btn.confirming { background: linear-gradient(135deg, #f59e0b, #ef4444) !important; border-color: transparent !important; color: #1b0f00 !important; box-shadow: 0 8px 20px rgba(239, 68, 68, .22); }
.icon-btn { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; border: 1px solid var(--border); background: var(--panel-2); color: var(--muted); cursor: pointer; font-size: 20px; line-height: 1; flex: none; }
.icon-btn:hover { color: var(--text); background: var(--panel-3); }
.empty { min-height: 62vh; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 30px; }
.empty-orb { width: 74px; height: 74px; border-radius: 22px; background: linear-gradient(135deg, rgba(124, 108, 255, .9), rgba(34, 211, 238, .85)); display: flex; align-items: flex-end; justify-content: center; gap: 6px; padding-bottom: 19px; box-shadow: 0 22px 60px rgba(90, 100, 255, .35); transform: rotate(-4deg); }
.empty-orb span { display: block; width: 7px; border-radius: 4px; background: #08101c; }
.empty-orb span:nth-child(1) { height: 16px; opacity: .7; }
.empty-orb span:nth-child(2) { height: 26px; }
.empty-orb span:nth-child(3) { height: 19px; opacity: .86; }
.empty h1 { font-size: clamp(25px, 3vw, 36px); letter-spacing: -.045em; margin: 24px 0 8px; font-weight: 750; }
.empty p { color: var(--muted); max-width: 560px; margin: 0 auto 20px; font-size: 14px; }
.empty .eyebrow { justify-content: center; margin-top: 26px; margin-bottom: 0; }
.cmd-card { background: #0a1018; border: 1px solid var(--border-strong); border-radius: 12px; padding: 12px 16px; box-shadow: var(--shadow); max-width: 100%; overflow-x: auto; margin-bottom: 16px; }
.cmd-card code { font-family: var(--mono); font-size: 12.5px; color: #d6e2f0; white-space: nowrap; }
.empty-hint { font-size: 12.5px !important; color: var(--faint) !important; margin-bottom: 0 !important; }
.run-head { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; margin-bottom: 20px; }
.eyebrow { font-family: var(--mono); font-size: 11.5px; color: var(--faint); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }
.run-title { margin: 0; font-size: clamp(21px, 2.4vw, 30px); line-height: 1.2; letter-spacing: -.035em; font-weight: 700; max-width: 920px; overflow-wrap: anywhere; }
.run-sub { margin-top: 10px; color: var(--muted); font-size: 12.5px; display: flex; gap: 14px; flex-wrap: wrap; align-items: center; }
.run-sub code { font-family: var(--mono); color: #b8c4d6; font-size: 11.5px; }
.winner-banner { position: relative; overflow: hidden; border: 1px solid rgba(124, 108, 255, .35); background: linear-gradient(120deg, rgba(124, 108, 255, .18), rgba(34, 211, 238, .07) 55%, rgba(15, 21, 30, .9)); border-radius: var(--radius); padding: 16px 18px; display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; box-shadow: var(--shadow); }
.winner-banner.no-winner { border-color: rgba(245, 184, 75, .3); background: linear-gradient(120deg, rgba(245, 184, 75, .12), rgba(15, 21, 30, .9)); }
.winner-left { display: flex; align-items: center; gap: 14px; min-width: 0; }
.winner-crown { width: 42px; height: 42px; border-radius: 12px; background: linear-gradient(135deg, #ffd166, #ff9f43); color: #241300; display: flex; align-items: center; justify-content: center; font-size: 20px; flex: none; box-shadow: 0 8px 22px rgba(255, 170, 60, .25); }
.no-winner .winner-crown { background: linear-gradient(135deg, #8b98a9, #5b6778); color: #0b1017; box-shadow: none; }
.winner-kicker { font-size: 10.5px; text-transform: uppercase; letter-spacing: .12em; color: #b7adff; font-weight: 700; }
.no-winner .winner-kicker { color: var(--amber); }
.winner-name { font-size: 17px; font-weight: 700; letter-spacing: -.02em; margin-top: 2px; overflow-wrap: anywhere; }
.winner-name span { color: var(--muted); font-weight: 500; font-size: 12.5px; margin-left: 8px; letter-spacing: 0; }
.winner-actions { display: flex; gap: 8px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; align-items: center; }
.info-banner { display: flex; align-items: flex-start; gap: 12px; border: 1px solid var(--border); background: linear-gradient(120deg, rgba(98, 168, 255, .08), rgba(15, 21, 30, .9)); border-radius: var(--radius); padding: 15px 17px; margin-bottom: 16px; }
.info-banner.error { border-color: rgba(255, 107, 107, .28); background: linear-gradient(120deg, rgba(255, 107, 107, .1), rgba(15, 21, 30, .9)); }
.info-banner.success { border-color: rgba(61, 220, 151, .28); background: linear-gradient(120deg, rgba(61, 220, 151, .1), rgba(15, 21, 30, .9)); }
.info-banner.warn { border-color: rgba(245, 184, 75, .28); background: linear-gradient(120deg, rgba(245, 184, 75, .1), rgba(15, 21, 30, .9)); }
.info-title { font-weight: 650; font-size: 13.5px; }
.info-text { color: var(--muted); font-size: 12.5px; margin-top: 2px; overflow-wrap: anywhere; }
.info-text code { font-family: var(--mono); font-size: 11.5px; color: #cbd5e1; background: #0b1119; border: 1px solid var(--border); border-radius: 5px; padding: 1px 5px; }
.spinner { width: 16px; height: 16px; margin-top: 2px; border: 2px solid rgba(98, 168, 255, .25); border-top-color: var(--blue); border-radius: 50%; animation: spin .8s linear infinite; flex: none; }
@keyframes spin { to { transform: rotate(360deg); } }
.stats-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 4px; }
.stat-card { background: rgba(15, 21, 30, .72); border: 1px solid var(--border); border-radius: 12px; padding: 11px 13px; min-width: 0; }
.stat-label { font-size: 9.5px; text-transform: uppercase; letter-spacing: .1em; color: var(--faint); font-weight: 650; }
.stat-value { font-family: var(--mono); font-size: 18px; font-weight: 700; letter-spacing: -.03em; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat-sub { font-size: 11px; color: var(--faint); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.section-title { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 24px 0 10px; }
.section-title h2 { margin: 0; font-size: 12.5px; letter-spacing: .09em; text-transform: uppercase; color: var(--faint); font-weight: 700; }
.section-title span { font-size: 11.5px; color: var(--faint); text-align: right; }
.agent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.agent-card { position: relative; background: linear-gradient(180deg, rgba(19, 27, 39, .92), rgba(13, 19, 28, .94)); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; display: flex; flex-direction: column; gap: 13px; min-width: 0; transition: border-color .15s, box-shadow .15s; }
.agent-card:hover { border-color: var(--border-strong); }
.agent-card.winner { border-color: rgba(124, 108, 255, .55); box-shadow: 0 0 0 1px rgba(124, 108, 255, .18), 0 16px 40px rgba(0, 0, 0, .28); }
.agent-card.winner::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px; border-radius: var(--radius) var(--radius) 0 0; background: linear-gradient(90deg, #7c6cff, #22d3ee); }
.agent-card.merged { border-color: rgba(61, 220, 151, .42); }
.agent-card.merged::before { background: linear-gradient(90deg, #3ddc97, #22d3ee); }
.card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.agent-id-row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; min-width: 0; }
.rank-badge { width: 28px; height: 28px; border-radius: 8px; background: var(--panel-3); border: 1px solid var(--border-strong); color: var(--muted); font-family: var(--mono); font-size: 11.5px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.rank-badge.rank-1 { background: linear-gradient(135deg, #ffd166, #ff9f43); border-color: transparent; color: #241300; }
.rank-badge.rank-2 { background: #1c2635; color: #d7e0ec; }
.rank-badge.rank-3 { background: #2a2030; color: #f0c6a4; }
.agent-name { font-size: 17px; font-weight: 700; letter-spacing: -.02em; overflow-wrap: anywhere; }
.adapter-label { font-family: var(--mono); font-size: 10.5px; color: var(--faint); background: rgba(255, 255, 255, .03); border: 1px solid var(--border); border-radius: 5px; padding: 1px 6px; }
.card-score { text-align: right; flex: none; }
.score-num { font-family: var(--mono); font-size: 23px; font-weight: 700; letter-spacing: -.04em; line-height: 1; }
.score-label { font-size: 10px; text-transform: uppercase; letter-spacing: .1em; color: var(--faint); margin-top: 3px; }
.card-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.metric { background: rgba(7, 11, 17, .55); border: 1px solid var(--border); border-radius: 9px; padding: 8px 9px; min-width: 0; }
.metric-label { font-size: 9.5px; text-transform: uppercase; letter-spacing: .09em; color: var(--faint); font-weight: 650; }
.metric-value { font-family: var(--mono); font-size: 12.5px; margin-top: 2px; color: #dce7f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.metric-value .plus { color: var(--green); }
.metric-value .minus { color: var(--red); }
.diff-bar { height: 5px; background: #0a1018; border-radius: 99px; overflow: hidden; display: flex; border: 1px solid rgba(255, 255, 255, .03); }
.diff-bar .add { background: linear-gradient(90deg, #2fbf85, #3ddc97); }
.diff-bar .del { background: var(--red); }
.diff-caption { display: flex; justify-content: space-between; gap: 10px; font-size: 11px; color: var(--faint); margin-top: 5px; margin-bottom: 6px; }
.file-chips { display: flex; gap: 5px; flex-wrap: wrap; }
.file-chip { font-family: var(--mono); font-size: 10.5px; color: var(--muted); background: #0b1119; border: 1px solid var(--border); border-radius: 6px; padding: 2px 6px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-chip.more { color: var(--faint); }
.verify-box { background: rgba(7, 11, 17, .55); border: 1px solid var(--border); border-radius: 9px; padding: 9px 10px; }
.verify-line { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12px; }
.verify-cmd { font-family: var(--mono); font-size: 11px; color: var(--muted); overflow-wrap: anywhere; }
.box-note { margin-top: 6px; font-size: 11.5px; color: var(--muted); }
.output-tail { margin: 8px 0 0; font-family: var(--mono); font-size: 11px; line-height: 1.55; color: #b7c4d6; background: #070b11; border: 1px solid var(--border); border-radius: 8px; padding: 8px 9px; max-height: 140px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
.issue-list { margin: 7px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.issue-list li { font-size: 11.5px; color: var(--red); overflow-wrap: anywhere; }
.issue-list li.warn { color: var(--amber); }
.card-meta { display: flex; flex-direction: column; gap: 3px; font-family: var(--mono); font-size: 11px; color: var(--faint); }
.card-meta span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-error { font-size: 12px; color: #ffb3b3; background: rgba(255, 107, 107, .08); border: 1px solid rgba(255, 107, 107, .22); border-radius: 8px; padding: 8px 10px; overflow-wrap: anywhere; }
.card-error.warn { color: #f5d08f; background: rgba(245, 184, 75, .08); border-color: rgba(245, 184, 75, .22); }
.card-actions { display: flex; gap: 7px; flex-wrap: wrap; margin-top: auto; padding-top: 2px; align-items: center; }
.merged-note { font-size: 11.5px; color: var(--green); display: inline-flex; align-items: center; gap: 6px; }
.running-bar { height: 4px; border-radius: 99px; background: #0a1018; overflow: hidden; position: relative; }
.running-bar::after { content: ""; position: absolute; top: 0; left: -40%; width: 40%; height: 100%; background: linear-gradient(90deg, transparent, var(--blue), transparent); animation: slide 1.3s linear infinite; }
@keyframes slide { to { left: 100%; } }
.main-foot { margin-top: 26px; padding-top: 14px; border-top: 1px solid var(--border); color: var(--faint); font-size: 11.5px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.scrim { position: fixed; inset: 0; z-index: 20; background: rgba(3, 6, 10, .62); backdrop-filter: blur(2px); }
.scrim[hidden] { display: none; }
.drawer { position: fixed; z-index: 21; top: 0; right: 0; bottom: 0; width: min(780px, 100vw); background: #0a0f16; border-left: 1px solid var(--border-strong); box-shadow: -30px 0 80px rgba(0, 0, 0, .5); transform: translateX(102%); transition: transform .22s ease; display: flex; flex-direction: column; }
.drawer.open { transform: translateX(0); }
.drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 14px; border-bottom: 1px solid var(--border); background: rgba(12, 17, 25, .95); }
.drawer-eyebrow { font-size: 10.5px; letter-spacing: .12em; text-transform: uppercase; color: var(--accent-2); font-weight: 700; margin-bottom: 4px; overflow-wrap: anywhere; }
.drawer-head h3 { margin: 0; font-size: 14px; letter-spacing: -.01em; overflow-wrap: anywhere; font-family: var(--mono); font-weight: 600; color: var(--muted); }
.drawer-body { flex: 1; overflow: auto; padding: 16px 20px 28px; min-height: 0; }
.drawer-sub { color: var(--muted); font-size: 12px; margin-bottom: 12px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.drawer-sub code { font-family: var(--mono); font-size: 11px; color: #b8c4d6; }
.log-view { font-family: var(--mono); font-size: 11.5px; line-height: 1.6; background: #070b11; border: 1px solid var(--border); border-radius: 10px; padding: 10px 0; overflow-x: auto; }
.log-line { display: grid; grid-template-columns: 62px 58px minmax(0, 1fr); gap: 8px; padding: 2px 12px; white-space: pre-wrap; word-break: break-word; }
.log-line:hover { background: rgba(255, 255, 255, .025); }
.log-ts { color: var(--faint); user-select: none; }
.log-kind { color: var(--muted); text-transform: uppercase; font-size: 10px; letter-spacing: .06em; padding-top: 2px; }
.log-line.stdout .log-text { color: #d5e0ee; }
.log-line.stderr .log-text { color: #ff9f9f; }
.log-line.status .log-text { color: var(--green); }
.log-line.status[data-status="failed"] .log-text, .log-line.status[data-status="timed_out"] .log-text { color: var(--red); }
.log-line.status[data-status="running"] .log-text { color: var(--blue); }
.log-line.edit .log-text { color: #e8c77a; }
.log-line.meta .log-text { color: #b7adff; }
.log-line.error .log-text { color: var(--red); }
.drawer-empty { padding: 30px 14px; text-align: center; color: var(--muted); font-family: var(--font); font-size: 13px; }
.diff-view { font-family: var(--mono); font-size: 11.5px; line-height: 1.55; background: #070b11; border: 1px solid var(--border); border-radius: 10px; overflow: auto; padding: 8px 0; }
.diff-line { display: block; padding: 0 12px; white-space: pre; min-width: max-content; }
.diff-line.add { background: rgba(61, 220, 151, .09); color: #a7f3d0; }
.diff-line.del { background: rgba(255, 107, 107, .09); color: #fecaca; }
.diff-line.hunk { color: #7dd3fc; background: rgba(98, 168, 255, .06); }
.diff-line.file { color: #c4b5fd; font-weight: 600; }
.diff-line.meta { color: var(--faint); }
.toasts { position: fixed; right: 20px; bottom: 20px; z-index: 50; display: flex; flex-direction: column; gap: 8px; max-width: min(440px, calc(100vw - 40px)); }
.toast { background: #111a26; border: 1px solid var(--border-strong); color: var(--text); padding: 11px 14px; border-radius: 11px; box-shadow: var(--shadow); font-size: 12.5px; animation: toast-in .2s ease; overflow-wrap: anywhere; white-space: pre-line; }
.toast.success { border-color: rgba(61, 220, 151, .45); }
.toast.error { border-color: rgba(255, 107, 107, .5); }
@keyframes toast-in { from { opacity: 0; transform: translateY(6px); } }
@media (max-width: 1000px) {
  .stats-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  body { overflow: auto; }
  .brand-tag, .repo-chip { display: none; }
  .layout { grid-template-columns: 1fr; height: auto; min-height: calc(100vh - 64px); }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--border); max-height: 250px; }
  .side-foot { display: none; }
  .run-list { flex-direction: row; overflow-x: auto; overflow-y: hidden; padding: 4px 12px 12px; }
  .run-item { min-width: 236px; }
  .main { padding: 20px 16px 36px; overflow: visible; }
  .winner-banner { flex-direction: column; align-items: stretch; }
  .winner-actions { justify-content: flex-start; }
  .agent-grid { grid-template-columns: 1fr; }
  .topbar { padding: 0 14px; }
  .drawer { width: 100vw; }
  .log-line { grid-template-columns: 56px 52px minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: .001ms !important; transition-duration: .001ms !important; }
}
</style>
</head>
<body>
<div class="bg-glow" aria-hidden="true"></div>
<header class="topbar">
  <div class="brand">
    <div class="brand-mark" aria-hidden="true"><span></span><span></span><span></span></div>
    <div class="brand-text">
      <span class="brand-name">fleetdeck</span>
      <span class="brand-tag">One task. Five agents. One winner.</span>
    </div>
  </div>
  <div class="top-right">
    <span class="repo-chip" id="repo-chip" title="Repository">local</span>
    <span class="conn" id="conn" data-state="connecting"><i></i><span id="conn-label">connecting</span></span>
  </div>
</header>
<div class="layout">
  <aside class="sidebar">
    <div class="side-head"><h2>Runs</h2><span id="run-count" class="count">0</span></div>
    <div id="runs" class="run-list" role="list"></div>
    <div class="side-foot">
      <div class="foot-title">Start a run</div>
      <code>fleetdeck run "Fix the failing tests" --agents sim,echo</code>
      <p>Updates stream in over SSE. No refresh needed.</p>
    </div>
  </aside>
  <main id="main" class="main" tabindex="-1"></main>
</div>
<div id="scrim" class="scrim" hidden></div>
<aside id="drawer" class="drawer" aria-hidden="true" aria-label="Logs and diff">
  <div class="drawer-head">
    <div><div class="drawer-eyebrow" id="drawer-eyebrow"></div><h3 id="drawer-title"></h3></div>
    <button class="icon-btn" id="drawer-close" data-action="close-drawer" aria-label="Close panel">&times;</button>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</aside>
<div id="toasts" class="toasts" aria-live="polite"></div>
<script>
(function () {
  'use strict';

  var latest = { generatedAt: new Date().toISOString(), repoRoot: '', runs: [] };
  var selectedRunId = null;
  var source = null;
  var drawer = null;
  var drawerSeq = 0;

  function byId(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pill(text, cls) {
    return '<span class="pill ' + (cls || 'muted') + '">' + esc(text) + '</span>';
  }

  function statusPill(status) {
    var map = { judged: 'violet', merged: 'green', cleaned: 'muted', running: 'running', completed: 'blue', failed: 'red', timed_out: 'amber', pending: 'muted' };
    var label = String(status || 'unknown').replace(/_/g, ' ');
    return pill(label, map[status] || 'muted');
  }

  function verifyPill(status) {
    return pill('verify ' + status, status === 'pass' ? 'green' : status === 'fail' ? 'red' : 'muted');
  }

  function lintPill(status) {
    return pill('lint ' + status, status === 'pass' ? 'green' : status === 'fail' ? 'red' : 'muted');
  }

  function shortSha(sha) {
    return sha ? String(sha).slice(0, 7) : '—';
  }

  function fmtDuration(ms) {
    if (ms === null || ms === undefined || !isFinite(ms) || ms < 0) return '—';
    if (ms < 999.5) return Math.round(ms) + 'ms';
    if (ms < 60000 && Math.round(ms / 100) / 10 < 60) return (ms / 1000).toFixed(1) + 's';
    var totalSeconds = Math.round(ms / 1000);
    var minutes = Math.floor(totalSeconds / 60);
    var seconds = totalSeconds % 60;
    return minutes + 'm ' + seconds + 's';
  }

  function fmtShort(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return d.toISOString().slice(5, 16).replace('T', ' ') + 'Z';
  }

  function fmtClock(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toISOString().slice(11, 19);
  }

  function fmtClockShort(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toISOString().slice(11, 19);
  }

  function shortRepo(root) {
    if (!root) return 'local';
    var parts = String(root).split(/[\\/]+/).filter(Boolean);
    if (parts.length <= 1) return parts[0] || 'local';
    return parts.slice(-2).join('/');
  }

  function isTerminal(status) {
    return status === 'completed' || status === 'failed' || status === 'timed_out';
  }

  function findRun(runId) {
    for (var i = 0; i < latest.runs.length; i++) {
      if (latest.runs[i].id === runId) return latest.runs[i];
    }
    return null;
  }

  function runAgents(run) {
    var out = [];
    for (var i = 0; i < run.agentOrder.length; i++) {
      var agent = run.agents[run.agentOrder[i]];
      if (agent) out.push(agent);
    }
    return out;
  }

  function orderAgents(run) {
    var out = [];
    var seen = {};
    if (run.results && run.results.entries) {
      for (var i = 0; i < run.results.entries.length; i++) {
        var id = run.results.entries[i].agentId;
        if (run.agents[id] && !seen[id]) { out.push(id); seen[id] = true; }
      }
    }
    for (var j = 0; j < run.agentOrder.length; j++) {
      var aid = run.agentOrder[j];
      if (run.agents[aid] && !seen[aid]) { out.push(aid); seen[aid] = true; }
    }
    return out;
  }

  function setConn(state) {
    var el = byId('conn');
    var label = byId('conn-label');
    if (!el || !label) return;
    el.dataset.state = state;
    label.textContent = state === 'live' ? 'live' : state === 'offline' ? 'reconnecting…' : 'connecting';
  }

  function toast(message, type) {
    var host = byId('toasts');
    if (!host) return;
    while (host.children.length >= 4) host.removeChild(host.firstChild);
    var el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = message;
    host.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 6500);
  }

  // ---------- Sidebar ----------

  function runItemHtml(run) {
    var active = run.id === selectedRunId ? ' active' : '';
    var meta = ['<span>' + run.agentOrder.length + ' agents</span>'];
    if (run.winner) meta.push('<span>winner <code>' + esc(run.winner) + '</code></span>');
    else if (run.merged) meta.push('<span>merged <code>' + esc(run.merged.agentId) + '</code></span>');
    meta.push('<span>' + esc(fmtShort(run.createdAt)) + '</span>');
    return '<button type="button" class="run-item' + active + '" data-run-id="' + esc(run.id) + '" role="listitem" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      '<div class="run-item-top"><span class="run-item-id">' + esc(run.id) + '</span>' + statusPill(run.status) + '</div>' +
      '<div class="run-item-task">' + esc(run.task) + '</div>' +
      '<div class="run-item-meta">' + meta.join('') + '</div>' +
      '</button>';
  }

  function renderRuns() {
    var host = byId('runs');
    var count = byId('run-count');
    if (!host) return;
    host.innerHTML = latest.runs.map(runItemHtml).join('');
    if (count) count.textContent = String(latest.runs.length);
  }

  // ---------- Empty + run header + banners ----------

  function emptyHtml() {
    return '<div class="empty">' +
      '<div class="empty-orb" aria-hidden="true"><span></span><span></span><span></span></div>' +
      '<div class="eyebrow">LOCAL DASHBOARD · LIVE</div>' +
      '<h1>One task. Five agents. One winner.</h1>' +
      '<p>No runs in this repository yet. Start a fleet from another terminal and watch candidates, logs and diffs stream in here.</p>' +
      '<div class="cmd-card"><code>fleetdeck run "Fix the failing tests" --agents sim,echo</code></div>' +
      '<p class="empty-hint">New here? The built-in sim adapter runs without API keys, models or network. See the README quickstart.</p>' +
      '</div>';
  }

  function diffTotalsHtml(diff) {
    return '<span class="plus">+' + diff.added + '</span> <span class="minus">-' + diff.deleted + '</span>';
  }

  function winnerBannerHtml(run) {
    var top = run.results.entries[0];
    if (!top) return '';
    var actions = [];
    if (run.merged) {
      actions.push('<span class="merged-note">✓ Merged ' + esc(run.merged.agentId) + ' at ' + esc(shortSha(run.merged.commit)) + '</span>');
    } else if (!run.cleanedAt && run.winner) {
      actions.push('<button type="button" class="btn primary" data-action="merge" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(run.winner) + '">Merge winner</button>');
    }
    if (!run.purged && run.winner) {
      actions.push('<button type="button" class="btn" data-action="logs" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(run.winner) + '">Winner logs</button>');
      actions.push('<button type="button" class="btn" data-action="diff" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(run.winner) + '">View diff</button>');
    }
    if (run.winner) {
      return '<section class="winner-banner">' +
        '<div class="winner-left"><div class="winner-crown" aria-hidden="true">★</div><div>' +
        '<div class="winner-kicker">Winner · rank #' + top.rank + ' of ' + run.results.entries.length + '</div>' +
        '<div class="winner-name">' + esc(run.winner) + '<span>score ' + top.score.toFixed(1) + ' · verify ' + esc(top.verification.status) + ' · +' + top.diff.added + ' -' + top.diff.deleted + ' in ' + top.diff.filesChanged + ' file' + (top.diff.filesChanged === 1 ? '' : 's') + '</span></div>' +
        '</div></div>' +
        '<div class="winner-actions">' + actions.join('') + '</div>' +
        '</section>';
    }
    return '<section class="winner-banner no-winner">' +
      '<div class="winner-left"><div class="winner-crown" aria-hidden="true">!</div><div>' +
      '<div class="winner-kicker">No passing candidate</div>' +
      '<div class="winner-name">Top-ranked: ' + esc(top.agentId) + '<span>score ' + top.score.toFixed(1) + ' · verify ' + esc(top.verification.status) + ' · inspect before merging</span></div>' +
      '</div></div>' +
      '<div class="winner-actions">' + (run.merged ? '<span class="merged-note">✓ Merged ' + esc(run.merged.agentId) + ' at ' + esc(shortSha(run.merged.commit)) + '</span>' : '') +
      (!run.purged ? '<button type="button" class="btn" data-action="diff" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(top.agentId) + '">View top diff</button>' : '') +
      '</div></section>';
  }

  function statusBannerHtml(run) {
    if (run.results && run.results.entries.length > 0) return winnerBannerHtml(run);
    if (run.status === 'running') {
      return '<section class="info-banner"><div class="spinner" aria-hidden="true"></div><div>' +
        '<div class="info-title">Fleet in flight</div>' +
        '<div class="info-text">Agents are working in parallel worktrees. Cards, logs and diffs update live as each one finishes.</div>' +
        '</div></section>';
    }
    if (run.status === 'completed') {
      return '<section class="info-banner"><div><div class="info-title">Agents finished — not judged yet</div>' +
        '<div class="info-text">Run <code>fleetdeck judge ' + esc(run.id) + '</code> to verify, lint and rank these candidates.</div></div></section>';
    }
    if (run.status === 'failed') {
      return '<section class="info-banner error"><div><div class="info-title">Run failed</div>' +
        '<div class="info-text">' + esc(run.error || 'No agent completed successfully.') + '</div></div></section>';
    }
    if (run.merged) {
      var text = 'Merged ' + run.merged.agentId + ' into the current branch at ' + shortSha(run.merged.commit) + '. ';
      text += (run.merged.worktreeRemoved ? 'Worktree removed' : 'Worktree kept') + ', ' + (run.merged.branchDeleted ? 'branch deleted.' : 'branch kept.');
      return '<section class="info-banner success"><div><div class="info-title">Merged ' + esc(run.merged.agentId) + '</div>' +
        '<div class="info-text">' + esc(text) + '</div>' +
        (run.merged.cleanupWarning ? '<div class="info-text">' + esc(run.merged.cleanupWarning) + '</div>' : '') + '</div></section>';
    }
    if (run.cleanedAt) {
      return '<section class="info-banner warn"><div><div class="info-title">Run cleaned</div>' +
        '<div class="info-text">Worktrees and fleet branches were removed' + (run.purged ? '; logs and diffs were purged.' : '; logs and saved diffs are still available.') + '</div></div></section>';
    }
    return '';
  }

  function statsHtml(run) {
    var agents = runAgents(run);
    var terminal = agents.filter(function (a) { return isTerminal(a.status); }).length;
    var entries = (run.results && run.results.entries) ? run.results.entries : [];
    var decided = entries.filter(function (e) { return e.verification.status !== 'skipped'; });
    var passed = entries.filter(function (e) { return e.verification.status === 'pass'; }).length;
    var verifyValue = entries.length === 0 ? 'pending' : (decided.length === 0 ? 'skipped' : passed + ' / ' + decided.length + ' passed');
    var verifySub = run.results ? (run.results.verifyCommand || 'no test command detected') : (run.status === 'running' ? 'agents still running' : 'awaiting judge');
    var top = entries[0] || null;
    var topValue = top ? top.score.toFixed(1) : '—';
    var topSub = top ? (run.winner ? 'winner ' + run.winner : 'no passing candidate') : 'not judged yet';
    var fastest = null;
    for (var i = 0; i < agents.length; i++) {
      var agent = agents[i];
      if (agent.elapsedMs !== undefined && (fastest === null || agent.elapsedMs < fastest.elapsedMs)) fastest = agent;
    }
    var fastValue = fastest ? fmtDuration(fastest.elapsedMs) : '—';
    var fastSub = fastest ? 'fastest · ' + fastest.id : 'awaiting agents';
    function card(label, value, sub, title) {
      return '<div class="stat-card"><div class="stat-label">' + esc(label) + '</div><div class="stat-value">' + esc(value) + '</div><div class="stat-sub" title="' + esc(title || sub) + '">' + esc(sub) + '</div></div>';
    }
    return '<div class="stats-row">' +
      card('Candidates', terminal + ' / ' + agents.length + ' done', agents.length + ' launched', agents.map(function (a) { return a.id; }).join(', ')) +
      card('Verification', verifyValue, verifySub, run.results && run.results.verifyCommand ? run.results.verifyCommand : verifySub) +
      card('Top score', topValue, topSub) +
      card('Fastest agent', fastValue, fastSub) +
      '</div>';
  }

  // ---------- Agent cards ----------

  function fileChipsHtml(files) {
    if (!files || files.length === 0) return '';
    var chips = [];
    var shown = files.slice(0, 4);
    for (var i = 0; i < shown.length; i++) {
      chips.push('<span class="file-chip" title="' + esc(shown[i]) + '">' + esc(shown[i]) + '</span>');
    }
    if (files.length > shown.length) chips.push('<span class="file-chip more">+' + (files.length - shown.length) + ' more</span>');
    return '<div class="file-chips">' + chips.join('') + '</div>';
  }

  function agentCardHtml(run, agentId) {
    var agent = run.agents[agentId];
    if (!agent) return '';
    var entries = (run.results && run.results.entries) ? run.results.entries : [];
    var entry = null;
    for (var i = 0; i < entries.length; i++) { if (entries[i].agentId === agentId) { entry = entries[i]; break; } }
    var isWinner = run.winner === agentId;
    var cardClass = 'agent-card' + (isWinner ? ' winner' : '') + (agent.merged ? ' merged' : '');
    var diff = (entry && entry.diff) ? entry.diff : (agent.diff || { files: [], filesChanged: 0, added: 0, deleted: 0, changedLines: 0, binaryFiles: 0 });
    var p = [];
    p.push('<article class="' + cardClass + '">');
    p.push('<div class="card-top"><div class="agent-id-row">');
    if (entry) p.push('<span class="rank-badge rank-' + entry.rank + '" title="Rank #' + entry.rank + '">#' + entry.rank + '</span>');
    else p.push('<span class="rank-badge" title="Not judged yet">·</span>');
    p.push('<span class="agent-name">' + esc(agent.id) + '</span>');
    p.push('<span class="adapter-label" title="' + esc(agent.command || agent.adapter) + '">' + esc(agent.adapter) + '</span>');
    p.push('</div><div class="card-score">');
    p.push(entry ? '<div class="score-num">' + entry.score.toFixed(1) + '</div>' : '<div class="score-num" style="color:var(--faint)">—</div>');
    p.push('<div class="score-label">score</div></div></div>');

    p.push('<div class="card-badges">' + statusPill(agent.status));
    if (isWinner) p.push(pill('winner', 'violet'));
    if (agent.merged) p.push(pill('merged', 'green'));
    if (entry) { p.push(verifyPill(entry.verification.status)); p.push(lintPill(entry.lint.status)); }
    if (agent.cleaned && !agent.merged) p.push(pill('cleaned', 'muted'));
    p.push('</div>');

    if (agent.status === 'running' || agent.status === 'pending') p.push('<div class="running-bar" aria-hidden="true"></div>');

    p.push('<div class="metrics">' +
      '<div class="metric"><div class="metric-label">Diff</div><div class="metric-value">' + diffTotalsHtml(diff) + '</div></div>' +
      '<div class="metric"><div class="metric-label">Files</div><div class="metric-value">' + diff.filesChanged + '</div></div>' +
      '<div class="metric"><div class="metric-label">Time</div><div class="metric-value">' + (agent.elapsedMs !== undefined ? esc(fmtDuration(agent.elapsedMs)) : '—') + '</div></div>' +
      '</div>');

    if (diff.changedLines > 0) {
      var addPct = Math.round(100 * diff.added / diff.changedLines);
      if (addPct < 2 && diff.added > 0) addPct = 2;
      if (addPct > 98 && diff.deleted > 0) addPct = 98;
      p.push('<div><div class="diff-bar" title="+' + diff.added + ' added, -' + diff.deleted + ' deleted"><div class="add" style="width:' + addPct + '%"></div><div class="del" style="width:' + (100 - addPct) + '%"></div></div>' +
        '<div class="diff-caption"><span>+' + diff.added + ' -' + diff.deleted + ' lines</span><span>' + diff.filesChanged + ' file' + (diff.filesChanged === 1 ? '' : 's') + ' touched</span></div>' +
        fileChipsHtml(diff.files) + '</div>');
    } else {
      p.push('<div><div class="diff-caption" style="margin-bottom:0"><span>No line changes</span><span>' + (diff.filesChanged > 0 ? diff.filesChanged + ' binary file' + (diff.filesChanged === 1 ? '' : 's') : '0 files') + '</span></div></div>');
    }

    if (entry) {
      var v = entry.verification;
      var lint = entry.lint;
      p.push('<div class="verify-box"><div class="verify-line">' + verifyPill(v.status));
      if (v.command) p.push('<span class="verify-cmd">' + esc(v.command) + '</span>');
      if (v.durationMs > 0) p.push('<span class="verify-cmd">· ' + esc(fmtDuration(v.durationMs)) + '</span>');
      p.push('</div>');
      if (v.note) p.push('<div class="box-note">' + esc(v.note) + '</div>');
      if (v.status === 'fail' && v.outputTail) p.push('<pre class="output-tail">' + esc(v.outputTail) + '</pre>');
      if (lint.issues.length > 0 || lint.warnings.length > 0) {
        var items = [];
        for (var k = 0; k < lint.issues.length; k++) items.push('<li>' + esc(lint.issues[k]) + '</li>');
        for (var w = 0; w < lint.warnings.length; w++) items.push('<li class="warn">' + esc(lint.warnings[w]) + '</li>');
        p.push('<ul class="issue-list">' + items.join('') + '</ul>');
      }
      if (lint.command && lint.status === 'fail' && lint.outputTail && lint.outputTail !== v.outputTail) {
        p.push('<pre class="output-tail">' + esc(lint.outputTail) + '</pre>');
      }
      p.push('</div>');
    } else if (agent.status === 'running' || agent.status === 'pending') {
      p.push('<div class="verify-box"><div class="verify-line">' + pill('queued', 'muted') + '<span class="verify-cmd">verification runs after agents finish</span></div></div>');
    } else {
      p.push('<div class="verify-box"><div class="verify-line">' + pill('not judged', 'muted') + '<span class="verify-cmd">run fleetdeck judge ' + esc(run.id) + '</span></div></div>');
    }

    if (agent.error) p.push('<div class="card-error">' + esc(agent.error) + '</div>');
    if (run.merged && run.merged.agentId === agent.id && run.merged.cleanupWarning) {
      p.push('<div class="card-error warn">' + esc(run.merged.cleanupWarning) + '</div>');
    }

    p.push('<div class="card-meta">' +
      '<span title="' + esc(agent.branch) + '">branch ' + esc(agent.branch) + '</span>' +
      '<span title="' + esc(agent.worktree) + '">worktree ' + esc(agent.worktree) + '</span>' +
      '</div>');

    p.push('<div class="card-actions">');
    var purgedAttr = run.purged ? ' disabled title="Logs and diffs were purged"' : '';
    p.push('<button type="button" class="btn small ghost" data-action="logs" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(agent.id) + '"' + purgedAttr + '>Logs</button>');
    p.push('<button type="button" class="btn small ghost" data-action="diff" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(agent.id) + '"' + purgedAttr + '>Diff</button>');
    var isMergedAgent = Boolean(agent.merged && run.merged && run.merged.agentId === agent.id);
    if (isMergedAgent) {
      p.push('<span class="merged-note">✓ Merged at ' + esc(shortSha(run.merged.commit)) + '</span>');
    } else {
      var canMerge = isTerminal(agent.status) && !run.merged && !run.cleanedAt && !agent.cleaned && run.status !== 'cleaned';
      if (canMerge) {
        var label = isWinner ? 'Merge winner' : ((entry && entry.verification.status === 'fail') ? 'Merge anyway' : 'Merge');
        p.push('<button type="button" class="btn small primary" data-action="merge" data-run-id="' + esc(run.id) + '" data-agent-id="' + esc(agent.id) + '">' + label + '</button>');
      } else {
        var reason = 'Agent is still running';
        if (run.cleanedAt || run.status === 'cleaned') reason = 'Run has been cleaned';
        else if (run.merged) reason = 'Run already merged ' + run.merged.agentId;
        else if (agent.cleaned) reason = 'Worktree already cleaned';
        p.push('<button type="button" class="btn small" disabled title="' + esc(reason) + '">Merge</button>');
      }
    }
    p.push('</div></article>');
    return p.join('');
  }

  function runViewHtml(run) {
    var p = [];
    p.push('<div class="run-head"><div>');
    p.push('<div class="eyebrow">' + statusPill(run.status) + '<span>#' + esc(run.id) + '</span><span>·</span><span>base ' + esc(run.baseRef) + ' @ ' + esc(shortSha(run.baseCommit)) + '</span></div>');
    p.push('<h1 class="run-title">' + esc(run.task) + '</h1>');
    p.push('<div class="run-sub"><span>repo <code>' + esc(run.repoRoot) + '</code></span><span>created ' + esc(fmtShort(run.createdAt)) + '</span><span>timeout ' + esc(fmtDuration(run.options.timeoutMs)) + ' / agent</span></div>');
    p.push('</div></div>');
    p.push(statusBannerHtml(run));
    p.push(statsHtml(run));
    var order = orderAgents(run);
    p.push('<div class="section-title"><h2>Candidates</h2><span>' + order.length + ' agent' + (order.length === 1 ? '' : 's') + (run.results ? ' · ranked by verification, lint, diff size, files, speed' : ' · execution order') + '</span></div>');
    p.push('<div class="agent-grid">' + order.map(function (id) { return agentCardHtml(run, id); }).join('') + '</div>');
    p.push('<div class="main-foot"><span>fleetdeck · local dashboard · state in .fleetdeck/state.json</span><span>last update ' + esc(fmtClock(latest.generatedAt || new Date().toISOString())) + ' UTC</span></div>');
    return p.join('');
  }

  function renderMain() {
    var host = byId('main');
    if (!host) return;
    var run = selectedRunId ? findRun(selectedRunId) : null;
    host.innerHTML = run ? runViewHtml(run) : emptyHtml();
  }

  function applySnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.runs)) return;
    latest = snapshot;
    var chip = byId('repo-chip');
    if (chip) {
      chip.textContent = shortRepo(snapshot.repoRoot);
      chip.title = snapshot.repoRoot || 'Repository';
    }
    if (!selectedRunId || !findRun(selectedRunId)) {
      selectedRunId = latest.runs.length > 0 ? latest.runs[0].id : null;
    }
    renderRuns();
    renderMain();
  }

  // ---------- Drawer: logs and diff ----------

  function setDrawerHead(kind, agentId, runId) {
    var eyebrow = byId('drawer-eyebrow');
    var title = byId('drawer-title');
    if (eyebrow) eyebrow.textContent = kind.toUpperCase() + ' · ' + agentId;
    if (title) title.textContent = runId;
  }

  function openDrawerShell(kind, runId, agentId) {
    var el = byId('drawer');
    var scrim = byId('scrim');
    if (scrim) scrim.hidden = false;
    if (el) { el.classList.add('open'); el.setAttribute('aria-hidden', 'false'); }
    setDrawerHead(kind, agentId, runId);
  }

  function closeDrawer() {
    drawerSeq += 1;
    if (drawer && drawer.timer) clearInterval(drawer.timer);
    drawer = null;
    var el = byId('drawer');
    var scrim = byId('scrim');
    if (el) { el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); }
    if (scrim) scrim.hidden = true;
  }

  function drawerSubHtml(kind, runId, agentId) {
    var run = findRun(runId);
    var agent = run ? run.agents[agentId] : null;
    if (!agent) return '<div class="drawer-sub">' + esc(runId) + '</div>';
    var parts = [pill('agent ' + agent.id, 'blue'), pill('adapter ' + agent.adapter, 'muted'), statusPill(agent.status)];
    parts.push('<code>' + esc(agent.branch) + '</code>');
    return '<div class="drawer-sub">' + parts.join('') + '</div>';
  }

  function logText(event) {
    var type = event.type;
    if (type === 'stdout' || type === 'stderr') return String(event.line === null || event.line === undefined ? '' : event.line);
    if (type === 'meta') {
      return 'adapter=' + (event.adapter || '') + ' · command=' + (event.command || '') + ' · branch=' + (event.branch || '') + ' · task=' + (event.task || '');
    }
    if (type === 'status') {
      var s = 'status ' + (event.status || '');
      if (event.elapsedMs !== undefined && event.elapsedMs !== null) s += ' · ' + fmtDuration(event.elapsedMs);
      if (event.exitCode !== undefined && event.exitCode !== null) s += ' · exit ' + event.exitCode;
      if (event.commit) s += ' · commit ' + shortSha(event.commit);
      if (event.filesChanged !== undefined) s += ' · ' + event.filesChanged + ' file(s), +' + (event.added || 0) + ' -' + (event.deleted || 0);
      if (event.error) s += ' · ' + event.error;
      return s;
    }
    if (type === 'edit') {
      var e = 'edit ' + (event.file || '');
      if (event.mode) e += ' (' + event.mode + (event.occurrences ? ' x' + event.occurrences : '') + ')';
      return e;
    }
    if (type === 'error') return 'error ' + (event.message || '');
    return JSON.stringify(event);
  }

  function logClass(type) {
    if (type === 'stdout' || type === 'stderr' || type === 'status' || type === 'edit' || type === 'meta' || type === 'error') return type;
    return 'other';
  }

  function logsBodyHtml(d) {
    var parts = [drawerSubHtml('logs', d.runId, d.agentId)];
    if (d.error) parts.push('<div class="card-error" style="margin-bottom:10px">Could not load logs: ' + esc(d.error) + '</div>');
    if (!d.started) {
      parts.push('<div class="log-view"><div class="drawer-empty">Loading logs…</div></div>');
      return parts.join('');
    }
    if (d.missing && d.events.length === 0) {
      var run = findRun(d.runId);
      var purged = run && run.purged;
      parts.push('<div class="log-view"><div class="drawer-empty">' + (purged ? 'Logs for this run were purged by fleetdeck clean --purge.' : 'Log file is not available yet. Waiting for the agent to write output…') + '</div></div>');
      return parts.join('');
    }
    if (d.events.length === 0) {
      parts.push('<div class="log-view"><div class="drawer-empty">No log lines yet.</div></div>');
      return parts.join('');
    }
    var lines = [];
    for (var i = 0; i < d.events.length; i++) {
      var ev = d.events[i];
      var cls = logClass(ev.type);
      var extra = ev.type === 'status' ? ' data-status="' + esc(ev.status || '') + '"' : '';
      lines.push('<div class="log-line ' + cls + '"' + extra + '><span class="log-ts">' + esc(fmtClockShort(ev.ts)) + '</span><span class="log-kind">' + esc(ev.type) + '</span><span class="log-text">' + esc(logText(ev)) + '</span></div>');
    }
    parts.push('<div class="log-view" id="log-view">' + lines.join('') + '</div>');
    return parts.join('');
  }

  function renderDiffLines(patch, truncated) {
    if (!patch) return '<div class="drawer-empty">No diff was recorded for this candidate.</div>';
    var lines = patch.split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var cls = 'ctx';
      if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) cls = 'file';
      else if (line.indexOf('@@') === 0) cls = 'hunk';
      else if (line.indexOf('diff --git') === 0 || line.indexOf('index ') === 0 || line.indexOf('new file mode') === 0 || line.indexOf('deleted file mode') === 0) cls = 'meta';
      else if (line.charAt(0) === '+') cls = 'add';
      else if (line.charAt(0) === '-') cls = 'del';
      out.push('<span class="diff-line ' + cls + '">' + esc(line.length ? line : ' ') + '</span>');
    }
    if (truncated) out.push('<span class="diff-line meta">… diff truncated for display; use "fleetdeck diff" for the full patch …</span>');
    return '<div class="diff-view">' + out.join('') + '</div>';
  }

  function diffBodyHtml(d) {
    var parts = [drawerSubHtml('diff', d.runId, d.agentId)];
    if (d.error) parts.push('<div class="card-error" style="margin-bottom:10px">Could not load diff: ' + esc(d.error) + '</div>');
    if (!d.started) {
      parts.push('<div class="diff-view"><div class="drawer-empty">Loading diff…</div></div>');
      return parts.join('');
    }
    if (d.diffStat) {
      parts.push('<div class="drawer-sub"><span>+' + d.diffStat.added + ' -' + d.diffStat.deleted + ' lines across ' + d.diffStat.filesChanged + ' file' + (d.diffStat.filesChanged === 1 ? '' : 's') + '</span></div>');
    }
    parts.push('<div id="diff-view-host">' + renderDiffLines(d.patch, d.truncated) + '</div>');
    return parts.join('');
  }

  function updateDrawerBody() {
    if (!drawer) return;
    var body = byId('drawer-body');
    if (!body) return;
    var stick = body.scrollHeight - body.scrollTop - body.clientHeight < 96;
    body.innerHTML = drawer.kind === 'logs' ? logsBodyHtml(drawer) : diffBodyHtml(drawer);
    if (stick) body.scrollTop = body.scrollHeight;
  }

  function refreshLogs(token) {
    if (!drawer || drawer.kind !== 'logs' || drawer.token !== token) return;
    if (drawer.inFlight) return;
    var d = drawer;
    d.inFlight = true;
    var url = '/api/runs/' + encodeURIComponent(d.runId) + '/logs/' + encodeURIComponent(d.agentId);
    url += d.offset > 0 ? '?offset=' + d.offset : '?limit=300';
    fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        d.inFlight = false;
        if (!drawer || drawer.token !== token) return;
        var changed = false;
        if (data.reset) { d.events = []; d.offset = 0; changed = true; }
        if (Array.isArray(data.events) && data.events.length > 0) {
          d.events = d.events.concat(data.events);
          if (d.events.length > 2500) d.events = d.events.slice(d.events.length - 2500);
          changed = true;
        }
        if (typeof data.offset === 'number' && data.offset !== d.offset) { d.offset = data.offset; }
        if (d.missing !== Boolean(data.missing)) { d.missing = Boolean(data.missing); changed = true; }
        if (d.error !== null) { d.error = null; changed = true; }
        if (!d.started) { d.started = true; changed = true; }
        if (changed) updateDrawerBody();
      })
      .catch(function (err) {
        d.inFlight = false;
        if (!drawer || drawer.token !== token) return;
        d.error = err && err.message ? err.message : 'request failed';
        if (!d.started) { d.started = true; updateDrawerBody(); }
      });
  }

  function openLogs(runId, agentId) {
    closeDrawer();
    var token = ++drawerSeq;
    openDrawerShell('logs', runId, agentId);
    drawer = { kind: 'logs', token: token, runId: runId, agentId: agentId, events: [], offset: 0, started: false, missing: false, error: null, inFlight: false, timer: null };
    updateDrawerBody();
    refreshLogs(token);
    drawer.timer = setInterval(function () { refreshLogs(token); }, 650);
  }

  function openDiff(runId, agentId) {
    closeDrawer();
    var token = ++drawerSeq;
    openDrawerShell('diff', runId, agentId);
    drawer = { kind: 'diff', token: token, runId: runId, agentId: agentId, started: false, patch: '', truncated: false, diffStat: null, error: null };
    updateDrawerBody();
    fetch('/api/runs/' + encodeURIComponent(runId) + '/diff/' + encodeURIComponent(agentId), { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!drawer || drawer.token !== token) return;
        drawer.patch = data.patch || '';
        drawer.truncated = Boolean(data.truncated);
        drawer.diffStat = data.diffStat || null;
        drawer.started = true;
        updateDrawerBody();
        var body = byId('drawer-body');
        if (body) body.scrollTop = 0;
      })
      .catch(function (err) {
        if (!drawer || drawer.token !== token) return;
        drawer.error = err && err.message ? err.message : 'request failed';
        drawer.started = true;
        updateDrawerBody();
      });
  }

  // ---------- Merge ----------

  function mergeAgent(runId, agentId, button) {
    var original = button.dataset.originalLabel || button.textContent || 'Merge';
    button.disabled = true;
    button.classList.remove('confirming');
    button.textContent = 'Merging…';
    fetch('/api/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: runId, agentId: agentId })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
      })
      .then(function (result) {
        if (!result.ok || !result.data.ok) {
          throw new Error(result.data.error || ('Merge failed (HTTP ' + result.status + ')'));
        }
        toast('Merged ' + agentId + ' into the current branch at ' + shortSha(result.data.mergeCommit) + '. ' + (result.data.cleanup && result.data.cleanup.branchDeleted ? 'Worktree removed and branch deleted.' : 'Cleanup finished.'), 'success');
        // The server broadcasts a fresh snapshot immediately; refresh defensively too.
        fetch('/api/state', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(applySnapshot).catch(function () {});
      })
      .catch(function (err) {
        toast('Merge failed: ' + (err && err.message ? err.message : String(err)), 'error');
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = original;
          button.dataset.confirm = '';
          button.dataset.confirming = '';
        }
      });
  }

  // ---------- Events ----------

  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target.closest('[data-action], [data-run-id]') : null;
    if (!target) return;
    if (target.classList.contains('run-item')) {
      var rid = target.dataset.runId;
      if (rid && rid !== selectedRunId) {
        selectedRunId = rid;
        closeDrawer();
        renderRuns();
        renderMain();
      }
      return;
    }
    var action = target.dataset.action;
    if (!action) return;
    if (action === 'close-drawer') { closeDrawer(); return; }
    if (action === 'logs') { if (!target.disabled) openLogs(target.dataset.runId, target.dataset.agentId); return; }
    if (action === 'diff') { if (!target.disabled) openDiff(target.dataset.runId, target.dataset.agentId); return; }
    if (action === 'merge') {
      if (target.disabled) return;
      if (target.dataset.confirm === '1') {
        target.dataset.confirm = '';
        mergeAgent(target.dataset.runId, target.dataset.agentId, target);
        return;
      }
      if (target.dataset.confirming === '1') return;
      target.dataset.confirming = '1';
      target.dataset.originalLabel = target.textContent;
      target.dataset.confirm = '1';
      target.classList.add('confirming');
      target.textContent = 'Confirm merge?';
      setTimeout(function () {
        if (target.isConnected && target.dataset.confirm === '1') {
          target.dataset.confirm = '';
          target.dataset.confirming = '';
          target.classList.remove('confirming');
          target.textContent = target.dataset.originalLabel || 'Merge';
        }
      }, 4000);
    }
  });

  var scrimEl = byId('scrim');
  if (scrimEl) scrimEl.addEventListener('click', closeDrawer);
  var closeEl = byId('drawer-close');
  if (closeEl) closeEl.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && drawer) closeDrawer();
  });

  function connectEvents() {
    if (source) { try { source.close(); } catch (err) { /* ignore */ } }
    setConn('connecting');
    source = new EventSource('/api/events');
    source.onopen = function () { setConn('live'); };
    source.addEventListener('state', function (event) {
      setConn('live');
      try { applySnapshot(JSON.parse(event.data)); } catch (err) { /* ignore malformed frame */ }
    });
    source.onerror = function () { setConn('offline'); };
  }

  function init() {
    fetch('/api/state', { cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(applySnapshot)
      .catch(function () { /* SSE will deliver the first snapshot */ });
    connectEvents();
  }

  init();
})();
</script>
</body>
</html>
`;
