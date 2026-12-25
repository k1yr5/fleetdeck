// Cross-platform test launcher: compiles already done by `npm run build`.
// Node 20 does not expand globs in `node --test`, so collect compiled test files here.
import { readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const testDir = resolve(here, '..', 'dist', 'test');

if (!existsSync(testDir)) {
  console.error('Compiled tests not found. Run `npm run build` first.');
  process.exit(1);
}

const files = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => join(testDir, name));

if (files.length === 0) {
  console.error('No compiled test files found in dist/test.');
  process.exit(1);
}

const args = ['--test', '--test-concurrency=1', ...files];
if (process.env.FLEETDECK_TEST_REPORTER) {
  args.splice(1, 0, `--test-reporter=${process.env.FLEETDECK_TEST_REPORTER}`);
}

const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
