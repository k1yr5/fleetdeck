import assert from 'node:assert/strict';
import test from 'node:test';
import { firstLine, formatDuration, tail, truncate, truncateMiddle } from '../src/util.js';
import { displayWidth, formatTable, oneLine } from '../src/format.js';
import { PAGE_HTML } from '../src/ui/page.js';

test('truncation helpers never split a surrogate pair', () => {
  const emoji = '😀';
  const splitAt = 'a'.repeat(54) + emoji + 'xyz';
  // The 55th code unit is the high surrogate of the emoji; cutting there used to
  // leave a lone high surrogate (U+FFFD) right before the ellipsis.
  assert.equal(oneLine(splitAt, 56), `${'a'.repeat(54)}…`);
  assert.equal(truncate(splitAt, 56), `${'a'.repeat(54)}…`);
  assert.equal(firstLine(splitAt, 56), `${'a'.repeat(54)}…`);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(oneLine(splitAt, 56)));
  // A cut right after the pair keeps it intact.
  const keptPair = 'a'.repeat(53) + emoji + 'xyz';
  assert.equal(oneLine(keptPair, 56), `${'a'.repeat(53)}${emoji}…`);
  assert.equal(truncate(keptPair, 56), `${'a'.repeat(53)}${emoji}…`);
  // truncateMiddle cuts the emoji in half in both directions. At max 23 the tail
  // would start on the low surrogate (index 21); at max 43 the head would end on
  // the high surrogate (index 20). The pair is dropped whole on either side.
  const tailCut = 'a'.repeat(20) + emoji + 'b'.repeat(10);
  assert.equal(truncateMiddle(tailCut, 23), `${'a'.repeat(11)}…${'b'.repeat(10)}`);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(truncateMiddle(tailCut, 23)));
  const headCut = 'a'.repeat(20) + emoji + 'b'.repeat(30);
  assert.equal(truncateMiddle(headCut, 43), `${'a'.repeat(20)}…${'b'.repeat(21)}`);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(truncateMiddle(headCut, 43)));
  assert.equal(truncateMiddle(headCut, 60), headCut);
  // ASCII output is unchanged.
  assert.equal(oneLine('a'.repeat(30) + 'xyz', 20), `${'a'.repeat(19)}…`);
  assert.equal(truncate('hello world', 8), 'hello w…');
  assert.equal(truncateMiddle('abcdefghijklmnop', 9), 'abcd…mnop');
});

test('tail() never starts on the low half of a surrogate pair', () => {
  const emoji = '😀';
  // Source is 8 code units: three a's, the emoji (2 units), then xyz.
  // A 4-unit tail would start at index 4, which is the emoji's low surrogate.
  const source = 'aaa' + emoji + 'xyz';
  assert.equal(tail(source, 4), 'xyz');
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(tail(source, 4)));
  // Starting on the high surrogate or on plain ASCII keeps the slice intact.
  assert.equal(tail(source, 6), `a${emoji}xyz`);
  assert.equal(tail(source, 5), `${emoji}xyz`);
  assert.equal(tail(source, 8), source);
  assert.equal(tail(source, 20), source);
  assert.equal(tail('hello world', 5), 'world');
  assert.equal(tail('hello', 0), '');
});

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
