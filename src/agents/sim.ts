import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '../errors.js';
import { firstLine, sleep, truncate } from '../util.js';
import type { AdapterOutcome, AgentAdapter, AgentContext } from './types.js';

type SimVariant = 'sim' | 'echo';

interface SimAction {
  file: string;
  content?: string;
  find?: string;
  replace?: string;
}

const DEFAULT_DELAY_MS = 40;

function parseDelay(env: NodeJS.ProcessEnv): number {
  const raw = env.FLEETDECK_SIM_DELAY_MS;
  if (raw === undefined || raw === '') return DEFAULT_DELAY_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_DELAY_MS;
  return value;
}

function normalizeAction(raw: unknown, label: string): SimAction {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${label} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.file !== 'string' || !record.file.trim()) {
    throw new Error(`${label}.file must be a non-empty string`);
  }
  if (typeof record.content === 'string') {
    return { file: record.file, content: record.content };
  }
  if (typeof record.find === 'string' && typeof record.replace === 'string') {
    if (!record.find) throw new Error(`${label}.find must not be empty`);
    return { file: record.file, find: record.find, replace: record.replace };
  }
  throw new Error(`${label} needs either "content" (write file) or "find" + "replace" (patch file)`);
}

function resolveActionPath(worktree: string, file: string, label: string): { absolute: string; relative: string } {
  if (!file.trim() || path.isAbsolute(file)) {
    throw new Error(`${label}: file must be a relative path inside the worktree`);
  }
  const absolute = path.resolve(worktree, file);
  const relative = path.relative(worktree, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label}: file "${file}" escapes the worktree`);
  }
  // Case-insensitive and tolerant of trailing dots/spaces that Windows strips
  // from path components, so `.GIT`, `.Fleetdeck.`, `.fleetdeck ` etc. are all
  // refused on every platform.
  const reserved = relative.split(path.sep).some((segment) => {
    const normalized = segment.replace(/[. ]+$/g, '').toLowerCase();
    return normalized === '.git' || normalized === '.fleetdeck';
  });
  if (reserved) {
    throw new Error(`${label}: refusing to edit reserved path "${file}"`);
  }
  return { absolute, relative: relative.split(path.sep).join('/') };
}

function fallbackActions(variant: SimVariant, task: string, worktree: string): SimAction[] {
  if (variant === 'echo') {
    return [
      {
        file: 'FLEETDECK_ECHO.md',
        content:
          `# fleetdeck echo candidate\n\n` +
          `> ${task.replace(/\r?\n/g, ' ')}\n\n` +
          `The built-in echo adapter records the task deterministically and makes no source changes.\n` +
          `If this candidate wins, the task probably needed no code edit, or the repository tests already pass.\n`,
      },
    ];
  }

  const actions: SimAction[] = [
    {
      file: 'FLEETDECK_SIM.md',
      content:
        `# fleetdeck sim candidate\n\n` +
        `## Task\n\n${task}\n\n` +
        `## What this is\n\n` +
        `The built-in \`sim\` adapter is a deterministic stand-in for a coding agent. It is useful for\n` +
        `demos, tests and CI because it needs no model, network or API key.\n\n` +
        `For repository-specific deterministic edits, add a \`fleetdeck.sim.json\` recipe at the repo root.\n`,
    },
  ];

  // Add a self-contained node:test check for Node projects when no recipe exists.
  const packageJson = path.join(worktree, 'package.json');
  const testFile = path.join(worktree, 'test', 'fleetdeck.sim.test.mjs');
  if (existsSync(packageJson) && !existsSync(testFile)) {
    actions.push({
      file: 'test/fleetdeck.sim.test.mjs',
      content:
        `import test from 'node:test';\n` +
        `import assert from 'node:assert/strict';\n` +
        `import fs from 'node:fs';\n\n` +
        `test('fleetdeck sim candidate note exists', () => {\n` +
        `  assert.ok(fs.existsSync(new URL('../FLEETDECK_SIM.md', import.meta.url)));\n` +
        `});\n\n` +
        `test('package.json is valid JSON', () => {\n` +
        `  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));\n` +
        `  assert.equal(typeof pkg, 'object');\n` +
        `});\n`,
    });
  }
  return actions;
}

