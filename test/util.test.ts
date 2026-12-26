import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDuration } from '../src/util.js';
import { PAGE_HTML } from '../src/ui/page.js';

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
