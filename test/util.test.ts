import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDuration } from '../src/util.js';
import { displayWidth, formatTable } from '../src/format.js';
import { PAGE_HTML } from '../src/ui/page.js';

test('displayWidth counts terminal columns, not UTF-16 code units', () => {
  assert.equal(displayWidth('plain'), 5);
  assert.equal(displayWidth('構建任務'), 8);
  assert.equal(displayWidth('cafe\u0301'), 4);
  assert.equal(displayWidth('😀'), 2);
  assert.equal(displayWidth('ＡＢ'), 4);
});

test('formatTable keeps columns aligned with wide and combining characters', () => {
  const table = formatTable(
    ['Task', 'Count'],
    [
      ['構建任務', '3'],
      ['cafe\u0301', '12'],
    ],
    ['left', 'right'],
  );
  assert.equal(
    table,
    [
      'TASK      COUNT', // TASK + 4 pad + 2 gap + COUNT
      '構建任務      3', // 8 columns + 2 gap + 3 pad + 3
      'cafe\u0301' + ' '.repeat(4) + '  ' + ' '.repeat(3) + '12', // e + combining acute is 4 columns
    ].join('\n'),
  );
  // ASCII tables are unchanged: padding still follows the old length-based layout.
  assert.equal(
    formatTable(['Name', 'N'], [['alpha', '1'], ['b', '22']], ['left', 'right']),
    ['NAME    N', 'alpha   1', 'b      22'].join('\n'),
  );
});

test('formatDuration carries rounded seconds into minutes instead of printing 60s', () => {
  assert.equal(formatDuration(60_000), '1m 0s');
  assert.equal(formatDuration(119_499), '1m 59s');
  assert.equal(formatDuration(119_500), '2m 0s');
  assert.equal(formatDuration(119_600), '2m 0s');
  assert.equal(formatDuration(3_599_500), '60m 0s');
  assert.equal(formatDuration(999), '999ms');
  assert.equal(formatDuration(999.4), '999ms');
  assert.equal(formatDuration(999.5), '1.0s');
  assert.equal(formatDuration(1_500), '1.5s');
  assert.equal(formatDuration(59_949), '59.9s');
  assert.equal(formatDuration(59_950), '1m 0s');
  assert.equal(formatDuration(59_999), '1m 0s');
  assert.equal(formatDuration(-5), '0ms');
});

test('dashboard fmtDuration uses the same rounding', () => {
  const match = PAGE_HTML.match(/function fmtDuration\(ms\) \{[\s\S]*?return minutes \+ 'm ' \+ seconds \+ 's';\s*\}/);
  if (!match) throw new Error('fmtDuration not found in PAGE_HTML');
  const fmtDuration = new Function(`${match[0]}; return fmtDuration;`)() as (ms: number | null | undefined) => string;
  assert.equal(fmtDuration(119_600), '2m 0s');
  assert.equal(fmtDuration(119_499), '1m 59s');
  assert.equal(fmtDuration(1_500), '1.5s');
  assert.equal(fmtDuration(999.5), '1.0s');
  assert.equal(fmtDuration(59_949), '59.9s');
  assert.equal(fmtDuration(59_950), '1m 0s');
  assert.equal(fmtDuration(null), '\u2014');
});
