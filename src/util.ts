import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { FleetError } from './errors.js';

export const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function nowIso(): string {
  return new Date().toISOString();
}

export function validateAgentId(id: string): string {
  if (!AGENT_ID_PATTERN.test(id)) {
    throw new FleetError(
      `Invalid agent id "${id}". Use 1-40 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.`,
    );
  }
  return id;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** Sortable UTC run id, e.g. 20261225-143012-a1b2. */
export function makeRunId(date = new Date()): string {
  const stamp =
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(abortError());
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Cut `value` to at most `end` UTF-16 code units without leaving half a surrogate pair. */
function sliceEnd(value: string, end: number): string {
  let cut = Math.max(0, Math.min(end, value.length));
  if (
    cut > 0 &&
    cut < value.length &&
    isHighSurrogate(value.charCodeAt(cut - 1)) &&
    isLowSurrogate(value.charCodeAt(cut))
  ) {
    cut -= 1;
  }
  return value.slice(0, cut);
}

/** Keep `value` from UTF-16 index `start` without starting on an orphaned low surrogate. */
function sliceStart(value: string, start: number): string {
  let from = Math.max(0, Math.min(start, value.length));
  if (
    from > 0 &&
    from < value.length &&
    isHighSurrogate(value.charCodeAt(from - 1)) &&
    isLowSurrogate(value.charCodeAt(from))
  ) {
    from += 1;
  }
  return value.slice(from);
}

export function truncate(value: string, max: number, suffix = '…'): string {
  if (value.length <= max) return value;
  if (max <= suffix.length) return sliceEnd(value, max);
  return sliceEnd(value, max - suffix.length) + suffix;
}

export function tail(value: string, max: number): string {
  if (value.length <= max) return value;
  return sliceStart(value, value.length - max);
}

export function truncateMiddle(value: string, max: number): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) / 2);
  const tailLen = Math.floor((max - 1) / 2);
  return `${sliceEnd(value, head)}…${tailLen > 0 ? sliceStart(value, value.length - tailLen) : ''}`;
}

export function firstLine(value: string, max = 120): string {
  const line = value.split(/\r?\n/, 1)[0] ?? '';
  return truncate(line, max);
}

export function fileExists(file: string): boolean {
  try {
    return existsSync(file);
  } catch {
    return false;
  }
}

function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

/**
 * Write a file via temp file + fsync + rename so readers never observe a
 * half-written file. Retries rename on transient Windows sharing violations.
 */
export function atomicWriteFileSync(file: string, content: string | Buffer): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, 'wx');
    writeFileSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        renameSync(tmp, file);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
        sleepSync(15 * (attempt + 1));
      }
    }
    if (lastError) throw lastError;
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
}

export function atomicWriteJsonSync(file: string, value: unknown): void {
  atomicWriteFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Escape a value so it survives MSVC/CRT argv parsing when placed between
 * double quotes on a Windows command line. Backslashes before quotes and at
 * the end of the value are doubled, and embedded quotes are backslash-escaped.
 */
export function encodeCrtQuotedContent(value: string): string {
  let out = '';
  let backslashes = 0;
  for (const ch of value) {
    if (ch === '\\') {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      out += `${'\\'.repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
      continue;
    }
    out += `${'\\'.repeat(backslashes)}${ch}`;
    backslashes = 0;
  }
  out += '\\'.repeat(backslashes * 2);
  return out;
}

/**
 * Quote a value for shell use. POSIX uses single quotes. Windows produces a
 * CRT-safe double-quoted token, but cmd.exe still expands `%VAR%` and splits
 * newlines in raw command strings; fleetdeck's adapters therefore never embed
 * task text directly in a cmd.exe command line (they use direct argv spawns or
 * delayed-expansion environment references instead).
 */
export function shellQuote(value: string): string {
  if (process.platform === 'win32') {
    return `"${encodeCrtQuotedContent(value)}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Convert an absolute path to a repo-relative POSIX path, or an absolute path if outside. */
export function displayPath(repoRoot: string, target: string): string {
  const rel = path.relative(repoRoot, target);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return target;
}

/** True when candidate is inside parent (or equal to it) after path resolution. */
export function isInside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export function parsePositiveNumber(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new FleetError(`${flag} must be a positive number (got "${raw}").`);
  }
  return value;
}

export function parseNonNegativeInteger(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new FleetError(`${flag} must be a non-negative integer (got "${raw}").`);
  }
  return Number.parseInt(raw, 10);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 999.5) return `${Math.round(ms)}ms`;
  // 59.95s already prints as 60.0s at one decimal, so that boundary belongs to the minutes branch.
  if (ms < 60_000 && Math.round(ms / 100) / 10 < 60) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

export function shortSha(sha: string | undefined | null): string {
  if (!sha) return '-';
  return sha.slice(0, 7);
}
