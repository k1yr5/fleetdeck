import { randomBytes } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FleetError } from './errors.js';
import { isProcessAlive } from './util.js';

export interface FileLockOptions {
  /** How long to wait for a contended lock before failing (default 30s). */
  timeoutMs?: number;
  /** Age after which a lock owned by another host / unknown owner is stale (default 15s). */
  staleMs?: number;
  /** Human-readable lock label used in timeout messages. */
  label?: string;
}

interface LockOwner {
  token: string;
  pid: number;
  hostname: string;
  createdAt: number;
  label: string;
}

interface LockInspection {
  stale: boolean;
  observedToken?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_STALE_MS = 15_000;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
/** Locks currently held by this process, guarding against accidental re-entry deadlocks. */
const heldLocks = new Map<string, string>();

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function inspectLock(lockPath: string, staleMs: number): LockInspection {
  let raw: string;
  try {
    raw = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { stale: false };
    return { stale: false };
  }

  let owner: Partial<LockOwner> | null = null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) owner = parsed as Partial<LockOwner>;
  } catch {
    owner = null;
  }

  if (!owner) {
    // The lock file may be in the tiny window between open('wx') and write().
    try {
      const mtime = statSync(lockPath).mtimeMs;
      return { stale: Date.now() - mtime > Math.max(2000, staleMs) };
    } catch {
      return { stale: false };
    }
  }

  const observedToken = typeof owner.token === 'string' ? owner.token : undefined;
  const createdAt = typeof owner.createdAt === 'number' ? owner.createdAt : 0;
  const age = Date.now() - createdAt;
  if (owner.hostname === os.hostname() && typeof owner.pid === 'number' && Number.isInteger(owner.pid)) {
    // Same host: a dead owner is stale immediately, even if the timestamp is fresh.
    return { stale: !isProcessAlive(owner.pid), observedToken };
  }
  return { stale: age > staleMs, observedToken };
}

/**
 * Atomically claim a stale lock by renaming it out of the way, then delete it.
 * If the token changed between inspection and rename (another process replaced
 * the lock), try to restore it instead of stealing a live lock.
 */
function stealStaleLock(lockPath: string, observedToken: string | undefined): void {
  const stalePath = `${lockPath}.stale.${process.pid}.${randomBytes(3).toString('hex')}`;
  try {
    renameSync(lockPath, stalePath);
  } catch {
    return;
  }
  let token: string | undefined;
  try {
    const parsed = JSON.parse(readFileSync(stalePath, 'utf8')) as Partial<LockOwner>;
    token = typeof parsed.token === 'string' ? parsed.token : undefined;
  } catch {
    token = undefined;
  }
  if (observedToken !== undefined && token !== undefined && token !== observedToken) {
    try {
      renameSync(stalePath, lockPath);
      return;
    } catch {
      /* lock path was re-acquired again; fall through and discard the temp copy */
    }
  }
  try {
    unlinkSync(stalePath);
  } catch {
    try {
      rmSync(stalePath, { force: true });
    } catch {
      /* best effort */
    }
  }
}

function describeHolder(lockPath: string): string {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<LockOwner>;
    if (typeof parsed.pid === 'number' && typeof parsed.hostname === 'string') {
      return `pid ${parsed.pid} on ${parsed.hostname}`;
    }
  } catch {
    /* unreadable/incomplete lock */
  }
  return '';
}

function releaseLock(lockPath: string, token: string): void {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as Partial<LockOwner>;
    if (parsed.token !== token) return; // someone else owns it now; never delete their lock
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    // Unreadable lock: fall through and attempt to remove only if we still hold it locally.
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      unlinkSync(lockPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      sleepSync(15 * (attempt + 1));
    }
  }
  try {
    rmSync(lockPath, { force: true });
  } catch {
    /* best effort; stale detection recovers a lock left on disk */
  }
}

/**
 * Acquire a cross-process advisory lock using an atomically created (`wx`)
 * lock file containing owner metadata. Contended callers sleep with backoff.
 * Stale locks (dead local owner, or old lock from another host) are reclaimed.
 * Returns an idempotent release function; callers must invoke it in `finally`.
 */
export function acquireFileLock(lockPath: string, options: FileLockOptions = {}): () => void {
  const resolved = path.resolve(lockPath);
  if (heldLocks.has(resolved)) {
    throw new FleetError(`Internal error: lock ${resolved} is already held by this process.`);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const label = options.label ?? 'fleetdeck';
  mkdirSync(path.dirname(resolved), { recursive: true });
  const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  for (;;) {
    try {
      const fd = openSync(resolved, 'wx');
      try {
        const owner: LockOwner = {
          token,
          pid: process.pid,
          hostname: os.hostname(),
          createdAt: Date.now(),
          label,
        };
        writeFileSync(fd, JSON.stringify(owner), 'utf8');
      } finally {
        closeSync(fd);
      }
      heldLocks.set(resolved, token);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        heldLocks.delete(resolved);
        releaseLock(resolved, token);
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        mkdirSync(path.dirname(resolved), { recursive: true });
        continue;
      }
      if (code !== 'EEXIST') {
        throw new FleetError(`Could not acquire ${label} lock ${resolved}: ${(error as Error).message}`);
      }
    }

    const inspection = inspectLock(resolved, staleMs);
    if (inspection.stale) {
      stealStaleLock(resolved, inspection.observedToken);
      continue;
    }
    if (Date.now() >= deadline) {
      const holder = describeHolder(resolved);
      throw new FleetError(
        `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the ${label} lock (${resolved})` +
          `${holder ? ` held by ${holder}` : ''}.\n` +
          'Another fleetdeck process may be stuck. Wait for it to finish, or remove the lock file if no fleetdeck process is running, then retry.',
      );
    }
    attempt += 1;
    const backoff = Math.min(120, 8 + attempt * 7) + Math.floor(Math.random() * 12);
    sleepSync(backoff);
  }
}

/** Run an async function while holding a file lock, always releasing it afterwards. */
export async function withFileLock<T>(
  lockPath: string,
  options: FileLockOptions,
  fn: () => Promise<T> | T,
): Promise<T> {
  const release = acquireFileLock(lockPath, options);
  try {
    return await fn();
  } finally {
    release();
  }
}