function loadActions(worktree: string, variant: SimVariant, task: string): { actions: SimAction[]; source: string } {
  const recipeFile = path.join(worktree, 'fleetdeck.sim.json');
  if (!existsSync(recipeFile)) {
    return { actions: fallbackActions(variant, task, worktree), source: 'built-in fallback' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(recipeFile, 'utf8'));
  } catch (error) {
    throw new Error(`fleetdeck.sim.json is not valid JSON: ${errorMessage(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('fleetdeck.sim.json must contain a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const collected: SimAction[] = [];
  for (const key of ['common', variant] as const) {
    const list = record[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`fleetdeck.sim.json: "${key}" must be an array`);
    list.forEach((raw, index) => {
      collected.push(normalizeAction(raw, `fleetdeck.sim.json: ${key}[${index}]`));
    });
  }
  return { actions: collected, source: 'fleetdeck.sim.json' };
}

function normalizeForMatch(raw: string, find: string, replace: string): { find: string; replace: string } {
  const rawHasCrlf = raw.includes('\r\n');
  const findHasCrlf = find.includes('\r\n');
  if (rawHasCrlf && !findHasCrlf) {
    return { find: find.replace(/\r?\n/g, '\r\n'), replace: replace.replace(/\r?\n/g, '\r\n') };
  }
  if (!rawHasCrlf && findHasCrlf) {
    return { find: find.replace(/\r\n/g, '\n'), replace: replace.replace(/\r\n/g, '\n') };
  }
  return { find, replace };
}

/**
 * Deterministic, zero-dependency stand-in for an agent CLI.
 *
 * `sim` applies `common` + `sim` actions from `fleetdeck.sim.json` (or generic
 * notes + a node:test probe when no recipe exists). `echo` applies `common` +
 * `echo` actions (or a short note) and intentionally does not solve the task.
 */
export class SimAdapter implements AgentAdapter {
  readonly kind = 'sim' as const;
  readonly variant: SimVariant;

  constructor(variant: SimVariant) {
    this.variant = variant;
  }

  async run(ctx: AgentContext): Promise<AdapterOutcome> {
    const delayMs = parseDelay(ctx.env);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ctx.timeoutMs);

    const say = (line: string): void => {
      ctx.log.log('stdout', { line });
    };
    const step = async (line: string): Promise<void> => {
      say(line);
      await sleep(delayMs, controller.signal);
    };

    try {
      await step(`[${this.variant}] received task: ${truncate(firstLine(ctx.task, 200), 200)}`);
      await step(`[${this.variant}] isolated worktree ready at ${ctx.worktree.replace(/\\/g, '/')}`);

      const { actions, source } = loadActions(ctx.worktree, this.variant, ctx.task);
      await step(
        `[${this.variant}] plan: ${actions.length} deterministic edit(s) via ${source}`,
      );

      let applied = 0;
      for (let index = 0; index < actions.length; index++) {
        if (controller.signal.aborted) throw abortError();
        const rawAction = actions[index]!;
        const label = `${source} ${this.variant}[${index}]`;
        const { absolute, relative } = resolveActionPath(ctx.worktree, rawAction.file, label);
        mkdirSync(path.dirname(absolute), { recursive: true });

        if (typeof rawAction.content === 'string') {
          writeFileSync(absolute, rawAction.content, 'utf8');
          ctx.log.log('edit', { file: relative, mode: 'write' });
          say(`[${this.variant}] wrote ${relative}`);
          applied += 1;
          continue;
        }

        const find = rawAction.find ?? '';
        const replace = rawAction.replace ?? '';
        if (!existsSync(absolute)) {
          throw new Error(`${label}: file not found: ${rawAction.file}`);
        }
        const raw = readFileSync(absolute, 'utf8');
        let mode = 'replace';
        let occurrenceCount = raw.split(find).length - 1;
        let activeFind = find;
        let activeReplace = replace;
        if (occurrenceCount === 0 || raw.includes('\r\n')) {
          const adapted = normalizeForMatch(raw, find, replace);
          const adaptedCount = raw.split(adapted.find).length - 1;
          if (adaptedCount > 0) {
            activeFind = adapted.find;
            activeReplace = adapted.replace;
            occurrenceCount = adaptedCount;
            mode = 'replace-crlf';
          }
        }
        if (occurrenceCount === 0) {
          throw new Error(`${label}: pattern not found in ${rawAction.file}`);
        }
        writeFileSync(absolute, raw.split(activeFind).join(activeReplace), 'utf8');
        ctx.log.log('edit', { file: relative, mode, occurrences: occurrenceCount });
        say(`[${this.variant}] patched ${relative} (${occurrenceCount} replacement${occurrenceCount === 1 ? '' : 's'})`);
        applied += 1;
      }

      await step(`[${this.variant}] finished: ${applied} file(s) written or patched`);
      if (timedOut) {
        return { status: 'timed_out', exitCode: null, error: `Timed out after ${ctx.timeoutMs}ms` };
      }
      return { status: 'completed', exitCode: 0 };
    } catch (error) {
      if (timedOut || (error as Error).name === 'AbortError') {
        return { status: 'timed_out', exitCode: null, error: `Timed out after ${ctx.timeoutMs}ms` };
      }
      return { status: 'failed', exitCode: 1, error: errorMessage(error) };
    } finally {
      clearTimeout(timer);
    }
  }
}

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}
