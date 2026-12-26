import type { AgentRun, JudgeEntry, JudgeResult, RunRecord, RunSummary } from './types.js';
import { formatDuration, shortSha } from './util.js';

export type CellAlign = 'left' | 'right';

// Combining marks (Mn/Me) and format characters (Cf: zero-width joiner, variation
// selectors, bidi marks) add no columns of their own in a terminal.
const ZERO_WIDTH_RE = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

/** True for code points terminals draw two columns wide (East Asian wide/fullwidth, emoji). */
function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f || // Hangul Jamo
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x303e) || // CJK radicals, Kangxi, CJK symbols and punctuation
      (cp >= 0x3041 && cp <= 0x33ff) || // kana, Bopomofo, Hangul compat, CJK compat
      (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Extension A
      (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
      (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
      (cp >= 0xa960 && cp <= 0xa97f) || // Hangul Jamo Extended-A
      (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
      (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
      (cp >= 0xfe10 && cp <= 0xfe19) || // vertical forms
      (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK compatibility forms, small form variants
      (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) || // emoji pictographs
      (cp >= 0x20000 && cp <= 0x3fffd)) // CJK Extensions B and later
  );
}

/** Number of terminal columns `value` occupies (East Asian wide characters count as two). */
export function displayWidth(value: string): number {
  let width = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue; // control characters
    if (cp < 0x7f) {
      width += 1;
      continue;
    }
    if (ZERO_WIDTH_RE.test(ch)) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

function cellWidth(value: string): number {
  return displayWidth(value);
}

function padCell(value: string, width: number, align: CellAlign): string {
  const gap = Math.max(0, width - cellWidth(value));
  return align === 'right' ? ' '.repeat(gap) + value : value + ' '.repeat(gap);
}

export function formatTable(headers: string[], rows: string[][], aligns?: CellAlign[]): string {
  const columns = headers.length;
  const widths: number[] = [];
  for (let col = 0; col < columns; col++) {
    let width = cellWidth(headers[col] ?? '');
    for (const row of rows) {
      width = Math.max(width, cellWidth(row[col] ?? ''));
    }
    widths.push(width);
  }
  const renderRow = (row: string[], upper = false): string => {
    const cells: string[] = [];
    for (let col = 0; col < columns; col++) {
      const value = upper ? (row[col] ?? '').toUpperCase() : (row[col] ?? '');
      const width = widths[col] ?? 0;
      const align = aligns?.[col] ?? 'left';
      cells.push(padCell(value, width, align));
    }
    return cells.join('  ').replace(/\s+$/, '');
  };
  return [renderRow(headers, true), ...rows.map((row) => renderRow(row))].join('\n');
}

export function oneLine(value: string, max = 160): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  // Drop a trailing high surrogate instead of cutting an emoji in half: the
  // result used to end in a lone surrogate (rendered as U+FFFD) before the ellipsis.
  let end = Math.max(0, max - 1);
  const last = flat.charCodeAt(end - 1);
  const next = flat.charCodeAt(end);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return `${flat.slice(0, end)}…`;
}

export function formatIsoShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 19)}Z`;
}

export function changesText(entry: Pick<AgentRun, 'diff'> | Pick<JudgeEntry, 'diff'>): string {
  const diff = entry.diff;
  if (!diff || diff.filesChanged === 0) return '0';
  return `+${diff.added} -${diff.deleted}`;
}

export function rankedTable(result: JudgeResult): string {
  const rows = result.entries.map((entry) => [
    String(entry.rank),
    entry.agentId,
    entry.score.toFixed(1),
    entry.verification.status,
    entry.lint.status,
    changesText(entry),
    String(entry.diff.filesChanged),
    formatDuration(entry.elapsedMs),
    entry.agentStatus,
  ]);
  return formatTable(
    ['Rank', 'Agent', 'Score', 'Verify', 'Lint', 'Diff', 'Files', 'Time', 'Status'],
    rows,
    ['left', 'left', 'right', 'left', 'left', 'left', 'right', 'right', 'left'],
  );
}

export function winnerLine(result: JudgeResult): string {
  const top = result.entries[0];
  if (!top) return 'No candidates were judged.';
  if (result.winner) {
    return (
      `Winner: ${result.winner} (score ${top.score.toFixed(1)}, verify ${top.verification.status}, ` +
      `${changesText(top)} across ${top.diff.filesChanged} file${top.diff.filesChanged === 1 ? '' : 's'})`
    );
  }
  return (
    `No candidate passed verification. Top-ranked: ${top.agentId} (score ${top.score.toFixed(1)}, verify ${top.verification.status}). ` +
    `Inspect the diffs before merging anything.`
  );
}

export function runListTable(summaries: RunSummary[]): string {
  const rows = summaries.map((run) => [
    run.id,
    run.status,
    run.winner ?? '-',
    `${run.completedCount}/${run.agentCount}`,
    formatIsoShort(run.createdAt),
    oneLine(run.task, 56),
  ]);
  return formatTable(
    ['Run ID', 'Status', 'Winner', 'Agents', 'Created', 'Task'],
    rows,
    ['left', 'left', 'left', 'right', 'left', 'left'],
  );
}

export interface AgentTableOptions {
  result?: JudgeResult;
}

export function agentTable(run: RunRecord, options: AgentTableOptions = {}): string {
  const rankByAgent = new Map<string, number>();
  const verifyByAgent = new Map<string, string>();
  if (options.result) {
    for (const entry of options.result.entries) {
      rankByAgent.set(entry.agentId, entry.rank);
      verifyByAgent.set(entry.agentId, entry.verification.status);
    }
  }
  const rows = run.agentOrder.map((id) => {
    const agent = run.agents[id];
    if (!agent) return [id, '-', 'missing', '-', '-', '-', '-', '-'];
    const flags: string[] = [agent.status];
    if (agent.merged) flags.push('[merged]');
    else if (agent.cleaned) flags.push('[cleaned]');
    return [
      agent.id,
      agent.adapter,
      flags.join(' '),
      agent.elapsedMs !== undefined ? formatDuration(agent.elapsedMs) : '-',
      agent.diff ? changesText(agent) : '-',
      rankByAgent.has(id) ? `#${rankByAgent.get(id)}` : '-',
      verifyByAgent.get(id) ?? '-',
      agent.branch,
    ];
  });
  return formatTable(
    ['Agent', 'Adapter', 'Status', 'Time', 'Changes', 'Rank', 'Verify', 'Branch'],
    rows,
    ['left', 'left', 'left', 'right', 'left', 'left', 'left', 'left'],
  );
}

export function renderRunDetail(run: RunRecord): string {
  const lines: string[] = [];
  lines.push(`Run:      ${run.id}`);
  lines.push(`Task:     ${oneLine(run.task, 300)}`);
  lines.push(`Repo:     ${run.repoRoot}`);
  lines.push(
    `Base:     ${run.baseRef} @ ${shortSha(run.baseCommit)}${run.baseBranch ? ` (branch ${run.baseBranch})` : ''}`,
  );
  lines.push(`Status:   ${run.status}`);
  lines.push(`Created:  ${formatIsoShort(run.createdAt)}`);
  lines.push(`Timeout:  ${formatDuration(run.options.timeoutMs)} per agent`);
  if (run.results) {
    lines.push(`Winner:   ${run.winner ?? 'none (no candidate passed verification)'}`);
  }
  if (run.merged) {
    lines.push(
      `Merged:   ${run.merged.agentId} -> ${shortSha(run.merged.commit)} at ${formatIsoShort(run.merged.mergedAt)} ` +
        `(worktree ${run.merged.worktreeRemoved ? 'removed' : 'kept'}, branch ${run.merged.branchDeleted ? 'deleted' : 'kept'})`,
    );
    if (run.merged.cleanupWarning) lines.push(`Warning:  ${run.merged.cleanupWarning}`);
  }
  if (run.cleanedAt) {
    lines.push(`Cleaned:  ${formatIsoShort(run.cleanedAt)}${run.purged ? ' (logs and diffs purged)' : ''}`);
  }
  if (run.error) lines.push(`Error:    ${run.error}`);

  lines.push('');
  lines.push('Agents:');
  lines.push(agentTable(run, { result: run.results }));

  const errors = run.agentOrder
    .map((id) => run.agents[id])
    .filter((agent): agent is AgentRun => Boolean(agent?.error));
  if (errors.length > 0) {
    lines.push('');
    for (const agent of errors) {
      lines.push(`! ${agent.id}: ${oneLine(agent.error ?? '', 240)}`);
    }
  }

  if (run.results) {
    lines.push('');
    lines.push(`Ranked results (verify: ${run.results.verifyCommand ?? 'skipped'}; lint: ${run.results.lintCommand ?? 'diff hygiene only'}):`);
    lines.push(rankedTable(run.results));
    lines.push('');
    lines.push(winnerLine(run.results));
  } else if (run.status === 'running') {
    lines.push('');
    lines.push('Agents are still running. Logs stream under .fleetdeck/runs/' + run.id + '/logs/.');
  }
  return lines.join('\n');
}
